#!/usr/bin/env python3
"""Squawk Messages worker: one Meshtastic node session over a JSON-lines protocol.

Protocol (mesh-protocol v1, schemas/mesh-protocol-v1.schema.json), one JSON object per line:
  request   {"v":1,"id":<int>,"method":<str>,"params":{...}}
  response  {"v":1,"id":<int>,"ok":true,"result":{...}}
            {"v":1,"id":<int>,"ok":false,"error":{"code":<str>,"message":<str>}}
  event     {"v":1,"event":<str>,"data":{...}}    (connection, text, ack, node)

Transports:
  serial     a real node over USB, through the official Meshtastic Python client
             (installed per user by scripts/meshtastic-dev-setup.sh; imported only here)
  simulator  a deterministic simulated mesh; standard library only (tests, demos)

Safety (docs/decisions/ADR-009-meshtastic-messaging.md):
  - Nothing is sent unless the core asks (send_text), and the core asks only when the user
    pressed Send. There is no retry here: the node's own retransmissions are the protocol's.
  - Channel keys (PSKs) never appear in a response or event, except `invite`, whose link
    carries the key by design. Parsed invites keep their key in this process (a token).
  - Channel writes only fill an empty (DISABLED) secondary slot, after checking the slot is
    still empty; the radio-wide LoRa settings are never changed. (The library's own setURL
    would also overwrite the LoRa config, so it is not used.)
  - stdout is the protocol; stderr gets short diagnostics without message text or keys.
"""
import base64
import json
import os
import re
import secrets
import sys
import threading
import time

PROTOCOL = 1
MAX_LINE = 64 * 1024
TEXT_LIMIT_BYTES = 200          # Squawk's limit for one message (Meshtastic payloads are 233 bytes)
NAME_LIMIT_BYTES = 11           # Meshtastic channel names
BROADCAST = 0xFFFFFFFF
INVITE_HOST = "https://meshtastic.org/e/"

PRESETS = {"LONG_FAST": 0, "LONG_SLOW": 1, "VERY_LONG_SLOW": 2, "MEDIUM_SLOW": 3, "MEDIUM_FAST": 4, "SHORT_SLOW": 5, "SHORT_FAST": 6,
           "LONG_MODERATE": 7, "SHORT_TURBO": 8, "LONG_TURBO": 9, "LITE_FAST": 10, "LITE_SLOW": 11, "NARROW_FAST": 12, "NARROW_SLOW": 13}
REGIONS = {"UNSET": 0, "US": 1, "EU_433": 2, "EU_868": 3, "CN": 4, "JP": 5, "ANZ": 6, "KR": 7, "TW": 8, "RU": 9, "IN": 10, "NZ_865": 11,
           "TH": 12, "LORA_24": 13, "UA_433": 14, "UA_868": 15, "MY_433": 16, "MY_919": 17, "SG_923": 18, "PH_433": 19, "PH_868": 20,
           "PH_915": 21, "ANZ_433": 22, "KZ_433": 23, "KZ_863": 24, "NP_865": 25, "BR_902": 26, "ITU1_2M": 27, "ITU2_2M": 28,
           "EU_866": 29, "EU_874": 30, "EU_917": 31, "EU_N_868": 32, "ITU3_2M": 33}
PRESET_NAMES = {v: k for k, v in PRESETS.items()}
REGION_NAMES = {v: k for k, v in REGIONS.items()}
ROUTING_ERRORS = ["NONE", "NO_ROUTE", "GOT_NAK", "TIMEOUT", "NO_INTERFACE", "MAX_RETRANSMIT", "NO_CHANNEL", "TOO_LARGE", "NO_RESPONSE",
                  "DUTY_CYCLE_LIMIT", "BAD_REQUEST", "NOT_AUTHORIZED", "PKI_FAILED", "PKI_UNKNOWN_PUBKEY", "ADMIN_BAD_SESSION_KEY",
                  "ADMIN_PUBLIC_KEY_UNAUTHORIZED", "RATE_LIMIT_EXCEEDED", "PKI_SEND_FAIL_PUBLIC_KEY"]


class WorkerError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


# ---- output ------------------------------------------------------------------------------
_out_lock = threading.Lock()

def emit(obj):
    line = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    with _out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()

def event(name, data):
    emit({"v": PROTOCOL, "event": name, "data": data})

def diag(msg):
    sys.stderr.write(f"meshtastic-worker: {msg[:300]}\n")
    sys.stderr.flush()


# ---- small helpers ------------------------------------------------------------------------
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

def clean(s, limit):
    """Text from the radio is untrusted: drop control characters, clip."""
    if s is None:
        return None
    s = _CTRL.sub("", str(s))
    return s[:limit]

def node_id(num):
    return f"!{num & 0xFFFFFFFF:08x}"

def privacy_of(psk):
    """How readable a channel is, from its key, without revealing the key."""
    if psk is None or len(psk) == 0:
        return "unencrypted"
    if len(psk) == 1:
        return "public"            # a well-known default key: anyone with Meshtastic can read
    return "private"               # a custom key: only people who have it can read

def utf8_len(s):
    return len(s.encode("utf-8"))


# ---- a minimal protobuf codec for invite links (ChannelSet) -------------------------------
# Only the fields Squawk reads or writes; checked against the official protobufs in tests.
def _varint(n):
    out = bytearray()
    n &= (1 << 64) - 1
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def _field(num, wire, payload):
    return _varint((num << 3) | wire) + payload

def _enc_uint(num, v):
    return _field(num, 0, _varint(int(v))) if v else b""

def _enc_bool(num, v):
    return _field(num, 0, b"\x01") if v else b""

def _enc_bytes(num, b):
    return _field(num, 2, _varint(len(b)) + b) if b else b""

def _decode(buf):
    """Field number -> list of values (int for varint/fixed, bytes for length-delimited)."""
    out, i = {}, 0
    while i < len(buf):
        key, i = _read_varint(buf, i)
        num, wire = key >> 3, key & 7
        if wire == 0:
            v, i = _read_varint(buf, i)
        elif wire == 2:
            n, i = _read_varint(buf, i)
            if i + n > len(buf):
                raise WorkerError("INVITE_INVALID", "the invite link is damaged")
            v, i = buf[i:i + n], i + n
        elif wire == 5:
            if i + 4 > len(buf):
                raise WorkerError("INVITE_INVALID", "the invite link is damaged")
            v, i = int.from_bytes(buf[i:i + 4], "little"), i + 4
        elif wire == 1:
            if i + 8 > len(buf):
                raise WorkerError("INVITE_INVALID", "the invite link is damaged")
            v, i = int.from_bytes(buf[i:i + 8], "little"), i + 8
        else:
            raise WorkerError("INVITE_INVALID", "the invite link is not a Meshtastic channel link")
        out.setdefault(num, []).append(v)
    return out

def _read_varint(buf, i):
    shift, result = 0, 0
    while True:
        if i >= len(buf) or shift > 63:
            raise WorkerError("INVITE_INVALID", "the invite link is damaged")
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, i
        shift += 7

def encode_channel_settings(name, psk, uplink=False, downlink=False, position_precision=0):
    mod = _enc_uint(1, position_precision)
    return (_enc_bytes(2, psk) + _enc_bytes(3, name.encode("utf-8")) + _enc_bool(5, uplink) + _enc_bool(6, downlink)
            + (_field(7, 2, _varint(len(mod)) + mod) if mod else b""))

def encode_lora(lora):
    return (_enc_bool(1, lora.get("usePreset", True)) + _enc_uint(2, PRESETS.get(lora.get("modemPreset", "LONG_FAST"), 0))
            + _enc_uint(3, lora.get("bandwidth", 0)) + _enc_uint(4, lora.get("spreadFactor", 0)) + _enc_uint(5, lora.get("codingRate", 0))
            + _enc_uint(7, REGIONS.get(lora.get("region", "UNSET"), 0)) + _enc_uint(8, lora.get("hopLimit", 0))
            + _enc_bool(9, lora.get("txEnabled", False)) + _enc_uint(11, lora.get("channelNum", 0)))

def encode_channel_set(settings_list, lora):
    body = b"".join(_field(1, 2, _varint(len(s)) + s) for s in settings_list)
    if lora is not None:
        l = encode_lora(lora)
        body += _field(2, 2, _varint(len(l)) + l)
    return body

def decode_channel_set(buf):
    top = _decode(buf)
    channels = []
    for raw in top.get(1, []):
        f = _decode(raw)
        name = f.get(3, [b""])[-1]
        psk = f.get(2, [b""])[-1]
        mod = _decode(f[7][-1]) if 7 in f else {}
        channels.append({"name": clean(name.decode("utf-8", "replace"), 40), "psk": bytes(psk),
                         "uplink": bool(f.get(5, [0])[-1]), "downlink": bool(f.get(6, [0])[-1]),
                         "positionPrecision": int(mod.get(1, [0])[-1])})
    lora = None
    if 2 in top:
        f = _decode(top[2][-1])
        lora = {"usePreset": bool(f.get(1, [0])[-1]), "modemPreset": PRESET_NAMES.get(f.get(2, [0])[-1], "UNKNOWN"),
                "bandwidth": f.get(3, [0])[-1], "spreadFactor": f.get(4, [0])[-1], "codingRate": f.get(5, [0])[-1],
                "region": REGION_NAMES.get(f.get(7, [0])[-1], "UNKNOWN"), "hopLimit": f.get(8, [0])[-1],
                "txEnabled": bool(f.get(9, [0])[-1]), "channelNum": f.get(11, [0])[-1]}
    return channels, lora

def invite_url(settings_bytes, lora, add_only=True):
    s = base64.urlsafe_b64encode(encode_channel_set([settings_bytes], lora)).decode("ascii").rstrip("=")
    return f"{INVITE_HOST}{'?add=true' if add_only else ''}#{s}"

def parse_invite_url(url):
    url = (url or "").strip()
    if len(url) > 1024:
        raise WorkerError("INVITE_INVALID", "that link is too long to be a channel invite")
    m = re.fullmatch(r"https://meshtastic\.org/[ed]/(\?add=true)?#([A-Za-z0-9_\-]+={0,2})", url)
    if not m:
        raise WorkerError("INVITE_INVALID", "that is not a Meshtastic channel link (https://meshtastic.org/e/#…)")
    b64 = m.group(2).rstrip("=")
    try:
        raw = base64.urlsafe_b64decode(b64 + "=" * (-len(b64) % 4))
    except Exception:
        raise WorkerError("INVITE_INVALID", "the invite link is damaged")
    channels, lora = decode_channel_set(raw)
    if not channels or len(channels) > 8:
        raise WorkerError("INVITE_INVALID", "the invite link has no channels")
    return channels, lora, bool(m.group(1))


# ---- packets from the radio -> events (pure; tested with recorded-shape packets) ----------
def translate_packet(pkt, my_num):
    """A received packet dict (as the Meshtastic client publishes it) -> (event, data) or None."""
    decoded = pkt.get("decoded") or {}
    port = decoded.get("portnum")
    frm = pkt.get("from")
    if frm is None:
        return None
    base = {"packetId": pkt.get("id"), "from": int(frm) & 0xFFFFFFFF, "to": int(pkt.get("to", BROADCAST)) & 0xFFFFFFFF,
            "channel": int(pkt.get("channel", 0) or 0), "pki": bool(pkt.get("pkiEncrypted", False))}
    if port == "TEXT_MESSAGE_APP":
        text = decoded.get("text")
        if text is None:
            payload = decoded.get("payload") or b""
            text = payload.decode("utf-8", "replace") if isinstance(payload, (bytes, bytearray)) else str(payload)
        hop_start, hop_limit = pkt.get("hopStart"), pkt.get("hopLimit")
        return "text", dict(base, text=clean(text, 1000), rxTime=pkt.get("rxTime"),
                            hops=(hop_start - hop_limit) if isinstance(hop_start, int) and isinstance(hop_limit, int) else None,
                            snr=pkt.get("rxSnr"), viaMqtt=bool(pkt.get("viaMqtt", False)), replyId=decoded.get("replyId"))
    if port == "ROUTING_APP" and decoded.get("requestId"):
        routing = decoded.get("routing") or {}
        err = routing.get("errorReason", "NONE")
        if isinstance(err, int):
            err = ROUTING_ERRORS[err] if 0 <= err < len(ROUTING_ERRORS) else "UNKNOWN"
        return "ack", dict(base, requestId=int(decoded["requestId"]), error=str(err), implicit=(int(frm) & 0xFFFFFFFF) == (my_num & 0xFFFFFFFF))
    return None

def node_view(n):
    """A node-database entry -> what Squawk keeps (no position: it is not needed for messaging)."""
    user = n.get("user") or {}
    num = n.get("num")
    if num is None:
        return None
    return {"num": int(num) & 0xFFFFFFFF, "id": node_id(int(num)), "longName": clean(user.get("longName"), 40), "shortName": clean(user.get("shortName"), 8),
            "hwModel": clean(user.get("hwModel"), 40), "lastHeard": n.get("lastHeard"), "snr": n.get("snr"), "hopsAway": n.get("hopsAway"),
            "hasPublicKey": bool(user.get("publicKey"))}


# ---- the simulated mesh ---------------------------------------------------------------------
class SimSession:
    """A deterministic mesh: the same requests always produce the same packets in the same order.
    Timing scales with SQUAWK_MESH_SIM_SPEED (1.0 = about real time; tests use 0.01)."""

    MY = 0x5A0B0001
    ANA, BEN, CLEO, HILL = 0x5A0B00A1, 0x5A0B00B2, 0x5A0B00C3, 0x5A0B00D4

    def __init__(self):
        self.speed = float(os.environ.get("SQUAWK_MESH_SIM_SPEED", "1.0") or 1.0)
        self.next_id = 0x10000001
        self.now = int(time.time())
        self.timers = []
        self.closed = False
        self.channels = [{"index": 0, "role": "PRIMARY", "name": "", "psk": b"\x01", "uplink": False, "downlink": False},
                         {"index": 1, "role": "SECONDARY", "name": "Trailhead", "psk": bytes(range(32)), "uplink": False, "downlink": False}]
        self.channels += [{"index": i, "role": "DISABLED", "name": "", "psk": b"", "uplink": False, "downlink": False} for i in range(2, 8)]
        self.lora = {"usePreset": True, "modemPreset": "LONG_FAST", "region": "US", "hopLimit": 3, "txEnabled": True, "channelNum": 0}
        n = self.now
        self.nodes = {
            self.ANA: {"num": self.ANA, "user": {"longName": "Ana (base camp)", "shortName": "ANA", "hwModel": "T_ECHO", "publicKey": "x"}, "lastHeard": n - 120, "snr": 7.5, "hopsAway": 0},
            self.BEN: {"num": self.BEN, "user": {"longName": "Ben", "shortName": "BEN", "hwModel": "HELTEC_V3", "publicKey": "x"}, "lastHeard": n - 2400, "snr": 2.0, "hopsAway": 1},
            self.CLEO: {"num": self.CLEO, "user": {"longName": "Cleo", "shortName": "CLO", "hwModel": "RAK4631", "publicKey": "x"}, "lastHeard": n - 3 * 3600, "snr": -6.0, "hopsAway": 3},
            self.HILL: {"num": self.HILL, "user": {"longName": "Hill relay", "shortName": "HIL", "hwModel": "STATION_G2"}, "lastHeard": n - 300, "snr": 4.0, "hopsAway": 0},
        }

    def _later(self, seconds, fn):
        if self.closed:
            return
        t = threading.Timer(max(0.0, seconds * self.speed), fn)
        t.daemon = True
        self.timers.append(t)
        t.start()

    def _id(self):
        self.next_id += 1
        return self.next_id

    def start(self):
        event("connection", {"state": "connected"})
        # Ben wrote while we were away; the same packet arrives twice (two relays).
        pkt = {"id": 0x7B000001, "from": self.BEN, "to": self.MY, "channel": 0, "rxTime": self.now - 60, "hopStart": 3, "hopLimit": 2, "pkiEncrypted": True,
               "decoded": {"portnum": "TEXT_MESSAGE_APP", "text": "Are you on the trail net tonight?"}}
        self._later(0.5, lambda: self._deliver(pkt))
        self._later(0.6, lambda: self._deliver(pkt))

    def _deliver(self, pkt):
        if self.closed:
            return
        r = translate_packet(pkt, self.MY)
        if r:
            event(*r)

    def _ack(self, request_id, frm, error="NONE", pki=False):
        self._deliver({"id": self._id(), "from": frm, "to": self.MY, "pkiEncrypted": pki,
                       "decoded": {"portnum": "ROUTING_APP", "requestId": request_id, "routing": {"errorReason": error}}})

    def identity(self):
        return {"num": self.MY, "id": node_id(self.MY), "longName": "Squawk simulator", "shortName": "SQK", "hwModel": "SIMULATED",
                "firmware": "simulated", "simulated": True}

    def node_list(self):
        return [v for v in (node_view(n) for n in self.nodes.values()) if v]

    def raw_channels(self):
        return self.channels

    def send_text(self, text, to, channel_index):
        pid = self._id()
        if "#fail" in text:
            self._later(0.3, lambda: self._ack(pid, self.MY, "NO_ROUTE"))
        elif to == BROADCAST:
            self._later(0.7, lambda: self._ack(pid, self.MY))            # a neighbour rebroadcast it
            reply = {"id": self._id(), "from": self.ANA, "to": BROADCAST, "channel": channel_index, "rxTime": self.now + 90, "hopStart": 3, "hopLimit": 3,
                     "decoded": {"portnum": "TEXT_MESSAGE_APP", "text": "Copy that, loud and clear."}}
            self._later(1.5, lambda: self._deliver(reply))
        elif to == self.ANA:
            self._later(0.8, lambda: self._ack(pid, self.ANA, pki=True))  # Ana's node confirms with its key
        elif to == self.BEN:
            self._later(0.6, lambda: self._ack(pid, self.MY))             # relayed …
            self._later(2.0, lambda: self._ack(pid, self.BEN, pki=True))  # … then Ben confirms
        elif to == self.CLEO:
            self._later(0.6, lambda: self._ack(pid, self.MY))             # relayed, but Cleo never answers
            self._later(3.0, lambda: self._ack(pid, self.MY, "MAX_RETRANSMIT"))
        else:
            self._later(0.5, lambda: self._ack(pid, self.MY, "NO_ROUTE"))
        return pid

    def write_channel(self, index, settings):
        self.channels[index] = dict(settings, index=index, role="SECONDARY")

    def close(self):
        self.closed = True
        for t in self.timers:
            t.cancel()


# ---- a real node over serial ------------------------------------------------------------------
class SerialSession:
    def __init__(self, port):
        try:
            import meshtastic.serial_interface  # noqa: F401  (installed per user; see module doc)
            from pubsub import pub
        except Exception:
            raise WorkerError("NOT_INSTALLED", "the Meshtastic client is not set up; run scripts/meshtastic-dev-setup.sh")
        self.pub = pub
        self.port = port
        self.iface = None
        self.closing = False

    def start(self):
        import meshtastic.serial_interface
        self.pub.subscribe(self._on_receive, "meshtastic.receive")
        self.pub.subscribe(self._on_lost, "meshtastic.connection.lost")
        self.pub.subscribe(self._on_node, "meshtastic.node.updated")
        try:
            self.iface = meshtastic.serial_interface.SerialInterface(devPath=self.port, timeout=60)
        except Exception as e:
            raise WorkerError("CONNECT_FAILED", f"could not talk to a Meshtastic node on that port ({type(e).__name__})")
        event("connection", {"state": "connected"})

    def _my_num(self):
        try:
            return int(self.iface.myInfo.my_node_num)
        except Exception:
            return 0

    def _on_receive(self, packet, interface=None):
        try:
            r = translate_packet(packet, self._my_num())
            if r:
                event(*r)
        except Exception as e:
            diag(f"dropped a packet that could not be read ({type(e).__name__})")

    def _on_lost(self, interface=None, topic=None):
        if not self.closing:
            event("connection", {"state": "lost", "detail": "the node stopped answering (cable unplugged, or it restarted)"})

    def _on_node(self, node=None, interface=None):
        v = node_view(node or {})
        if v:
            event("node", v)

    def identity(self):
        info = self.iface.getMyNodeInfo() or {}
        user = info.get("user") or {}
        fw = None
        try:
            fw = self.iface.metadata.firmware_version if self.iface.metadata else None
        except Exception:
            fw = None
        num = self._my_num()
        return {"num": num, "id": node_id(num), "longName": clean(user.get("longName"), 40), "shortName": clean(user.get("shortName"), 8),
                "hwModel": clean(user.get("hwModel"), 40), "firmware": clean(fw, 40), "simulated": False}

    def node_list(self):
        mine = self._my_num()
        return [v for v in (node_view(n) for n in (self.iface.nodes or {}).values()) if v and v["num"] != mine]

    def raw_channels(self):
        from meshtastic.protobuf import channel_pb2
        roles = {channel_pb2.Channel.Role.DISABLED: "DISABLED", channel_pb2.Channel.Role.PRIMARY: "PRIMARY", channel_pb2.Channel.Role.SECONDARY: "SECONDARY"}
        out = []
        for c in self.iface.localNode.channels or []:
            s = c.settings
            out.append({"index": c.index, "role": roles.get(c.role, "DISABLED"), "name": s.name, "psk": bytes(s.psk), "uplink": s.uplink_enabled,
                        "downlink": s.downlink_enabled, "positionPrecision": s.module_settings.position_precision})
        return out

    @property
    def lora(self):
        from meshtastic.protobuf import config_pb2
        l = self.iface.localNode.localConfig.lora
        return {"usePreset": l.use_preset, "modemPreset": config_pb2.Config.LoRaConfig.ModemPreset.Name(l.modem_preset),
                "bandwidth": l.bandwidth, "spreadFactor": l.spread_factor, "codingRate": l.coding_rate,
                "region": config_pb2.Config.LoRaConfig.RegionCode.Name(l.region), "hopLimit": l.hop_limit, "txEnabled": l.tx_enabled, "channelNum": l.channel_num}

    def send_text(self, text, to, channel_index):
        dest = "^all" if to == BROADCAST else to
        pkt = self.iface.sendText(text, destinationId=dest, wantAck=True, channelIndex=channel_index)
        return int(pkt.id)

    def write_channel(self, index, settings):
        from meshtastic.protobuf import channel_pb2
        ch = self.iface.localNode.channels[index]
        ch.role = channel_pb2.Channel.Role.SECONDARY
        ch.settings.name = settings["name"]
        ch.settings.psk = settings["psk"]
        ch.settings.uplink_enabled = bool(settings.get("uplink", False))
        ch.settings.downlink_enabled = bool(settings.get("downlink", False))
        self.iface.localNode.writeChannel(index)

    def close(self):
        self.closing = True
        try:
            if self.iface:
                self.iface.close()
        except Exception:
            pass


# ---- the worker ---------------------------------------------------------------------------------
class Worker:
    def __init__(self):
        self.session = None
        self.invites = {}           # token -> parsed invite (with keys), kept in this process only

    def need(self):
        if not self.session:
            raise WorkerError("NOT_CONNECTED", "no node is connected")
        return self.session

    def channel_view(self, c):
        return {"index": c["index"], "role": c["role"], "name": clean(c["name"], 40), "privacy": privacy_of(c["psk"]) if c["role"] != "DISABLED" else None}

    def snapshot(self):
        s = self.need()
        lora = s.lora
        return {"identity": s.identity(), "channels": [self.channel_view(c) for c in s.raw_channels()], "nodes": s.node_list(),
                "lora": {k: lora.get(k) for k in ("usePreset", "modemPreset", "region", "hopLimit", "txEnabled", "channelNum")}}

    # methods -----------------------------------------------------------------------------------
    def hello(self, p):
        try:
            from importlib.metadata import version
            lib = version("meshtastic")
        except Exception:
            lib = None
        return {"protocol": PROTOCOL, "worker": "meshtastic", "meshtastic": lib, "transports": (["serial"] if lib else []) + ["simulator"],
                "textLimitBytes": TEXT_LIMIT_BYTES}

    def discover(self, p):
        try:
            import serial.tools.list_ports
        except Exception:
            return {"ports": []}
        likely = set()
        try:
            from meshtastic import util
            likely = set(util.findPorts())
        except Exception:
            pass
        ports = []
        for port in serial.tools.list_ports.comports():
            if port.vid is None:
                continue
            ports.append({"port": port.device, "description": clean(port.description, 80), "vid": port.vid, "pid": port.pid, "likely": port.device in likely})
        return {"ports": ports}

    def connect(self, p):
        if self.session:
            raise WorkerError("ALREADY_CONNECTED", "a node is already connected")
        transport = p.get("transport")
        if transport == "simulator":
            session = SimSession()
        elif transport == "serial":
            port = p.get("port")
            if not isinstance(port, str) or not port.startswith("/dev/") and not re.fullmatch(r"COM\d{1,3}", port or ""):
                raise WorkerError("BAD_REQUEST", "choose a serial port")
            session = SerialSession(port)
        else:
            raise WorkerError("BAD_REQUEST", "unknown transport (serial or simulator)")
        session.start()
        self.session = session
        return self.snapshot()

    def disconnect(self, p):
        if self.session:
            self.session.close()
            self.session = None
            event("connection", {"state": "closed"})
        return {}

    def refresh(self, p):
        return self.snapshot()

    def send_text(self, p):
        s = self.need()
        text = p.get("text")
        if not isinstance(text, str) or not text.strip():
            raise WorkerError("BAD_REQUEST", "the message is empty")
        if utf8_len(text) > TEXT_LIMIT_BYTES:
            raise WorkerError("TOO_LONG", f"messages can be at most {TEXT_LIMIT_BYTES} bytes")
        to = p.get("to")
        to = BROADCAST if to == "broadcast" else to
        if not isinstance(to, int) or not (0 < to <= BROADCAST):
            raise WorkerError("BAD_REQUEST", "unknown recipient")
        ch = p.get("channel", 0)
        chans = {c["index"]: c for c in s.raw_channels()}
        if not isinstance(ch, int) or ch not in chans or chans[ch]["role"] == "DISABLED":
            raise WorkerError("NO_CHANNEL", "that group is not set up on this node")
        return {"packetId": s.send_text(text, to, ch)}

    def add_group(self, p):
        """Fill an empty secondary slot with a new group. The core sends this only after the user
        approved the exact change. Keys are generated here and never returned."""
        s = self.need()
        index, name, privacy = p.get("index"), p.get("name"), p.get("privacy")
        if not isinstance(index, int) or not 1 <= index <= 7:
            raise WorkerError("BAD_REQUEST", "groups use slots 1 to 7 (slot 0 is the primary channel)")
        if not isinstance(name, str) or not name.strip() or utf8_len(name) > NAME_LIMIT_BYTES or not re.fullmatch(r"[^\x00-\x1f\x7f]+", name):
            raise WorkerError("BAD_REQUEST", f"group names are 1 to {NAME_LIMIT_BYTES} bytes")
        if privacy not in ("private", "public"):
            raise WorkerError("BAD_REQUEST", "privacy is private or public")
        chans = s.raw_channels()
        if chans[index]["role"] != "DISABLED":
            raise WorkerError("SLOT_IN_USE", "that slot is no longer empty; nothing was changed")
        if any(c["role"] != "DISABLED" and c["name"].lower() == name.lower() for c in chans):
            raise WorkerError("NAME_IN_USE", "a group with that name is already on this node")
        psk = secrets.token_bytes(32) if privacy == "private" else b"\x01"
        s.write_channel(index, {"name": name, "psk": psk, "uplink": False, "downlink": False})
        after = {c["index"]: c for c in s.raw_channels()}[index]
        return {"channel": self.channel_view(after)}

    def invite(self, p):
        """The link that lets someone add a group to their node. It carries the group's key."""
        s = self.need()
        index = p.get("index")
        chans = {c["index"]: c for c in s.raw_channels()}
        if not isinstance(index, int) or index not in chans or chans[index]["role"] == "DISABLED":
            raise WorkerError("NO_CHANNEL", "that group is not set up on this node")
        c = chans[index]
        settings = encode_channel_settings(c["name"], c["psk"], c.get("uplink", False), c.get("downlink", False), c.get("positionPrecision", 0))
        return {"url": invite_url(settings, s.lora, add_only=True), "name": clean(c["name"], 40), "privacy": privacy_of(c["psk"])}

    def parse_invite(self, p):
        channels, lora, add_only = parse_invite_url(p.get("url"))
        token = secrets.token_hex(12)
        self.invites[token] = {"channels": channels, "lora": lora}
        return {"token": token, "addOnly": add_only, "lora": lora,
                "channels": [{"name": c["name"], "privacy": privacy_of(c["psk"])} for c in channels]}

    def join_invite(self, p):
        """Add one group from a parsed invite into an empty slot. Never changes LoRa settings."""
        s = self.need()
        inv = self.invites.get(p.get("token"))
        if not inv:
            raise WorkerError("INVITE_EXPIRED", "open the invite again")
        which, index = p.get("channel", 0), p.get("index")
        if not isinstance(which, int) or not 0 <= which < len(inv["channels"]):
            raise WorkerError("BAD_REQUEST", "unknown group in the invite")
        if not isinstance(index, int) or not 1 <= index <= 7:
            raise WorkerError("BAD_REQUEST", "groups use slots 1 to 7")
        c = inv["channels"][which]
        if not c["name"] or utf8_len(c["name"]) > NAME_LIMIT_BYTES:
            raise WorkerError("INVITE_INVALID", "the group in this invite has no usable name")
        chans = s.raw_channels()
        if chans[index]["role"] != "DISABLED":
            raise WorkerError("SLOT_IN_USE", "that slot is no longer empty; nothing was changed")
        if any(x["role"] != "DISABLED" and x["name"].lower() == c["name"].lower() for x in chans):
            raise WorkerError("NAME_IN_USE", "a group with that name is already on this node")
        s.write_channel(index, {"name": c["name"], "psk": c["psk"], "uplink": c["uplink"], "downlink": c["downlink"]})
        after = {x["index"]: x for x in s.raw_channels()}[index]
        return {"channel": self.channel_view(after)}

    def shutdown(self, p):
        self.disconnect({})
        return {}


METHODS = {"hello", "discover", "connect", "disconnect", "refresh", "send_text", "add_group", "invite", "parse_invite", "join_invite", "shutdown"}

def main():
    w = Worker()
    for raw in sys.stdin:
        if len(raw) > MAX_LINE:
            diag("request line too long")
            continue
        try:
            req = json.loads(raw)
        except Exception:
            diag("unreadable request")
            continue
        rid = req.get("id") if isinstance(req, dict) else None
        method = req.get("method") if isinstance(req, dict) else None
        if not isinstance(rid, int) or method not in METHODS or req.get("v") != PROTOCOL:
            emit({"v": PROTOCOL, "id": rid if isinstance(rid, int) else 0, "ok": False, "error": {"code": "BAD_REQUEST", "message": "unknown method"}})
            continue
        try:
            result = getattr(w, method)(req.get("params") or {})
            emit({"v": PROTOCOL, "id": rid, "ok": True, "result": result})
        except WorkerError as e:
            emit({"v": PROTOCOL, "id": rid, "ok": False, "error": {"code": e.code, "message": e.message}})
        except Exception as e:
            diag(f"{method} failed: {type(e).__name__}")
            emit({"v": PROTOCOL, "id": rid, "ok": False, "error": {"code": "INTERNAL", "message": f"{method} failed ({type(e).__name__})"}})
        if method == "shutdown":
            break
    w.disconnect({})


if __name__ == "__main__":
    main()

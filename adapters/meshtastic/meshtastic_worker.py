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
  - Group writes (add_group, join_invite) only fill an empty (DISABLED) secondary slot.
  - Node settings (config_apply, restore_apply; ADR-010) change a node only with a digest the
    user approved in a preview of the exact change. Each one first writes a backup file, then
    writes in one settings transaction, waits for the node to restart, reads the settings back
    and reports any difference. Nothing is retried. Keys in a change are symbolic (default,
    copy of a slot, from the backup), so the core and UI never handle them.
  - The library's own setURL is not used (in add-only mode it still overwrites the LoRa config).
  - stdout is the protocol; stderr gets short diagnostics without message text or keys.
"""
import base64
import hashlib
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
        self.lora = {"usePreset": True, "modemPreset": "LONG_FAST", "region": "US", "hopLimit": 3, "txEnabled": True, "channelNum": 0,
                     "overrideFrequency": 0, "bandwidth": 0, "spreadFactor": 0, "codingRate": 0}
        self.long_name, self.short_name = "Squawk simulator", "SQK"
        profile = os.environ.get("SQUAWK_MESH_SIM_PRIMARY")
        if profile == "fresh":   # straight out of the box: no region, default channel, a default name
            self.lora["region"] = "UNSET"
            self.channels[1] = {"index": 1, "role": "DISABLED", "name": "", "psk": b"", "uplink": False, "downlink": False}
            self.long_name, self.short_name = "Meshtastic 0001", "0001"
        if profile == "private":   # a node set up for a private team, off the public mesh
            self.channels[0] = {"index": 0, "role": "PRIMARY", "name": "Basecamp", "psk": bytes(range(100, 132)), "uplink": False, "downlink": False, "positionPrecision": 13}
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
        return {"num": self.MY, "id": node_id(self.MY), "longName": self.long_name, "shortName": self.short_name, "hwModel": "SIMULATED",
                "firmware": "simulated", "simulated": True}

    def licensed(self):
        return False

    def set_owner(self, long_name, short_name):
        self.long_name = long_name or self.long_name
        self.short_name = short_name or self.short_name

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

    # node settings (ADR-010): the same steps as a real node, in memory
    def config_for_backup(self):
        return {"lora": dict(self.lora)}

    def begin(self):
        pass

    def write_channel_full(self, index, role, name, psk, uplink, downlink, position_precision):
        self.channels[index] = {"index": index, "role": role, "name": name if role != "DISABLED" else "", "psk": psk if role != "DISABLED" else b"",
                                "uplink": uplink, "downlink": downlink, "positionPrecision": position_precision}

    def set_lora(self, changes):
        self.lora.update(changes)

    def commit(self):
        pass

    def restart(self):
        time.sleep(0.3 * self.speed)   # a pretend restart; the state stays in this process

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
        if interface is not None and self.iface is not None and interface is not self.iface:
            return   # the interface closed for a restart, not this one
        if not self.closing:
            event("connection", {"state": "lost", "detail": "the node stopped answering (cable unplugged, or it restarted)"})

    def _on_node(self, node=None, interface=None):
        v = node_view(node or {})
        if v and v["num"] != self._my_num():   # our own node is not a contact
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
                "region": config_pb2.Config.LoRaConfig.RegionCode.Name(l.region), "hopLimit": l.hop_limit, "txEnabled": l.tx_enabled, "channelNum": l.channel_num,
                "overrideFrequency": round(float(l.override_frequency), 4)}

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

    # node settings (ADR-010) -----------------------------------------------------------------
    SECRET_FIELDS = {"private_key", "admin_key", "wifi_psk", "password"}

    def config_for_backup(self):
        """Every config and module config section, minus identity keys and passwords."""
        from google.protobuf.json_format import MessageToDict
        def strip(d):
            if isinstance(d, dict):
                return {k: strip(v) for k, v in d.items() if k not in self.SECRET_FIELDS}
            return d
        node = self.iface.localNode
        out = {}
        for kind, msg in (("config", node.localConfig), ("moduleConfig", node.moduleConfig)):
            try:
                out[kind] = strip(MessageToDict(msg, preserving_proto_field_name=True))
            except Exception as e:
                out[kind] = {"unreadable": type(e).__name__}
        out["lora"] = self.lora
        return out

    def licensed(self):
        try:
            return bool(((self.iface.getMyNodeInfo() or {}).get("user") or {}).get("isLicensed"))
        except Exception:
            return False

    def set_owner(self, long_name, short_name):
        # The library also clears "licensed" (ham) mode, which would turn encryption off; the plan says so.
        self.iface.localNode.setOwner(long_name=long_name, short_name=short_name)

    def begin(self):
        self.iface.localNode.beginSettingsTransaction()

    def write_channel_full(self, index, role, name, psk, uplink, downlink, position_precision):
        from meshtastic.protobuf import channel_pb2
        roles = {"PRIMARY": channel_pb2.Channel.Role.PRIMARY, "SECONDARY": channel_pb2.Channel.Role.SECONDARY, "DISABLED": channel_pb2.Channel.Role.DISABLED}
        ch = self.iface.localNode.channels[index]
        ch.index = index
        ch.role = roles[role]
        ch.settings.Clear()
        if role != "DISABLED":
            ch.settings.name = name
            ch.settings.psk = psk
            ch.settings.uplink_enabled = bool(uplink)
            ch.settings.downlink_enabled = bool(downlink)
            ch.settings.module_settings.position_precision = int(position_precision)
        self.iface.localNode.writeChannel(index)

    def set_lora(self, changes):
        from meshtastic.protobuf import config_pb2
        l = self.iface.localNode.localConfig.lora
        enums = config_pb2.Config.LoRaConfig
        for k, v in changes.items():
            if k == "usePreset": l.use_preset = bool(v)
            elif k == "modemPreset": l.modem_preset = enums.ModemPreset.Value(v)
            elif k == "region": l.region = enums.RegionCode.Value(v)
            elif k == "channelNum": l.channel_num = int(v)
            elif k == "overrideFrequency": l.override_frequency = float(v)
            elif k == "hopLimit": l.hop_limit = int(v)
            elif k == "txEnabled": l.tx_enabled = bool(v)
            elif k == "bandwidth": l.bandwidth = int(v)
            elif k == "spreadFactor": l.spread_factor = int(v)
            elif k == "codingRate": l.coding_rate = int(v)
            else:
                raise WorkerError("BAD_REQUEST", f"unknown LoRa setting {k}")
        self.iface.localNode.writeConfig("lora")

    def commit(self):
        self.iface.localNode.commitSettingsTransaction()
        time.sleep(2.0)   # let the serial writes reach the node before the port goes away

    def _reboot_count(self):
        try:
            return int(self.iface.myInfo.reboot_count)
        except Exception:
            return None

    def _open(self):
        import meshtastic.serial_interface
        return meshtastic.serial_interface.SerialInterface(devPath=self.port, timeout=45)

    def restart(self, settle=8.0, total=120.0, give_up_waiting=60.0, poll=0.5):
        """The node saves and restarts a few seconds after a commit (how long varies by board and
        firmware). Close our side, then reopen once its USB port has gone and come back, or after
        `settle` seconds if the port stays (boards with a USB-serial chip). Reading the node's
        restart counter tells us whether it has really restarted; until it has, close and wait
        again, so the settings are read back from the saved copy. Reconnecting only reads."""
        before = self._reboot_count()
        self.closing = True
        old, self.iface = self.iface, None
        try:
            old.close()
        except Exception:
            pass
        t0, gone, gone_at = time.monotonic(), False, None
        is_path = self.port.startswith("/dev/")
        while time.monotonic() - t0 < total:
            exists = os.path.exists(self.port) if is_path else True
            if not exists and gone_at is None:
                gone_at = time.monotonic()
            gone = gone or not exists
            if not exists and gone_at and time.monotonic() - gone_at > 20:
                # Some boards come back under another port name: use it if exactly one Meshtastic port is present.
                try:
                    from meshtastic import util
                    found = util.findPorts()
                except Exception:
                    found = []
                if len(found) == 1:
                    diag("the node came back on another port")
                    self.port = found[0]
                    continue
            if exists and (gone or time.monotonic() - t0 > settle):
                time.sleep(2.0 if gone else 0.0)
                try:
                    self.iface = self._open()
                except Exception as e:
                    diag(f"reopen after restart failed ({type(e).__name__}); trying again")
                    self.iface = None
                    time.sleep(2.0)
                    continue
                after = self._reboot_count()
                waited = time.monotonic() - t0
                if before is not None and after is not None and after <= before and waited < give_up_waiting:
                    diag("the node has not restarted yet; waiting")   # it would restart under us mid-check
                    try:
                        self.iface.close()
                    except Exception:
                        pass
                    self.iface, gone, gone_at = None, False, None
                    time.sleep(3.0)
                    continue
                break
            time.sleep(poll)
        self.closing = False
        if self.iface is None:
            raise WorkerError("RESTART_TIMEOUT", "the node did not come back after restarting. Check the cable, then reconnect; Squawk will show its settings")

    def close(self):
        self.closing = True
        try:
            if self.iface:
                self.iface.close()
        except Exception:
            pass



# ---- radio frequency (the firmware's formula, for showing what a change does) --------------
# Band edges for regions where the frequency has been checked against published LongFast
# frequencies (US 906.875, EU_868 869.525, ANZ 919.875, EU_433 433.875 MHz). Elsewhere the
# slot is reported as unknown rather than guessed.
REGION_BANDS = {"US": (902.0, 928.0, 0.0), "EU_433": (433.0, 434.0, 0.0), "EU_868": (869.4, 869.65, 0.0), "ANZ": (915.0, 928.0, 0.0)}
PRESET_BW_KHZ = {"LONG_FAST": 250, "LONG_SLOW": 125, "VERY_LONG_SLOW": 62.5, "MEDIUM_SLOW": 250, "MEDIUM_FAST": 250, "SHORT_SLOW": 250,
                 "SHORT_FAST": 250, "LONG_MODERATE": 125, "SHORT_TURBO": 500}
PRESET_DISPLAY = {"LONG_FAST": "LongFast", "LONG_SLOW": "LongSlow", "VERY_LONG_SLOW": "VLongSlow", "MEDIUM_SLOW": "MediumSlow",
                  "MEDIUM_FAST": "MediumFast", "SHORT_SLOW": "ShortSlow", "SHORT_FAST": "ShortFast", "LONG_MODERATE": "LongMod",
                  "SHORT_TURBO": "ShortTurbo"}
DEFAULT_PSK = b"\x01"

def djb2(text):
    h = 5381
    for c in text.encode("utf-8"):
        h = ((h << 5) + h + c) & 0xFFFFFFFF
    return h

def frequency(lora, primary_name):
    """{"slot": 1-based or None, "mhz": float} the node transmits on, or None when unknown."""
    if lora.get("overrideFrequency"):
        return {"slot": None, "mhz": round(float(lora["overrideFrequency"]), 4)}
    band, bw = REGION_BANDS.get(lora.get("region")), PRESET_BW_KHZ.get(lora.get("modemPreset"))
    if not band or not bw or lora.get("usePreset") is False:
        return None
    start, end, spacing = band
    n = max(1, round((end - start + spacing) / (spacing + bw / 1000)))
    name = primary_name or PRESET_DISPLAY.get(lora.get("modemPreset"), "")
    num = (int(lora["channelNum"]) - 1) % n if lora.get("channelNum") else djb2(name) % n
    return {"slot": num + 1, "mhz": round(start + bw / 2000 + num * bw / 1000, 4)}

def preset_label(p):
    return " ".join(w.capitalize() for w in str(p or "?").split("_"))

LORA_FIELDS = {  # camelCase key -> (label, how to show a value)
    "region": ("Region", str), "usePreset": ("Modem settings", lambda v: "preset" if v else "custom"),
    "modemPreset": ("Modem preset", preset_label), "channelNum": ("Frequency slot", lambda v: f"slot {v}" if v else "automatic (from the main channel)"),
    "overrideFrequency": ("Fixed frequency", lambda v: f"{v} MHz" if v else "none"), "hopLimit": ("Hop limit", str),
    "txEnabled": ("Transmit", lambda v: "on" if v else "off"), "bandwidth": ("Bandwidth", str), "spreadFactor": ("Spread factor", str),
    "codingRate": ("Coding rate", str),
}

BACKUP_NAME = re.compile(r"meshtastic-![0-9a-f]{8}-\d{8}T\d{6}Z\.json")
TEAM_FILE = re.compile(r"team-[a-z0-9]{1,16}-[0-9a-f]{8}\.json")
OWNER_FIELDS = {"owner.longName": ("Radio name", "longName"), "owner.shortName": ("Short name", "shortName")}
LOCATION_PRECISION = {"exact": 32, "approximate": 13, "off": 0}   # bits of position shared on a channel (13 ≈ within 1.5 km)

def split_changes(changes):
    """Settings changes -> (LoRa part, radio-name part)."""
    return ({k: v for k, v in changes.items() if k in LORA_FIELDS}, {k: v for k, v in changes.items() if k in OWNER_FIELDS})

def write_private_json(directory, name, doc):
    """Create `name` in `directory` (0600, never overwriting) and check it reads back. -> sha256."""
    os.makedirs(directory, mode=0o700, exist_ok=True)
    data = json.dumps(doc, indent=2, ensure_ascii=False).encode("utf-8")
    fd = os.open(os.path.join(directory, name), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    with open(os.path.join(directory, name), "rb") as f:
        if f.read() != data:
            raise WorkerError("WRITE_FAILED", "the file did not read back correctly")
    return hashlib.sha256(data).hexdigest()

def key_note(kind):
    return {"default": "the public default key", "copy": "its own key, unchanged", "backup": "the key from the backup", "kit": "the team's key", "none": None}.get(kind)

def side(c):
    if c is None or c["role"] == "DISABLED":
        return None
    return {"role": c["role"], "name": clean(c["name"], 40), "privacy": privacy_of(c["psk"])}

def fingerprint(chans, lora):
    """A digest input for the node's current state: names, roles, key hashes (never keys)."""
    return {"channels": [[c["index"], c["role"], c["name"], hashlib.sha256(bytes(c["psk"])).hexdigest()] for c in chans],
            "lora": {k: lora.get(k) for k in sorted(LORA_FIELDS)}}

def digest_of(state, ops, lora_changes):
    def scrub(o):
        return {k: (hashlib.sha256(bytes(v)).hexdigest() if k == "psk" else v) for k, v in o.items()}
    blob = json.dumps({"state": state, "ops": [scrub(o) for o in ops], "lora": lora_changes}, sort_keys=True, default=str)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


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
        lora, chans = s.lora, s.raw_channels()
        primary = next((c["name"] for c in chans if c["role"] == "PRIMARY"), "")
        f = frequency(lora, primary)
        view = {k: lora.get(k) for k in ("usePreset", "modemPreset", "region", "hopLimit", "txEnabled", "channelNum", "overrideFrequency")}
        view.update(slot=f["slot"] if f else None, frequencyMhz=f["mhz"] if f else None)
        return {"identity": s.identity(), "channels": [self.channel_view(c) for c in chans], "nodes": s.node_list(), "lora": view}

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

    # ---- node settings (ADR-010) -------------------------------------------------------------
    DISABLED_SLOT = {"role": "DISABLED", "name": "", "key": "none", "uplink": False, "downlink": False, "positionPrecision": 0}

    @staticmethod
    def _kept(c, role="SECONDARY"):
        """A desired slot that keeps channel `c` (its name, key and options), wherever it lands."""
        return {"role": role, "name": c["name"], "key": "copy", "from": c["index"], "uplink": bool(c.get("uplink")),
                "downlink": bool(c.get("downlink")), "positionPrecision": int(c.get("positionPrecision") or 0)}

    def _diff(self, chans, desired):
        """The eight slots as wanted -> ops for the slots that actually change."""
        desired = (desired + [dict(self.DISABLED_SLOT) for _ in range(8)])[:8]
        by = {c["index"]: c for c in chans}
        ops = []
        for i, d in enumerate(desired):
            cur = by.get(i)
            want = self._psk_for(d, by)
            same = cur is not None and cur["role"] == d["role"] and (d["role"] == "DISABLED" or (
                cur["name"] == d["name"] and bytes(cur["psk"]) == want and bool(cur.get("uplink")) == d["uplink"]
                and bool(cur.get("downlink")) == d["downlink"] and int(cur.get("positionPrecision") or 0) == d["positionPrecision"]))
            if not same:
                ops.append(dict(d, index=i))
        return ops

    @staticmethod
    def _moves(ops, chans):
        by = {c["index"]: c for c in chans}
        return [(f"“{clean(by[o['from']]['name'], 40)}”" if by[o["from"]]["name"] else "The unnamed channel") + f" moves from slot {o['from']} to slot {o['index']} with the same key."
                for o in ops if o["key"] == "copy" and o["from"] != o["index"]]

    def _expand(self, s, req, p=None):
        """A change request -> (ops, settings changes, notes, blockers). Keys in ops are symbolic.
        Channels stay in consecutive slots, as the Meshtastic apps expect."""
        if not isinstance(req, dict) or req.get("recipe") not in ("public_longfast", "remove_channel", "apply_team"):
            raise WorkerError("BAD_REQUEST", "unknown change")
        if req["recipe"] == "apply_team":
            return self._expand_team(s, req, (p or {}).get("teamsDir"))
        chans, lora = s.raw_channels(), s.lora
        ops, notes, blockers, lora_changes = [], [], [], {}
        prim = next((c for c in chans if c["index"] == 0), None)
        extras = sorted((c for c in chans if c["index"] >= 1 and c["role"] != "DISABLED"), key=lambda c: c["index"])
        if req["recipe"] == "remove_channel":
            idx = req.get("index")
            if not isinstance(idx, int) or not 1 <= idx <= 7:
                raise WorkerError("BAD_REQUEST", "only extra channels (slots 1 to 7) can be removed")
            gone = next((c for c in extras if c["index"] == idx), None)
            if gone is None:
                raise WorkerError("NO_CHANNEL", "that slot is already empty")
            desired = [self._kept(prim, "PRIMARY")] + [self._kept(c) for c in extras if c["index"] != idx]
            ops = self._diff(chans, desired)
            what = f"“{clean(gone['name'], 40)}”" if gone["name"] else "The unnamed channel"
            notes.append(f"{what} is removed from the node. Its key stays in the backup.")
            notes += self._moves(ops, chans)
            return ops, lora_changes, notes, blockers
        keep = req.get("keepOldPrimary", True)
        if not isinstance(keep, bool):
            raise WorkerError("BAD_REQUEST", "keepOldPrimary is true or false")
        if lora.get("region") in (None, "UNSET"):
            blockers.append("This node has no region set. Set it in the Meshtastic app first; Squawk does not choose a region for you.")
        public = PRESET_DISPLAY["LONG_FAST"]
        def is_public(c):   # the same channel as the public default under LongFast: same name (unnamed = preset) and key
            return c["role"] != "DISABLED" and bytes(c["psk"]) == DEFAULT_PSK and (c["name"] or public) == public
        desired = [{"role": "PRIMARY", "name": "", "key": "default", "uplink": False, "downlink": False, "positionPrecision": 0}]
        for c in extras:
            if is_public(c):
                notes.append(f"Slot {c['index']} is already the public LongFast channel, so it is removed rather than kept twice.")
            else:
                desired.append(self._kept(c))
        if prim is not None and prim["role"] != "DISABLED" and not is_public(prim):
            if keep:
                desired.append(self._kept(prim))
            else:
                notes.append("The current main channel is removed from the node. Its key stays in the backup.")
        if len(desired) > 8:
            blockers.append("All seven extra slots are in use, so the current main channel can't be kept. Untick “Keep” or remove a group first.")
            desired = desired[:8]
        ops = self._diff(chans, desired)
        notes = self._moves(ops, chans) + notes
        want = {"usePreset": True, "modemPreset": "LONG_FAST", "channelNum": 0, "overrideFrequency": 0}
        lora_changes = {k: v for k, v in want.items() if lora.get(k) != v}
        if any(o["index"] == 0 for o in ops) or lora_changes:
            notes.append("Anyone with Meshtastic nearby can read the public channel.")
            if any(o["index"] == 0 for o in ops):
                notes.append("Your location is not shared on the public channel. You can change that in the Meshtastic app.")
            notes.append("People on your old frequency who don't make the same change will stop hearing this node.")
        if lora.get("txEnabled") is False:
            notes.append("Transmit is turned off on this node, so it will only listen.")
        return ops, lora_changes, notes, blockers

    @staticmethod
    def _psk_for(o, by_index):
        return {"default": lambda: DEFAULT_PSK, "copy": lambda: bytes(by_index[o["from"]]["psk"]), "backup": lambda: bytes(o["psk"]),
                "kit": lambda: bytes(o["psk"]), "none": lambda: b""}[o["key"]]()

    def _plan_view(self, s, kind, ops, lora_changes, notes, blockers):
        chans, lora = s.raw_channels(), s.lora
        by = {c["index"]: c for c in chans}
        rows = []
        for o in sorted(ops, key=lambda o: o["index"]):
            after = None if o["role"] == "DISABLED" else {"role": o["role"], "name": clean(o["name"], 40), "privacy": privacy_of(self._psk_for(o, by))}
            rows.append({"slot": o["index"], "before": side(by.get(o["index"])), "after": after, "key": key_note(o["key"]) if after else None})
        lora_part, owner_part = split_changes(lora_changes)
        ident = s.identity() if owner_part else {}
        settings = [{"label": OWNER_FIELDS[k][0], "before": clean(ident.get(OWNER_FIELDS[k][1]) or "(none)", 40), "after": v} for k, v in owner_part.items()]
        settings += [{"label": LORA_FIELDS[k][0], "before": LORA_FIELDS[k][1](lora.get(k)), "after": LORA_FIELDS[k][1](v)} for k, v in lora_part.items()]
        primary_before = next((c["name"] for c in chans if c["role"] == "PRIMARY"), "")
        new_primary = next((o for o in ops if o["role"] == "PRIMARY"), None)
        primary_after = new_primary["name"] if new_primary else primary_before
        return {"digest": digest_of(fingerprint(chans, lora), ops, lora_changes), "kind": kind, "channels": rows, "settings": settings,
                "frequency": {"before": frequency(lora, primary_before), "after": frequency(dict(lora, **lora_part), primary_after)},
                "region": lora.get("region"), "notes": notes, "blockers": blockers, "restart": bool(ops or lora_changes),
                "nothingToDo": not ops and not lora_changes}

    def _write_backup(self, s, backup_dir):
        if not isinstance(backup_dir, str) or not os.path.isabs(backup_dir):
            raise WorkerError("BAD_REQUEST", "no backup folder")
        os.makedirs(backup_dir, mode=0o700, exist_ok=True)
        ident, chans, lora = s.identity(), s.raw_channels(), s.lora
        enabled = sorted((c for c in chans if c["role"] != "DISABLED"), key=lambda c: c["index"])
        link = INVITE_HOST + "#" + base64.urlsafe_b64encode(encode_channel_set(
            [encode_channel_settings(c["name"], bytes(c["psk"]), bool(c.get("uplink")), bool(c.get("downlink")), int(c.get("positionPrecision") or 0)) for c in enabled],
            lora)).decode("ascii").rstrip("=")
        doc = {"format": "squawk-meshtastic-backup/1", "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "note": "This file holds the node's channel keys: keep it private. Squawk can restore it (Node settings, Restore), and the officialAppLink restores the channels and LoRa settings in the Meshtastic app.",
               "node": {k: ident.get(k) for k in ("id", "longName", "shortName", "hwModel", "firmware")},
               "channels": [{"index": c["index"], "role": c["role"], "name": c["name"], "psk": base64.b64encode(bytes(c["psk"])).decode("ascii"),
                             "uplink": bool(c.get("uplink")), "downlink": bool(c.get("downlink")), "positionPrecision": int(c.get("positionPrecision") or 0)} for c in chans],
               "lora": lora, "settings": s.config_for_backup(), "officialAppLink": link}
        data = json.dumps(doc, indent=2, ensure_ascii=False).encode("utf-8")
        for attempt in range(3):
            name = f"meshtastic-{ident['id']}-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}.json"
            path = os.path.join(backup_dir, name)
            try:
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                time.sleep(1.1)
                continue
            with os.fdopen(fd, "wb") as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            with open(path, "rb") as f:
                if f.read() != data:
                    raise WorkerError("BACKUP_FAILED", "the backup did not read back correctly; nothing was changed")
            return {"file": name, "sha256": hashlib.sha256(data).hexdigest()}
        raise WorkerError("BACKUP_FAILED", "could not create a backup file; nothing was changed")

    def _verify(self, s, writes, lora_changes):
        problems = []
        by = {c["index"]: c for c in s.raw_channels()}
        for o, psk in writes:
            c = by.get(o["index"])
            if c is None or c["role"] != o["role"]:
                problems.append(f"Slot {o['index']}: expected {o['role'].lower()}, found {(c or {}).get('role', 'nothing').lower()}.")
            elif o["role"] != "DISABLED":
                if c["name"] != o["name"]:
                    problems.append(f"Slot {o['index']}: the name is not the expected one.")
                if bytes(c["psk"]) != psk:
                    problems.append(f"Slot {o['index']}: the key is not the expected one.")
        lora, ident = s.lora, s.identity()
        lora_part, owner_part = split_changes(lora_changes)
        for k, v in lora_part.items():
            if lora.get(k) != v:
                problems.append(f"{LORA_FIELDS[k][0]}: expected {LORA_FIELDS[k][1](v)}, found {LORA_FIELDS[k][1](lora.get(k))}.")
        for k, v in owner_part.items():
            if ident.get(OWNER_FIELDS[k][1]) != v:
                problems.append(f"{OWNER_FIELDS[k][0]}: expected {v}, found {clean(ident.get(OWNER_FIELDS[k][1]), 40)}.")
        return problems

    def _apply(self, s, view, ops, lora_changes, digest, backup_dir):
        if view["blockers"]:
            raise WorkerError("BLOCKED", view["blockers"][0])
        if view["digest"] != digest:
            raise WorkerError("STALE", "the node's settings changed since you reviewed this, so nothing was changed. Review it again")
        if view["nothingToDo"]:
            return {"verified": True, "problems": [], "backup": None, "snapshot": self.snapshot()}
        backup = self._write_backup(s, backup_dir)
        by = {c["index"]: dict(c) for c in s.raw_channels()}
        writes = [(o, self._psk_for(o, by)) for o in ops]        # resolve every key before anything changes
        # Kept channels first, then the main channel, then emptied slots: a moving key is never in one place only.
        writes.sort(key=lambda w: ({"SECONDARY": 0, "PRIMARY": 1, "DISABLED": 2}[w[0]["role"]], w[0]["index"]))
        try:
            s.begin()
            for o, psk in writes:
                s.write_channel_full(o["index"], o["role"], o["name"], psk, o.get("uplink", False), o.get("downlink", False), o.get("positionPrecision", 0))
            lora_part, owner_part = split_changes(lora_changes)
            if owner_part:
                s.set_owner(owner_part.get("owner.longName"), owner_part.get("owner.shortName"))
            if lora_part:
                s.set_lora(lora_part)
            s.commit()
        except WorkerError:
            raise
        except Exception as e:
            diag(f"settings write failed ({type(e).__name__})")
            raise WorkerError("WRITE_FAILED", f"writing to the node failed ({type(e).__name__}). It has not saved the change: unplug and replug it to return to its saved settings. Backup: {backup['file']}")
        try:
            s.restart()
        except WorkerError as e:
            self.session = None
            raise WorkerError(e.code, f"{e.message}. Backup: {backup['file']}")
        problems = self._verify(s, writes, lora_changes)
        return {"verified": not problems, "problems": problems, "backup": backup, "snapshot": self.snapshot()}

    def config_plan(self, p):
        s = self.need()
        req = p.get("request")
        ops, lc, notes, blockers = self._expand(s, req, p)
        return self._plan_view(s, req["recipe"], ops, lc, notes, blockers)

    def config_apply(self, p):
        s = self.need()
        req = p.get("request")
        ops, lc, notes, blockers = self._expand(s, req, p)
        return self._apply(s, self._plan_view(s, req["recipe"], ops, lc, notes, blockers), ops, lc, p.get("digest"), p.get("backupDir"))

    # ---- teams: one set of channels and radio settings for many radios --------------------------
    @staticmethod
    def _team_dir(d):
        if not isinstance(d, str) or not os.path.isabs(d):
            raise WorkerError("BAD_REQUEST", "no folder for team kits")
        return d

    def _load_team(self, teams_dir, file):
        d = self._team_dir(teams_dir)
        if not isinstance(file, str) or not TEAM_FILE.fullmatch(file):
            raise WorkerError("BAD_REQUEST", "unknown team")
        try:
            with open(os.path.join(d, file), "rb") as f:
                doc = json.loads(f.read(512 * 1024).decode("utf-8"))
            chans = [{"name": c["name"], "psk": base64.b64decode(c["psk"], validate=True), "positionPrecision": int(c.get("positionPrecision") or 0)} for c in doc["channels"]]
            lora = {k: doc["lora"][k] for k in ("region", "modemPreset", "channelNum", "hopLimit")}
            if (doc.get("format") != "squawk-meshtastic-team/1" or not 1 <= len(chans) <= 8 or lora["region"] not in REGIONS or lora["region"] == "UNSET"
                    or lora["modemPreset"] not in PRESETS or any(utf8_len(c["name"]) > NAME_LIMIT_BYTES or len(c["psk"]) not in (1, 16, 32) for c in chans)):
                raise ValueError("bad team")
        except FileNotFoundError:
            raise WorkerError("NOT_FOUND", "that team's file is gone from this computer")
        except Exception:
            raise WorkerError("TEAM_UNREADABLE", "that team's file is damaged")
        return {"name": doc.get("name") or chans[0]["name"], "channels": chans, "lora": lora}

    @staticmethod
    def _team_summary(file, doc_channels, lora, extra):
        main = doc_channels[0]["name"]
        f = frequency(dict(lora, usePreset=True, overrideFrequency=0), main)
        return dict({"file": file, "channels": [{"name": c["name"], "privacy": privacy_of(c["psk"])} for c in doc_channels],
                     "region": lora["region"], "modemPreset": lora["modemPreset"], "channelNum": lora["channelNum"], "hopLimit": lora["hopLimit"],
                     "frequency": f}, **extra)

    def team_create(self, p):
        """A new team kit: fresh keys for its private channels and the radio settings every
        member shares. Written as a private file; the answer carries no keys."""
        d = self._team_dir(p.get("teamsDir"))
        name, extra = p.get("name"), p.get("extraChannels") or []
        names = [name] + list(extra)
        if (not all(isinstance(n, str) and n.strip() and utf8_len(n) <= NAME_LIMIT_BYTES and not _CTRL.search(n) for n in names)
                or len({n.strip().lower() for n in names}) != len(names) or len(extra) > 5):
            raise WorkerError("BAD_REQUEST", f"team channel names are 1 to {NAME_LIMIT_BYTES} bytes, all different, at most 6")
        region, preset = p.get("region"), p.get("modemPreset", "LONG_FAST")
        if region not in REGIONS or region == "UNSET":
            raise WorkerError("BAD_REQUEST", "choose the region where the team operates")
        if preset not in PRESET_BW_KHZ:
            raise WorkerError("BAD_REQUEST", "unknown modem preset")
        hop = p.get("hopLimit", 3)
        location = p.get("location", "approximate")
        prefix = p.get("prefix")
        if not isinstance(hop, int) or not 1 <= hop <= 7 or location not in LOCATION_PRECISION:
            raise WorkerError("BAD_REQUEST", "hop limit is 1 to 7; location is exact, approximate or off")
        if not isinstance(prefix, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _-]{0,11}", prefix):
            raise WorkerError("BAD_REQUEST", "radio names start with 1 to 12 letters or digits")
        mode, public_channel = p.get("frequency", "public"), bool(p.get("publicChannel", False))
        base = {"usePreset": True, "modemPreset": preset, "region": region, "channelNum": 0}
        notes = []
        if mode == "public":
            f = frequency(base, "")
            if not f:
                raise WorkerError("BAD_REQUEST", f"Squawk can't work out the public frequency for {region} yet; choose a separate frequency")
            channel_num = f["slot"]
        elif mode == "separate":
            f = frequency(base, name)
            channel_num = f["slot"] if f else 0
            if public_channel:
                public_channel = False
                notes.append("The public channel was left out: on a separate frequency it would hear nobody.")
        else:
            raise WorkerError("BAD_REQUEST", "frequency is public or separate")
        bits = LOCATION_PRECISION[location]
        chans = [{"name": n.strip(), "psk": secrets.token_bytes(32), "positionPrecision": bits} for n in names]
        if public_channel:
            chans.append({"name": "", "psk": DEFAULT_PSK, "positionPrecision": 0})
        lora = {"region": region, "modemPreset": preset, "channelNum": channel_num, "hopLimit": hop}
        file = f"team-{re.sub(r'[^a-z0-9]+', '', name.lower())[:16] or 'team'}-{secrets.token_hex(4)}.json"
        doc = {"format": "squawk-meshtastic-team/1", "name": name.strip(), "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
               "note": "This file holds the team's channel keys: keep it private. Anyone with it can read and post in the team's channels.",
               "channels": [{"name": c["name"], "psk": base64.b64encode(c["psk"]).decode("ascii"), "positionPrecision": c["positionPrecision"]} for c in chans],
               "lora": lora, "naming": {"prefix": prefix}, "location": location, "publicChannel": public_channel}
        write_private_json(d, file, doc)
        return self._team_summary(file, chans, lora, {"name": name.strip(), "prefix": prefix, "location": location, "publicChannel": public_channel, "notes": notes})

    def team_qr(self, p):
        """The link (QR) that sets up a radio with the team's channels and settings in the
        Meshtastic app. It carries the team's keys: shown, never stored."""
        kit = self._load_team(p.get("teamsDir"), p.get("file"))
        lora = dict(kit["lora"], usePreset=True, txEnabled=True)
        settings = [encode_channel_settings(c["name"], c["psk"], False, False, c["positionPrecision"]) for c in kit["channels"]]
        url = INVITE_HOST + "#" + base64.urlsafe_b64encode(encode_channel_set(settings, lora)).decode("ascii").rstrip("=")
        return {"url": url, "name": clean(kit["name"], 40)}

    def _expand_team(self, s, req, teams_dir):
        kit = self._load_team(teams_dir, req.get("team"))
        long_name, short_name = req.get("longName"), req.get("shortName")
        if (not isinstance(long_name, str) or not long_name.strip() or utf8_len(long_name) > 39 or _CTRL.search(long_name)
                or not isinstance(short_name, str) or not short_name.strip() or utf8_len(short_name) > 4 or _CTRL.search(short_name)):
            raise WorkerError("BAD_REQUEST", "a radio name is 1 to 39 bytes, and its short name 1 to 4")
        chans, lora, ident = s.raw_channels(), s.lora, s.identity()
        desired = [{"role": "PRIMARY" if i == 0 else "SECONDARY", "name": c["name"], "key": "kit", "psk": c["psk"], "uplink": False,
                    "downlink": False, "positionPrecision": c["positionPrecision"]} for i, c in enumerate(kit["channels"])]
        ops = self._diff(chans, desired)
        want = dict(kit["lora"], usePreset=True, overrideFrequency=0)
        changes = {k: v for k, v in want.items() if lora.get(k) != v}
        if ident.get("longName") != long_name.strip():
            changes["owner.longName"] = long_name.strip()
        if ident.get("shortName") != short_name.strip():
            changes["owner.shortName"] = short_name.strip()
        notes, blockers = [], []
        kept = {(c["name"], c["psk"]) for c in kit["channels"]}
        dropped = [c for c in chans if c["role"] != "DISABLED" and (c["name"], bytes(c["psk"])) not in kept]
        if dropped:
            notes.append(f"The radio's own channels ({', '.join(clean(c['name'], 40) or 'unnamed' for c in dropped)}) are replaced by the team's. They stay in the backup.")
        if "region" in changes:
            notes.append(f"The region is set to {want['region']}." + ("" if lora.get("region") in (None, "UNSET") else f" It was {lora.get('region')}."))
        if s.licensed():
            notes.append("Licensed (ham) mode turns off, because it disables the encryption the team's channels need.")
        if lora.get("txEnabled") is False:
            notes.append("Transmit is turned off on this radio, so it will only listen. Turn it on in the Meshtastic app.")
        return ops, changes, notes, blockers

    def _load_backup(self, s, backup_dir, file):
        if not isinstance(file, str) or not BACKUP_NAME.fullmatch(file) or not isinstance(backup_dir, str) or not os.path.isabs(backup_dir):
            raise WorkerError("BAD_REQUEST", "unknown backup")
        path = os.path.join(backup_dir, file)
        try:
            if os.path.getsize(path) > 2 * 1024 * 1024:
                raise ValueError("too big")
            with open(path, "rb") as f:
                doc = json.loads(f.read().decode("utf-8"))
        except Exception:
            raise WorkerError("BACKUP_UNREADABLE", "that backup could not be read")
        if not isinstance(doc, dict) or doc.get("format") != "squawk-meshtastic-backup/1":
            raise WorkerError("BACKUP_UNREADABLE", "that file is not a Squawk Meshtastic backup")
        if (doc.get("node") or {}).get("id") != s.identity()["id"]:
            raise WorkerError("WRONG_NODE", "that backup belongs to another node; nothing was changed")
        chans = []
        try:
            for c in doc["channels"]:
                psk = base64.b64decode(c["psk"], validate=True)
                if not (isinstance(c["index"], int) and 0 <= c["index"] <= 7 and c["role"] in ("PRIMARY", "SECONDARY", "DISABLED")
                        and isinstance(c["name"], str) and utf8_len(c["name"]) <= NAME_LIMIT_BYTES and len(psk) in (0, 1, 16, 32)):
                    raise ValueError("bad channel")
                chans.append({"index": c["index"], "role": c["role"], "name": c["name"], "psk": psk, "uplink": bool(c.get("uplink")),
                              "downlink": bool(c.get("downlink")), "positionPrecision": int(c.get("positionPrecision") or 0)})
            lora = {k: v for k, v in (doc.get("lora") or {}).items() if k in LORA_FIELDS}
            if lora.get("modemPreset") not in PRESETS or lora.get("region") not in REGIONS:
                raise ValueError("bad lora")
        except WorkerError:
            raise
        except Exception:
            raise WorkerError("BACKUP_UNREADABLE", "that backup is damaged; nothing was changed")
        if sorted(c["index"] for c in chans) != list(range(8)) or next(c for c in chans if c["index"] == 0)["role"] != "PRIMARY":
            raise WorkerError("BACKUP_UNREADABLE", "that backup does not hold all eight channel slots")
        return chans, lora

    def _restore_ops(self, s, bchans, blora):
        cur = {c["index"]: c for c in s.raw_channels()}
        ops = []
        for c in sorted(bchans, key=lambda c: c["index"]):
            k = cur.get(c["index"])
            same = k is not None and k["role"] == c["role"] and (c["role"] == "DISABLED" or (
                k["name"] == c["name"] and bytes(k["psk"]) == c["psk"] and bool(k.get("uplink")) == c["uplink"] and bool(k.get("downlink")) == c["downlink"]
                and int(k.get("positionPrecision") or 0) == c["positionPrecision"]))
            if not same:
                ops.append(dict(c, key="backup" if c["role"] != "DISABLED" else "none"))
        lora = s.lora
        lora_changes = {k: v for k, v in blora.items() if lora.get(k) != v}
        notes = []
        if "region" in lora_changes:
            notes.append(f"This also sets the node's region back to {blora['region']}.")
        if ops or lora_changes:
            notes.append("The node returns to exactly what the backup holds for these settings.")
        return ops, lora_changes, notes

    def restore_plan(self, p):
        s = self.need()
        bchans, blora = self._load_backup(s, p.get("backupDir"), p.get("file"))
        ops, lc, notes = self._restore_ops(s, bchans, blora)
        return self._plan_view(s, "restore", ops, lc, notes, [])

    def restore_apply(self, p):
        s = self.need()
        bchans, blora = self._load_backup(s, p.get("backupDir"), p.get("file"))
        ops, lc, notes = self._restore_ops(s, bchans, blora)
        return self._apply(s, self._plan_view(s, "restore", ops, lc, notes, []), ops, lc, p.get("digest"), p.get("backupDir"))

    def shutdown(self, p):
        self.disconnect({})
        return {}


METHODS = {"hello", "discover", "connect", "disconnect", "refresh", "send_text", "add_group", "invite", "parse_invite", "join_invite",
           "config_plan", "config_apply", "restore_plan", "restore_apply", "team_create", "team_qr", "shutdown"}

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

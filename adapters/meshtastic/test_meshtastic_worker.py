"""Tests for the Squawk Messages worker. No hardware, ports or network.

Run:  python3 -m unittest discover -s adapters/meshtastic -p "test_*.py" -v
The codec cross-check against the official protobufs runs when the Meshtastic client is
installed (scripts/meshtastic-dev-setup.sh); everything else needs only the standard library.
"""
import base64
import json
import pathlib
import subprocess
import sys
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import meshtastic_worker as mw  # noqa: E402

WORKER = HERE / "meshtastic_worker.py"
ME = mw.SimSession.MY


class PacketTranslationTests(unittest.TestCase):
    def test_text_from_another_node(self):
        ev, d = mw.translate_packet({"id": 7, "from": 0xA1, "to": ME, "channel": 1, "rxTime": 1700000000, "hopStart": 3, "hopLimit": 1, "rxSnr": 5.25,
                                     "decoded": {"portnum": "TEXT_MESSAGE_APP", "text": "hi\x07 there"}}, ME)
        self.assertEqual(ev, "text")
        self.assertEqual((d["packetId"], d["from"], d["to"], d["channel"], d["text"], d["hops"], d["snr"]), (7, 0xA1, ME, 1, "hi there", 2, 5.25))

    def test_payload_bytes_are_decoded_and_clipped(self):
        _, d = mw.translate_packet({"id": 1, "from": 2, "decoded": {"portnum": "TEXT_MESSAGE_APP", "payload": ("x" * 2000).encode()}}, ME)
        self.assertEqual(len(d["text"]), 1000)
        self.assertEqual(d["to"], mw.BROADCAST)

    def test_acks_tell_a_relay_from_the_recipient(self):
        def ack(frm, err="NONE", pki=False):
            return mw.translate_packet({"id": 9, "from": frm, "to": ME, "pkiEncrypted": pki, "decoded": {"portnum": "ROUTING_APP", "requestId": 55, "routing": {"errorReason": err}}}, ME)
        ev, d = ack(ME)
        self.assertEqual((ev, d["requestId"], d["implicit"], d["error"]), ("ack", 55, True, "NONE"))
        _, d = ack(0xA1, pki=True)
        self.assertEqual((d["implicit"], d["pki"]), (False, True))
        _, d = ack(ME, 5)
        self.assertEqual(d["error"], "MAX_RETRANSMIT", "numeric error reasons are named")

    def test_other_packets_are_ignored(self):
        self.assertIsNone(mw.translate_packet({"id": 1, "from": 2, "decoded": {"portnum": "POSITION_APP"}}, ME))
        self.assertIsNone(mw.translate_packet({"id": 1, "from": 2, "decoded": {"portnum": "ROUTING_APP"}}, ME), "a routing packet without a request is not an ack")
        self.assertIsNone(mw.translate_packet({"id": 1, "decoded": {"portnum": "TEXT_MESSAGE_APP", "text": "x"}}, ME))

    def test_nodes_keep_no_position(self):
        v = mw.node_view({"num": 0xA1, "user": {"longName": "Ana", "shortName": "ANA", "publicKey": "k"}, "position": {"latitude": 1}, "lastHeard": 5})
        self.assertEqual((v["id"], v["longName"], v["hasPublicKey"]), ("!000000a1", "Ana", True))
        self.assertNotIn("position", v)


class InviteCodecTests(unittest.TestCase):
    LORA = {"usePreset": True, "modemPreset": "MEDIUM_FAST", "region": "US", "hopLimit": 3, "txEnabled": True, "channelNum": 20}

    def test_round_trip(self):
        key = bytes(range(32))
        url = mw.invite_url(mw.encode_channel_settings("Hike", key), self.LORA)
        self.assertTrue(url.startswith("https://meshtastic.org/e/?add=true#"))
        chans, lora, add = mw.parse_invite_url(url)
        self.assertEqual((chans[0]["name"], chans[0]["psk"], add), ("Hike", key, True))
        self.assertEqual((lora["modemPreset"], lora["region"], lora["channelNum"], lora["hopLimit"]), ("MEDIUM_FAST", "US", 20, 3))

    def test_rejects_other_links_and_damage(self):
        for bad in ["https://example.com/e/#AAAA", "http://meshtastic.org/e/#CgQ", "https://meshtastic.org/e/#", "https://meshtastic.org/e/#Cg!!", "x" * 2000]:
            with self.assertRaises(mw.WorkerError, msg=bad):
                mw.parse_invite_url(bad)
        with self.assertRaises(mw.WorkerError):
            mw.parse_invite_url("https://meshtastic.org/e/#" + base64.urlsafe_b64encode(b"\x0a\x20abc").decode().rstrip("="))

    def test_matches_the_official_protobufs(self):
        try:
            from meshtastic.protobuf import apponly_pb2, channel_pb2, config_pb2
        except Exception:
            self.skipTest("Meshtastic client not installed")
        key = bytes(range(16))
        ours = mw.encode_channel_set([mw.encode_channel_settings("Hike", key, uplink=True, position_precision=13)], self.LORA)
        cs = apponly_pb2.ChannelSet()
        cs.ParseFromString(ours)
        self.assertEqual((cs.settings[0].name, cs.settings[0].psk, cs.settings[0].uplink_enabled, cs.settings[0].module_settings.position_precision), ("Hike", key, True, 13))
        self.assertEqual(config_pb2.Config.LoRaConfig.ModemPreset.Name(cs.lora_config.modem_preset), "MEDIUM_FAST")
        self.assertEqual((config_pb2.Config.LoRaConfig.RegionCode.Name(cs.lora_config.region), cs.lora_config.channel_num, cs.lora_config.use_preset), ("US", 20, True))
        # And the other way: an official encoding parses with our decoder.
        official = apponly_pb2.ChannelSet()
        s = channel_pb2.ChannelSettings(name="Trail", psk=b"\x01", downlink_enabled=True)
        official.settings.append(s)
        official.lora_config.CopyFrom(config_pb2.Config.LoRaConfig(use_preset=True, modem_preset=config_pb2.Config.LoRaConfig.ModemPreset.Value("LONG_FAST"),
                                                                   region=config_pb2.Config.LoRaConfig.RegionCode.Value("EU_868"), hop_limit=5))
        chans, lora = mw.decode_channel_set(official.SerializeToString())
        self.assertEqual((chans[0]["name"], chans[0]["psk"], chans[0]["downlink"], lora["region"], lora["hopLimit"]), ("Trail", b"\x01", True, "EU_868", 5))

    def test_enum_tables_match_the_official_ones(self):
        try:
            from meshtastic.protobuf import config_pb2, mesh_pb2
        except Exception:
            self.skipTest("Meshtastic client not installed")
        L = config_pb2.Config.LoRaConfig
        self.assertEqual(mw.PRESETS, {v.name: v.number for v in L.ModemPreset.DESCRIPTOR.values})
        self.assertEqual(mw.REGIONS, {v.name: v.number for v in L.RegionCode.DESCRIPTOR.values})
        self.assertEqual(mw.ROUTING_ERRORS, [v.name for v in mesh_pb2.Routing.Error.DESCRIPTOR.values])

    def test_privacy_from_the_key_alone(self):
        self.assertEqual([mw.privacy_of(k) for k in (b"", b"\x01", bytes(16), bytes(32))], ["unencrypted", "public", "private", "private"])


class SimulatorProtocolTests(unittest.TestCase):
    """The worker as the core runs it: a subprocess speaking JSON lines, with the simulated mesh."""

    def setUp(self):
        self.proc = subprocess.Popen([sys.executable, "-I", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                     env={"SQUAWK_MESH_SIM_SPEED": "0.01", "PATH": "/usr/bin:/bin"})
        self.next = 0
        self.lines = []

    def tearDown(self):
        try:
            self.call("shutdown")
        except Exception:
            pass
        self.proc.kill()
        self.proc.wait(timeout=5)

    def read(self):
        line = self.proc.stdout.readline()
        self.assertTrue(line, "worker closed stdout")
        self.lines.append(line)
        return json.loads(line)

    def call(self, method, **params):
        self.next += 1
        self.proc.stdin.write(json.dumps({"v": 1, "id": self.next, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        events = []
        while True:
            msg = self.read()
            if "event" in msg:
                events.append(msg)
                continue
            self.assertEqual(msg["id"], self.next)
            return msg, events

    def events_until(self, pred, seconds=3.0):
        got, deadline = [], time.time() + seconds
        while time.time() < deadline:
            msg = self.read()
            got.append(msg)
            if pred(msg):
                return got
        self.fail(f"timed out; got {got}")

    def test_a_session_end_to_end(self):
        hello, _ = self.call("hello")
        self.assertIn("simulator", hello["result"]["transports"])
        snap, ev = self.call("connect", transport="simulator")
        r = snap["result"]
        self.assertEqual(r["identity"]["id"], "!5a0b0001")
        self.assertEqual([c["privacy"] for c in r["channels"][:3]], ["public", "private", None])
        self.assertEqual(len(r["nodes"]), 4)
        self.assertNotIn("psk", json.dumps(r))
        # Ben's message arrives twice (two relays); deduplication is the core's job.
        texts = [e for e in self.events_until(lambda m: m.get("event") == "text" and len(self._texts()) >= 2) if e.get("event") == "text"]
        self.assertEqual(texts[0]["data"]["packetId"], 0x7B000001)

        sent, _ = self.call("send_text", text="On my way", to=mw.SimSession.ANA, channel=0)
        pid = sent["result"]["packetId"]
        acks = self.events_until(lambda m: m.get("event") == "ack" and m["data"]["requestId"] == pid)
        self.assertEqual((acks[-1]["data"]["implicit"], acks[-1]["data"]["pki"], acks[-1]["data"]["error"]), (False, True, "NONE"))

        sent, _ = self.call("send_text", text="Anyone near the ridge?", to="broadcast", channel=1)
        pid = sent["result"]["packetId"]
        got = self.events_until(lambda m: m.get("event") == "text" and m["data"]["text"].startswith("Copy that"))
        self.assertTrue(any(m.get("event") == "ack" and m["data"]["requestId"] == pid and m["data"]["implicit"] for m in got), "heard a relay: delivered to the mesh")

        sent, _ = self.call("send_text", text="Cleo, are you there?", to=mw.SimSession.CLEO, channel=0)
        pid = sent["result"]["packetId"]
        got = self.events_until(lambda m: m.get("event") == "ack" and m["data"]["requestId"] == pid and m["data"]["error"] != "NONE")
        self.assertEqual(got[-1]["data"]["error"], "MAX_RETRANSMIT")

        bad, _ = self.call("send_text", text="x" * 201, to="broadcast", channel=0)
        self.assertEqual(bad["error"]["code"], "TOO_LONG")
        bad, _ = self.call("send_text", text="hi", to="broadcast", channel=4)
        self.assertEqual(bad["error"]["code"], "NO_CHANNEL")

    def test_groups_and_invites_without_leaking_keys(self):
        self.call("connect", transport="simulator")
        added, _ = self.call("add_group", index=2, name="Ridge crew", privacy="private")
        self.assertEqual(added["result"]["channel"], {"index": 2, "role": "SECONDARY", "name": "Ridge crew", "privacy": "private"})
        again, _ = self.call("add_group", index=2, name="Other", privacy="private")
        self.assertEqual(again["error"]["code"], "SLOT_IN_USE")
        dup, _ = self.call("add_group", index=3, name="ridge CREW", privacy="public")
        self.assertEqual(dup["error"]["code"], "NAME_IN_USE")
        inv, _ = self.call("invite", index=2)
        url = inv["result"]["url"]
        self.assertTrue(url.startswith("https://meshtastic.org/e/?add=true#"))
        parsed, _ = self.call("parse_invite", url=url)
        p = parsed["result"]
        self.assertEqual((p["channels"], p["lora"]["modemPreset"]), ([{"name": "Ridge crew", "privacy": "private"}], "LONG_FAST"))
        joined, _ = self.call("join_invite", token=p["token"], index=3)
        self.assertEqual(joined["error"]["code"], "NAME_IN_USE", "the same group is already here")
        # The generated key appears only inside the invite link.
        key = mw.decode_channel_set(base64.urlsafe_b64decode(url.split("#")[1] + "=="))[0][0]["psk"]
        self.assertEqual(len(key), 32)
        for line in self.lines:
            if '"url"' in line:
                continue
            self.assertNotIn(key.hex(), line)
            self.assertNotIn(base64.b64encode(key).decode(), line)

    def _texts(self):
        return [l for l in self.lines if '"event":"text"' in l]


if __name__ == "__main__":
    unittest.main()

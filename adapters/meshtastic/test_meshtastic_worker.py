"""Tests for the Squawk Messages worker. No hardware, ports or network.

Run:  python3 -m unittest discover -s adapters/meshtastic -p "test_*.py" -v
The codec cross-check against the official protobufs runs when the Meshtastic client is
installed (scripts/meshtastic-dev-setup.sh); everything else needs only the standard library.
"""
import base64
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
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


class FrequencyTests(unittest.TestCase):
    def test_longfast_matches_the_published_frequencies(self):
        lf = {"usePreset": True, "modemPreset": "LONG_FAST", "channelNum": 0}
        got = {r: mw.frequency(dict(lf, region=r), "") for r in ("US", "EU_868", "ANZ", "EU_433")}
        self.assertEqual(got, {"US": {"slot": 20, "mhz": 906.875}, "EU_868": {"slot": 1, "mhz": 869.525},
                               "ANZ": {"slot": 20, "mhz": 919.875}, "EU_433": {"slot": 4, "mhz": 433.875}})

    def test_a_named_main_channel_moves_the_frequency_unless_a_slot_is_set(self):
        base = {"usePreset": True, "modemPreset": "LONG_FAST", "region": "US", "channelNum": 0}
        self.assertNotEqual(mw.frequency(base, "Basecamp"), mw.frequency(base, ""))
        self.assertEqual(mw.frequency(dict(base, channelNum=20), "Basecamp"), {"slot": 20, "mhz": 906.875})
        self.assertEqual(mw.frequency(dict(base, overrideFrequency=915.5), ""), {"slot": None, "mhz": 915.5})
        self.assertIsNone(mw.frequency(dict(base, region="JP"), ""), "unchecked regions are not guessed")


class NodeSettingsTests(SimulatorProtocolTests.__base__):
    """Joining the public mesh and restoring, against a simulated node set up for a private team."""

    def setUp(self):
        self.proc = subprocess.Popen([sys.executable, "-I", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                     env={"SQUAWK_MESH_SIM_SPEED": "0.01", "SQUAWK_MESH_SIM_PRIMARY": "private", "PATH": "/usr/bin:/bin"})
        self.next = 0
        self.lines = []
        self.dir = tempfile.mkdtemp()

    tearDown = SimulatorProtocolTests.tearDown
    read = SimulatorProtocolTests.read
    call = SimulatorProtocolTests.call

    def test_join_the_public_mesh_with_a_backup_then_restore(self):
        snap, _ = self.call("connect", transport="simulator")
        before = snap["result"]
        self.assertEqual(before["channels"][0]["privacy"], "private")
        self.assertNotEqual(before["lora"]["frequencyMhz"], 906.875, "a named main channel is off the public frequency")
        req = {"recipe": "public_longfast", "keepOldPrimary": True}
        plan = self.call("config_plan", request=req)[0]["result"]
        self.assertEqual([(r["slot"], (r["before"] or {}).get("name"), r["after"]["name"], r["after"]["privacy"]) for r in plan["channels"]],
                         [(0, "Basecamp", "", "public"), (2, None, "Basecamp", "private")])
        self.assertEqual(plan["channels"][1]["key"], "its own key, unchanged")
        self.assertEqual(plan["frequency"]["after"], {"slot": 20, "mhz": 906.875})
        self.assertTrue(plan["restart"] and not plan["blockers"] and len(plan["digest"]) == 64)
        # A digest from another state is refused, and nothing is written.
        stale = self.call("config_apply", request=req, digest="0" * 64, backupDir=self.dir)[0]
        self.assertEqual(stale["error"]["code"], "STALE")
        self.assertEqual(os.listdir(self.dir), [], "no backup, no write")
        done = self.call("config_apply", request=req, digest=plan["digest"], backupDir=self.dir)[0]["result"]
        self.assertTrue(done["verified"], done["problems"])
        self.assertEqual([(c["index"], c["role"], c["name"], c["privacy"]) for c in done["snapshot"]["channels"][:3]],
                         [(0, "PRIMARY", "", "public"), (1, "SECONDARY", "Trailhead", "private"), (2, "SECONDARY", "Basecamp", "private")])
        self.assertEqual(done["snapshot"]["lora"]["frequencyMhz"], 906.875)
        # The backup: private to the user, holds the keys, and its name is the only thing the core sees.
        path = os.path.join(self.dir, done["backup"]["file"])
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        with open(path) as f:
            backup = json.load(f)
        basecamp_key = base64.b64encode(bytes(range(100, 132))).decode()
        self.assertEqual(backup["channels"][0]["psk"], basecamp_key)
        self.assertTrue(backup["officialAppLink"].startswith("https://meshtastic.org/e/#"))
        self.assertNotIn(basecamp_key, "".join(self.lines), "no key on the protocol")
        self.assertTrue(self.call("config_plan", request=req)[0]["result"]["nothingToDo"])
        # Restore puts it back exactly.
        rplan = self.call("restore_plan", file=done["backup"]["file"], backupDir=self.dir)[0]["result"]
        self.assertEqual([(r["slot"], (r["after"] or {}).get("name")) for r in rplan["channels"]], [(0, "Basecamp"), (2, None)])
        restored = self.call("restore_apply", file=done["backup"]["file"], digest=rplan["digest"], backupDir=self.dir)[0]["result"]
        self.assertTrue(restored["verified"], restored["problems"])
        self.assertEqual(restored["snapshot"]["channels"], before["channels"])
        self.assertEqual(restored["snapshot"]["lora"], before["lora"])
        self.assertEqual(len(os.listdir(self.dir)), 2, "the restore made its own backup first")

    def test_backups_are_checked_before_use(self):
        self.call("connect", transport="simulator")
        bad = self.call("restore_plan", file="../etc/passwd", backupDir=self.dir)[0]
        self.assertEqual(bad["error"]["code"], "BAD_REQUEST")
        other = "meshtastic-!deadbeef-20261123T000000Z.json"
        with open(os.path.join(self.dir, other), "w") as f:
            json.dump({"format": "squawk-meshtastic-backup/1", "node": {"id": "!deadbeef"}, "channels": [], "lora": {}}, f)
        self.assertEqual(self.call("restore_plan", file=other, backupDir=self.dir)[0]["error"]["code"], "WRONG_NODE")
        # Keeping the old main channel needs a free slot.
        plan = self.call("config_plan", request={"recipe": "public_longfast", "keepOldPrimary": False})[0]["result"]
        self.assertEqual([r["slot"] for r in plan["channels"]], [0])
        self.assertTrue(any("removed" in n for n in plan["notes"]))
        self.assertEqual(self.call("config_plan", request={"recipe": "factory_reset"})[0]["error"]["code"], "BAD_REQUEST")


class RestartTests(unittest.TestCase):
    """SerialSession.restart against a scripted node: it reads settings back only after a real restart."""

    class Iface:
        def __init__(self, count):
            self.myInfo = type("MyInfo", (), {"reboot_count": count})()
            self.closed = False
        def close(self):
            self.closed = True

    def session(self, opens, port_seen):
        s = mw.SerialSession.__new__(mw.SerialSession)
        s.port, s.closing, s.iface = "/dev/cu.test", False, self.Iface(5)
        s.opened = []
        def opener():
            i = opens.pop(0)
            s.opened.append(i)
            return i
        s._open = opener
        return s, port_seen

    def run_restart(self, s, port_seen):
        real_exists, real_sleep = mw.os.path.exists, mw.time.sleep
        mw.os.path.exists = lambda p: port_seen.pop(0) if port_seen else True
        mw.time.sleep = lambda x: None
        try:
            s.restart(settle=0.0, total=5.0, give_up_waiting=5.0, poll=0.0)
        finally:
            mw.os.path.exists, mw.time.sleep = real_exists, real_sleep

    def test_a_node_that_restarts_late_is_read_after_its_restart(self):
        # The port stays at first; the first reopen still sees the old restart count, so it waits.
        s, seen = self.session([self.Iface(5), self.Iface(6)], [True, False, False, True])
        self.run_restart(s, seen)
        self.assertEqual([i.myInfo.reboot_count for i in s.opened], [5, 6])
        self.assertTrue(s.opened[0].closed, "the pre-restart connection was closed")
        self.assertIs(s.iface, s.opened[1])
        self.assertFalse(s.closing)

    def test_a_node_whose_port_vanishes_is_read_once_it_returns(self):
        s, seen = self.session([self.Iface(6)], [False, False, True])
        self.run_restart(s, seen)
        self.assertEqual(len(s.opened), 1)


class ChannelRecipeTests(unittest.TestCase):
    """Recipes against an in-process simulated node shaped like the first real one (T-Echo, 2026-11-23)."""

    def worker(self, channels):
        w = mw.Worker()
        w.session = mw.SimSession()
        w.session.speed = 0.0
        for i, (role, name, psk) in enumerate(channels):
            w.session.channels[i] = {"index": i, "role": role, "name": name, "psk": psk, "uplink": False, "downlink": False, "positionPrecision": 0}
        return w

    def rows(self, plan):
        return [(r["slot"], (r["before"] or {}).get("name"), (r["after"] or {}).get("name")) for r in plan["channels"]]

    def test_joining_drops_an_unnamed_public_extra_instead_of_keeping_it_twice(self):
        team = bytes(range(32))
        w = self.worker([("PRIMARY", "Team", team), ("SECONDARY", "", b"\x01")])
        plan = w.config_plan({"request": {"recipe": "public_longfast", "keepOldPrimary": True}})
        self.assertEqual(self.rows(plan), [(0, "Team", ""), (1, "", "Team")])
        self.assertTrue(any("already the public LongFast channel" in n for n in plan["notes"]), plan["notes"])
        with tempfile.TemporaryDirectory() as d:
            done = w.config_apply({"request": {"recipe": "public_longfast", "keepOldPrimary": True}, "digest": plan["digest"], "backupDir": d})
        self.assertTrue(done["verified"], done["problems"])
        self.assertEqual([(c["index"], c["name"], c["privacy"]) for c in done["snapshot"]["channels"] if c["role"] != "DISABLED"], [(0, "", "public"), (1, "Team", "private")])
        self.assertEqual(bytes(w.session.channels[1]["psk"]), team, "Team kept its key")

    def test_after_an_earlier_join_the_duplicate_can_be_removed_and_later_channels_move_up(self):
        team = bytes(range(32))
        w = self.worker([("PRIMARY", "", b"\x01"), ("SECONDARY", "", b"\x01"), ("SECONDARY", "Team", team)])
        again = w.config_plan({"request": {"recipe": "public_longfast", "keepOldPrimary": True}})
        self.assertEqual(self.rows(again), [(1, "", "Team"), (2, "Team", None)], "joining again tidies the duplicate")
        plan = w.config_plan({"request": {"recipe": "remove_channel", "index": 1}})
        self.assertEqual(self.rows(plan), [(1, "", "Team"), (2, "Team", None)])
        self.assertEqual(plan["settings"], [], "removing a channel never touches radio settings")
        with tempfile.TemporaryDirectory() as d:
            done = w.config_apply({"request": {"recipe": "remove_channel", "index": 1}, "digest": plan["digest"], "backupDir": d})
        self.assertTrue(done["verified"], done["problems"])
        self.assertEqual([(c["index"], c["role"]) for c in done["snapshot"]["channels"][:3]], [(0, "PRIMARY"), (1, "SECONDARY"), (2, "DISABLED")])
        self.assertEqual(bytes(w.session.channels[1]["psk"]), team)

    def test_only_extra_channels_can_be_removed(self):
        w = self.worker([("PRIMARY", "", b"\x01")])
        for req, code in (({"recipe": "remove_channel", "index": 0}, "BAD_REQUEST"), ({"recipe": "remove_channel", "index": 3}, "NO_CHANNEL"),
                          ({"recipe": "remove_channel", "index": "1"}, "BAD_REQUEST")):
            with self.assertRaises(mw.WorkerError) as e:
                w.config_plan({"request": req})
            self.assertEqual(e.exception.code, code)


class TeamTests(unittest.TestCase):
    """A team kit, then factory-fresh simulated radios set up from it one after another."""

    def fresh_radio(self):
        w = mw.Worker()
        old = os.environ.get("SQUAWK_MESH_SIM_PRIMARY")
        os.environ["SQUAWK_MESH_SIM_PRIMARY"] = "fresh"
        try:
            w.session = mw.SimSession()
        finally:
            if old is None:
                os.environ.pop("SQUAWK_MESH_SIM_PRIMARY")
            else:
                os.environ["SQUAWK_MESH_SIM_PRIMARY"] = old
        w.session.speed = 0.0
        return w

    def test_one_kit_sets_up_many_radios_that_share_keys_and_settings(self):
        with tempfile.TemporaryDirectory() as teams, tempfile.TemporaryDirectory() as backups:
            kit = mw.Worker().team_create({"teamsDir": teams, "name": "ERT", "extraChannels": ["Command"], "region": "US", "frequency": "public",
                                           "prefix": "ERT", "location": "exact", "publicChannel": True})
            self.assertEqual([(c["name"], c["privacy"]) for c in kit["channels"]], [("ERT", "private"), ("Command", "private"), ("", "public")])
            self.assertEqual((kit["channelNum"], kit["frequency"]), (20, {"slot": 20, "mhz": 906.875}), "on the public frequency, by an explicit slot")
            self.assertNotIn("psk", json.dumps(kit))
            path = os.path.join(teams, kit["file"])
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            with open(path) as f:
                stored = json.load(f)
            keys = [base64.b64decode(c["psk"]) for c in stored["channels"]]
            self.assertEqual([len(k) for k in keys], [32, 32, 1])
            radios = []
            for n in (1, 2):
                w = self.fresh_radio()
                req = {"recipe": "apply_team", "team": kit["file"], "longName": f"ERT-0{n}", "shortName": f"ER0{n}"}
                plan = w.config_plan({"request": req, "teamsDir": teams})
                labels = {x["label"]: (x["before"], x["after"]) for x in plan["settings"]}
                self.assertEqual(labels["Region"], ("UNSET", "US"))
                self.assertEqual(labels["Radio name"], ("Meshtastic 0001", f"ERT-0{n}"))
                self.assertEqual(labels["Frequency slot"][1], "slot 20")
                self.assertEqual([(r["slot"], r["after"]["name"], r["key"]) for r in plan["channels"]],
                                 [(0, "ERT", "the team's key"), (1, "Command", "the team's key"), (2, "", "the team's key")])
                done = w.config_apply({"request": req, "teamsDir": teams, "digest": plan["digest"], "backupDir": backups})
                self.assertTrue(done["verified"], done["problems"])
                self.assertEqual((done["snapshot"]["identity"]["longName"], done["snapshot"]["identity"]["shortName"]), (f"ERT-0{n}", f"ER0{n}"))
                self.assertEqual(done["snapshot"]["lora"]["frequencyMhz"], 906.875)
                self.assertTrue(w.config_plan({"request": req, "teamsDir": teams})["nothingToDo"], "applying twice changes nothing")
                radios.append(w.session)
            self.assertEqual([bytes(c["psk"]) for c in radios[0].channels[:3]], keys, "radio 1 has the team's keys")
            self.assertEqual([bytes(c["psk"]) for c in radios[1].channels[:3]], keys, "and so does radio 2: they can talk")
            # The QR link for phones carries the same channels and radio settings.
            qr = mw.Worker().team_qr({"teamsDir": teams, "file": kit["file"]})
            raw = base64.urlsafe_b64decode(qr["url"].split("#", 1)[1] + "==")
            chans, lora = mw.decode_channel_set(raw)
            self.assertEqual([(c["name"], c["psk"]) for c in chans], [("ERT", keys[0]), ("Command", keys[1]), ("", keys[2])])
            self.assertEqual((lora["region"], lora["modemPreset"], lora["channelNum"]), ("US", "LONG_FAST", 20))

    def test_kits_are_checked(self):
        with tempfile.TemporaryDirectory() as teams:
            w = mw.Worker()
            for bad in ({"name": "ERT", "region": "UNSET", "prefix": "ERT"}, {"name": "A" * 12, "region": "US", "prefix": "ERT"},
                        {"name": "ERT", "extraChannels": ["ert"], "region": "US", "prefix": "ERT"}, {"name": "ERT", "region": "US", "prefix": "!"},
                        {"name": "ERT", "region": "JP", "prefix": "ERT", "frequency": "public"}):
                with self.assertRaises(mw.WorkerError, msg=bad):
                    w.team_create(dict(bad, teamsDir=teams))
            sep = w.team_create({"teamsDir": teams, "name": "ERT", "region": "US", "frequency": "separate", "prefix": "ERT", "publicChannel": True})
            self.assertEqual([c["name"] for c in sep["channels"]], ["ERT"], "no public channel on a separate frequency")
            self.assertTrue(sep["notes"])
            r = self.fresh_radio()
            with self.assertRaises(mw.WorkerError) as e:
                r.config_plan({"request": {"recipe": "apply_team", "team": "../x.json", "longName": "A", "shortName": "A"}, "teamsDir": teams})
            self.assertEqual(e.exception.code, "BAD_REQUEST")
            with self.assertRaises(mw.WorkerError):
                r.config_plan({"request": {"recipe": "apply_team", "team": sep["file"], "longName": "A", "shortName": "TOOLONG"}, "teamsDir": teams})


if __name__ == "__main__":
    unittest.main()

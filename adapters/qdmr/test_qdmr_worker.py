"""Tests for the Squawk QDMR worker (adapter contract v3) against real dmrconf 0.15.1.

Run:  ~/.cache/squawk/qdmr/venv/bin/python -B -m unittest discover -s adapters/qdmr -p "test_*.py" -v
Needs scripts/qdmr-dev-setup.sh (venv with hash-pinned PyYAML, ${SQUAWK_QDMR_HOME}/DMRCONF naming dmrconf
0.15.1). Tests that need it skip only when that setup is absent. Specification: docs/design/QDMR-WORKER.md.

No hardware is involved. read_image runs against a nonexistent device and, for cancel and progress, against a
TEST-ONLY stub `dmrconf` shell script that sleeps (the real dmrconf is never given a device).
Set SQUAWK_QDMR_DRIFT_OUT=<file> to write the per-radio no-op drift table as JSON (evidence).
"""
import ast
import atexit
import base64
import copy
import hashlib
import json
import os
import pathlib
import shutil
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
WORKER = HERE / "qdmr_worker.py"
FIXTURES = ROOT / "tests" / "fixtures" / "qdmr"
BASIC = FIXTURES / "squawk-basic.yaml"
UNMAPPED = FIXTURES / "squawk-unmapped.yaml"
PROFILE_SCHEMA = ROOT / "schemas" / "profile-v3.schema.json"
sys.path.insert(0, str(HERE))
import qdmr_worker as qw  # noqa: E402  (pure helpers only; PyYAML is not needed in-process)

SETUP = pathlib.Path(os.environ.get("SQUAWK_QDMR_HOME") or pathlib.Path.home() / ".cache" / "squawk" / "qdmr")
PYTHON = SETUP / "venv" / "bin" / "python"


def _dmrconf_record():
    try:
        path, version = (SETUP / "DMRCONF").read_text().split("\n")[:2]
    except (OSError, ValueError):
        return None, None
    return (path, version.strip()) if os.access(path, os.X_OK) else (None, None)


DMRCONF, DMRCONF_VERSION = _dmrconf_record()
HAVE_SETUP = PYTHON.is_file() and DMRCONF is not None and DMRCONF_VERSION == "0.15.1"
SKIP_MSG = "QDMR worker setup absent; run scripts/qdmr-dev-setup.sh (needs dmrconf 0.15.1)"
METHODS = ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel", "list_models",
           "identify_image", "encode", "export_image", "encode_profile"]
GOLDEN = ("gd77", "opengd77", "d878uv", "uv390", "dm1701")
NO_ADMIT_CRITERION = ("opengd77",)  # dmrconf decodes every OpenGD77 channel as admit Always
GROUP_LIST_REPLACES_CONTACT = ("opengd77",)  # OpenGD77 keeps no TX contact on a channel that has a group list
EXTRA = ("dm32uv",)  # the Phase 2 spike also saw binary differences here
ID_RE = r"^[A-Za-z0-9._:-]{1,64}$"
DRIFT = {}


def b64(data):
    return base64.b64encode(data).decode("ascii")


def unb64(text):
    return base64.b64decode(text.encode("ascii"), validate=True)


def self_test_envelope(msg):
    assert msg.get("v") == 1 and isinstance(msg.get("id"), str), msg
    assert set(msg) <= {"v", "id", "ok", "result", "error", "event", "data"}, msg
    if "event" in msg:
        assert msg["event"] in ("progress", "log") and set(msg) == {"v", "id", "event", "data"}, msg
        if msg["event"] == "progress":
            d = msg["data"]
            assert set(d) == {"done", "total", "stage"}, d
            assert isinstance(d["done"], int) and isinstance(d["total"], int), d
            assert 0 <= d["done"] <= d["total"] and 0 < d["total"] <= 10_000_000 and len(d["stage"]) <= 60, d
    elif msg["ok"]:
        assert set(msg) == {"v", "id", "ok", "result"} and isinstance(msg["result"], dict), msg
    else:
        assert set(msg) == {"v", "id", "ok", "error"} and set(msg["error"]) == {"code", "message"}, msg
        assert msg["error"]["code"] in ("NOT_INSTALLED", "PERMISSION_DENIED", "DEVICE_NOT_FOUND", "BUSY",
                                        "DISCONNECTED", "PARTIAL_READ", "INVALID_IMAGE", "UNSUPPORTED",
                                        "CANCELLED", "INTERNAL"), msg
        assert len(msg["error"]["message"]) <= 2000, msg


class Session:
    """A real worker process driven over stdio, like the Rust supervisor does."""

    def __init__(self, dmrconf=None):
        self.home = tempfile.mkdtemp(prefix="squawk-qdmr-test-home-")
        # As with the Rust core: the worker's private directory lives inside HOME, so it is
        # removed with HOME even when the worker is killed (atexit does not run then).
        env = {"PATH": "/usr/bin:/bin", "HOME": self.home, "TMPDIR": self.home}
        self.proc = subprocess.Popen([str(PYTHON), "-I", "-B", str(WORKER), "--dmrconf", str(dmrconf or DMRCONF)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, env=env)
        self.n = 0
        self.stderr = []
        threading.Thread(target=lambda: self.stderr.extend(self.proc.stderr), daemon=True).start()
        self.lines = queue.Queue()  # stdout read on a thread so a silent worker can never hang the run
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        for line in self.proc.stdout:
            self.lines.put(line)
        self.lines.put(None)

    def send(self, method, params=None):
        self.n += 1
        rid = "t%d" % self.n
        self.proc.stdin.write(json.dumps({"v": 1, "id": rid, "method": method, "params": params or {}}) + "\n")
        self.proc.stdin.flush()
        return rid

    def cancel(self, target):
        self.proc.stdin.write(json.dumps({"v": 1, "id": "c" + target, "method": "cancel", "params": {"target": target}}) + "\n")
        self.proc.stdin.flush()

    def response(self, rid, timeout=90):
        deadline, events = time.monotonic() + timeout, []
        while time.monotonic() < deadline:
            try:
                line = self.lines.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                break
            if not line:
                raise AssertionError("worker exited; stderr tail: %s" % "".join(self.stderr)[-800:])
            msg = json.loads(line)  # every stdout line must be a protocol frame
            self_test_envelope(msg)
            if msg["id"] != rid:
                raise AssertionError("unexpected id %r" % msg)
            if "event" in msg:
                events.append(msg)
                continue
            return msg, events
        raise AssertionError("timed out waiting for %s; stderr tail: %s" % (rid, "".join(self.stderr)[-800:]))

    def call(self, method, params=None, timeout=90):
        return self.response(self.send(method, params), timeout)

    def ok(self, method, params=None, timeout=90):
        msg, _events = self.call(method, params, timeout)
        if not msg["ok"]:
            raise AssertionError("%s failed: %s" % (method, msg["error"]))
        return msg["result"]

    def error(self, method, params=None, timeout=90):
        msg, _events = self.call(method, params, timeout)
        if msg["ok"]:
            raise AssertionError("%s unexpectedly succeeded" % method)
        return msg["error"]

    def close(self):
        try:
            self.proc.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
        self.proc.stdout.close()
        self.proc.stderr.close()
        shutil.rmtree(self.home, ignore_errors=True)


# ---- shape checks ---------------------------------------------------------------------------------
def _schema():
    return json.loads(PROFILE_SCHEMA.read_text())


def check_profile_v3(test, profile, model):
    """Structural check of schemas/profile-v3.schema.json (authoritative validation lives in TS/Rust)."""
    schema = _schema()
    test.assertTrue(set(schema["required"]) <= set(profile), set(schema["required"]) - set(profile))
    test.assertTrue(set(profile) <= set(schema["required"]) | {"defaultRadioId"}, profile.keys())
    test.assertEqual(profile["schemaVersion"], 3)
    test.assertRegex(profile["id"], r"^radio-[0-9a-f]{12}$")
    test.assertTrue(profile["name"].endswith(" codeplug") and len(profile["name"]) <= 70)
    test.assertEqual(profile["targetRadioModel"], model)
    test.assertRegex(profile["updatedAt"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
    tones, codes = set(_enum_values(schema, "hz")), set(_enum_values(schema, "code"))
    test.assertEqual(tones, set(qw.STANDARD_TONES))
    test.assertEqual(codes, set(qw.STANDARD_DCS))
    rids = {r["id"] for r in profile["radioIds"]}
    for r in profile["radioIds"]:
        test.assertEqual(set(r), {"id", "name", "dmrId"})
        test.assertRegex(r["id"], ID_RE)
        test.assertTrue(1 <= r["dmrId"] <= 16777215 and 0 < len(r["name"]) <= 64)
    if "defaultRadioId" in profile:
        test.assertIn(profile["defaultRadioId"], rids)
    cids = set()
    for c in profile["contacts"]:
        test.assertEqual(set(c), {"id", "name", "dmrId", "kind"})
        test.assertIn(c["kind"], ("group", "private", "all-call"))
        test.assertTrue(1 <= c["dmrId"] <= 16777215)
        if c["kind"] == "all-call":
            test.assertEqual(c["dmrId"], 16777215)
        cids.add(c["id"])
    gids = set()
    for g in profile["groupLists"]:
        test.assertEqual(set(g), {"id", "name", "contactIds"})
        test.assertEqual(len(set(g["contactIds"])), len(g["contactIds"]))
        test.assertTrue(set(g["contactIds"]) <= cids)
        gids.add(g["id"])
    slots, chids = set(), set()
    allowed = {"id", "name", "rxMHz", "txMHz", "mode", "txSquelch", "rxSquelch", "scanSkip", "slot", "colorCode",
               "timeSlot", "contactId", "groupListId", "radioId", "admit", "source"}
    for ch in profile["channels"]:
        test.assertTrue({"id", "name", "rxMHz", "txMHz", "mode", "source"} <= set(ch) <= allowed, ch)
        test.assertRegex(ch["id"], ID_RE)
        test.assertTrue(0 < len(ch["name"]) <= 32 and ch["name"].strip(), ch)
        test.assertIn(ch["mode"], ("FM", "NFM", "DMR"))
        for key in ("rxMHz", "txMHz"):
            v = ch[key]
            if v is None and key == "txMHz":
                continue
            test.assertTrue(isinstance(v, float) and 0 < v <= 6000, ch)
            test.assertEqual(v, round(v * 1e6) / 1e6, ch)  # exact Hz / 1e6
        for key in ("txSquelch", "rxSquelch"):
            sq = ch.get(key)
            if sq is None:
                continue
            if sq["type"] == "ctcss":
                test.assertEqual(set(sq), {"type", "hz"})
                test.assertIn(sq["hz"], tones)
            else:
                test.assertEqual(set(sq), {"type", "code", "polarity"})
                test.assertIn(sq["code"], codes)
                test.assertIn(sq["polarity"], ("N", "I"))
        if ch["mode"] == "DMR":
            test.assertTrue(0 <= ch["colorCode"] <= 15 and ch["timeSlot"] in (1, 2), ch)
        if "admit" in ch:
            test.assertIn(ch["admit"], ("always", "channel-free", "color-code"))
        for ref, ids in (("contactId", cids), ("groupListId", gids), ("radioId", rids)):
            if ref in ch:
                test.assertIn(ch[ref], ids, ch)
        test.assertIsInstance(ch["slot"], int)
        test.assertNotIn(ch["slot"], slots)
        slots.add(ch["slot"])
        chids.add(ch["id"])
        test.assertEqual(ch["source"], "import")
    for z in profile["zones"]:
        test.assertTrue(set(z) <= {"id", "name", "channelIds", "channelIdsB"} and {"id", "name", "channelIds"} <= set(z))
        for key in ("channelIds", "channelIdsB"):
            test.assertEqual(len(set(z.get(key, []))), len(z.get(key, [])))
            test.assertTrue(set(z.get(key, [])) <= chids)


def _enum_values(defs, prop):
    """Collect enum values of a property named `prop` anywhere in the schema definitions."""
    out = []

    def walk(node):
        if isinstance(node, dict):
            for k, v in node.items():
                if k == prop and isinstance(v, dict) and isinstance(v.get("enum"), list):
                    out.extend(v["enum"])
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
    walk(defs)
    return out


def check_views(test, views):
    keys = [v["key"] for v in views]
    test.assertEqual(len(keys), len(set(keys)), "entity view keys must be unique")
    for v in views:
        test.assertEqual(set(v), {"key", "kind", "id", "data"})
        test.assertEqual(v["key"], "%s:%s" % (v["kind"], v["id"]))
        test.assertTrue(0 < len(v["key"]) <= 200 and 0 < len(v["kind"]) <= 60)
        test.assertIn(v["kind"], ("settings", "radioId", "contact", "groupList", "channel", "zone", "positioning",
                                  "roamingChannel", "roamingZone", "scanList", "other"))


def check_encoded(test, result):
    test.assertEqual(set(result), {"imageB64", "size", "sha256", "memories", "messages"})
    image = unb64(result["imageB64"])
    test.assertEqual(len(image), result["size"])
    test.assertEqual(hashlib.sha256(image).hexdigest(), result["sha256"])
    check_views(test, result["memories"])
    for m in result["messages"]:
        test.assertEqual(set(m), {"number", "level", "text"})
        test.assertIsInstance(m["number"], int)
        test.assertIn(m["level"], ("error", "warning"))
        test.assertTrue(len(m["text"]) <= 500)
        test.assertNotRegex(m["text"], r"/Users/|/private/|/var/folders/|/tmp/")
    return image


def changed_keys(before, after):
    a = {v["key"]: v["data"] for v in before}
    b = {v["key"]: v["data"] for v in after}
    return sorted(k for k in set(a) | set(b) if a.get(k) != b.get(k))


def drift_keys(messages):
    """Entity keys named by the worker's drift / verification error messages."""
    out = set()
    for m in messages:
        if m["level"] == "error":
            out.update(re.findall(r"(?:change|store|drop|add) ((?:settings|radioId|contact|groupList|channel|zone|"
                                  r"positioning|roamingChannel|roamingZone|scanList|other):[^\s,]*)", m["text"]))
    return out


def assert_identical_or_drift_reported(test, before, result, label):
    changed = changed_keys(before, result["memories"])
    reported = drift_keys(result["messages"])
    missing = [k for k in changed if k not in reported]
    test.assertEqual(missing, [], "%s: entities changed without a drift message (never pass silently): %s"
                     % (label, missing))
    if not changed:
        test.assertFalse([m for m in result["messages"] if m["level"] == "error"],
                         "%s: identical views but error messages %s" % (label, result["messages"]))
    return changed


def by_name(items):
    return {x["name"]: x for x in items}


def find(items, name):
    """The item called `name`, allowing for the radio truncating names to its display limit."""
    exact = [x for x in items if x["name"] == name]
    if exact:
        return exact[0]
    cut = [x for x in items if len(x["name"].rstrip()) >= 8 and name.startswith(x["name"].rstrip())]
    if len(cut) != 1:
        raise AssertionError("no unique item named %r in %r" % (name, [x["name"] for x in items]))
    return cut[0]


def canon(name, expected):
    """Map a (possibly radio-truncated) decoded name back to the fixture name it came from."""
    if name in expected:
        return name
    hits = [e for e in expected if len(name.rstrip()) >= 8 and e.startswith(name.rstrip())]
    return hits[0] if len(hits) == 1 else name


def assert_changes(test, before, result, expected, label):
    """Exactly the `expected` keys changed, plus only drift the worker reported as errors (never silent)."""
    changed = set(changed_keys(before, result["memories"]))
    reported = drift_keys(result["messages"])
    test.assertTrue(set(expected) <= changed, "%s: expected changes missing: %s" % (label, set(expected) - changed))
    test.assertEqual(sorted(k for k in changed - set(expected) if k not in reported), [], label)
    if changed == set(expected):
        test.assertFalse([m for m in result["messages"] if m["level"] == "error"], "%s: %s" % (label, result["messages"]))
    return sorted(changed - set(expected))


EXPECTED_CHANNELS = {
    "SQK DMR TS1": dict(rx=439.5625, tx=431.9625, mode="DMR", colorCode=1, timeSlot=1, admit="color-code",
                        contact="SQK TG 91", groupList="SQK Group One"),
    "SQK DMR TS2": dict(rx=438.2, tx=430.6, mode="DMR", colorCode=15, timeSlot=2, admit="channel-free",
                        contact="SQK Local 9", groupList="SQK Group Two"),
    "SQK DMR Simplex": dict(rx=433.45, tx=433.45, mode="DMR", colorCode=0, timeSlot=1, admit="always",
                            contact="SQK Buddy", groupList=None),
    "SQK DMR Listen": dict(rx=439.4, tx=None, mode="DMR", colorCode=7, timeSlot=2, admit="color-code",
                           contact="SQK All Call", groupList=None),
    "SQK FM CTCSS": dict(rx=145.6, tx=145.0, mode="NFM", rxSquelch={"type": "ctcss", "hz": 88.5},
                         txSquelch={"type": "ctcss", "hz": 100.0}),
    "SQK FM DCS": dict(rx=439.0, tx=431.4, mode="FM", rxSquelch={"type": "dcs", "code": 23, "polarity": "N"},
                       txSquelch={"type": "dcs", "code": 754, "polarity": "I"}),
    "SQK FM Listen": dict(rx=145.5, tx=None, mode="FM", rxSquelch=None, txSquelch=None),
}
EXPECTED_CONTACTS = {"SQK TG 91": (91, "group"), "SQK Local 9": (9, "group"), "SQK Buddy": (1234569, "private"),
                     "SQK All Call": (16777215, "all-call")}
EXPECTED_GROUPS = {"SQK Group One": ["SQK TG 91", "SQK Local 9"], "SQK Group Two": ["SQK Local 9"]}
EXPECTED_ZONES = {"SQK Zone DMR": (["SQK DMR TS1", "SQK DMR TS2", "SQK DMR Simplex"], ["SQK DMR Listen"]),
                  "SQK Zone FM": (["SQK FM CTCSS", "SQK FM DCS", "SQK FM Listen"], [])}


# ---- source-level safety ----------------------------------------------------------------------------
class StaticSafetyTests(unittest.TestCase):
    """Source-level guarantees; these run even without the setup."""

    def setUp(self):
        self.source = WORKER.read_text()
        self.tree = ast.parse(self.source)

    def test_no_forbidden_dmrconf_commands_or_flags_anywhere(self):
        for word in ("write-db", "init-codeplug", "update-device-clock", "auto-enable", "ignore-limits", "detect",
                     "encode-db", "--id", "--limit"):
            self.assertNotIn(word, self.source.lower(), word)
        self.assertNotRegex(self.source, r"shell\s*=\s*True")
        self.assertNotRegex(self.source, r"\bos\.system\b|\bos\.popen\b|\bsubprocess\.(call|check_output|getoutput)\b")

    def test_string_constants_never_name_a_device_changing_command(self):
        skip = {id(k) for node in ast.walk(self.tree) if isinstance(node, ast.Dict) for k in node.keys if k}
        for node in ast.walk(self.tree):  # docstrings are prose, not argv
            if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef)) and node.body and \
                    isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant):
                skip.add(id(node.body[0].value))
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in skip:
                tokens = set(re.split(r"[\s=,;:()]+", node.value.strip().lower()))
                self.assertFalse(tokens & {"write", "write-db", "verify", "info"}, node.value)
                if node.value.startswith("--"):
                    self.assertIn(node.value, ("--version", "--list-radios", "--radio=", "--device=", "--loglevel=",
                                               "--loglevel=warning", "--radio", "--device", "--dmrconf"), node.value)

    def test_allowlist_is_minimal(self):
        self.assertEqual(qw._COMMANDS, ("encode", "decode", "read"))
        self.assertEqual(qw._INFO_FLAGS, ("--version", "--list-radios"))
        self.assertEqual(qw._VALUE_FLAGS, ("--radio=", "--device=", "--loglevel="))
        self.assertEqual(qw.METHODS, METHODS)
        self.assertNotIn("write", qw.METHODS)

    def test_argv_allowlist_refuses_everything_else(self):
        priv = qw._PRIVATE_DIR
        f1, f2 = os.path.join(priv, "a.yaml"), os.path.join(priv, "b.dfu")
        ok = [["--version"], ["--list-radios"], ["--loglevel=warning", "encode", "--radio=gd77", f1, f2],
              ["--loglevel=warning", "decode", "--radio=d878uv", f2, f1],
              ["--loglevel=warning", "read", "--radio=d878uv", "--device=/dev/cu.x", f2]]
        for args in ok:
            qw.Dmrconf._check_args(args)
        bad = [[], ["write", "--radio=gd77", f2], ["--loglevel=warning", "write", f2], ["detect"], ["info"],
               ["verify", f1], ["write-db", f1], ["encode", "--init-codeplug", "--radio=gd77", f1, f2],
               ["encode", "--update-device-clock", "--radio=gd77", f1, f2], ["encode", "--radio=gd77", f1, f2, "--ignore-limits"],
               ["encode", "--auto-enable-gps", "--radio=gd77", f1, f2], ["encode", "--radio=gd77", "/etc/passwd", f2],
               ["decode", "--radio=gd77", f2, "/tmp/out.yaml"], ["encode", "--radio=gd77", f1],
               ["encode", "--device=/dev/cu.x", "--radio=gd77", f1, f2], ["encode", "--radio=--x", f1, f2],
               ["encode", "--loglevel=debug", "--radio=gd77", f1, f2], ["encode", "-R", "gd77", f1, f2],
               ["--version", "write"], ["read", "--radio=gd77", "--device=/dev/x", f2, f1]]
        for args in bad:
            with self.assertRaises(qw.WorkerError, msg=args):
                qw.Dmrconf._check_args(args)

    def test_dmrconf_env_is_scrubbed(self):
        env = qw.Dmrconf("/bin/false", None)._env()
        self.assertEqual(set(env), {"PATH", "HOME", "LANG", "LC_ALL", "QT_QPA_PLATFORM", "TMPDIR"})
        self.assertEqual(env["PATH"], "/usr/bin:/bin")


class MappingUnitTests(unittest.TestCase):
    """Pure mapping helpers (no dmrconf, no PyYAML)."""

    def test_frequency_parsing_is_exact(self):
        self.assertEqual(qw.parse_freq_hz("439.5625 MHz"), 439562500)
        self.assertEqual(qw.parse_freq_hz("145 MHz"), 145000000)
        self.assertEqual(qw.parse_freq_hz("145500 kHz"), 145500000)
        self.assertEqual(qw.parse_freq_hz(145.5), 145500000)
        self.assertEqual(qw.parse_freq_hz("1.2965 GHz"), 1296500000)
        for bad in ("145.0000001 MHz", "abc", "-1 MHz", None, True, "7000 GHz"):
            with self.assertRaises(qw._Unmapped, msg=bad):
                qw.parse_freq_hz(bad)
        self.assertEqual(qw.fmt_freq(439000000), "439 MHz")
        self.assertEqual(qw.fmt_freq(439562500), "439.5625 MHz")
        self.assertEqual(qw._want_hz(439.5625, "rx"), 439562500)
        with self.assertRaises(qw.MergeProblem):
            qw._want_hz(145.0000001, "rx")

    def test_tones(self):
        self.assertEqual(qw.squelch_from_tone({"ctcss": "88.5 Hz"}), {"type": "ctcss", "hz": 88.5})
        self.assertEqual(qw.squelch_from_tone({"dcs": "n023"}), {"type": "dcs", "code": 23, "polarity": "N"})
        self.assertEqual(qw.squelch_from_tone({"dcs": "i754"}), {"type": "dcs", "code": 754, "polarity": "I"})
        self.assertEqual(qw.squelch_from_tone({"dcs": -754}), {"type": "dcs", "code": 754, "polarity": "I"})
        self.assertIsNone(qw.squelch_from_tone(None))
        for bad in ({"ctcss": "69.4 Hz"}, {"dcs": "n024"}, {"dcs": "n888"}, {"dtmf": "1"}, {"ctcss": 1, "dcs": 2}):
            with self.assertRaises(qw._Unmapped, msg=bad):
                qw.squelch_from_tone(bad)
        self.assertEqual(qw.tone_from_squelch({"type": "ctcss", "hz": 100.0}), {"ctcss": "100.0 Hz"})
        self.assertEqual(qw.tone_from_squelch({"type": "dcs", "code": 23, "polarity": "I"}), {"dcs": "i023"})

    def _dmr(self, **kw):
        d = {"id": "ch1", "name": "SQK", "rxFrequency": "439.5 MHz", "txFrequency": "431.9 MHz", "rxOnly": False,
             "admit": "ColorCode", "colorCode": 1, "timeSlot": "TS1"}
        d.update(kw)
        return {"dmr": d}

    def test_channel_name_limit_is_unmapped_not_truncated(self):
        ok = qw.map_channel(self._dmr(name="N" * 32), 0, set(), set(), set())
        self.assertEqual(ok["name"], "N" * 32)
        with self.assertRaisesRegex(qw._Unmapped, "^name longer than 32 characters$"):
            qw.map_channel(self._dmr(name="N" * 33), 0, set(), set(), set())
        doc = {"channels": [self._dmr(name="N" * 33), self._dmr(id="ch2", name="OK")]}
        profile, unmapped = qw.build_profile(doc, "qdmr:gd77", ("GD-77", "Radioddity"), b"x")
        self.assertEqual([c["name"] for c in profile["channels"]], ["OK"])
        self.assertEqual(unmapped, [{"number": 0, "reason": "channel ch1: name longer than 32 characters"}])

    def test_channel_mapping_rules(self):
        ch = qw.map_channel(self._dmr(rxOnly=True, radioId=qw.Tagged("!default", ""), contact="c1", groupList="g1"),
                            3, {"c1"}, {"g1"}, {"r1"})
        self.assertEqual((ch["txMHz"], ch["slot"], ch["contactId"], ch["groupListId"], ch["admit"]),
                         (None, 3, "c1", "g1", "color-code"))
        self.assertNotIn("radioId", ch)
        self.assertEqual(qw.map_channel(self._dmr(radioId="r1"), 0, set(), set(), {"r1"})["radioId"], "r1")
        for bad in (dict(colorCode=16), dict(colorCode=-1), dict(timeSlot="TS3"), dict(rxFrequency="1.0000001 MHz")):
            with self.assertRaises(qw._Unmapped, msg=bad):
                qw.map_channel(self._dmr(**bad), 0, set(), set(), set())
        fm = {"fm": {"id": "a", "name": "A", "rxFrequency": "145.5 MHz", "txFrequency": "145.5 MHz", "rxOnly": False,
                     "admit": "Free", "bandwidth": "Narrow", "rxTone": None, "txTone": {"ctcss": "100.0 Hz"}}}
        a = qw.map_channel(fm, 0, set(), set(), set())
        self.assertEqual((a["mode"], a["admit"], a["txSquelch"], "rxSquelch" in a),
                         ("NFM", "channel-free", {"type": "ctcss", "hz": 100.0}, False))
        with self.assertRaises(qw._Unmapped):
            qw.map_channel({"am": fm["fm"]}, 0, set(), set(), set())

    def test_contacts_and_radio_ids(self):
        self.assertEqual(qw.map_contact({"dmr": {"id": "c", "name": "All", "type": "AllCall", "number": 16777215}}),
                         {"id": "c", "name": "All", "dmrId": 16777215, "kind": "all-call"})
        for bad in ({"dmr": {"id": "c", "name": "All", "type": "AllCall", "number": 5}},
                    {"dmr": {"id": "c", "name": "X", "type": "GroupCall", "number": 0}},
                    {"dmr": {"id": "c", "name": "X", "type": "GroupCall", "number": 16777216}},
                    {"dtmf": {"id": "c", "name": "X", "number": "123"}},
                    {"dmr": {"id": "bad id!", "name": "X", "type": "GroupCall", "number": 9}}):
            with self.assertRaises(qw._Unmapped, msg=bad):
                qw.map_contact(bad)
        self.assertEqual(qw.map_radio_id({"dmr": {"id": "r", "name": "SQUAWK", "number": 1234567}})["dmrId"], 1234567)

    def test_entity_views(self):
        doc = {"version": "0.15.1", "settings": {"a": qw.Tagged("!default", "")},
               "channels": [self._dmr(), self._dmr()], "sms": {"format": "Motorola"}}
        views = qw.entity_views(doc)
        self.assertEqual([v["key"] for v in views], ["other:version", "settings:", "channel:ch1", "channel:ch1#2", "other:sms"])
        self.assertEqual(views[1]["data"], {"a": {"$tag": "!default", "value": ""}})


class YamlHardeningTests(unittest.TestCase):
    """The hardened loader/dumper, run in the venv interpreter (needs PyYAML)."""

    @unittest.skipUnless(PYTHON.is_file(), SKIP_MSG)
    def test_round_trip_and_rejections(self):
        script = r'''
import json, sys
sys.path.insert(0, sys.argv[1])
import qdmr_worker as qw
src = """---
a: !default ""
b: !<!selected> ""
c: Off
d: yes
e: 0123
f: 1:20
"<<": {x: 1}
g: 1.50
h: ~
i: 12
j: true
"""
doc = qw.yaml_load(src)
out = {"types": {k: type(v).__name__ for k, v in doc.items()}, "a": [doc["a"].tag, doc["a"].value],
       "b": doc["b"].tag, "dump": qw.yaml_dump(doc)}
out["reload_equal"] = qw.yaml_load(out["dump"]) == doc
rej = {}
cases = {
  "alias": "---\na: &x 1\nb: *x\n",
  "anchor_only": "---\na: &x 1\n",
  "billion_laughs": "---\n" + "".join("l%d: &l%d [%s]\n" % (i, i, ",".join(["*l%d" % (i - 1)] * 9) if i else '"lol"') for i in range(9)),
  "deep": "---\na: " + "[" * 100 + "]" * 100 + "\n",
  "tag_on_mapping": "---\na: !default {x: 1}\n",
  "tag_on_sequence": "---\na: !default [1]\n",
  "python_tag": "---\na: !!python/object/apply:os.system ['true']\n",
  "not_mapping": "---\n- 1\n",
  "too_many_nodes": "---\n" + "a: [" + ",".join(["1"] * 200001) + "]\n",
  "oversize": "---\na: '" + "x" * (8 * 1024 * 1024) + "'\n",
}
for name, text in cases.items():
    try:
        qw.yaml_load(text)
        rej[name] = "accepted"
    except qw.WorkerError as exc:
        rej[name] = exc.code
out["rejections"] = rej
print(json.dumps(out))
'''
        res = subprocess.run([str(PYTHON), "-I", "-B", "-c", script, str(HERE)], capture_output=True, text=True,
                             timeout=120, env={"PATH": "/usr/bin:/bin", "HOME": tempfile.gettempdir()})
        self.assertEqual(res.returncode, 0, res.stderr[-2000:])
        out = json.loads(res.stdout)
        self.assertEqual(out["a"], ["!default", ""])
        self.assertEqual(out["b"], "!selected")
        self.assertEqual(out["types"], {"a": "Tagged", "b": "Tagged", "c": "str", "d": "str", "e": "str", "f": "str",
                                        "<<": "dict", "g": "float", "h": "NoneType", "i": "int", "j": "bool"})
        for line in ("a: !default ''", "c: Off", "d: yes", "e: 0123", "f: 1:20", "'<<':"):
            self.assertIn(line, out["dump"])
        self.assertTrue(out["reload_equal"])
        self.assertEqual(set(out["rejections"].values()), {"INVALID_IMAGE"}, out["rejections"])


# ---- live worker tests ------------------------------------------------------------------------------------
@unittest.skipUnless(HAVE_SETUP, SKIP_MSG)
class ProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = Session()

    @classmethod
    def tearDownClass(cls):
        cls.s.close()

    def test_hello_and_probe(self):
        hello = self.s.ok("hello")
        self.assertEqual(hello["contractVersion"], 3)
        self.assertEqual(hello["methods"], METHODS)
        self.assertEqual(hello["upstream"], {"name": "QDMR dmrconf", "version": "0.15.1", "license": "GPL-3.0-or-later"})
        self.assertIs(hello["simulated"], False)
        probe = self.s.ok("probe")
        self.assertIs(probe["installed"], True)
        self.assertEqual(probe["version"], "0.15.1")
        self.assertEqual(probe["details"]["dmrconf"], "dmrconf")
        self.assertEqual(probe["details"]["pyyaml"], "6.0.3")

    def test_list_models_and_capabilities(self):
        models = self.s.ok("list_models")["models"]
        ids = {m["id"] for m in models}
        self.assertTrue({"qdmr:" + r for r in GOLDEN + EXTRA} <= ids, ids)
        for m in models:
            self.assertEqual(set(m), {"id", "vendor", "model", "variant", "cloneMode"})
            self.assertRegex(m["id"], r"^qdmr:[a-z0-9][a-z0-9-]*$")
            self.assertTrue(m["vendor"] and m["model"])
        caps = self.s.ok("capabilities", {"model": "qdmr:d878uv"})
        self.assertEqual({k: caps[k] for k in ("read", "decode", "encode", "write", "firmware", "transmit")},
                         {"read": "upstream-reference", "decode": "upstream-reference", "encode": "upstream-reference",
                          "write": "disabled", "firmware": "disabled", "transmit": "disabled"})
        self.assertNotIn("squawk-verified", json.dumps(caps))
        self.assertNotIn("features", caps)
        self.assertIn("not guaranteed lossless", caps["notes"])
        self.assertEqual(self.s.error("capabilities", {"model": "qdmr:nope"})["code"], "UNSUPPORTED")
        self.assertEqual(self.s.error("capabilities", {"model": "Baofeng_UV-5R"})["code"], "UNSUPPORTED")

    def test_slot_encode_and_unknown_methods_are_unsupported(self):
        self.assertEqual(self.s.error("encode", {"model": "qdmr:gd77", "imageB64": b64(b"x"), "memories": []})["code"],
                         "UNSUPPORTED")
        for method in ("write", "write_image", "upload", "detect", "flash"):
            self.assertEqual(self.s.error(method)["code"], "UNSUPPORTED")

    def test_identify_image(self):
        r = self.s.ok("identify_image", {"imageB64": b64(BASIC.read_bytes())})
        self.assertEqual(r, {"model": None, "vendor": None, "modelName": None, "variant": None, "hasMetadata": True,
                             "metadata": {"format": "qdmr-yaml", "version": "0.15.1"}, "rawSize": len(BASIC.read_bytes())})
        r = self.s.ok("identify_image", {"imageB64": b64(os.urandom(1024))})
        self.assertEqual((r["model"], r["hasMetadata"], r["metadata"]), (None, False, {}))
        self.assertEqual(self.s.error("identify_image", {"imageB64": "not base64!"})["code"], "INVALID_IMAGE")

    def test_discover_lists_without_probing(self):
        cands = self.s.ok("discover")["candidates"]
        for c in cands:
            self.assertEqual(set(c), {"port", "description", "vid", "pid", "permission", "simulated"})
            self.assertTrue(c["port"].startswith("/dev/"))
            self.assertIn(c["permission"], ("ok", "denied"))

    def test_decode_rejects_bad_input(self):
        self.assertEqual(self.s.error("decode", {"model": "qdmr:nope", "imageB64": b64(b"---\n")})["code"], "INVALID_IMAGE")
        self.assertEqual(self.s.error("decode", {"model": "qdmr:gd77", "imageB64": b64(os.urandom(4096))})["code"],
                         "INVALID_IMAGE")
        self.assertEqual(self.s.error("decode", {"model": "qdmr:gd77", "imageB64": b64(b"---\nversion: [unclosed\n")})["code"],
                         "INVALID_IMAGE")

    def test_hostile_yaml_is_invalid_image_and_worker_survives(self):
        cases = {
            "alias": b"---\nversion: 0.15.1\na: &x 1\nb: *x\n",
            "billion_laughs": ("---\n" + "".join("l%d: &l%d [%s]\n" % (i, i, ",".join(["*l%d" % (i - 1)] * 9) if i else '"lol"')
                                                for i in range(9))).encode(),
            "deep": b"---\nversion: 0.15.1\na: " + b"[" * 100 + b"]" * 100 + b"\n",
            "oversize": b"---\nversion: 0.15.1\nsms: '" + b"x" * (8 * 1024 * 1024 + 10) + b"'\n",
            "tag_on_mapping": b"---\nversion: 0.15.1\nchannels: !default {x: 1}\n",
            "python_tag": b"---\nversion: !!python/object/apply:os.system ['true']\n",
        }
        for name, data in cases.items():
            t0 = time.monotonic()
            err = self.s.error("decode", {"model": "qdmr:gd77", "imageB64": b64(data)}, timeout=60)
            self.assertEqual(err["code"], "INVALID_IMAGE", name)
            self.assertLess(time.monotonic() - t0, 30, name)
            err = self.s.error("encode_profile", {"model": "qdmr:gd77", "imageB64": b64(data),
                                                  "profile": {"schemaVersion": 3}}, timeout=60)
            self.assertEqual(err["code"], "INVALID_IMAGE", name)
        self.assertEqual(self.s.ok("hello")["contractVersion"], 3)

    def test_read_nonexistent_device(self):
        t0 = time.monotonic()
        err = self.s.error("read_image", {"port": "/dev/cu.squawk-test-does-not-exist", "expectedModel": "qdmr:d878uv"},
                           timeout=60)
        self.assertIn(err["code"], ("DEVICE_NOT_FOUND", "DISCONNECTED"))
        self.assertNotIn("squawk-test-does-not-exist", err["message"])
        self.assertLess(time.monotonic() - t0, 30)
        for port in ("/etc/passwd", "../dev/x", "-x", "", None):
            self.assertEqual(self.s.error("read_image", {"port": port, "expectedModel": "qdmr:d878uv"})["code"],
                             "DEVICE_NOT_FOUND", port)

    def test_export_image_reimports(self):
        r = self.s.ok("export_image", {"model": "qdmr:gd77", "imageB64": b64(BASIC.read_bytes())})
        self.assertEqual(set(r), {"imageB64", "fileName"})
        self.assertRegex(r["fileName"], r"^gd77_[0-9a-f]{12}\.yaml$")
        text = unb64(r["imageB64"])
        self.assertTrue(text.startswith(b"---") or text.startswith(b"version:"))
        a = self.s.ok("decode", {"model": "qdmr:gd77", "imageB64": b64(BASIC.read_bytes())})
        b = self.s.ok("decode", {"model": "qdmr:gd77", "imageB64": r["imageB64"]})
        self.assertEqual(changed_keys(a["memories"], b["memories"]), [])


class StubDmrconf:
    """TEST-ONLY stand-in for dmrconf: answers --version/--list-radios; `read` sleeps until killed."""

    def __init__(self, version="0.15.1"):
        self.dir = tempfile.mkdtemp(prefix="squawk-qdmr-stub-")
        atexit.register(shutil.rmtree, self.dir, True)
        self.pidfile = os.path.join(self.dir, "read.pid")
        self.path = os.path.join(self.dir, "dmrconf")
        with open(self.path, "w") as fh:
            fh.write("#!/bin/sh\n"
                     "case \"$1\" in\n"
                     "  --version) echo \"dmrconf %s\"; exit 0;;\n"
                     "  --list-radios) printf ' Key | Name | Manufacturer\\n----\\n d878uv | AT-D878UV | AnyTone\\n'; exit 0;;\n"
                     "esac\n"
                     "for a in \"$@\"; do if [ \"$a\" = read ]; then echo $$ > '%s'; exec /bin/sleep 600; fi; done\n"
                     "exit 3\n" % (version, self.pidfile))
        os.chmod(self.path, 0o700)

    def pid(self, timeout=10):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                return int(open(self.pidfile).read().strip())
            except (OSError, ValueError):
                time.sleep(0.05)
        raise AssertionError("stub dmrconf read never started")


def _alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:  # a zombie still answers kill(0); check its state
        state = subprocess.run(["/bin/ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    except OSError:
        return True
    return bool(state) and not state.startswith("Z")


@unittest.skipUnless(PYTHON.is_file(), SKIP_MSG)
class CancelAndVersionTests(unittest.TestCase):
    def test_cancel_kills_dmrconf_and_progress_heartbeats(self):
        stub = StubDmrconf()
        s = Session(dmrconf=stub.path)
        try:
            rid = s.send("read_image", {"port": "/dev/null", "expectedModel": "qdmr:d878uv"})
            pid = stub.pid()
            self.assertTrue(_alive(pid))
            time.sleep(4.5)  # long enough for two heartbeats
            t0 = time.monotonic()
            s.cancel(rid)
            msg, events = s.response(rid, timeout=30)
            self.assertLess(time.monotonic() - t0, 10)
            self.assertFalse(msg["ok"])
            self.assertEqual(msg["error"]["code"], "CANCELLED")
            progress = [e for e in events if e["event"] == "progress"]
            self.assertGreaterEqual(len(progress), 1, events)
            self.assertTrue(all(e["data"]["stage"] == "reading (dmrconf)" for e in progress))
            deadline = time.monotonic() + 10
            while _alive(pid) and time.monotonic() < deadline:
                time.sleep(0.1)
            self.assertFalse(_alive(pid), "dmrconf child survived cancel")
            self.assertEqual(s.ok("hello")["contractVersion"], 3)  # worker still serves after cancel
        finally:
            s.close()

    def test_wrong_or_missing_dmrconf_is_refused(self):
        stub = StubDmrconf(version="0.14.1")
        for path, version in ((stub.path, "0.14.1"), ("/nonexistent/dmrconf", None)):
            s = Session(dmrconf=path)
            try:
                self.assertEqual(s.error("hello")["code"], "NOT_INSTALLED")
                probe = s.ok("probe")
                self.assertIs(probe["installed"], False)
                self.assertEqual(probe["version"], version)
                self.assertEqual(s.error("decode", {"model": "qdmr:d878uv", "imageB64": b64(b"---\n")})["code"],
                                 "NOT_INSTALLED")
            finally:
                s.close()


def _edit(profile, fn):
    q = copy.deepcopy(profile)
    fn(q)
    return q


def _channel(profile, name):
    return find(profile["channels"], name)


class GoldenMixin:
    radio = None

    @classmethod
    def setUpClass(cls):
        cls.s = Session()
        cls.model = "qdmr:" + cls.radio
        cls.fixture = b64(BASIC.read_bytes())
        t0 = time.monotonic()
        cls.decoded = cls.s.ok("decode", {"model": cls.model, "imageB64": cls.fixture})
        cls.t_decode = time.monotonic() - t0
        t0 = time.monotonic()
        cls.noop_yaml = cls.s.ok("encode_profile", {"model": cls.model, "imageB64": cls.fixture,
                                                    "profile": cls.decoded["profile"]})
        cls.t_encode = time.monotonic() - t0
        cls.binary = cls.noop_yaml["imageB64"]
        cls.bin_decoded = cls.s.ok("decode", {"model": cls.model, "imageB64": cls.binary})
        cls.base, cls.P = cls.bin_decoded["memories"], cls.bin_decoded["profile"]

    @classmethod
    def tearDownClass(cls):
        cls.s.close()

    def encode(self, profile, image=None):
        r = self.s.ok("encode_profile", {"model": self.model, "imageB64": image or self.binary, "profile": profile})
        check_encoded(self, r)
        return r

    def test_decode_matches_fixture_semantics(self):
        d = self.decoded
        self.assertEqual(set(d), {"profile", "memories", "unmapped", "opaque"})
        p = d["profile"]
        check_profile_v3(self, p, self.model)
        check_views(self, d["memories"])
        self.assertEqual(d["unmapped"], [])
        self.assertEqual(set(d["opaque"]), {"settingsSha256", "rawSize", "yamlVersion"})
        self.assertEqual(d["opaque"]["rawSize"], len(BASIC.read_bytes()))
        # names are compared allowing for the radio's own name-length limit (e.g. dm32uv group lists: 11)
        contacts = {c["id"]: canon(c["name"], EXPECTED_CONTACTS) for c in p["contacts"]}
        groups = {g["id"]: canon(g["name"], EXPECTED_GROUPS) for g in p["groupLists"]}
        chans = {c["id"]: canon(c["name"], EXPECTED_CHANNELS) for c in p["channels"]}
        self.assertEqual({contacts[c["id"]]: (c["dmrId"], c["kind"]) for c in p["contacts"]}, EXPECTED_CONTACTS)
        self.assertEqual({groups[g["id"]]: [contacts[c] for c in g["contactIds"]] for g in p["groupLists"]},
                         EXPECTED_GROUPS)
        self.assertEqual([chans[c["id"]] for c in p["channels"]], list(EXPECTED_CHANNELS))
        for name, exp in EXPECTED_CHANNELS.items():
            ch = _channel(p, name)
            self.assertEqual((ch["rxMHz"], ch["txMHz"], ch["mode"]), (exp["rx"], exp["tx"], exp["mode"]), name)
            if exp["mode"] == "DMR":
                admit = "always" if self.radio in NO_ADMIT_CRITERION else exp["admit"]
                self.assertEqual((ch["colorCode"], ch["timeSlot"], ch.get("admit")),
                                 (exp["colorCode"], exp["timeSlot"], admit), name)
                contact = None if self.radio in GROUP_LIST_REPLACES_CONTACT and exp["groupList"] else exp["contact"]
                self.assertEqual(contacts.get(ch.get("contactId")), contact, name)
                self.assertEqual(groups.get(ch.get("groupListId")), exp["groupList"], name)
            else:
                self.assertEqual((ch.get("rxSquelch"), ch.get("txSquelch")), (exp["rxSquelch"], exp["txSquelch"]), name)
        self.assertEqual({canon(z["name"], EXPECTED_ZONES): ([chans[c] for c in z["channelIds"]],
                                                             [chans[c] for c in z.get("channelIdsB", [])])
                          for z in p["zones"]}, EXPECTED_ZONES)
        rids = {r["id"]: r for r in p["radioIds"]}
        default = rids[p["defaultRadioId"]]
        self.assertEqual((default["name"], default["dmrId"]), ("SQUAWK", 1234567))
        ts2 = _channel(p, "SQK DMR TS2")
        if "radioId" in ts2:  # radios that store a per-channel radio ID keep it (OpenGD77 names it "Unknown ID")
            self.assertEqual(rids[ts2["radioId"]]["dmrId"], 1234568)
        self.assertTrue({r["dmrId"] for r in p["radioIds"]} <= {1234567, 1234568})

    def test_noop_is_identical_or_drift_is_reported(self):
        first = assert_identical_or_drift_reported(self, self.decoded["memories"], self.noop_yaml, self.radio + " yaml")
        second_r = self.encode(self.P)
        second = assert_identical_or_drift_reported(self, self.base, second_r, self.radio + " binary")
        DRIFT[self.radio] = {"yamlBase": first, "binaryBase": second,
                             "binaryBytesIdentical": second_r["imageB64"] == self.binary,
                             "decodeSeconds": round(self.t_decode, 2), "encodeProfileSeconds": round(self.t_encode, 2),
                             "candidateBytes": len(unb64(self.binary))}
        _write_drift()

    def test_rename_changes_exactly_one_entity(self):
        target = _channel(self.P, "SQK DMR TS1")
        r = self.encode(_edit(self.P, lambda q: _channel(q, "SQK DMR TS1").update(name="SQK RENAMED")))
        drift = drift_keys(r["messages"])
        self.assertEqual([k for k in changed_keys(self.base, r["memories"]) if k not in drift], ["channel:" + target["id"]])
        before = {v["key"]: v["data"] for v in self.base}["channel:" + target["id"]]
        after = {v["key"]: v["data"] for v in r["memories"]}["channel:" + target["id"]]
        (kind, inner_a), = before.items()
        self.assertEqual(after[kind]["name"], "SQK RENAMED")
        # lossless merge: every other key, vendor blocks included, is byte-for-byte the same
        self.assertEqual({k: v for k, v in after[kind].items() if k != "name"}, {k: v for k, v in inner_a.items() if k != "name"})
        redecoded = self.s.ok("decode", {"model": self.model, "imageB64": r["imageB64"]})["profile"]
        self.assertIn("SQK RENAMED", by_name(redecoded["channels"]))

    def test_rx_only_keeps_tx_frequency(self):
        for name, tx in (("SQK DMR TS1", "431.9625 MHz"), ("SQK FM CTCSS", "145 MHz")):
            cid = _channel(self.P, name)["id"]
            r = self.encode(_edit(self.P, lambda q: _channel(q, name).update(txMHz=None)))
            self.assertFalse([m for m in r["messages"] if m["level"] == "error"], r["messages"])
            data = {v["key"]: v["data"] for v in r["memories"]}["channel:" + cid]
            (_kind, inner), = data.items()
            self.assertEqual((inner["rxOnly"], inner["txFrequency"]), (True, tx), name)
            redecoded = self.s.ok("decode", {"model": self.model, "imageB64": r["imageB64"]})["profile"]
            self.assertIsNone(_channel(redecoded, name)["txMHz"])
            # and back: an explicit TX frequency clears rxOnly
            back = self.encode(_edit(redecoded, lambda q: _channel(q, name).update(txMHz=_channel(self.P, name)["txMHz"])),
                               image=r["imageB64"])
            self.assertFalse([m for m in back["messages"] if m["level"] == "error"], back["messages"])
            self.assertEqual(changed_keys(self.base, back["memories"]), [])

    def test_vendor_blocks_survive_edits(self):
        base = {v["key"]: v["data"] for v in self.base}
        r = self.encode(_edit(self.P, lambda q: [_channel(q, "SQK FM DCS").update(
            txSquelch={"type": "dcs", "code": 754, "polarity": "N"}), q["contacts"][0].update(name="SQK TG91 X")]))
        self.assertFalse([m for m in r["messages"] if m["level"] == "error"], r["messages"])
        after = {v["key"]: v["data"] for v in r["memories"]}
        cid = _channel(self.P, "SQK FM DCS")["id"]
        (kind, inner), = base["channel:" + cid].items()
        vendor = [k for k in inner if k in ("anytone", "tyt", "opengd77", "radioddity", "extended", "commercial")]
        self.assertTrue(vendor, "fixture channel has no vendor/extended block for %s" % self.radio)
        for k in vendor:
            self.assertEqual(after["channel:" + cid][kind][k], inner[k], k)
        self.assertEqual(after["channel:" + cid][kind]["txTone"], {"dcs": "n754"})
        self.assertEqual(after["settings:"], base["settings:"])
        self.assertEqual(set(changed_keys(self.base, r["memories"])), {"channel:" + cid, "contact:" + self.P["contacts"][0]["id"]})

    def test_delete_add_and_reference_errors(self):
        zone = find(self.P["zones"], "SQK Zone DMR")["id"]

        def drop(name, fix_zone):
            cid = _channel(self.P, name)["id"]

            def fn(q):
                q["channels"] = [c for c in q["channels"] if c["id"] != cid]
                if fix_zone:
                    for z in q["zones"]:
                        z["channelIds"] = [c for c in z["channelIds"] if c != cid]
            return cid, _edit(self.P, fn)
        _cid, profile = drop("SQK DMR Simplex", False)
        dangling = self.encode(profile)
        self.assertEqual(dangling["imageB64"], self.binary, "base must be returned unchanged on a merge error")
        self.assertTrue(any(m["level"] == "error" and "still used by zone:" in m["text"] for m in dangling["messages"]))
        cid, profile = drop("SQK DMR Simplex", True)
        r = self.encode(profile)
        self.assertEqual(assert_changes(self, self.base, r, ["channel:" + cid, "zone:" + zone], self.radio), [])
        # Deleting the only channel that uses a second radio ID: radios that store radio IDs per channel
        # (OpenGD77) lose that ID too, and the worker must report it rather than pass silently.
        cid, profile = drop("SQK DMR TS2", True)
        r = self.encode(profile)
        extra = assert_changes(self, self.base, r, ["channel:" + cid, "zone:" + zone], self.radio + " delete TS2")
        DRIFT.setdefault("deleteTs2Extra", {})[self.radio] = extra

        def add(q):
            q["channels"].append({"id": "sqk-new-fm", "name": "SQK NEW FM", "rxMHz": 146.52, "txMHz": 146.52, "mode": "FM",
                                  "source": "manual", "rxSquelch": {"type": "ctcss", "hz": 123.0}})
            q["channels"].append({"id": "sqk-new-dmr", "name": "SQK NEW DMR", "rxMHz": 439.1, "txMHz": None, "mode": "DMR",
                                  "colorCode": 3, "timeSlot": 2, "contactId": q["contacts"][0]["id"], "source": "manual"})
            find(q["zones"], "SQK Zone FM")["channelIds"].append("sqk-new-fm")
        r = self.encode(_edit(self.P, add))
        self.assertEqual(assert_changes(self, self.base, r, ["channel:sqk-new-fm", "channel:sqk-new-dmr",
                                                             "zone:" + find(self.P["zones"], "SQK Zone FM")["id"]],
                                        self.radio + " add"), [])
        redecoded = self.s.ok("decode", {"model": self.model, "imageB64": r["imageB64"]})["profile"]
        new_fm, new_dmr = _channel(redecoded, "SQK NEW FM"), _channel(redecoded, "SQK NEW DMR")
        self.assertEqual((new_fm["rxMHz"], new_fm["txMHz"], new_fm["mode"], new_fm.get("rxSquelch")),
                         (146.52, 146.52, "FM", {"type": "ctcss", "hz": 123.0}))
        self.assertEqual((new_dmr["txMHz"], new_dmr["colorCode"], new_dmr["timeSlot"]), (None, 3, 2))

    def test_invalid_edits_return_base_unchanged(self):
        ts1 = lambda q: _channel(q, "SQK DMR TS1")  # noqa: E731
        fm = lambda q: _channel(q, "SQK FM CTCSS")  # noqa: E731
        for label, fn in (("colorCode", lambda q: ts1(q).update(colorCode=16)),
                          ("mode change", lambda q: ts1(q).update(mode="FM")),
                          ("AM", lambda q: fm(q).update(mode="AM")),
                          ("tone", lambda q: fm(q).update(txSquelch={"type": "ctcss", "hz": 69.4})),
                          ("sub-Hz", lambda q: ts1(q).update(rxMHz=439.0000001)),
                          ("dangling contact", lambda q: ts1(q).update(contactId="nope")),
                          ("id clash", lambda q: q["channels"].append(dict(ts1(q), id=q["contacts"][0]["id"], slot=50))),
                          ("all-call id", lambda q: find(q["contacts"], "SQK All Call").update(dmrId=5))):
            r = self.encode(_edit(self.P, fn))
            self.assertEqual(r["imageB64"], self.binary, label)
            self.assertTrue([m for m in r["messages"] if m["level"] == "error"], label)
            self.assertEqual(changed_keys(self.base, r["memories"]), [], label)


class GoldenGD77(GoldenMixin, unittest.TestCase):
    radio = "gd77"


class GoldenOpenGD77(GoldenMixin, unittest.TestCase):
    radio = "opengd77"


class GoldenD878UV(GoldenMixin, unittest.TestCase):
    radio = "d878uv"


class GoldenUV390(GoldenMixin, unittest.TestCase):
    radio = "uv390"


class GoldenDM1701(GoldenMixin, unittest.TestCase):
    radio = "dm1701"


class GoldenDM32UV(GoldenMixin, unittest.TestCase):
    radio = "dm32uv"


for _cls in (GoldenGD77, GoldenOpenGD77, GoldenD878UV, GoldenUV390, GoldenDM1701, GoldenDM32UV):
    unittest.skipUnless(HAVE_SETUP, SKIP_MSG)(_cls)


@unittest.skipUnless(HAVE_SETUP, SKIP_MSG)
class UnmappedPreservationTests(unittest.TestCase):
    """Entries Squawk cannot represent are reported, kept, and survive edits untouched."""

    @classmethod
    def setUpClass(cls):
        cls.s = Session()

    @classmethod
    def tearDownClass(cls):
        cls.s.close()

    def test_unmapped_entries_survive(self):
        for radio in ("d878uv", "uv390", "dm1701", "opengd77"):
            model = "qdmr:" + radio
            d = self.s.ok("decode", {"model": model, "imageB64": b64(UNMAPPED.read_bytes())})
            check_profile_v3(self, d["profile"], model)
            reasons = [u["reason"] for u in d["unmapped"]]
            numbers = [u["number"] for u in d["unmapped"] if u["reason"].startswith("channel ")]
            self.assertEqual(numbers, [1, 2], (radio, reasons))
            self.assertTrue(any("standard CTCSS" in r for r in reasons) and any("standard codes" in r for r in reasons),
                            (radio, reasons))
            self.assertEqual([c["name"] for c in d["profile"]["channels"]], ["SQK DMR Keep", "SQK FM Plain"])
            noop = self.s.ok("encode_profile", {"model": model, "imageB64": b64(UNMAPPED.read_bytes()), "profile": d["profile"]})
            check_encoded(self, noop)
            binary = noop["imageB64"]
            bd = self.s.ok("decode", {"model": model, "imageB64": binary})
            q = copy.deepcopy(bd["profile"])
            q["channels"][0]["name"] = "SQK RENAMED"
            q["zones"][0]["channelIds"] = list(reversed(q["zones"][0]["channelIds"]))
            r = self.s.ok("encode_profile", {"model": model, "imageB64": binary, "profile": q})
            check_encoded(self, r)
            drift = drift_keys(r["messages"])
            zone = bd["profile"]["zones"][0]
            self.assertEqual([k for k in changed_keys(bd["memories"], r["memories"]) if k not in drift],
                             sorted(["channel:" + q["channels"][0]["id"], "zone:" + zone["id"]]), radio)
            before = {v["key"]: v["data"] for v in bd["memories"]}
            after = {v["key"]: v["data"] for v in r["memories"]}
            kept = [k for k in before if k.startswith(("channel:", "contact:")) and
                    k.split(":", 1)[1] not in {c["id"] for c in bd["profile"]["channels"] + bd["profile"]["contacts"]}]
            self.assertTrue(len(kept) >= 2, (radio, kept))
            for k in kept:
                self.assertEqual(after[k], before[k], (radio, k))
            members = after["zone:" + zone["id"]]["A"]
            self.assertEqual(sorted(members), sorted(before["zone:" + zone["id"]]["A"]), "unmapped zone members kept")
            # an unmappable channel cannot be edited through the profile
            q2 = copy.deepcopy(bd["profile"])
            unm_id = [k for k in kept if k.startswith("channel:")][0].split(":", 1)[1]
            q2["channels"].append({"id": unm_id, "name": "SQK OVERWRITE", "rxMHz": 145.6, "txMHz": 145.0, "mode": "NFM",
                                   "source": "manual", "slot": 1})
            r2 = self.s.ok("encode_profile", {"model": model, "imageB64": binary, "profile": q2})
            self.assertEqual(r2["imageB64"], binary)
            self.assertTrue(any("cannot be edited by Squawk" in m["text"] for m in r2["messages"]))

    def test_dmrconf_crash_is_reported_not_fatal(self):
        msg, _ = self.s.call("decode", {"model": "qdmr:gd77", "imageB64": b64(UNMAPPED.read_bytes())})
        if not msg["ok"]:  # dmrconf 0.15.1 gd77 encode exits on SIGSEGV for this codeplug
            self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")
        self.assertEqual(self.s.ok("hello")["contractVersion"], 3)


def _write_drift():
    out = os.environ.get("SQUAWK_QDMR_DRIFT_OUT")
    if out:
        with open(out, "w") as fh:
            json.dump(DRIFT, fh, indent=1, sort_keys=True)
            fh.write("\n")


if __name__ == "__main__":
    unittest.main()

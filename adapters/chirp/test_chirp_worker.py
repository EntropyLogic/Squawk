"""Tests for the Squawk CHIRP worker (contract v4) against the pinned upstream CHIRP.

Run:  python3 -m unittest discover -s adapters/chirp -p "test_*.py" -v
Needs scripts/chirp-dev-setup.sh (pinned CHIRP source + venv). Skips with a
message only when that setup is absent. No hardware: serial tests use the
TEST-ONLY UV-5R emulator (uv5r_emulator.py) on a pseudo-terminal (POSIX).
Upstream test images are read in place from <setup>/src/tests/images/.
"""
import ast
import base64
import fcntl
import hashlib
import json
import queue
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
WORKER = HERE / "chirp_worker.py"
sys.path.insert(0, str(HERE))
from uv5r_emulator import UV5REmulator  # noqa: E402  (test-only)

COMMIT = "86e9d31cd34f2caaf2a63e064810e2a9e52b1645"
SETUP = pathlib.Path(os.environ.get("SQUAWK_CHIRP_HOME") or pathlib.Path.home() / ".cache" / "squawk" / "chirp") / COMMIT
SRC, PYTHON = SETUP / "src", SETUP / "venv" / "bin" / "python"
IMAGES = SRC / "tests" / "images"
HAVE_SETUP = (SRC / "SQUAWK_PIN").is_file() and PYTHON.is_file() and IMAGES.is_dir()
SKIP_MSG = "pinned CHIRP not set up; run scripts/chirp-dev-setup.sh"
UV5R = "Baofeng_UV-5R"
DECODE_SET = {"Baofeng_UV-5R.img": "Baofeng_UV-5R", "Yaesu_FT-60.img": "Yaesu_FT-60",
              "Kenwood_TK-272G.img": "Kenwood_TK-272G", "Alinco_DJ596.img": "Alinco_DJ596"}
METHODS = ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel",
           "list_models", "identify_image", "encode", "export_image", "write_image"]
F8HP = "Baofeng_BF-F8HP"
TONES = {67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8,
         118.8, 123.0, 127.3, 131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3, 173.8,
         177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6,
         241.8, 250.3, 254.1}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def b64(data):
    return base64.b64encode(data).decode("ascii")


class Session:
    """A real worker process driven over stdio, like the Rust supervisor does."""

    def __init__(self, home=None):
        self.own_home = home is None
        self.home = home or tempfile.mkdtemp(prefix="squawk-test-home-")
        # The worker's private directory lives inside HOME, as with the Rust core, so it is
        # removed with HOME even when the worker is killed (atexit does not run then).
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": self.home, "CHIRP_TESTENV": "1",
               "TMPDIR": self.home}
        self.proc = subprocess.Popen([str(PYTHON), "-I", "-B", str(WORKER), "--chirp-src", str(SRC)],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                     text=True, env=env)
        self.n = 0
        self.stderr = []
        threading.Thread(target=lambda: self.stderr.extend(self.proc.stderr), daemon=True).start()
        # Read stdout on a thread so a silent worker can never hang the test run.
        self.lines = queue.Queue()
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
        self.proc.stdin.write(json.dumps({"v": 1, "id": "c%d" % self.n, "method": "cancel", "params": {"target": target}}) + "\n")
        self.proc.stdin.flush()

    def response(self, rid, timeout=60):
        deadline, events = time.monotonic() + timeout, []
        while time.monotonic() < deadline:
            try:
                line = self.lines.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                break
            if not line:
                raise AssertionError("worker exited; stderr tail: %s" % "".join(self.stderr)[-500:])
            msg = json.loads(line)  # every stdout line must be a protocol frame
            self_test_envelope(msg)
            if msg["id"] != rid:
                raise AssertionError("unexpected id %r" % msg)
            if "event" in msg:
                events.append(msg)
                continue
            return msg, events
        tail = [(e.get("data") or {}).get("done") for e in events[-5:]]
        raise AssertionError("timed out waiting for %s after %d events (last done=%s); worker stderr tail: %s"
                             % (rid, len(events), tail, "".join(self.stderr)[-800:]))

    def call(self, method, params=None, timeout=60):
        return self.response(self.send(method, params), timeout)

    def ok(self, method, params=None, timeout=60):
        msg, events = self.call(method, params, timeout)
        if not msg["ok"]:
            raise AssertionError("%s failed: %s" % (method, msg["error"]))
        return msg["result"], events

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
        if self.own_home:
            shutil.rmtree(self.home, ignore_errors=True)


def self_test_envelope(msg):
    assert msg.get("v") == 1 and isinstance(msg.get("id"), str), msg
    allowed = {"v", "id", "ok", "result", "error", "event", "data"}
    assert set(msg) <= allowed, msg
    if "event" in msg:
        assert msg["event"] in ("progress", "log") and set(msg) == {"v", "id", "event", "data"}, msg
        if msg["event"] == "progress":
            d = msg["data"]
            assert set(d) == {"done", "total", "stage"} and 0 <= d["done"] <= d["total"] and d["total"] > 0, d
    elif msg["ok"]:
        assert set(msg) == {"v", "id", "ok", "result"} and isinstance(msg["result"], dict), msg
    else:
        assert set(msg) == {"v", "id", "ok", "error"}, msg
        assert set(msg["error"]) == {"code", "message"}, msg
        assert msg["error"]["code"] in ("NOT_INSTALLED", "PERMISSION_DENIED", "DEVICE_NOT_FOUND", "BUSY",
                                        "DISCONNECTED", "PARTIAL_READ", "INVALID_IMAGE", "UNSUPPORTED",
                                        "CANCELLED", "INTERNAL", "WRONG_MODEL"), msg


def check_profile_v2(test, profile):
    """Minimal structural check of schemas/profile-v2.schema.json (authoritative checks live in TS/Rust)."""
    test.assertEqual(set(profile), {"schemaVersion", "id", "name", "revision", "targetRadioModel", "channels",
                                    "contacts", "zones", "updatedAt"})
    test.assertEqual(profile["schemaVersion"], 2)
    test.assertRegex(profile["id"], r"^[A-Za-z0-9._:-]{1,64}$")
    test.assertTrue(0 < len(profile["name"]) <= 70 and profile["name"].strip())
    test.assertRegex(profile["updatedAt"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
    slots = set()
    for ch in profile["channels"]:
        test.assertTrue({"id", "name", "rxMHz", "txMHz", "mode", "source"} <= set(ch), ch)
        test.assertTrue(set(ch) <= {"id", "name", "rxMHz", "txMHz", "mode", "txSquelch", "rxSquelch", "scanSkip",
                                    "slot", "colorCode", "timeSlot", "contactId", "source"}, ch)
        test.assertRegex(ch["id"], r"^[A-Za-z0-9._:-]{1,64}$")
        test.assertTrue(0 < len(ch["name"]) <= 32 and ch["name"].strip(), ch)
        test.assertIn(ch["mode"], ("FM", "NFM", "WFM", "AM", "NAM", "USB", "LSB", "CW", "DV", "DIG", "DMR", "M17"))
        for key in ("rxMHz", "txMHz"):
            v = ch[key]
            if v is None and key == "txMHz":
                continue
            test.assertTrue(isinstance(v, float) and 0 < v <= 6000, ch)
            test.assertAlmostEqual(v * 1e6, round(v * 1e6), delta=1e-3)
        for key in ("txSquelch", "rxSquelch"):
            sq = ch.get(key)
            if sq is None:
                continue
            if sq["type"] == "ctcss":
                test.assertEqual(set(sq), {"type", "hz"})
                test.assertIn(sq["hz"], TONES)
            else:
                test.assertEqual(set(sq), {"type", "code", "polarity"})
                test.assertIn(sq["polarity"], ("N", "I"))
        if "scanSkip" in ch:
            test.assertIs(ch["scanSkip"], True)
        test.assertIsInstance(ch["slot"], int)
        test.assertNotIn(ch["slot"], slots)
        slots.add(ch["slot"])
        test.assertEqual(ch["source"], "import")


def derived_tx_hz(mem):
    d = mem["duplex"]
    return {"off": None, "": mem["freqHz"], "+": mem["freqHz"] + mem["offsetHz"],
            "-": mem["freqHz"] - mem["offsetHz"], "split": mem["offsetHz"]}[d]


class StaticSafetyTests(unittest.TestCase):
    """Source-level guarantees; these run even without the CHIRP setup."""

    def setUp(self):
        self.tree = ast.parse(WORKER.read_text())

    def test_no_forbidden_imports_or_calls(self):
        imported = set()
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Import):
                imported.update(a.name for a in node.names)
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                imported.update([mod] + ["%s.%s" % (mod, a.name) for a in node.names])
        for name in imported:
            for bad in ("chirp.sources", "chirp.wxui", "chirp.cli", "chirp.bandplan", "subprocess", "uv5r_emulator",
                        "urllib", "http", "requests", "ctypes"):
                self.assertFalse(name == bad or name.startswith(bad + "."), "forbidden import %s" % name)
        attrs = {n.attr for n in ast.walk(self.tree) if isinstance(n, ast.Attribute)}
        names = {n.id for n in ast.walk(self.tree) if isinstance(n, ast.Name)}
        for bad in ("upload", "system", "popen", "Popen", "exec", "execv", "spawn"):
            self.assertNotIn(bad, attrs, "forbidden attribute access .%s" % bad)
        # The only radio upload is CHIRP's sync_out inside m_write_image (contract v4).
        write_fn = next(n for n in ast.walk(self.tree) if isinstance(n, ast.FunctionDef) and n.name == "m_write_image")
        inside = [n for n in ast.walk(write_fn) if isinstance(n, ast.Attribute) and n.attr == "sync_out"]
        everywhere = [n for n in ast.walk(self.tree) if isinstance(n, ast.Attribute) and n.attr == "sync_out"]
        self.assertEqual((len(inside), len(everywhere)), (1, 1), "sync_out only in m_write_image")
        for bad in ("eval", "exec", "compile"):
            self.assertNotIn(bad, names)
        self.assertNotIn("shell=True", WORKER.read_text())

    def test_socket_guard_is_installed_at_module_level_before_any_chirp_import(self):
        body = self.tree.body
        guard_idx = next(i for i, n in enumerate(body) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Call)
                         and getattr(n.value.func, "id", "") == "_install_guards")
        for i, node in enumerate(body):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                mod = getattr(node, "module", None) or ",".join(a.name for a in node.names)
                self.assertFalse(mod.startswith("chirp"), "module-level CHIRP import")
        self.assertTrue(guard_idx < next(i for i, n in enumerate(body) if isinstance(n, ast.ClassDef) and n.name == "Chirp"))

    def test_methods_list_is_exactly_contract_v4_with_one_write(self):
        assigned = next(n for n in self.tree.body if isinstance(n, ast.Assign)
                        and any(getattr(t, "id", "") == "METHODS" for t in n.targets))
        self.assertEqual(ast.literal_eval(assigned.value), METHODS)
        for bad in ("write", "upload", "flash", "flash_firmware", "transmit", "sync_out"):
            self.assertNotIn(bad, METHODS)
            self.assertFalse(any(isinstance(n, ast.FunctionDef) and n.name == "m_" + bad for n in ast.walk(self.tree)))
        self.assertEqual([m for m in METHODS if "write" in m], ["write_image"])

    def test_emulator_refuses_uploads_unless_a_test_enables_them(self):
        text = (HERE / "uv5r_emulator.py").read_text()
        self.assertIn("Uploads are refused (never acked) unless", text)
        self.assertIn("accept_writes=False", text)


@unittest.skipUnless(HAVE_SETUP, SKIP_MSG)
class RuntimeGuardTests(unittest.TestCase):
    def test_socket_guard_active_in_worker_process(self):
        code = ("import sys; sys.argv=['x']; sys.path.insert(0, %r); import chirp_worker, socket\n"
                "try:\n    socket.socket()\n    print('OPEN')\nexcept PermissionError:\n    print('BLOCKED')\n"
                "try:\n    socket.create_connection(('127.0.0.1', 9))\n    print('OPEN')\nexcept PermissionError:\n    print('BLOCKED')\n") % str(HERE)
        with tempfile.TemporaryDirectory() as home:
            out = subprocess.run([str(PYTHON), "-I", "-B", "-c", code], capture_output=True, text=True, timeout=30,
                                 env={"PATH": os.environ["PATH"], "HOME": home})
        self.assertEqual(out.stdout.split(), ["BLOCKED", "BLOCKED"], out.stderr)

    def test_real_home_chirp_dir_untouched(self):
        real = pathlib.Path.home() / ".chirp"
        before = sorted((p.name, p.stat().st_mtime) for p in real.iterdir()) if real.exists() else None
        home = tempfile.mkdtemp(prefix="squawk-home-")
        self.addCleanup(shutil.rmtree, home, True)
        s = Session(home=home)
        try:
            s.ok("probe")
            s.ok("decode", {"model": UV5R, "imageB64": b64((IMAGES / "Baofeng_UV-5R.img").read_bytes())})
            s.ok("export_image", {"model": UV5R, "imageB64": b64((IMAGES / "Baofeng_UV-5R.img").read_bytes())})
        finally:
            s.close()
        after = sorted((p.name, p.stat().st_mtime) for p in real.iterdir()) if real.exists() else None
        self.assertEqual(before, after, "real ~/.chirp changed")
        self.assertFalse((pathlib.Path(home) / ".chirp").exists(), "worker created .chirp in HOME")


@unittest.skipUnless(HAVE_SETUP, SKIP_MSG)
class WorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = Session()
        cls.uv5r_file = (IMAGES / "Baofeng_UV-5R.img").read_bytes()
        cls.uv5r_raw = cls.uv5r_file[:0x1948]

    @classmethod
    def tearDownClass(cls):
        cls.s.close()

    def decode(self, model, data):
        return self.s.ok("decode", {"model": model, "imageB64": b64(data)})[0]

    def encode(self, model, data, set_=(), erase=()):
        return self.s.ok("encode", {"model": model, "imageB64": b64(data), "set": list(set_), "erase": list(erase)})[0]

    # -- handshake & metadata -------------------------------------------------
    def test_hello_and_probe(self):
        hello, _ = self.s.ok("hello")
        self.assertEqual(hello["contractVersion"], 4)
        self.assertEqual(hello["methods"], METHODS)
        self.assertEqual(hello["upstream"], {"name": "CHIRP", "version": COMMIT, "license": "GPL-3.0"})
        self.assertFalse(hello["simulated"])
        probe, _ = self.s.ok("probe")
        self.assertTrue(probe["installed"])
        self.assertEqual(probe["version"], COMMIT)
        self.assertGreater(probe["details"]["drivers"], 400)
        self.assertEqual(probe["details"]["pyserial"], "3.5")

    def test_list_models_and_capabilities(self):
        models, _ = self.s.ok("list_models")
        ids = [m["id"] for m in models["models"]]
        self.assertEqual(ids, sorted(ids))
        self.assertIn(UV5R, ids)
        caps, _ = self.s.ok("capabilities", {"model": UV5R})
        self.assertEqual((caps["write"], caps["firmware"], caps["transmit"]), ("disabled",) * 3)
        self.assertEqual(caps["read"], "upstream-reference")
        self.assertIsNone(caps["imageSize"])
        f = caps["features"]
        self.assertEqual(set(f), {"memoryBounds", "validModes", "validTmodes", "validDuplexes", "validCrossModes",
                                  "validNameLength", "validCharacters", "validBands", "validSkips", "hasSettings",
                                  "rxOnlyRepresentable"})
        self.assertEqual(f["memoryBounds"], [0, 127])
        self.assertTrue(f["rxOnlyRepresentable"])
        self.assertFalse(self.s.ok("capabilities", {"model": "Alinco_DJ596"})[0]["features"]["rxOnlyRepresentable"])
        msg, _ = self.s.call("capabilities", {"model": "No_Such-Radio"})
        self.assertEqual(msg["error"]["code"], "UNSUPPORTED")

    def test_discover_lists_without_opening(self):
        result, _ = self.s.ok("discover")
        for c in result["candidates"]:
            self.assertEqual(set(c), {"port", "description", "vid", "pid", "permission", "simulated"})
            self.assertIn(c["permission"], ("ok", "denied", "unknown"))

    # -- decode ---------------------------------------------------------------
    def test_decode_upstream_images_read_only(self):
        for image, model in DECODE_SET.items():
            with self.subTest(image=image):
                path = IMAGES / image
                before = sha(path.read_bytes())
                result = self.decode(model, path.read_bytes())
                self.assertEqual(sha(path.read_bytes()), before, "test image modified")
                check_profile_v2(self, result["profile"])
                self.assertEqual(result["profile"]["targetRadioModel"], model)
                by_number = {m["number"]: m for m in result["memories"]}
                for ch in result["profile"]["channels"]:
                    mem = by_number[ch["slot"]]
                    self.assertEqual(round(ch["rxMHz"] * 1e6), mem["freqHz"])
                    tx = derived_tx_hz(mem)
                    self.assertEqual(None if ch["txMHz"] is None else round(ch["txMHz"] * 1e6), tx)
                mapped = {c["slot"] for c in result["profile"]["channels"]} | {u["number"] for u in result["unmapped"]}
                self.assertEqual(mapped, {m["number"] for m in result["memories"] if not m["empty"]})

    def test_decode_rejects_wrong_model_and_garbage(self):
        msg, _ = self.s.call("decode", {"model": "Kenwood_TK-272G", "imageB64": b64(self.uv5r_file)})
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")
        msg, _ = self.s.call("decode", {"model": UV5R, "imageB64": "not base64!"})
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")
        msg, _ = self.s.call("decode", {"model": "No_Such", "imageB64": b64(self.uv5r_file)})
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")

    def test_identify_image_with_and_without_metadata(self):
        r, _ = self.s.ok("identify_image", {"imageB64": b64(self.uv5r_file)})
        self.assertEqual((r["model"], r["hasMetadata"], r["rawSize"]), (UV5R, True, 0x1948))
        self.assertTrue(set(r["metadata"]) <= {"chirp_version", "rclass", "vendor", "model", "variant"})
        r, _ = self.s.ok("identify_image", {"imageB64": b64(self.uv5r_raw)})
        self.assertFalse(r["hasMetadata"])
        self.assertIsNotNone(r["model"], "raw UV-5R image should be detected by match_model")

    # -- encode (in-memory, lossless) ---------------------------------------
    def test_encode_without_changes_is_byte_identical(self):
        base = self.decode(UV5R, self.uv5r_file)
        out = self.encode(UV5R, self.uv5r_file, set_=base["profile"]["channels"])
        self.assertEqual(base64.b64decode(out["imageB64"]), self.uv5r_raw)
        self.assertEqual(out["sha256"], sha(self.uv5r_raw))
        self.assertEqual((out["memories"], [m for m in out["messages"] if m["level"] == "error"]), ([], []))

    def test_rename_changes_only_that_memory(self):
        base = self.decode(UV5R, self.uv5r_file)
        target = dict(base["profile"]["channels"][2])
        target["name"] = "SQK"
        out = self.encode(UV5R, self.uv5r_file, set_=[target])
        self.assertEqual([m["number"] for m in out["memories"]], [target["slot"]])
        after = self.decode(UV5R, base64.b64decode(out["imageB64"]))
        before_mems = {m["number"]: m for m in base["memories"]}
        for m in after["memories"]:
            if m["number"] == target["slot"]:
                changed = {k for k in m if m[k] != before_mems[m["number"]][k]}
                self.assertEqual(changed, {"name"})
                self.assertEqual(m["name"].rstrip(), "SQK")
            else:
                self.assertEqual(m, before_mems[m["number"]])

    def test_rx_only_maps_to_duplex_off(self):
        base = self.decode(UV5R, self.uv5r_file)
        ch = next(dict(c) for c in base["profile"]["channels"] if c["txMHz"] is not None)
        ch["txMHz"] = None
        out = self.encode(UV5R, self.uv5r_file, set_=[ch])
        mem = out["memories"][0]
        self.assertEqual(mem["duplex"], "off")
        after = self.decode(UV5R, base64.b64decode(out["imageB64"]))
        self.assertIsNone(next(c for c in after["profile"]["channels"] if c["slot"] == ch["slot"])["txMHz"])

    def test_rx_only_on_radio_without_off_is_an_error_and_leaves_memory_unchanged(self):
        data = (IMAGES / "Alinco_DJ596.img").read_bytes()
        base = self.decode("Alinco_DJ596", data)
        ch = next(dict(c) for c in base["profile"]["channels"] if c["txMHz"] is not None)
        ch["txMHz"] = None
        out = self.encode("Alinco_DJ596", data, set_=[ch])
        self.assertTrue(any(m["level"] == "error" and "receive-only" in m["text"] for m in out["messages"]))
        self.assertEqual(out["memories"], [])
        raw = self.s.ok("identify_image", {"imageB64": b64(data)})[0]["rawSize"]
        self.assertEqual(base64.b64decode(out["imageB64"]), data[:raw])

    def test_squelch_round_trips_for_every_supported_mapping(self):
        ctcss = lambda hz: {"type": "ctcss", "hz": hz}  # noqa: E731
        dcs = lambda code, pol: {"type": "dcs", "code": code, "polarity": pol}  # noqa: E731
        cases = {
            "none": (None, None), "Tone": (ctcss(88.5), None), "TSQL": (ctcss(100.0), ctcss(100.0)),
            "DTCS NN": (dcs(23, "N"), dcs(23, "N")), "DTCS NI": (dcs(754, "N"), dcs(754, "I")),
            "Tone->Tone": (ctcss(88.5), ctcss(100.0)), "->Tone": (None, ctcss(67.0)),
            "DTCS->": (dcs(23, "I"), None), "->DTCS": (None, dcs(71, "N")),
            "Tone->DTCS": (ctcss(123.0), dcs(205, "N")), "DTCS->Tone": (dcs(31, "N"), ctcss(254.1)),
            "DTCS->DTCS": (dcs(23, "N"), dcs(25, "I")),
        }
        base = self.decode(UV5R, self.uv5r_file)
        free = next(n for n in range(0, 128) if all(c["slot"] != n for c in base["profile"]["channels"]))
        for label, (tx, rx) in cases.items():
            with self.subTest(mapping=label):
                ch = {"id": "n", "name": "SQ", "rxMHz": 446.0, "txMHz": None, "mode": "NFM", "slot": free, "source": "manual"}
                if tx:
                    ch["txSquelch"] = tx
                if rx:
                    ch["rxSquelch"] = rx
                out = self.encode(UV5R, self.uv5r_file, set_=[ch])
                self.assertEqual([m for m in out["messages"] if m["level"] == "error"], [])
                got = next(c for c in self.decode(UV5R, base64.b64decode(out["imageB64"]))["profile"]["channels"]
                           if c["slot"] == free)
                self.assertEqual((got.get("txSquelch"), got.get("rxSquelch")), (tx, rx))
                self.assertIsNone(got["txMHz"])

    def test_new_memory_uses_lowest_power_and_erase_empties(self):
        base = self.decode(UV5R, self.uv5r_file)
        free = next(n for n in range(0, 128) if all(c["slot"] != n for c in base["profile"]["channels"]))
        new = {"id": "n", "name": "NEW", "rxMHz": 145.5, "txMHz": 145.5, "mode": "FM", "slot": free, "source": "manual"}
        victim = base["profile"]["channels"][0]["slot"]
        out = self.encode(UV5R, self.uv5r_file, set_=[new], erase=[victim])
        mems = {m["number"]: m for m in out["memories"]}
        self.assertEqual(mems[free]["power"], "Low")
        self.assertEqual(mems[free]["duplex"], "")
        self.assertTrue(mems[victim]["empty"])

    def test_encode_input_errors(self):
        for params, code in [
            ({"model": UV5R, "imageB64": b64(self.uv5r_file), "set": [{"slot": 500, "name": "X", "rxMHz": 146.52, "txMHz": None, "mode": "FM"}]}, "UNSUPPORTED"),
            ({"model": UV5R, "imageB64": b64(self.uv5r_file), "set": [], "erase": [1, 1]}, "UNSUPPORTED"),
            ({"model": "Nope", "imageB64": b64(self.uv5r_file), "set": []}, "INVALID_IMAGE"),
        ]:
            msg, _ = self.s.call("encode", params)
            self.assertEqual(msg["error"]["code"], code)
        out = self.encode(UV5R, self.uv5r_file, set_=[{"slot": 120, "name": "X", "rxMHz": 146.52, "txMHz": None,
                                                        "mode": "FM", "txSquelch": {"type": "ctcss", "hz": 88.6}}])
        self.assertTrue(any("standard tones" in m["text"] for m in out["messages"]))
        out = self.encode(UV5R, self.uv5r_file, set_=[{"slot": 121, "name": "X", "rxMHz": 146.52, "txMHz": None, "mode": "M17"}])
        self.assertTrue(any(m["level"] == "error" for m in out["messages"]))
        self.assertEqual(out["sha256"], sha(self.uv5r_raw))

    def test_export_image_is_chirp_loadable(self):
        out, _ = self.s.ok("export_image", {"model": UV5R, "imageB64": b64(self.uv5r_raw)})
        data = base64.b64decode(out["imageB64"])
        self.assertIn(b"\x00\xffchirp\xeeimg\x00\x01", data)
        self.assertTrue(data.startswith(self.uv5r_raw))
        self.assertRegex(out["fileName"], r"^Baofeng_UV-5R_[0-9a-f]{12}\.img$")
        ident, _ = self.s.ok("identify_image", {"imageB64": out["imageB64"]})
        self.assertEqual(ident["model"], UV5R)
        self.assertEqual(self.decode(UV5R, data)["profile"]["channels"], self.decode(UV5R, self.uv5r_raw)["profile"]["channels"])


@unittest.skipUnless(HAVE_SETUP and os.name == "posix", SKIP_MSG)
class SerialEmulatorTests(unittest.TestCase):
    """read_image over a real pty with the TEST-ONLY UV-5R emulator."""

    def setUp(self):
        self.image = IMAGES / "Baofeng_UV-5R.img"
        self.s = Session()

    def tearDown(self):
        self.s.close()

    def read(self, port, timeout=60):
        return self.s.call("read_image", {"port": port, "expectedModel": UV5R}, timeout)

    def test_read_over_pty_matches_upstream_image(self):
        with UV5REmulator(self.image) as emu:
            started = time.monotonic()
            msg, events = self.read(emu.path)
            elapsed = time.monotonic() - started
        self.assertTrue(msg["ok"], msg)
        data = base64.b64decode(msg["result"]["imageB64"])
        self.assertEqual(data, emu.expected)
        self.assertEqual(msg["result"]["sha256"], sha(data))
        self.assertEqual(msg["result"]["identity"]["model"], UV5R)
        self.assertGreater(len(events), 10)
        self.assertLess(elapsed, 60)  # ~6 s idle; driver timing is sleep-based, so allow for load
        decoded = self.s.ok("decode", {"model": UV5R, "imageB64": msg["result"]["imageB64"]})[0]
        reference = self.s.ok("decode", {"model": UV5R, "imageB64": b64(self.image.read_bytes())})[0]
        self.assertEqual(decoded["profile"]["channels"], reference["profile"]["channels"])

    def test_silent_radio_is_disconnected(self):
        with UV5REmulator(self.image, fault="silent") as emu:
            msg, _ = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "DISCONNECTED")
        self.assertIn("no response", msg["error"]["message"])

    def test_cable_pull_mid_transfer_is_disconnected(self):
        with UV5REmulator(self.image, fault="pull", after=20) as emu:
            msg, events = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "DISCONNECTED")
        self.assertGreater(len(events), 0)
        self.assertNotIn("/dev/", msg["error"]["message"], "device paths must be scrubbed")

    def test_garbage_is_rejected(self):
        with UV5REmulator(self.image, fault="garbage") as emu:
            msg, _ = self.read(emu.path)
        self.assertIn(msg["error"]["code"], ("DISCONNECTED", "INVALID_IMAGE"))

    def test_stall_fails_within_seconds(self):
        with UV5REmulator(self.image, fault="stall", after=20) as emu:
            started = time.monotonic()
            msg, _ = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "DISCONNECTED")
        self.assertLess(time.monotonic() - started, 20)  # ~2.4 s idle

    def test_wrong_ident_is_invalid_image(self):
        with UV5REmulator(self.image, fault="wrong-ident") as emu:
            msg, _ = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")
        self.assertIn("identif", msg["error"]["message"])

    def test_cancel_mid_read(self):
        with UV5REmulator(self.image) as emu:
            rid = self.s.send("read_image", {"port": emu.path, "expectedModel": UV5R})
            time.sleep(1.5)
            cancelled_at = time.monotonic()
            self.s.cancel(rid)
            msg, events = self.s.response(rid)
        self.assertEqual(msg["error"]["code"], "CANCELLED")
        self.assertLess(time.monotonic() - cancelled_at, 5.0)  # cancel_read() makes this ~0.1 s idle
        self.assertLess(len(events), 90)

    def test_cancel_while_identifying(self):
        """Cancelling before the radio has answered must not wait for the driver's other idents."""
        self.s.ok("capabilities", {"model": UV5R})  # drivers loaded, so the cancel lands in the ident phase
        for fault, delay in (("none", 0.03), ("silent", 0.5)):
            with self.subTest(fault=fault), UV5REmulator(self.image, fault=fault) as emu:
                rid = self.s.send("read_image", {"port": emu.path, "expectedModel": UV5R})
                time.sleep(delay)
                cancelled_at = time.monotonic()
                self.s.cancel(rid)
                msg, events = self.s.response(rid)
                self.assertEqual(msg["error"]["code"], "CANCELLED")
                self.assertLess(time.monotonic() - cancelled_at, 4.0)  # was 18 s and 7 s; one driver sleep is 2 s
                self.assertEqual(events, [])

    def test_busy_port(self):
        with UV5REmulator(self.image) as emu:
            fd = os.open(emu.path, os.O_RDWR | os.O_NOCTTY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                msg, _ = self.read(emu.path)
            finally:
                os.close(fd)
        self.assertEqual(msg["error"]["code"], "BUSY")

    def test_missing_port(self):
        msg, _ = self.read("/dev/squawk-no-such-port")
        self.assertEqual(msg["error"]["code"], "DEVICE_NOT_FOUND")



@unittest.skipUnless(HAVE_SETUP and os.name == "posix", SKIP_MSG)
class LiveModeTests(unittest.TestCase):
    """Live-mode radios: logical snapshots read over a real pty (TEST-ONLY Kenwood emulator)."""

    MODEL = "Kenwood_TM-V71"

    def setUp(self):
        sys.path.insert(0, str(HERE))
        from kenwood_live_emulator import KenwoodLiveEmulator
        self.Emulator = KenwoodLiveEmulator
        self.s = Session()

    def tearDown(self):
        self.s.close()

    def read(self, port, model=None, timeout=90):
        return self.s.call("read_image", {"port": port, "expectedModel": model or self.MODEL}, timeout)

    def test_read_snapshot_matches_fixture_and_writes_nothing(self):
        with self.Emulator(str(SRC)) as emu:
            msg, events = self.read(emu.path)
            refused = emu.writes_refused
        self.assertTrue(msg["ok"], msg)
        data = base64.b64decode(msg["result"]["imageB64"])
        self.assertTrue(data.startswith(b"SQKLIVE1\n"))
        self.assertEqual(msg["result"]["sha256"], sha(data))
        self.assertEqual(len(events), 1000)  # memories 0..999, one progress event each
        self.assertEqual(refused, 0, "the read path sent no write commands")
        dec = self.s.ok("decode", {"model": self.MODEL, "imageB64": msg["result"]["imageB64"]})[0]
        chans = {c["slot"]: c for c in dec["profile"]["channels"]}
        self.assertEqual(sorted(chans), [0, 1, 5, 10, 20])
        self.assertEqual(chans[1]["txMHz"], 144.63)
        self.assertEqual(chans[1]["txSquelch"], {"type": "ctcss", "hz": 100.0})
        self.assertEqual(chans[10]["rxSquelch"], {"type": "ctcss", "hz": 88.5})
        self.assertTrue(chans[20]["scanSkip"])
        self.assertEqual(chans[0]["name"], "CALL")
        ident = self.s.ok("identify_image", {"imageB64": msg["result"]["imageB64"]})[0]
        self.assertEqual(ident["model"], self.MODEL)

    def test_snapshot_edit_export_csv_round_trip(self):
        with self.Emulator(str(SRC)) as emu:
            msg, _ = self.read(emu.path)
        snap = msg["result"]["imageB64"]
        dec = self.s.ok("decode", {"model": self.MODEL, "imageB64": snap})[0]
        ch = dict(next(c for c in dec["profile"]["channels"] if c["slot"] == 5), name="NEWNAME")
        enc = self.s.ok("encode", {"model": self.MODEL, "imageB64": snap, "set": [ch], "erase": [20]})[0]
        self.assertEqual([m for m in enc["messages"] if m["level"] == "error"], [])
        after = self.s.ok("decode", {"model": self.MODEL, "imageB64": enc["imageB64"]})[0]
        slots = {c["slot"]: c for c in after["profile"]["channels"]}
        self.assertEqual(slots[5]["name"], "NEWNAME")
        self.assertNotIn(20, slots)
        self.assertEqual(slots[1], {c["slot"]: c for c in dec["profile"]["channels"]}[1], "untouched memory identical")
        exp = self.s.ok("export_image", {"model": self.MODEL, "imageB64": enc["imageB64"]})[0]
        self.assertTrue(exp["fileName"].endswith(".csv"))
        csv = self.s.ok("decode", {"model": "Generic_CSV", "imageB64": exp["imageB64"]})[0]
        got = sorted((c["rxMHz"], c["txMHz"], c["name"]) for c in csv["profile"]["channels"])
        want = sorted((c["rxMHz"], c["txMHz"], c["name"]) for c in after["profile"]["channels"])
        self.assertEqual(got, want, "CHIRP Generic CSV export carries every memory")

    def test_receive_only_is_refused_when_the_radio_cannot_store_it(self):
        caps = self.s.ok("capabilities", {"model": self.MODEL})[0]
        with self.Emulator(str(SRC)) as emu:
            msg, _ = self.read(emu.path)
        snap = msg["result"]["imageB64"]
        ch = dict(next(c for c in self.s.ok("decode", {"model": self.MODEL, "imageB64": snap})[0]["profile"]["channels"] if c["slot"] == 1), txMHz=None)
        enc = self.s.ok("encode", {"model": self.MODEL, "imageB64": snap, "set": [ch], "erase": []})[0]
        if caps["features"]["rxOnlyRepresentable"]:
            self.assertEqual([m for m in enc["messages"] if m["level"] == "error"], [])
        else:
            self.assertTrue(any("receive-only" in m["text"] for m in enc["messages"]))
            self.assertEqual(enc["sha256"], sha(base64.b64decode(snap)), "snapshot unchanged")

    def test_wrong_radio_is_rejected(self):
        with self.Emulator(str(SRC), fault="wrong-id") as emu:
            msg, _ = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")

    def test_cable_pull_mid_read_is_disconnected(self):
        with self.Emulator(str(SRC), fault="pull", after=30) as emu:
            msg, events = self.read(emu.path)
        self.assertEqual(msg["error"]["code"], "DISCONNECTED")
        self.assertGreater(len(events), 0)

    def test_cancel_mid_read(self):
        with self.Emulator(str(SRC)) as emu:
            rid = self.s.send("read_image", {"port": emu.path, "expectedModel": self.MODEL})
            for _ in range(200):
                line = self.s.lines.get(timeout=30)
                if line and '"progress"' in line and '"done":50,' in line:
                    break
            self.s.cancel(rid)
            msg, events = self.s.response(rid)
        self.assertEqual(msg["error"]["code"], "CANCELLED")

    def test_image_file_cannot_be_imported_as_a_live_radio(self):
        msg, _ = self.s.call("decode", {"model": self.MODEL, "imageB64": b64(b"not a snapshot")})
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE")
        bad = b"SQKLIVE1\n" + json.dumps({"format": "squawk-chirp-live-snapshot", "version": 1, "model": "Kenwood_TM-D710", "memories": []}).encode()
        msg, _ = self.s.call("decode", {"model": self.MODEL, "imageB64": b64(bad)})
        self.assertEqual(msg["error"]["code"], "INVALID_IMAGE", "snapshot from another model is refused")



INVENTORY = HERE.parent.parent / "docs" / "compatibility" / "chirp-inventory-86e9d31.json"


@unittest.skipUnless(HAVE_SETUP and INVENTORY.is_file(), SKIP_MSG)
class LiveDriversOfflineSweep(unittest.TestCase):
    """Every CHIRP live-mode driver: synthetic one-memory snapshot -> decode -> verified
    rename -> CHIRP CSV export. Proves Squawk's offline live path for each driver's
    features/validation; NOT its serial protocol (only TM-V71 is emulated)."""

    def test_every_live_driver(self):
        models = [m["id"] for m in json.loads(INVENTORY.read_text())["models"] if m["kind"] == "live"]
        self.assertEqual(len(models), 36)
        s = Session()
        results, problems = {}, []
        try:
            for model in models:
                feats = s.ok("capabilities", {"model": model})[0]["features"]
                lo = feats["memoryBounds"][0]
                bands = feats["validBands"] or [[144000000, 148000000]]
                freq = next((f for f in (146500000, 446000000, 14200000) if any(a <= f <= b for a, b in bands)),
                            -(-bands[0][0] // 25000) * 25000)
                mode = "FM" if "FM" in feats["validModes"] else feats["validModes"][0]
                view = {"number": lo, "empty": False, "freqHz": freq, "duplex": "", "offsetHz": 0, "name": "SQK",
                        "mode": mode, "tmode": "", "rtone": 88.5, "ctone": 88.5, "dtcs": 23, "rxDtcs": 23,
                        "dtcsPolarity": "NN", "crossMode": "Tone->Tone", "power": None, "skip": "", "tuningStep": 0.0,
                        "extra": {}}
                snap = b64(b"SQKLIVE1\n" + json.dumps({"format": "squawk-chirp-live-snapshot", "version": 1, "model": model,
                                                      "memories": [view]}).encode())
                row = {}
                msg, _ = s.call("decode", {"model": model, "imageB64": snap})
                if not msg["ok"]:
                    problems.append((model, "decode", msg["error"])); continue
                chans, unmapped = msg["result"]["profile"]["channels"], msg["result"]["unmapped"]
                row["decoded"] = "channel" if chans else ("unmapped: " + unmapped[0]["reason"] if unmapped else "empty")
                if chans:
                    ch = dict(chans[0], name="SQK2")
                    msg, _ = s.call("encode", {"model": model, "imageB64": snap, "set": [ch], "erase": []})
                    if not msg["ok"]:
                        problems.append((model, "encode", msg["error"])); continue
                    errs = [m["text"] for m in msg["result"]["messages"] if m["level"] == "error"]
                    row["rename"] = "ok" if not errs else "blocked: " + errs[0][:60]
                msg, _ = s.call("export_image", {"model": model, "imageB64": snap})
                if not msg["ok"]:
                    problems.append((model, "export", msg["error"])); continue
                csv, _ = s.call("decode", {"model": "Generic_CSV", "imageB64": msg["result"]["imageB64"]})
                row["csvExport"] = "ok" if csv["ok"] else "csv-unreadable: " + csv["error"]["code"]
                results[model] = row
        finally:
            s.close()
        out = os.environ.get("SQUAWK_LIVE_OUT")
        if out:
            with open(out, "w") as fh:
                json.dump({"results": results, "problems": problems}, fh, indent=1)
        self.assertEqual(problems, [], "worker errors on live drivers")
        self.assertTrue(all(r.get("csvExport") == "ok" for r in results.values()), results)


if __name__ == "__main__":
    unittest.main()


@unittest.skipUnless(HAVE_SETUP, SKIP_MSG)
class WriteAndModelCheckTests(unittest.TestCase):
    """write_image and the wrong-model check over a real pty with the TEST-ONLY emulator.

    CHIRP ships no BF-F8HP test image, so a synthetic one is made from CHIRP's public UV-5R
    image with the firmware string a real BF-F8HP reports ("N5R340BF8HP-1", recorded in the
    first supervised hardware test). CHIRP tells these models apart by that string.
    """

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="squawk-f8hp-")
        raw = (IMAGES / "Baofeng_UV-5R.img").read_bytes()[:0x1948]
        start, stop = 0x1838, 0x1846  # _fw_ver_file_start/_stop of the uv5r driver
        f8hp = raw[:start] + b"N5R340BF8HP-1 " + raw[stop:]
        cls.image = pathlib.Path(cls.tmp) / "synthetic-BF-F8HP.img"
        cls.image.write_bytes(f8hp)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def setUp(self):
        self.s = Session()

    def tearDown(self):
        self.s.close()

    def read(self, port, model=F8HP, **extra):
        return self.s.call("read_image", dict({"port": port, "expectedModel": model}, **extra), 60)

    def candidate(self, base_b64):
        dec = self.s.ok("decode", {"model": F8HP, "imageB64": base_b64})[0]
        ch = next(c for c in dec["profile"]["channels"] if c["name"])
        edited = dict(ch, name=(ch["name"][:5] + "ZQ")[:7])
        return self.s.ok("encode", {"model": F8HP, "imageB64": base_b64, "set": [edited], "erase": []})[0]

    def test_wrong_model_read_is_refused_unless_overridden(self):
        with UV5REmulator(self.image) as emu:
            msg, _ = self.read(emu.path, model=UV5R)
            self.assertEqual(msg["error"]["code"], "WRONG_MODEL", msg)
            self.assertIn("BF-F8HP", msg["error"]["message"])
            msg, _ = self.read(emu.path, model=UV5R, allowModelMismatch=True)
        self.assertTrue(msg["ok"], msg)
        self.assertEqual(msg["result"]["identity"]["modelConflict"], [F8HP])
        with UV5REmulator(self.image) as emu:
            msg, _ = self.read(emu.path)
        self.assertTrue(msg["ok"], msg)
        self.assertIsNone(msg["result"]["identity"]["modelConflict"])

    def test_decode_reports_a_model_conflict(self):
        data = b64(self.image.read_bytes())
        self.assertEqual(self.s.ok("decode", {"model": UV5R, "imageB64": data})[0]["modelConflict"], [F8HP])
        self.assertIsNone(self.s.ok("decode", {"model": F8HP, "imageB64": data})[0]["modelConflict"])

    def test_write_then_read_back_equals_the_candidate(self):
        with UV5REmulator(self.image, accept_writes=True) as emu:
            msg, _ = self.read(emu.path)
            self.assertTrue(msg["ok"], msg)
            base = base64.b64decode(msg["result"]["imageB64"])
            enc = self.candidate(msg["result"]["imageB64"])
            cand = base64.b64decode(enc["imageB64"])
            self.assertNotEqual(cand, base)
            res, events = self.s.call("write_image", {"port": emu.path, "expectedModel": F8HP, "imageB64": enc["imageB64"],
                                                       "expectedSha256": sha(cand)}, 120)
            self.assertTrue(res["ok"], res)
            self.assertTrue(any((e.get("data") or {}).get("stage") == "writing" for e in events))
            self.assertEqual(emu.image(), cand, "the radio now holds exactly the candidate")
            back, _ = self.read(emu.path)
        self.assertEqual(base64.b64decode(back["result"]["imageB64"]), cand)

    def test_write_refusals_happen_before_the_port_is_opened(self):
        data = self.image.read_bytes()
        with UV5REmulator(self.image, accept_writes=True) as emu:
            res, _ = self.s.call("write_image", {"port": emu.path, "expectedModel": UV5R, "imageB64": b64(data), "expectedSha256": sha(data)}, 60)
            self.assertEqual(res["error"]["code"], "WRONG_MODEL")
            res, _ = self.s.call("write_image", {"port": emu.path, "expectedModel": F8HP, "imageB64": b64(data), "expectedSha256": "0" * 64}, 60)
            self.assertEqual(res["error"]["code"], "INVALID_IMAGE")
            self.assertEqual((emu.blocks_served, emu.blocks_written), (0, 0), "the radio was never contacted")

    def test_radio_that_refuses_uploads_reports_nothing_written(self):
        data = self.image.read_bytes()
        with UV5REmulator(self.image) as emu:  # accept_writes=False: blocks are never acked
            res, _ = self.s.call("write_image", {"port": emu.path, "expectedModel": F8HP, "imageB64": b64(data), "expectedSha256": sha(data)}, 120)
        self.assertEqual(res["error"]["code"], "DISCONNECTED")
        self.assertIn("nothing was written", res["error"]["message"])

    def test_cable_pull_mid_write_says_partly_written(self):
        data = self.image.read_bytes()
        with UV5REmulator(self.image, fault="pull-write", after=40, accept_writes=True) as emu:
            res, _ = self.s.call("write_image", {"port": emu.path, "expectedModel": F8HP, "imageB64": b64(data), "expectedSha256": sha(data)}, 120)
        self.assertEqual(res["error"]["code"], "DISCONNECTED")
        self.assertIn("partly written", res["error"]["message"])
        self.assertNotIn("/dev/", res["error"]["message"])


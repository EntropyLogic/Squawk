"""Tests for the protocol v1 simulator worker. No hardware, ports or network."""
import ast
import base64
import hashlib
import json
import pathlib
import subprocess
import sys
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
WORKER = HERE / "sim" / "sim_worker.py"
FORBIDDEN_IMPORTS = {"serial", "usb", "socket", "urllib", "http", "requests", "ctypes", "hid", "subprocess"}


class SimSession:
    def __init__(self, fault="none", delay="0.001"):
        self.proc = subprocess.Popen([sys.executable, "-I", str(WORKER), "--fault", fault, "--delay", delay],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.n = 0

    def send(self, method, params=None, rid=None):
        self.n += 1
        rid = rid or f"t{self.n}"
        self.proc.stdin.write(json.dumps({"v": 1, "id": rid, "method": method, "params": params or {}}) + "\n")
        self.proc.stdin.flush()
        return rid

    def until_response(self, timeout=10):
        deadline = time.monotonic() + timeout
        events = []
        while time.monotonic() < deadline:
            line = self.proc.stdout.readline()
            if not line:
                return None, events
            msg = json.loads(line)
            if "event" in msg:
                events.append(msg)
                continue
            return msg, events
        raise AssertionError("timed out")

    def close(self, kill=False):
        if kill:
            self.proc.kill()
        try:
            self.proc.stdin.close()
        except BrokenPipeError:
            pass
        self.proc.wait(timeout=5)
        self.proc.stdout.close()


class SimWorkerTests(unittest.TestCase):
    def test_source_imports_no_device_or_network_modules(self):
        tree = ast.parse(WORKER.read_text())
        names = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                names.update(a.name.split(".")[0] for a in node.names)
            elif isinstance(node, ast.ImportFrom):
                names.add((node.module or "").split(".")[0])
        self.assertFalse(names & FORBIDDEN_IMPORTS, names & FORBIDDEN_IMPORTS)

    def test_hello_read_decode_round_trip(self):
        s = SimSession()
        try:
            s.send("hello")
            hello, _ = s.until_response()
            self.assertEqual(hello["result"]["contractVersion"], 1)
            self.assertTrue(hello["result"]["simulated"])
            self.assertNotIn("write", hello["result"]["methods"])
            s.send("capabilities", {"model": "SIM-UV1"})
            caps, _ = s.until_response()
            for key in ("write", "firmware", "transmit"):
                self.assertEqual(caps["result"][key], "disabled")
            s.send("read_image", {"port": "sim://0", "expectedModel": "SIM-UV1"})
            read, events = s.until_response()
            self.assertTrue(read["ok"])
            self.assertEqual(len(events), 16)
            image = base64.b64decode(read["result"]["imageB64"])
            self.assertEqual(len(image), 4096)
            self.assertEqual(hashlib.sha256(image).hexdigest(), read["result"]["sha256"])
            s.send("decode", {"model": "SIM-UV1", "imageB64": read["result"]["imageB64"]})
            dec, _ = s.until_response()
            profile = dec["result"]["profile"]
            self.assertEqual(len(profile["channels"]), 5)
            self.assertTrue(all(c["txMHz"] is None for c in profile["channels"]))
            self.assertEqual(profile["channels"][0]["rxMHz"], 146.52)
            self.assertEqual(dec["result"]["opaque"]["bytes"], 4096 - 2472)
        finally:
            s.close()

    def test_write_like_methods_are_unsupported(self):
        s = SimSession()
        try:
            for method in ("write", "upload", "flash_firmware", "transmit"):
                s.send(method, {})
                resp, _ = s.until_response()
                self.assertEqual(resp["error"]["code"], "UNSUPPORTED")
        finally:
            s.close()

    def test_cancel_stops_a_slow_read(self):
        s = SimSession(fault="slow")
        try:
            rid = s.send("read_image", {"port": "sim://0"})
            time.sleep(0.3)
            s.proc.stdin.write(json.dumps({"v": 1, "id": "c1", "method": "cancel", "params": {"target": rid}}) + "\n")
            s.proc.stdin.flush()
            resp, events = s.until_response()
            self.assertEqual(resp["error"]["code"], "CANCELLED")
            self.assertLess(len(events), 16)
        finally:
            s.close()

    def test_fault_modes_behave_as_documented(self):
        cases = {
            "disconnect": lambda r: r["error"]["code"] == "DISCONNECTED",
            "partial": lambda r: r["result"]["size"] == 3000,
            "corrupt-hash": lambda r: hashlib.sha256(base64.b64decode(r["result"]["imageB64"])).hexdigest() != r["result"]["sha256"],
            "wrong-model": lambda r: r["result"]["identity"]["model"] == "SIM-UV2",
            "spoof-code": lambda r: r["error"]["code"] == "TIMEOUT",
            "crash": lambda r: r is None,
        }
        for fault, check in cases.items():
            with self.subTest(fault=fault):
                s = SimSession(fault=fault)
                try:
                    s.send("read_image", {"port": "sim://0"})
                    resp, _ = s.until_response()
                    self.assertTrue(check(resp), resp)
                finally:
                    s.close(kill=True)

    def test_dump_image_is_deterministic(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            a, b = pathlib.Path(d, "a.img"), pathlib.Path(d, "b.img")
            for p in (a, b):
                subprocess.check_call([sys.executable, "-I", str(WORKER), "--dump-image", str(p)], timeout=10)
            self.assertEqual(a.read_bytes(), b.read_bytes())
            self.assertEqual(len(a.read_bytes()), 4096)


if __name__ == "__main__":
    unittest.main()

"""Offline smoke tests for optional backend probes; no device access."""
import json
import pathlib
import subprocess
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent

class ProbeTests(unittest.TestCase):
    def test_probes_are_noninvasive_and_json(self):
        for name in ("chirp", "qdmr", "sdrpp", "ai"):
            with self.subTest(adapter=name):
                output = subprocess.check_output([sys.executable, str(HERE / name / "probe.py")], text=True, timeout=10)
                status = json.loads(output)
                self.assertTrue(status["safe_probe"])
                self.assertFalse(status.get("hardware_write_enabled", False))
                self.assertFalse(status.get("transmit_enabled", False))
                self.assertFalse(status.get("hardware_tools_enabled", False))

if __name__ == "__main__": unittest.main()

"""Offline tests for the optional backend probes; no device access, no upstream tools needed.

Stub executables below replay output captured from real upstream tools during the
Phase 0 spike (docs/evidence/phase-0/spikes/). They prove parsing and argument
discipline only; they are not evidence that any upstream tool works.
"""
import ast
import json
import os
import pathlib
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest

HERE = pathlib.Path(__file__).resolve().parent
PROBES = ("chirp", "qdmr", "sdrpp", "ai")
# The only arguments any probe may pass to an external executable.
ALLOWED_EXEC_ARGS = {"--version", "--info"}

SOAPY_INFO_CAPTURE = textwrap.dedent("""\
    ######################################################
    ##     Soapy SDR -- the SDR abstraction library     ##
    ######################################################

    Lib Version: v0.9.0-release
    API Version: v0.9.0
    ABI Version: v0.9
    Install root: /opt/homebrew
    Search path:  /opt/homebrew/lib/SoapySDR/modules0.9
    Module found: /opt/homebrew/lib/SoapySDR/modules0.9/librtlsdrSupport.so (0.3.4)
    Available factories... rtlsdr
    """)


def run_probe(name, env=None, timeout=15):
    output = subprocess.check_output([sys.executable, str(HERE / name / "probe.py")],
                                     text=True, timeout=timeout, env=env, stdin=subprocess.DEVNULL)
    return json.loads(output)


def make_stub(directory, name, body):
    """Create an executable Python stub that logs its argv then runs ``body``."""
    path = pathlib.Path(directory) / name
    log = pathlib.Path(directory) / f"{name}.argv.json"
    path.write_text(f"#!{sys.executable}\nimport json, sys, time\n"
                    f"open({str(log)!r}, 'a').write(json.dumps(sys.argv[1:]) + '\\n')\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return log


def logged_calls(log):
    if not log.exists():
        return []
    return [json.loads(line) for line in log.read_text().splitlines() if line.strip()]


class ProbeSafetyTests(unittest.TestCase):
    def test_probes_are_noninvasive_and_json(self):
        for name in PROBES:
            with self.subTest(adapter=name):
                status = run_probe(name)
                self.assertTrue(status["safe_probe"])
                self.assertFalse(status.get("hardware_write_enabled", False))
                self.assertFalse(status.get("transmit_enabled", False))
                self.assertFalse(status.get("hardware_tools_enabled", False))
                self.assertEqual(status["probe_version"], 3 if name == "chirp" else 2)

    def test_probes_succeed_with_no_tools_installed(self):
        with tempfile.TemporaryDirectory() as empty_bin, tempfile.TemporaryDirectory() as home:
            env = {"PATH": empty_bin, "HOME": home}
            self.assertFalse(run_probe("chirp", env)["chirpc_on_path"])
            self.assertFalse(run_probe("qdmr", env)["dmrconf_on_path"])
            sdr = run_probe("sdrpp", env)
            self.assertFalse(sdr["soapysdr_util_on_path"])
            self.assertIsNone(sdr["soapysdr"])
            self.assertFalse(sdr["device_enumeration_performed"])
            self.assertFalse(run_probe("ai", env)["ollama_on_path"])

    def test_probes_write_nothing_to_home(self):
        # CHIRP creates $HOME/.chirp on import and redirects output into it when run
        # without a TTY; the probe must never trigger either behaviour.
        with tempfile.TemporaryDirectory() as home:
            env = dict(os.environ, HOME=home)
            for name in PROBES:
                run_probe(name, env)
            self.assertEqual(sorted(os.listdir(home)), [])

    def test_probe_subprocess_arguments_are_allowlisted(self):
        for name in PROBES:
            with self.subTest(adapter=name):
                source = (HERE / name / "probe.py").read_text()
                self.assertNotIn("shell=True", source)
                self.assertNotIn("os.system", source)
                for node in ast.walk(ast.parse(source)):
                    if isinstance(node, ast.Call) and getattr(node.func, "attr", "") in {
                            "run", "Popen", "call", "check_call", "check_output"}:
                        self.assertTrue(node.args and isinstance(node.args[0], ast.List),
                                        "subprocess calls must use literal list arguments")
                        literals = {elt.value for elt in node.args[0].elts
                                    if isinstance(elt, ast.Constant) and isinstance(elt.value, str)}
                        self.assertTrue(literals <= ALLOWED_EXEC_ARGS, literals)

    def test_ai_probe_only_targets_loopback(self):
        source = (HERE / "ai" / "probe.py").read_text()
        urls = {node.value for node in ast.walk(ast.parse(source))
                if isinstance(node, ast.Constant) and isinstance(node.value, str)
                and node.value.startswith(("http://", "https://"))}
        self.assertEqual(urls, {"http://127.0.0.1:11434/api/version"})
        self.assertIn("ProxyHandler({})", source)


class ChirpProbeTests(unittest.TestCase):
    def _probe_with_package(self, files):
        with tempfile.TemporaryDirectory() as site, tempfile.TemporaryDirectory() as home:
            pkg = pathlib.Path(site) / "chirp"
            pkg.mkdir()
            marker = pathlib.Path(site) / "init-executed"
            (pkg / "__init__.py").write_text(f"open({str(marker)!r}, 'w').write('x')\n")
            for rel in files:
                target = pkg / rel
                if rel.endswith("/"):
                    target.mkdir()
                else:
                    target.write_text("")
            status = run_probe("chirp", dict(os.environ, PYTHONPATH=site, HOME=home))
            self.assertFalse(marker.exists(), "probe must not execute the chirp package")
            return status

    def test_unrelated_pypi_chirp_is_not_reported_as_installed(self):
        status = self._probe_with_package(["core.py"])
        self.assertTrue(status["python_package_named_chirp_found"])
        self.assertFalse(status["is_upstream_kk7ds_chirp"])
        self.assertFalse(status["installed"])

    def test_upstream_layout_detected_without_import(self):
        status = self._probe_with_package(["chirp_common.py", "drivers/"])
        self.assertTrue(status["is_upstream_kk7ds_chirp"])
        self.assertFalse(status["chirpc_executed"])

    def test_squawk_setup_detected_by_files_only(self):
        commit = "86e9d31cd34f2caaf2a63e064810e2a9e52b1645"
        with tempfile.TemporaryDirectory() as base, tempfile.TemporaryDirectory() as home:
            root = pathlib.Path(base) / commit
            (root / "src" / "chirp" / "drivers").mkdir(parents=True)
            (root / "src" / "chirp" / "chirp_common.py").write_text("raise SystemExit('must not run')\n")
            (root / "src" / "SQUAWK_PIN").write_text(commit)
            (root / "venv" / "bin").mkdir(parents=True)
            marker = pathlib.Path(home) / "python-executed"
            fake_python = root / "venv" / "bin" / "python"
            fake_python.write_text(f"#!/bin/sh\ntouch {marker}\n")
            fake_python.chmod(0o755)
            status = run_probe("chirp", dict(os.environ, SQUAWK_CHIRP_HOME=base, HOME=home))
            self.assertTrue(status["squawk_setup"]["present"])
            self.assertTrue(status["squawk_setup"]["worker_python_present"])
            self.assertTrue(status["installed"])
            self.assertFalse(marker.exists(), "probe must not execute the worker interpreter")

    def test_squawk_setup_with_wrong_pin_is_not_present(self):
        with tempfile.TemporaryDirectory() as base, tempfile.TemporaryDirectory() as home:
            root = pathlib.Path(base) / "86e9d31cd34f2caaf2a63e064810e2a9e52b1645" / "src"
            (root / "chirp" / "drivers").mkdir(parents=True)
            (root / "chirp" / "chirp_common.py").write_text("")
            (root / "SQUAWK_PIN").write_text("0" * 40)
            status = run_probe("chirp", dict(os.environ, SQUAWK_CHIRP_HOME=base, HOME=home))
            self.assertFalse(status["squawk_setup"]["present"])
            self.assertFalse(status["squawk_setup"]["pin_matches"])


class StubbedToolTests(unittest.TestCase):
    def test_dmrconf_version_parsed_and_only_version_flag_used(self):
        with tempfile.TemporaryDirectory() as bindir:
            log = make_stub(bindir, "dmrconf", "print('dmrconf 0.15.1')\n")
            status = run_probe("qdmr", dict(os.environ, PATH=bindir))
            self.assertEqual(status["version"], "0.15.1")
            self.assertEqual(logged_calls(log), [["--version"]])

    def test_hanging_dmrconf_is_bounded_by_timeout(self):
        with tempfile.TemporaryDirectory() as bindir:
            make_stub(bindir, "dmrconf", "time.sleep(60)\n")
            started = time.monotonic()
            status = run_probe("qdmr", dict(os.environ, PATH=bindir), timeout=20)
            self.assertLess(time.monotonic() - started, 12)
            self.assertIsNone(status["version"])
            self.assertIn("TimeoutExpired", status["version_error"])

    def test_soapysdr_info_parsed_without_device_enumeration(self):
        with tempfile.TemporaryDirectory() as bindir:
            log = make_stub(bindir, "SoapySDRUtil", f"sys.stdout.write({SOAPY_INFO_CAPTURE!r})\n")
            status = run_probe("sdrpp", dict(os.environ, PATH=bindir))
            soapy = status["soapysdr"]
            self.assertEqual(soapy["lib_version"], "v0.9.0-release")
            self.assertEqual(soapy["api_version"], "v0.9.0")
            self.assertEqual(soapy["factories"], ["rtlsdr"])
            self.assertEqual(soapy["modules"], [{"module": "librtlsdrSupport", "version": "0.3.4"}])
            self.assertEqual(logged_calls(log), [["--info"]])
            self.assertFalse(status["device_enumeration_performed"])


if __name__ == "__main__":
    unittest.main()

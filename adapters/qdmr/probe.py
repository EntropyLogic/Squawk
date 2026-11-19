#!/usr/bin/env python3
"""Read-only QDMR / dmrconf dependency probe (Phase 0).

Never touches hardware. The only command ever executed is ``dmrconf --version``
(Qt's built-in version option, which prints and exits before any device code
runs), with a 5 s timeout, list arguments and stdin closed. Commands such as
``detect``, ``read``, ``write``, ``info`` or ``--list-radios`` are deliberately not
run here: device enumeration belongs to a future ``discover()`` behind the Rust
policy gate. See docs/evidence/phase-0/spikes/qdmr.md.
"""
import json
import os
import re
import shutil
import subprocess

PROBE_VERSION = 2
TIMEOUT_S = 5
# Locations observed or documented for macOS; Linux/Windows rely on PATH.
CANDIDATES = (
    "/opt/homebrew/bin/dmrconf",          # Homebrew (Apple Silicon) formula qdmr
    "/usr/local/bin/dmrconf",             # Homebrew (Intel) / manual install
    "/Applications/qdmr.app/Contents/MacOS/dmrconf",
)
VERSION_RE = re.compile(r"\b(\d+\.\d+(?:\.\d+)?)\b")


def find_dmrconf():
    on_path = shutil.which("dmrconf")
    if on_path:
        return on_path, "PATH"
    for candidate in CANDIDATES:
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate, "known-location"
    return None, None


def read_version(binary):
    env = dict(os.environ, QT_QPA_PLATFORM="offscreen")
    try:
        result = subprocess.run([binary, "--version"], capture_output=True, text=True,
                                timeout=TIMEOUT_S, stdin=subprocess.DEVNULL, env=env, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return None, f"version check failed: {type(exc).__name__}"
    match = VERSION_RE.search((result.stdout or "") + (result.stderr or ""))
    if result.returncode != 0 or not match:
        return None, f"unrecognised --version output (exit {result.returncode})"
    return match.group(1), None


def main():
    binary, found_via = find_dmrconf()
    version, version_error = (read_version(binary) if binary else (None, None))
    status = {
        "adapter": "qdmr",
        "probe_version": PROBE_VERSION,
        "dmrconf_on_path": shutil.which("dmrconf") is not None,
        "dmrconf_found": binary is not None,
        "dmrconf_found_via": found_via,
        "qdmr_on_path": shutil.which("qdmr") is not None,
        "version": version,
        "version_error": version_error,
        "commands_executed": ["--version"] if binary else [],
        "hardware_write_enabled": False,
        "safe_probe": True,
    }
    print(json.dumps(status, indent=2))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Read-only SDR++ / SoapySDR dependency probe (Phase 0).

Never opens or enumerates SDR devices and never samples or transmits RF.

* SDR++ is NOT executed (it is a GUI app; the macOS nightly is ad-hoc signed and
  rejected by Gatekeeper). Only the bundle's Info.plist is read.
* ``SoapySDRUtil --info`` is the only command executed: it reports library and
  module versions without enumerating hardware. ``--find``/``--probe`` (device
  discovery) and the rtl-sdr tools (which open devices) are never run here.
See docs/evidence/phase-0/spikes/sdrpp-soapysdr.md.
"""
import json
import os
import plistlib
import re
import shutil
import subprocess

PROBE_VERSION = 2
TIMEOUT_S = 5
SDRPP_BUNDLES = ("/Applications/SDR++.app",)


def sdrpp_bundle_version():
    for bundle in SDRPP_BUNDLES:
        plist = os.path.join(bundle, "Contents", "Info.plist")
        if os.path.isfile(plist):
            try:
                with open(plist, "rb") as handle:
                    info = plistlib.load(handle)
            except (OSError, plistlib.InvalidFileException, ValueError):
                return bundle, None
            version = info.get("CFBundleVersion") or info.get("CFBundleShortVersionString")
            return bundle, str(version) if version else None
    return None, None


def soapy_info(binary):
    try:
        result = subprocess.run([binary, "--info"], capture_output=True, text=True,
                                timeout=TIMEOUT_S, stdin=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"error": f"--info failed: {type(exc).__name__}"}
    text = (result.stdout or "") + (result.stderr or "")
    lib = re.search(r"Lib Version:\s*(\S+)", text)
    api = re.search(r"API Version:\s*(\S+)", text)
    factories = re.search(r"Available factories\.\.\.\s*(.*)", text)
    modules = re.findall(r"Module found:\s*\S*?([A-Za-z0-9_]+Support)\.\w+\s*\(([^)]*)\)", text)
    return {
        "exit_code": result.returncode,
        "lib_version": lib.group(1) if lib else None,
        "api_version": api.group(1) if api else None,
        "factories": [f.strip() for f in factories.group(1).split(",") if f.strip()] if factories else [],
        "modules": [{"module": name, "version": version} for name, version in modules],
    }


def main():
    bundle, bundle_version = sdrpp_bundle_version()
    soapy = shutil.which("SoapySDRUtil")
    status = {
        "adapter": "sdrpp",
        "probe_version": PROBE_VERSION,
        "sdrpp_on_path": shutil.which("sdrpp") is not None,
        "sdrpp_bundle_found": bundle is not None,
        "sdrpp_bundle_version": bundle_version,
        "sdrpp_executed": False,
        "soapysdr_util_on_path": soapy is not None,
        "soapysdr": soapy_info(soapy) if soapy else None,
        "rtl_sdr_tools_on_path": shutil.which("rtl_test") is not None,
        "device_enumeration_performed": False,
        "receiver_running": False,
        "transmit_enabled": False,
        "safe_probe": True,
    }
    print(json.dumps(status, indent=2))


if __name__ == "__main__":
    main()

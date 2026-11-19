#!/usr/bin/env python3
"""Read-only dependency probe. Does not open SDR devices or sample signals."""
import json
import shutil
print(json.dumps({"adapter": "sdrpp", "sdrpp_on_path": shutil.which("sdrpp") is not None,
                  "soapysdr_util_on_path": shutil.which("SoapySDRUtil") is not None,
                  "receiver_running": False, "transmit_enabled": False, "safe_probe": True}, indent=2))

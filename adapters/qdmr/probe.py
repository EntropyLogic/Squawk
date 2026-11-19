#!/usr/bin/env python3
"""Read-only dependency probe. Does not execute dmrconf or touch any hardware."""
import json
import shutil
print(json.dumps({"adapter": "qdmr", "dmrconf_on_path": shutil.which("dmrconf") is not None,
                  "qdmr_on_path": shutil.which("qdmr") is not None,
                  "hardware_write_enabled": False, "safe_probe": True}, indent=2))

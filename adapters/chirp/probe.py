#!/usr/bin/env python3
"""Read-only dependency probe. Does not import CHIRP or touch any hardware."""
import importlib.util
import json
import shutil
print(json.dumps({"adapter": "chirp", "installed": importlib.util.find_spec("chirp") is not None,
                  "chirpc_on_path": shutil.which("chirpc") is not None,
                  "hardware_write_enabled": False, "safe_probe": True}, indent=2))

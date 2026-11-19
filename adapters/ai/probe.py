#!/usr/bin/env python3
"""Read-only dependency probe; does not invoke models or make network requests."""
import json
import shutil
print(json.dumps({"adapter": "ollama", "ollama_on_path": shutil.which("ollama") is not None,
                  "model_invocation_enabled": False, "hardware_tools_enabled": False,
                  "safe_probe": True}, indent=2))

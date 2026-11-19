#!/usr/bin/env python3
"""Read-only Ollama dependency probe (Phase 0).

Never invokes a model. The only network request is ``GET /api/version`` to the
hard-coded loopback address 127.0.0.1:11434 (environment proxies are ignored and
SQUAWK_OLLAMA_URL is deliberately NOT honoured here, so the probe can never be
pointed at a remote host). Model listing is left to the Phase 3 gateway, which
must also filter remote "cloud" models (entries with ``remote_host``); see
docs/evidence/phase-0/spikes/ollama.md.
"""
import json
import shutil
import urllib.error
import urllib.request

PROBE_VERSION = 2
VERSION_URL = "http://127.0.0.1:11434/api/version"
TIMEOUT_S = 2


def local_server_version():
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(VERSION_URL, timeout=TIMEOUT_S) as response:
            if response.status != 200:
                return False, None
            body = response.read(4096)
    except (urllib.error.URLError, OSError, ValueError):
        return False, None
    try:
        version = json.loads(body.decode("utf-8")).get("version")
    except (UnicodeDecodeError, json.JSONDecodeError, AttributeError):
        return True, None
    return True, version if isinstance(version, str) and len(version) < 64 else None


def main():
    reachable, version = local_server_version()
    status = {
        "adapter": "ollama",
        "probe_version": PROBE_VERSION,
        "ollama_on_path": shutil.which("ollama") is not None,
        "local_server_reachable": reachable,
        "server_version": version,
        "endpoint_checked": VERSION_URL,
        "model_invocation_enabled": False,
        "hardware_tools_enabled": False,
        "safe_probe": True,
    }
    print(json.dumps(status, indent=2))


if __name__ == "__main__":
    main()

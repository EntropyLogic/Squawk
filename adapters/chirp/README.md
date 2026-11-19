# CHIRP analog driver integration research

Upstream: https://github.com/kk7ds/chirp (GPL-3.0 `COPYING`; per-file headers are GPL-3.0-or-later or GPL-2.0-or-later). **No radio reads/writes in this starter.**

Phase 0 spike result ([evidence](../../docs/evidence/phase-0/spikes/chirp.md), [ADR-002](../../docs/decisions/ADR-002-chirp-integration.md)): use a **supervised Python worker importing `chirp.directory`/`chirp.drivers`**, not `chirpc`.

Hard-won rules:

- **Do not `pip install chirp`.** That PyPI name is an unrelated project. Pin kk7ds/chirp by commit.
- Run any CHIRP process with `CHIRP_TESTENV=1` and a Squawk-owned `HOME`. Without a TTY, CHIRP otherwise redirects stdout/stderr into `$HOME/.chirp/debug.log`, and importing it creates `$HOME/.chirp`.
- CHIRP `duplex=""` means **simplex (TX on RX)**. Receive-only is `duplex="off"`. Map Squawk `txMHz: null` ⇄ `"off"` only.
- `chirpc` edits in place, mis-scales `--set-mem-freq` (it is Hz), and cannot set `off`/`split`. Never use it for edits.
- Never import `chirp.sources` or `chirp.wxui` (they contain network code). Never pass untrusted strings to a subprocess, and never use `shell=True`.
- Never invoke `--upload-mmap`/`sync_out` without an immutable original backup, a human-approved hash-bound transaction, and readback verification.

`probe.py` detects an upstream CHIRP install by package layout without importing or executing it. It never runs `chirpc`.

## Phase 1: CHIRP worker (contract v2)

Spec: [docs/design/CHIRP-WORKER.md](../../docs/design/CHIRP-WORKER.md). Evidence: [docs/evidence/phase-1/chirp-worker.md](../../docs/evidence/phase-1/chirp-worker.md).

| File | Purpose |
|---|---|
| `chirp_worker.py` | Supervised worker: `hello, probe, capabilities, discover, read_image, decode, cancel, list_models, identify_image, encode, export_image`. **No write/upload method**; never calls `sync_out`. `encode` is in-memory only (lossless merge). |
| `requirements.txt` | Hash-pinned runtime deps (`pyserial==3.5` only) |
| `uv5r_emulator.py` | **TEST-ONLY** UV-5R clone-mode emulator on a pseudo-terminal (POSIX); never imported by the worker; refuses uploads |
| `test_chirp_worker.py` | 29 tests: static safety scan, socket guard, `~/.chirp` isolation, decode of 4 upstream images, lossless encode, squelch mapping, pty reads and faults |
| `probe.py` | File-presence probe; detects the Squawk-managed setup without executing it |

Setup and test (CHIRP is user-provisioned, never vendored into this repo):

```sh
scripts/chirp-dev-setup.sh                                   # pinned 86e9d31, SHA-256-verified, venv in ~/.cache/squawk/chirp
python3 -m unittest discover -s adapters/chirp -p "test_*.py" -v
```

The supervisor launches the worker as `<setup>/venv/bin/python -I -B adapters/chirp/chirp_worker.py --chirp-src <setup>/src`, with a scrubbed environment and `HOME` set to a session temp dir. The worker additionally pins CHIRP's config dir to its own private temp dir, so `~/.chirp` is never touched. It also blocks sockets before CHIRP is imported and reserves stdout for protocol frames.

Hardware: none was tested. `read_image` against a real radio is **unverified**; only the pty emulator has exercised the serial path.

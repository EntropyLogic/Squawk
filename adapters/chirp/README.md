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

# QDMR worker (adapter contract v3)

Upstream: https://github.com/hmatuschek/qdmr (GPL-3.0-or-later). `dmrconf` is its CLI. Squawk runs the Homebrew build (`brew install qdmr`, 0.15.1) as a separate process; no QDMR source is vendored.

Specification: [docs/design/QDMR-WORKER.md](../../docs/design/QDMR-WORKER.md). Evidence: [docs/evidence/phase-2/qdmr-worker.md](../../docs/evidence/phase-2/qdmr-worker.md) and [qdmr-spike.md](../../docs/evidence/phase-2/qdmr-spike.md).

## Status

- **Offline (no radio):** decode, encode_profile (lossless merge), export, identify and list_models run against real `dmrconf` 0.15.1 for all 26 radio keys. Golden tests cover `gd77`, `opengd77`, `d878uv`, `uv390`, `dm1701` and `dm32uv`.
- **read_image is experimental and untested on hardware.** No radio has been read or verified with Squawk. Physical acceptance gates are **blocked**, not passed.
- **There is no write method.** The worker refuses every `dmrconf` command except `encode`, `decode` and `read`, plus `--version` and `--list-radios`, before it runs anything.

## Files

| File | Purpose |
|---|---|
| `qdmr_worker.py` | Contract v3 worker (stdio, line-delimited JSON) |
| `test_qdmr_worker.py` | Tests against real `dmrconf` (no hardware) |
| `requirements.txt` | Hash-pinned PyYAML 6.0.3 wheels (CPython 3.12 to 3.14, macOS and Linux) |
| `probe.py` | Non-invasive probe: runs only `dmrconf --version` |
| `../../scripts/qdmr-dev-setup.sh` | Creates the venv and records the `dmrconf` path and version |
| `../../tests/fixtures/qdmr/*.yaml` | Squawk-authored QDMR codeplugs (fictional data, GPL-3.0-only) |

## Setup and tests

```sh
scripts/qdmr-dev-setup.sh          # venv in ${SQUAWK_QDMR_HOME:-~/.cache/squawk/qdmr}, writes DMRCONF
~/.cache/squawk/qdmr/venv/bin/python -B -m unittest discover -s adapters/qdmr -p "test_*.py" -v
```

The tests skip only when that setup is absent. Set `SQUAWK_QDMR_DRIFT_OUT=<file>` to write the per-radio no-op drift table.

## Launch (Rust supervisor)

```text
<venv>/bin/python -I -B adapters/qdmr/qdmr_worker.py --dmrconf <path from DMRCONF line 1>
```

Use a scrubbed environment with `HOME` set to a per-session directory. The worker runs `dmrconf` as an argv list with:

- `PATH=/usr/bin:/bin`, that `HOME`, `LANG`/`LC_ALL=en_US.UTF-8`, `QT_QPA_PLATFORM=offscreen` and a private `TMPDIR`/working directory;
- stdin closed, 64 KiB of captured output, and its own process group, so cancel or timeout kills it;
- timeouts of 15 s for info, 60 s for encode/decode and 15 min for read.

`hello` refuses (`NOT_INSTALLED`) a missing `dmrconf` or any version other than 0.15.1. `probe` still answers and reports the version it found.

## Behaviour worth knowing

- **Entity views:** `memories` are `{key: "<kind>:<id>", kind, id, data}`.
- **Ids are positional:** `dmrconf` renumbers ids on every decode (`ch1`, `ch2`, … in list order). `encode_profile` maps the candidate's ids back to the profile's ids by position, so the returned views and messages use the ids you sent. After a write and re-read, ids follow the new order.
- **Drift:** every entity that QDMR changes without an edit is reported as an `error` message (`number: -1`), never passed silently. See the evidence for which radios drift.
- **Edits that cannot be stored:** the worker re-decodes the candidate. A change the radio cannot hold is an `error` message, for example a contact on an OpenGD77 channel that has a group list, or an admit criterion on OpenGD77.
- **Kept entries:** entries Squawk cannot represent are listed in `unmapped` and kept byte-for-byte. Examples are DTMF contacts, non-standard CTCSS/DCS, channel names over 32 characters, and scan lists or roaming entries. Profile edits to them are refused.
- **Heartbeats during read:** while `dmrconf read` runs, the worker emits `progress` heartbeats every 2 s (`{done: n, total: n+1, stage: "reading (dmrconf)"}`), so the supervisor's 60 s inactivity timeout does not fire during a long read.

USB VID:PID values (for example the generic STM32 DFU `0483:df11`) are not radio identity. Do not adopt dmrconfig's `MODE="666"` udev rule.

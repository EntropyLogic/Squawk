# Phase 2 evidence: QDMR worker (contract v3), offline

- **Date:** 2026-11-20 · macOS (Darwin 25.5.0) arm64
- **dmrconf:** 0.15.1 from the Homebrew bottle, `/opt/homebrew/bin/dmrconf`, ad-hoc signed
- **Worker venv:** Python 3.14.8 with PyYAML 6.0.3 (hash-pinned wheels)
- **Spec:** [docs/design/QDMR-WORKER.md](../../design/QDMR-WORKER.md). The earlier spike is in [qdmr-spike.md](qdmr-spike.md).

**No radio hardware was used.** `read_image` is **untested on hardware**, and every physical acceptance gate (read, edit, write, readback and recovery on a real radio) is **BLOCKED, not passed**. The worker has no write method.

## Setup

```text
$ scripts/qdmr-dev-setup.sh
SQUAWK_QDMR_HOME=/Users/<user>/.cache/squawk/qdmr
python:   /Users/<user>/.cache/squawk/qdmr/venv/bin/python (3.14.8)
pyyaml:   6.0.3
dmrconf:  /opt/homebrew/bin/dmrconf (0.15.1)
$ cat ~/.cache/squawk/qdmr/DMRCONF
/opt/homebrew/bin/dmrconf
0.15.1
```

## Test run

```text
$ ~/.cache/squawk/qdmr/venv/bin/python -B -m unittest discover -s adapters/qdmr -p "test_*.py" -v
...
test_vendor_blocks_survive_edits (test_qdmr_worker.GoldenDM32UV.test_vendor_blocks_survive_edits) ... ok
----------------------------------------------------------------------
Ran 74 tests in 29.723s

OK
```

**74 tests, 0 failures, 0 skips.** The run includes:

- golden round trips for `gd77`, `opengd77`, `d878uv`, `uv390` and `dm1701`, plus `dm32uv`;
- the no-op drift check, rename, RX-only, vendor-block preservation, delete/add and invalid edits;
- unmapped-entry preservation and hostile YAML;
- the static safety scan and the argv allowlist;
- cancel and heartbeat against a test-only stub `dmrconf`;
- the wrong or missing `dmrconf` version;
- read on a nonexistent device.

The "29.7 s" figure is unittest's monotonic clock. On this run the wall clock showed 488 s because the Mac slept during the run (`pmset sleep 1`); an awake run takes about 30 s. The `__pycache__` directories were removed afterwards.

## Protocol samples (verbatim, trimmed)

```text
hello -> {"contractVersion": 3, "adapter": {"id": "qdmr", "name": "QDMR dmrconf worker", "version": "0.3.0"}, "upstream": {"name": "QDMR dmrconf", "version": "0.15.1", "license": "GPL-3.0-or-later"}, "methods": ["hello", "probe", "capabilities", "discover", "read_image", "decode", "cancel", "list_models", "identify_image", "encode", "export_image", "encode_profile"], "simulated": false}
probe -> {"installed": true, "version": "0.15.1", "details": {"dmrconf": "dmrconf", "dmrconfVersion": "0.15.1", "expected": "0.15.1", "pyyaml": "6.0.3"}}
list_models -> 26 models (0.05s)
encode -> {"code": "UNSUPPORTED", "message": "QDMR codeplugs are edited with encode_profile, not slot-based encode"}
read_image(nonexistent) -> {"code": "DEVICE_NOT_FOUND", "message": "device does not exist; check the cable and discover again"}
decode(alias) -> {"code": "INVALID_IMAGE", "message": "codeplug YAML rejected: YAML anchors are not allowed"}
```

## No-op drift per radio (fixture `tests/fixtures/qdmr/squawk-basic.yaml`)

**YAML base** means `encode_profile` of the fixture YAML with its own decoded profile, so it covers the first QDMR re-encode. **Binary base** means a second `encode_profile` on the binary that the first one produced. Every changed entity was reported as an `error` message; none passed silently.

| Radio | YAML-base entities changed (reported) | Binary-base entities changed | Binary bytes identical |
|---|---|---|---|
| gd77 | none | none | yes |
| opengd77 | none | none | yes |
| d878uv | `settings:` (`anytone.displaySettings.backlightDurationRX: "infinite" -> "239 s"`, `tot: null -> "2010 s"`) | none | yes |
| uv390 | `settings:` (`audio.micGain: 2 -> 1`) and `channel:ch1`–`ch7` (`timeout: !default "" -> "105 s"`) | none | **no**: a timestamp, see below |
| dm1701 | `channel:ch1`–`ch7` (`timeout: !default "" -> "105 s"`) | none | **no**: a timestamp, see below |
| dm32uv | none | none | yes |

- **TYT byte differences are a timestamp, not drift.** Two `dmrconf encode` runs of the same YAML 65 s apart differ in 6 bytes for both `uv390` and `dm1701`: offsets 300–301 (the programming timestamp) and the last 4 bytes (the DFU checksum). The entity views are identical.
- **dm32uv:** the spike's byte difference for `dm32uv`, seen with upstream `minimal.yaml`, did not reproduce with this fixture. The worker would report it as an entity change if it occurred.

Expected message sample (d878uv, YAML base):

```text
error QDMR re-encoding would change settings:, which you did not edit (anytone.displaySettings.backlightDurationRX: "infinite" -> "239 s", tot: null -> "2010 s")
```

## Edits on a binary base (all six radios)

| Edit | Changed entities | Messages |
|---|---|---|
| Rename `SQK DMR TS1` | `channel:ch1` only. Every other key, vendor blocks included, is equal. | none |
| RX-only (`txMHz: null`) | `channel:ch1`; `rxOnly: true` with `txFrequency: 431.9625 MHz` kept. Reverting gives no change. | none |
| DCS polarity and a contact rename | that channel and that contact. `extended`/`anytone`/`openGD77` blocks and `settings:` are unchanged. | none |
| Delete a channel and fix its zone | that channel and that zone. Ids renumbered by `dmrconf` are mapped back. | none |
| Delete a channel still in a zone | none; the base is returned unchanged | `error ... still used by zone:zone1` |
| Add an FM channel and a DMR channel | the two channels and the FM zone | none |
| Invalid edits: CC 16, DMR↔FM, AM, 69.4 Hz, sub-Hz, dangling contact, id clash, all-call ≠ 16777215 | none; the base is returned unchanged | one `error` each |

Timings per call (warm worker, monotonic clock):

| Call | Time |
|---|---|
| `decode` (YAML input) | 0.10–0.11 s |
| `decode` (binary) | 0.05–0.06 s |
| `encode_profile` | 0.14–0.22 s |

The largest image is `uv390`/`dm1701` at 844 093 bytes, about 1.1 MB in base64.

## Radio-format findings (dmrconf 0.15.1)

1. **OpenGD77 radio IDs:** OpenGD77 stores a per-channel DMR ID as a number. On decode, `dmrconf` invents a radio ID named `Unknown ID`, and it drops that ID when the channel using it is deleted. The worker reports this as `error QDMR re-encoding would drop radioId:id2` together with a count error.
2. **OpenGD77 admit and contacts:** OpenGD77 decodes every channel as `admit: Always`. It keeps no TX contact on a channel that has a group list.
3. **GD-77 radio IDs:** GD-77 keeps one radio ID; the fixture's second ID is dropped by the YAML→binary encode.
4. **Name lengths:** `dm32uv` truncates group-list names to 11 characters. Channel names are truncated to 16 characters on the radios tried, for example `"SQK A VERY LONG "`. A Squawk edit that would be truncated is reported as `QDMR would not store … as edited`.
5. **Non-standard tones:** `d878uv` turns CTCSS 69.4 Hz into 62.5 Hz. `uv390` keeps 69.4 Hz; Squawk lists it as `unmapped`. `uv390` and `dm1701` drop DTMF contacts on encode; `d878uv` and `opengd77` keep them.
6. **GD-77 crash:** `dmrconf encode --radio=gd77` **crashes with SIGSEGV (exit 139)** on a codeplug with a DTMF contact (`squawk-unmapped.yaml`). Without the DTMF contact it exits 0. The worker reports `INVALID_IMAGE` (`exit -11`) and keeps serving.
7. **`dmrconf read --device=<pty>`** (manual check, no radio; `d878uv`, `uv390`, `gd77`) exits 255 in under 0.1 s with `No matching USB devices are found`. **0 bytes were sent to the pty**: dmrconf matches USB devices and does not open the path. The worker maps this to `DEVICE_NOT_FOUND`. Which `--device` form a real radio needs is **unverified**.

## Safety checks run

- **Static scan** (`StaticSafetyTests`): no `write-db`, `init-codeplug`, `update-device-clock`, `auto-enable`, `ignore-limits`, `detect`, `encode-db`, `--id` or `--limit` anywhere in the worker source. No `shell=True`, `os.system` or `os.popen`. No string constant that names `write`, `verify` or `info`.
- **Runtime argv allowlist:** 20 forbidden argument vectors are refused before execution.
- **Hostile YAML** gives `INVALID_IMAGE` in under 30 s each, and the worker still answers `hello`. The cases are aliases, anchors, a billion-laughs document, 100-deep nesting, more than 200 000 nodes, 8 MiB+ input, tags on mappings and sequences, `!!python/...` tags, and a non-mapping document.
- **YAML 1.1 traps** stay strings and dump verbatim: `Off`, `yes`, `0123`, `1:20`, and `<<`, which is quoted on output.
- **Cancel:** a cancel during `read_image` against the stub answers `CANCELLED` in under 10 s, the stub's process is gone afterwards, and progress heartbeats arrived (`stage: "reading (dmrconf)"`).

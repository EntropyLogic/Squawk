# Phase 1 evidence: CHIRP worker (contract v2), offline and emulated only

- **Date:** 2026-11-19T23:04:11Z
- **Host:** macOS 26.5.2 (25F84), arm64; system Python 3.14.8; worker venv Python 3.14.8 + pyserial 3.5
- **Upstream:** kk7ds/chirp `86e9d31cd34f2caaf2a63e064810e2a9e52b1645`, tarball SHA-256 `6febc381d65823762fc6d493b75b4d869815ebda38e70d5ece14229d85ba20be` (verified by the setup script before extraction)
- **Hardware attached:** none. The serial path was exercised only against `adapters/chirp/uv5r_emulator.py` on a pseudo-terminal. **Nothing here is evidence that any real radio works.**

## 1. Setup (`scripts/chirp-dev-setup.sh`)

First run (fresh cache) downloaded from codeload.github.com, verified the hash, extracted, wrote `src/SQUAWK_PIN`, created the venv and installed `pyserial==3.5` with `--require-hashes --only-binary=:all:` (wheel SHA-256 `c4451db6ba391ca6ca299fb3ec7bae67a5c55dde170964c7a14ceefec02f2cf0`). Second run (idempotent):

```text
$ scripts/chirp-dev-setup.sh
source: already extracted at /Users/you/.cache/squawk/chirp/86e9d31cd34f2caaf2a63e064810e2a9e52b1645/src
SQUAWK_CHIRP_HOME=/Users/you/.cache/squawk/chirp
chirp source: /Users/you/.cache/squawk/chirp/86e9d31cd34f2caaf2a63e064810e2a9e52b1645/src (pin 86e9d31cd34f2caaf2a63e064810e2a9e52b1645)
python:       /Users/you/.cache/squawk/chirp/86e9d31cd34f2caaf2a63e064810e2a9e52b1645/venv/bin/python (3.14.8)
pyserial:     3.5
```

## 2. Worker behaviour (driven over stdio exactly like the supervisor)

```text
hello 0.040s contractVersion=2
probe (first call, imports drivers) 0.064s details={'python': '3.14.8', 'pyserial': '3.5', 'drivers': 574, 'importSeconds': 0.064}
list_models: 574 models, cloneMode=529
Baofeng_UV-5R.img      Baofeng_UV-5R    size= 6657 sha256=220d85a949bd3370377d411f34d20482ce1513cc0c6b6a632e3722f0db86431c unchanged=True channels= 37 rxOnly= 0 withTX=37 unmapped=0 decode=0.018s
Yaesu_FT-60.img        Yaesu_FT-60      size=28617 sha256=7772619d2b9f689ee5dc7c5a8ec0387555fefa166ec328f7560946229aeba5fa unchanged=True channels= 64 rxOnly= 0 withTX=64 unmapped=0 decode=0.132s
Kenwood_TK-272G.img    Kenwood_TK-272G  size=32768 sha256=5d9e0682edc3b598fc5e94f1064fbb2786797851f1ac9ed3d79c0d597019a627 unchanged=True channels= 17 rxOnly= 0 withTX=17 unmapped=0 decode=0.037s
Alinco_DJ596.img       Alinco_DJ596     size= 4096 sha256=f0e7cd5aeb1cf9b87f5b7449df204e59dfe64f1d5870ca81473b02967ba6c628 unchanged=True channels= 32 rxOnly= 0 withTX=32 unmapped=0 decode=0.011s
UV-5R read over pty: ok=True bytes=6472 (0x1948) equals image[:0x1948]=True sha256=aa8e980117e72f8b5b4d4a28453fbb447f60a9e039108cc2ab5c74db642e960e progress_events=97 blocks_served=104 firmware='Ver  BFB231' elapsed=6.10s
encode(all channels unchanged): sha256=aa8e980117e72f8b5b4d4a28453fbb447f60a9e039108cc2ab5c74db642e960e identical_to_raw=True changed=0 0.035s
```

Notes:

- Driver import is about 0.7 s cold (first smoke run: `importSeconds: 0.683`). It is 0.06 s when bytecode caches already exist in the setup dir; the worker runs with `-B`, so it never writes them.
- Upstream test images were read **in place** from `<setup>/src/tests/images/`. Their SHA-256 is unchanged after decoding, and none was copied into this repository.
- The UV-5R read over the pty runs the real CHIRP `uv5r` driver's `sync_in()` through `pyserial`, opening the pty slave by path with `exclusive=True`. It returns exactly the image's first 0x1948 bytes. Its SHA-256 (`aa8e9801…960e`) equals that of the raw memory stripped of CHIRP metadata.
- `encode` with every decoded channel unchanged returns a byte-identical image (no `set_memory` call is made for unchanged memories).

## 3. Test suite

```text
$ python3 -m unittest discover -s adapters/chirp -p "test_*.py" -v
test_real_home_chirp_dir_untouched (test_chirp_worker.RuntimeGuardTests.test_real_home_chirp_dir_untouched) ... ok
test_socket_guard_active_in_worker_process (test_chirp_worker.RuntimeGuardTests.test_socket_guard_active_in_worker_process) ... ok
test_busy_port (test_chirp_worker.SerialEmulatorTests.test_busy_port) ... ok
test_cable_pull_mid_transfer_is_disconnected (test_chirp_worker.SerialEmulatorTests.test_cable_pull_mid_transfer_is_disconnected) ... ok
test_cancel_mid_read (test_chirp_worker.SerialEmulatorTests.test_cancel_mid_read) ... ok
test_garbage_is_rejected (test_chirp_worker.SerialEmulatorTests.test_garbage_is_rejected) ... ok
test_missing_port (test_chirp_worker.SerialEmulatorTests.test_missing_port) ... ok
test_read_over_pty_matches_upstream_image (test_chirp_worker.SerialEmulatorTests.test_read_over_pty_matches_upstream_image) ... ok
test_silent_radio_is_disconnected (test_chirp_worker.SerialEmulatorTests.test_silent_radio_is_disconnected) ... ok
test_stall_fails_within_seconds (test_chirp_worker.SerialEmulatorTests.test_stall_fails_within_seconds) ... ok
test_wrong_ident_is_invalid_image (test_chirp_worker.SerialEmulatorTests.test_wrong_ident_is_invalid_image) ... ok
test_emulator_refuses_uploads (test_chirp_worker.StaticSafetyTests.test_emulator_refuses_uploads) ... ok
test_methods_list_is_exactly_contract_v2_without_write (test_chirp_worker.StaticSafetyTests.test_methods_list_is_exactly_contract_v2_without_write) ... ok
test_no_forbidden_imports_or_calls (test_chirp_worker.StaticSafetyTests.test_no_forbidden_imports_or_calls) ... ok
test_socket_guard_is_installed_at_module_level_before_any_chirp_import (test_chirp_worker.StaticSafetyTests.test_socket_guard_is_installed_at_module_level_before_any_chirp_import) ... ok
test_decode_rejects_wrong_model_and_garbage (test_chirp_worker.WorkerTests.test_decode_rejects_wrong_model_and_garbage) ... ok
test_decode_upstream_images_read_only (test_chirp_worker.WorkerTests.test_decode_upstream_images_read_only) ... ok
test_discover_lists_without_opening (test_chirp_worker.WorkerTests.test_discover_lists_without_opening) ... ok
test_encode_input_errors (test_chirp_worker.WorkerTests.test_encode_input_errors) ... ok
test_encode_without_changes_is_byte_identical (test_chirp_worker.WorkerTests.test_encode_without_changes_is_byte_identical) ... ok
test_export_image_is_chirp_loadable (test_chirp_worker.WorkerTests.test_export_image_is_chirp_loadable) ... ok
test_hello_and_probe (test_chirp_worker.WorkerTests.test_hello_and_probe) ... ok
test_identify_image_with_and_without_metadata (test_chirp_worker.WorkerTests.test_identify_image_with_and_without_metadata) ... ok
test_list_models_and_capabilities (test_chirp_worker.WorkerTests.test_list_models_and_capabilities) ... ok
test_new_memory_uses_lowest_power_and_erase_empties (test_chirp_worker.WorkerTests.test_new_memory_uses_lowest_power_and_erase_empties) ... ok
test_rename_changes_only_that_memory (test_chirp_worker.WorkerTests.test_rename_changes_only_that_memory) ... ok
test_rx_only_maps_to_duplex_off (test_chirp_worker.WorkerTests.test_rx_only_maps_to_duplex_off) ... ok
test_rx_only_on_radio_without_off_is_an_error_and_leaves_memory_unchanged (test_chirp_worker.WorkerTests.test_rx_only_on_radio_without_off_is_an_error_and_leaves_memory_unchanged) ... ok
test_squelch_round_trips_for_every_supported_mapping (test_chirp_worker.WorkerTests.test_squelch_round_trips_for_every_supported_mapping) ... ok
Ran 29 tests in 33.533s
OK
```

Fault mapping observed (UV-5R emulator):

| Fault | Code | Wall time (idle machine) |
|---|---|---|
| silent radio | `DISCONNECTED` ("no response…") | 8.6 s (driver tries 2 idents with 1 s timeout + 2 s sleep, then 2 blacklist idents) |
| wrong ident (BTECH UV-5X3) | `INVALID_IMAGE` ("did not identify…") | 6.5 s |
| garbage replies | `DISCONNECTED` | 4.6 s |
| stall after 20 blocks | `DISCONNECTED` | 2.4 s |
| cable pull after 20 blocks (master fd closed) | `DISCONNECTED`, port path scrubbed from message | 1.4 s |
| cancel 1.5 s into a read | `CANCELLED` (via `pipe.cancel_read()`) | ~0.1 s after cancel |
| port exclusively locked by another process | `BUSY` | 0.1 s |
| missing port | `DEVICE_NOT_FOUND` | 0.1 s |

During one full run made while other heavy work (a Rust build) was on the CPU, the happy-path pty read took 33 s instead of 6 s. That is because the driver's protocol timing is sleep- and timeout-based, so the tests bound wall time loosely (60 s) and assert correctness rather than speed.

## 4. Safety checks

- **Static AST scan of `chirp_worker.py`:** no imports of `chirp.sources`, `chirp.wxui`, `chirp.cli`, `chirp.bandplan`, `subprocess`, `urllib`, `http`, `requests`, `ctypes` or `uv5r_emulator`. No `.sync_out`, `.upload`, `.system`, `Popen` or `exec`, and no `shell=True`. `METHODS` equals the contract v2 list and has no write method.
- **Runtime:** importing the worker module makes `socket.socket()` and `socket.create_connection()` raise `PermissionError`.
- **Home isolation:** with `HOME` set to a temp dir, `probe`, `decode` and `export_image` created no `.chirp` there. The real `~/.chirp` listing and mtimes were unchanged (on this machine it does not exist before or after).

## 5. Deviations from the spec text (decided here)

- **`chirp.platform` is imported** (not in the spec's allowed list) solely to pin CHIRP's config directory to a worker-private temp dir via `get_platform(basepath=…)`. Without that, any code path that initialises the platform would create `~/.chirp`.
- **A no-op gettext `_` builtin is installed** before importing drivers. CHIRP's UI normally provides it; without it, drivers such as Yaesu FT-450 and VX-6 raise `NameError` (seen in the Phase 0 sweep).
- **Error classification for `read_image`:**
  - `RadioNoContactLikelyK1`/`RadioNoResponse` map to `DISCONNECTED` ("no response").
  - Other `RadioError` before any progress whose text mentions identification maps to `INVALID_IMAGE`; the rest map to `DISCONNECTED`.
  - Open errors: exclusive-lock/EBUSY/EAGAIN map to `BUSY`, ENOENT to `DEVICE_NOT_FOUND`, EACCES/EPERM to `PERMISSION_DENIED`.
- **`identity.model`** is the selected model id. CHIRP drivers verify the radio by their own ident handshake, and a mismatch is reported as `INVALID_IMAGE`; they do not report a model string. `firmwareVersion` is filled only for drivers exposing `_fw_ver_file_start/stop` (the UV-5R family); otherwise it is `null`.
- **Encode input:**
  - malformed `set`/`erase` entries and duplicate slots → `UNSUPPORTED`;
  - unknown model → `INVALID_IMAGE` (for `decode`/`encode`/`export_image`; `capabilities` keeps `UNSUPPORTED`, like the simulator);
  - per-memory problems (non-standard tone, mode M17/DMR, radio lacks `off`/tmode/cross mode) are `error` messages, and the memory is left unchanged;
  - a driver exception during `set_memory`/`erase_memory` restores the pre-mutation image and becomes an `error` message.
- **New memories** in empty slots default to the radio's **lowest** power level, which is safer than CHIRP's driver default.
- **DMR memories** decoded by CHIRP go to `unmapped` (DMR is Phase 2). `TSQL-R`/`DTCS-R`, non-standard tones/DCS codes and modes outside the Squawk set also go to `unmapped`, as do memories the driver cannot decode.
- **Extra fields:** `opaque` also carries `hasSubDevices`. Encode `memories` lists only slots actually changed (`set_memory`/`erase_memory` called), decoded from a fresh driver instance.

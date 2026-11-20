# ADR-002 — CHIRP integration mode (analog)

- **Status:** Accepted for Phase 1 software (worker built and tested offline and over an emulated serial link); hardware validation still pending
- **Date:** 2026-11-19
- **Roadmap decision:** D-002, "Python CHIRP as supervised sidecar vs Python runtime embed"
- **Evidence:** [docs/evidence/phase-0/spikes/chirp.md](../evidence/phase-0/spikes/chirp.md)
- **Pinned upstream for the evidence:** kk7ds/chirp @ `86e9d31cd34f2caaf2a63e064810e2a9e52b1645` (2026-11-18), source tarball SHA-256 `6febc381d65823762fc6d493b75b4d869815ebda38e70d5ece14229d85ba20be`

## Context

Squawk needs CHIRP's analog drivers (574 driver keys at the pinned commit) without reimplementing protocols and without vendoring GPL source prematurely. The adapter contract (`docs/ARCHITECTURE.md`) needs typed, cancellable, time-limited operations with immutable raw backups and machine-checkable results.

## Options considered

1. **Drive `chirpc` as a subprocess.**
2. **Supervised Python worker** that imports `chirp.directory` / `chirp.drivers` and speaks Squawk's versioned JSON-lines protocol on stdio, under the Rust supervisor.
3. **Embed a Python runtime** in the Tauri process (PyO3 or similar).
4. **Reimplement** specific drivers in Rust.

## Observed evidence

- `chirpc` decodes images offline (`--list-mem`, `--get-mem`, `--list-settings` on the upstream UV-5R test image), and read-only commands left the image SHA-256 unchanged.
- `chirpc` is **unsuitable as a programmatic interface**:
  - Its output is human `repr` text (`146.000000split446.000000`), with no JSON.
  - With a non-TTY stdin it silently redirects stdout/stderr into `$HOME/.chirp/debug.log`, truncating it. This happened during the spike.
  - `--version` exits 1.
  - Its edit flags are unsafe: `--set-mem-freq 162.55` stored 160 Hz because of a units bug.
  - A memory it creates defaults to `duplex=""` (simplex, transmits on RX). It cannot set `duplex="off"` (receive-only) or `split`.
  - It saves the image in place at the end of non-exiting paths.
- The Python API works headless without wxPython: `directory.get_radio_by_image`, `get_features()` and `get_memory()` produced structured data (memory bounds, valid duplexes/modes/tmodes, per-memory fields) from the test image, with the hash unchanged. A read-only sweep decoded 363 of 380 upstream test images in 20.9 s with no on-disk changes. The 17 failures are consistent with sub-device/VFO/zone drivers the naive harness ignored.
- CHIRP needs `pyserial, requests, yattag, suds, lark` (+`pywin32` on Windows). The official wheel/app archive is behind a Cloudflare JS challenge, so unattended download fails. The PyPI name `chirp` belongs to an unrelated project.

## Decision (provisional)

Adopt **option 2: a supervised Python worker process** (`adapters/chirp/worker`, to be written in Phase 1) that:

- imports only `chirp.directory`, `chirp.chirp_common`, `chirp.errors`, `chirp.memmap` and `chirp.drivers.*`, never `chirp.sources`, `chirp.wxui` or `chirp.cli`;
- is launched by the Rust supervisor with an explicit environment: `CHIRP_TESTENV=1`, `HOME`/config dir pinned to a Squawk-owned per-session directory, stdin a pipe, stdout reserved for protocol frames, stderr captured and redacted as diagnostics;
- exposes only typed operations: `probe`, `capabilities`, `discover`, `read_image`, `decode`, `encode_candidate` (in-memory) and `validate`. Phase 0/1 must not expose `write`/`sync_out` until the Phase 1 gate and Rust approval token exist;
- maps CHIRP duplex deterministically: `"off"` ⇄ `txMHz: null`; `""` ⇄ `txMHz = rxMHz` (explicit TX, flagged for review); `"+"`/`"-"` ⇄ `rx ± offset`; `"split"` ⇄ `offset` as an absolute TX frequency. Any other value is a decode error, never a silent default;
- records the raw radio bytes from `sync_in` and, separately, the CHIRP image file with its metadata trailer (the test image has 6472 bytes of radio memory and 185 bytes of trailer).

Option 1 (`chirpc`) is rejected for anything beyond manual developer diagnostics. Option 3 is rejected for now: it would couple a Python runtime and GPL driver code into the app process, crash the UI with driver faults, and complicate per-OS builds. Option 4 is out of scope.

Distribution of CHIRP is undecided. Phase 1 must choose between "user installs CHIRP; Squawk detects it" and "Squawk bundles a pinned CHIRP build in a relocatable Python with corresponding source". Bundling requires the licence actions below.

## Licence notes (observed at the pinned commit)

- `COPYING` is GPL-3.0. Of 263 Python files, 158 carry "version 3 … or any later version" headers and 89 carry "version 2 … or any later version" headers; both can be used under GPL-3.0, which is compatible with Squawk's GPL-3.0-only licence.
- 16 files have **no header**, including the vendored `chirp/pyPEG.py`. Their provenance must be resolved before redistribution.
- Running CHIRP as a separate process does not by itself settle the licensing of a combined distribution (docs/LICENSING.md). Since both are GPL, the main obligations if bundled are notices, corresponding source for the exact pinned build, and preserved attribution.

## Portability notes

- **macOS:** works headless on Python 3.14 (this spike). The official app is a wx bundle; a worker needs its own Python.
- **Windows:** needs `pywin32`; COM-port naming; untested.
- **Linux:** pyserial and udev/ModemManager interference (see ARCHITECTURE.md); untested.

## Risks

- Upstream moves daily, with no semantic versions. Squawk must pin by commit and record it in the compatibility matrix.
- Driver behaviour varies (sub-devices, VFO/zone objects, Python-version warnings on stderr).
- Model identity from an image is heuristic (`match_model` tries every driver and swallows exceptions). It is not device verification.
- If a worker forgets `CHIRP_TESTENV`/HOME pinning, the protocol silently breaks and user files are overwritten.
- Supply chain: wrong PyPI package; Cloudflare-gated official artifacts.

## Unknowns / not tested

- Any serial/USB I/O: download, upload, timeouts, cancellation mid-clone, partial reads.
- The official CHIRP-next wheel versus this source build.
- Windows/Linux behaviour.
- Lossless `set_memory` encode and preservation of opaque/unknown fields.
- Sub-device radios.
- Provenance of the header-less files.

## Phase 1 update (2026-11-19)

- **Implemented** as `adapters/chirp/chirp_worker.py` (contract v2, `docs/design/CHIRP-WORKER.md`), supervised by the Rust core.
- **Distribution decided for Phase 1:** user-provisioned, not bundled. `scripts/chirp-dev-setup.sh` fetches the pinned tarball, verifies its SHA-256 before extracting, and installs only hash-pinned `pyserial` 3.5 in a private venv. Bundling (and resolving the 16 header-less files) remains open for release packaging.
- **Evidence:**
  - 29 worker tests: 4 vendors' upstream images decoded in place; lossless-merge encode; RX-only gives an error on radios without `off`; AST safety scan.
  - The UV-5R clone protocol, run over a real pty with a test-only emulator, downloads bytes identical to the upstream image.
  - 5 Rust end-to-end tests through the real service and store.
  - All in `docs/evidence/phase-1/`.
- **Still blocked:** any physical radio I/O. `chirp_read_radio` exists, is labelled experimental, and is unverified on hardware. Writes are not in the contract.

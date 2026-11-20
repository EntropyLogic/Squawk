# Changelog

All hardware statements are limited to what is in `docs/TEST-MATRIX.md`. No radio has been verified with Squawk yet.

## Unreleased: CHIRP coverage (branch `chirp-coverage`)

### Added
- **Every CHIRP driver is reachable in Squawk** (574 at pin `86e9d31`). Offline coverage (no hardware):
  - 376 radios with their own upstream test image;
  - 118 more through a sibling driver's image;
  - all 36 live-mode radios through the snapshot path.

  Details: `docs/compatibility/CHIRP-COVERAGE.md`. Hardware-verified: 0.
- **Live-mode radios** (Kenwood TM-V71/TM-D710/TH-D72/TH-D74, Icom IC-7300/IC-9700 and others): experimental memory-by-memory read into an immutable logical snapshot, edit preview, and CHIRP CSV export for restore with upstream CHIRP.
- **CHIRP file formats** (Yaesu FTX-1, TYT TH-7800/9800 files, CSV): import, preview and export.
- Coverage tooling: `adapters/chirp/tools/inventory.py`, `coverage_report.py`, a Rust sweep test, a live-driver sweep, and a test-only Kenwood live emulator.

### Fixed (found by the sweep)
- Icom ID-5100 / IC-2730 candidates and reads were serialized from CHIRP's in-memory representation and could not be reloaded. Images now use CHIRP's file writer.
- Icom IC-E90 crashed on reload. Driver features are now initialised on every load.
- 46 GMRS/FRS radios crashed when editing regulated channels. This is now a clear blocking finding.
- The Yaesu FTX-1 crashed on export and edit (its file writer is `save()`).
- Reads used a fixed 120 s timeout that would kill a healthy multi-minute live-mode read. Timeouts are now inactivity-based, with a 30-minute cap.

### Found and kept as safety behaviour
- 8 radios (Feidaxin FD-150A/160A/268A/268B/288A/288B, KYD NC-630A, TDXone TD-Q8A) whose CHIRP drivers accept "receive-only" but do not store it. Squawk's independent re-decode blocks the plan, so these channels are never left able to transmit.

## Unreleased: Phase 1 (branch `phase-1-analog`)

### Added
- CHIRP worker (adapter contract v2) for importing CHIRP `.img` files, reading clone-mode radios over serial (**experimental, unverified on hardware**), decoding, in-memory encoding and exporting. CHIRP is user-provisioned at a pinned commit with `scripts/chirp-dev-setup.sh`.
- My radios page:
  - import with model confirmation;
  - read with an exact typed confirmation and only from discovered ports;
  - immutable original backups (also mirrored as read-only files) with export and restore instructions;
  - radio profiles bound to their original image.
- Write preview:
  - only edited memories are encoded;
  - the candidate is decoded independently and checked for receive-only intent, frequencies, mode, tones and scan skip;
  - every untouched memory must be identical;
  - field-level and byte-level diff; immutable plan record.
- Approval controller: typed phrase; bound to plan, backup, revision, candidate, diff and adapter; single use; 120 s expiry. **Execution still refused (`WRITE_DISABLED`).**
- Profile schema v2: transmit and receive CTCSS/DCS, scan skip, memory slot, analog modes. v1 data and databases upgrade automatically.
- Channel library: slot, mode, transmit and receive tone columns; an Advanced TX dialog (enter twice, authorization checkbox) and a one-click "Make RX only".

### Fixed
- Test harnesses used wall-clock deadlines; this machine's clock steps caused flaky failures. They now use monotonic clocks.
- A concurrent first launch (React StrictMode in development) could report a false storage error.
- Write preview showed empty values as blanks; repeated validation warnings are now grouped.

### Safety
- No write, upload, firmware or transmit method exists in the adapter contract. Hardware-adjacent commands must be justified in `HARDWARE_ADJACENT` (tested).

## Phase 0 (merged 2026-11-19)
- SQLite store, adapter contract v1, supervisor, simulator, policy gate, spikes and decision records. See `docs/reports/PHASE-0-REPORT.md`.

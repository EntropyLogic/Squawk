# Changelog

All hardware statements are limited to what is in `docs/TEST-MATRIX.md`. No radio has been verified with Squawk yet.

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

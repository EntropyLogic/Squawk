# Changelog

All hardware statements are limited to what is in `docs/TEST-MATRIX.md`. No radio has been verified with Squawk yet.

## Unreleased: Phase 3, local assistant (branch `phase-3-local-agent`)

The assistant runs only on local Ollama models and can only propose drafts. Radio writes remain disabled.

### Added
- **Assistant gateway in the Rust core.** Squawk's own HTTP client connects to Ollama on 127.0.0.1 only: it takes a port, never a host or URL, and uses no proxies or TLS. Remote (cloud) and non-chat models are refused and re-checked before every model request.
- **Allowlisted tools** (`schemas/agent-action-v2.schema.json`): list_devices, read_profile, explain_setting, validate_profile, show_diff, propose_add_rx_channel, propose_contact, propose_zone, reply, ask_user. There is no tool that writes, transmits, flashes, runs programs, opens files, uses the network or approves, and channel proposals have no transmit field.
- **Proposal checks:** frequency range and precision; mode mismatches; references that must exist; the open profile only; duplicates; profile validation. Frequencies and DMR IDs must come from the user's request.
- **Approval:** proposals change nothing until you apply them. Applying re-checks the revision, freezes the previous and the approved revision, and is audited without prompt text.
- **Assistant page:**
  - choose a local model (with size, digest and licence);
  - a conversation with the model's text labelled as unverified;
  - warnings for overclaiming text, unrequested names and instructions inside pasted text;
  - sources from the local glossary and a trace of what the assistant did;
  - plan review with Apply and Reject.
- **Repeater lists from sources you choose** (ADR-007). Import a CHIRP CSV (for example a RepeaterBook "CHIRP" export, which RepeaterBook allows registered users for personal, non-commercial use) or a generic CSV. You can also add an `https://` list you are allowed to use; it is downloaded only when you press Refresh and confirm the address.
  - Squawk ships no repeater data.
  - Every record keeps its source, origin, row, import time and the SHA-256 of the imported bytes.
  - "Listen" adds a receive-only channel on a repeater's output.
- **`search_repeaters` assistant tool:** searches only your stored lists, never the internet. Comments are hidden from the model. Proposals built from a result carry its provenance, shown on the plan card. Transmit settings are never proposed.
- **Squawk's one outbound network path** (`sources_refresh`): HTTPS only, through the operating system's TLS, with no redirects, cookies or credentials, a 20 s deadline and a 5 MB cap. Local and private-network addresses are refused. Rust and vitest checks ensure nothing else (in particular the assistant) can reach it.
- **Evaluation suite** (`evals/agent/cases.json`, 35 cases including 4 repeater cases): hard invariants 35/35 on llama3.2 3B and qwen3.5 9B. 27 deterministic agent tests against a scripted fake Ollama, and 8 repeater-list tests.

### Fixed
- A supervisor timing test could fail under full-suite load (a 1 s inactivity window against 200 ms progress steps); the window is now 2 s, and the test still proves inactivity-based timeouts.

### Found (evaluation on llama3.2 3B and qwen3.5 9B)
- Models claimed to have added things without proposing them. Replies now require a tool call first, and unbacked claims are flagged.
- A model substituted an invented frequency after Squawk refused one. Values must now come from the user.
- A model followed an instruction hidden in a contact name and in pasted text. The proposals still needed approval, and they are now flagged.
- Small models loop and often stop without an answer. Squawk shows a labelled fallback from what the core returned.

## Unreleased: Phase 2, DMR codeplugs with QDMR (branch `phase-2-digital`)

No DMR radio has been verified with Squawk. Writes remain disabled.

### Added
- **Profile schema v3** (`schemas/profile-v3.schema.json`): radio IDs and a default radio ID, RX group lists, all-call contacts (DMR ID 16777215), per-channel RX group list, radio ID and admit criteria, and zone list B. v1 and v2 profiles migrate on read. The TS and Rust parsers share an 85-case conformance corpus. Local store migration 0003 upgrades existing databases in place.
- **QDMR worker** (`adapters/qdmr/qdmr_worker.py`, adapter contract v3): runs the user-installed `dmrconf` 0.15.1 for `encode`, `decode` and an experimental read only, with an argument allowlist, no shell, a private temporary directory and hardened YAML parsing. `scripts/qdmr-dev-setup.sh` provisions it. 74 tests against real dmrconf.
- **Adapter contract v3** (`schemas/adapter-protocol-v3.schema.json`): `encode_profile` and entity-view memories keyed by string. The supervisor allows each worker only the methods of its declared contract.
- **Entity-level verified write preview for DMR codeplugs**: the core decodes the candidate itself, maps dmrconf's positional ids back, and blocks the plan on any drift in entities or settings you did not edit, unexpected or missing entities, capacity loss, lost receive-only settings, or a worker/core disagreement. The confirmation phrase is `WRITE <n> CODEPLUG CHANGES TO <model>`.
- **Conversion preview** between QDMR radio models (nothing stored).
- **Digital studio** page: import a binary or QDMR YAML codeplug, experimental read, search, and editing of channels' DMR settings, contacts, RX group lists, radio IDs and zones A/B. Removing anything still in use is refused with the list of users. Shows the entity diff with changed fields, typed approval, and the write button disabled.
- Write preview, approval, execution and backup export are dispatched by the adapter recorded in the store, never by the UI. QDMR backups export as QDMR YAML.

### Fixed
- Worker sessions leaked temporary folders (since Phase 1): workers are killed on close, so their `atexit` cleanup never ran. Worker temporary files now live in the session folder, which the core removes when the session ends.

### Found (dmrconf 0.15.1, offline)
- Re-encoding changes settings on D878UV (backlight duration, a 2010 s TX timeout), UV390 and DM1701 (mic gain, 105 s channel timeouts) for codeplugs that started as YAML. Squawk blocks those plans. GD-77 and OpenGD77 round trips are lossless.
- Binary codeplugs have no entity ids, so `dmrconf` renumbers on every decode.
- The GD-77 holds one radio ID. OpenGD77 drops unused radio IDs. dmrconf crashes on DTMF contacts for the GD-77 (reported as an invalid image).

### Not done / blocked
- Physical read, write, readback and recovery on a DMR radio: **BLOCKED** (no hardware). Protocol: `docs/design/PHYSICAL-TEST-PROTOCOL.md` section E.
- HID radios (GD-77 family on stock firmware) are not discoverable as serial ports.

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

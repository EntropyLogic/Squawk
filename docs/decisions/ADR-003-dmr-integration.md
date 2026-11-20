# ADR-003 — DMR codeplug integration mode (QDMR `dmrconf` vs library vs dmrconfig)

- **Status:** **Accepted for Phase 2 software (2026-11-20): `dmrconf` as a supervised subprocess** behind a Python worker (adapter contract v3). Hardware read and write are **not verified** (no DMR radio available).
- **Date:** 2026-11-19 (provisional), 2026-11-20 (accepted after execution evidence)
- **Roadmap decision:** D-003, "QDMR `dmrconf` CLI vs C++ library integration"
- **Evidence:** [phase-0 source review](../evidence/phase-0/spikes/qdmr.md), [phase-2 execution spike](../evidence/phase-2/qdmr-spike.md), the worker evidence `docs/evidence/phase-2/qdmr-worker.md`, and the core integration evidence [`docs/evidence/phase-2/core-integration.md`](../evidence/phase-2/core-integration.md)
- **Pinned upstream:** QDMR **0.15.1** (tag `v0.15.1`, commit `68adc0372b8701bdd5832180ca311f4e2cb4857f`; LICENSE SHA-256 `3972dc97…6986`), installed by the user from Homebrew (owner-approved 2026-11-20). Squawk refuses any other `dmrconf` version.

## Context

Phase 2 needs DMR codeplug read, decode, encode, validation and (later, gated) write for at least one model. QDMR is C++/Qt (GPL-3.0-or-later) with a CLI, `dmrconf`. dmrconfig (OpenRTX fork, BSD-3-Clause) is a smaller C alternative.

## Options considered

1. **`dmrconf` as a supervised subprocess**: YAML is the interchange format; the device binary is the immutable backup.
2. **Link libqdmr (C++/Qt)** into a native helper with a Squawk-specific JSON protocol.
3. **dmrconfig** (C, libusb) as a subprocess.
4. Reimplement codeplug formats in Rust.

## Evidence (2026-11-20, macOS 26.5.2 arm64, no radio)

- `brew install qdmr` installed 0.15.1 (73 formulae, the Qt 6 stack). `dmrconf --version` → `dmrconf 0.15.1`. The binary is **ad-hoc signed** (no Team ID): fine for development, not redistributable as-is.
- `--list-radios`: **26 radio keys**. Offline `encode` → `decode` → `encode` works for gd77, opengd77, d878uv, uv390, dm1701 and dm32uv (60 s timeouts, isolated `HOME`; `dmrconf` wrote nothing there).
- **Re-encoding is not lossless for every radio.** D878UV changes `backlightDurationRX: infinite → 239 s` and adds a 2010 s radio-wide TX timeout; UV390 and DM1701 change the microphone gain and give every DMR channel a 105 s timeout. GD-77 and OpenGD77 round trips are byte-identical.
- **Binary codeplugs store no entity ids.** `dmrconf decode` numbers entities by position (`ch1`, `cont1`, `grp1`, `id1`, `zone1`, …), so deleting an entity renumbers every later one. YAML ids do not survive a binary round trip.
- **Capacity differs by radio.** For example, the GD-77 holds one radio ID: encoding a two-ID codeplug for it silently keeps only the first.

## Decision

Option 1. `dmrconf` runs only inside the QDMR worker (`adapters/qdmr/qdmr_worker.py`), which the Rust supervisor starts with a scrubbed environment and a private `HOME`, speaking **adapter contract v3** (`schemas/adapter-protocol-v3.schema.json`):

- The worker only ever runs `--list-radios`, `--version`, `encode`, `decode` and (experimental, read-only) `read`. It never passes `write`, `write-db`, `detect`, `--init-codeplug`, `--update-device-clock`, `--ignore-limits` or `--auto-enable-*`; a source scan test enforces this. There is no write method in the contract.
- Argument vectors are built only from validated values: radio keys from `--list-radios`, files in the worker's private temporary directory, and device paths matching `/dev/…` or `COMn`. No shell.
- **Lossless merge**: `encode_profile` edits only the Squawk-mapped fields that differ, keeps everything else verbatim (vendor blocks, scan lists, roaming, APRS, settings), and returns the in-memory candidate with its entity views.
- **Independent, entity-level verification in the Rust core** (`src-tauri/src/dmr.rs`): the core decodes the candidate itself, aligns positional ids back to the profile's ids (base order without removed entities, then added ones), and blocks the plan if any entity or setting the user did not edit changes, if an entity appears or disappears unexpectedly, if counts differ (capacity), if a receive-only channel would lose that, or if the worker's own description disagrees with the core's decode. QDMR drift therefore **blocks** D878UV, UV390 and DM1701 plans; GD-77 and OpenGD77 plans pass.
- Writes stay disabled (`WRITE_DISABLED`) until a physical DMR test passes (`docs/design/PHYSICAL-TEST-PROTOCOL.md`, section E).

Option 2 remains deferred (Qt build, C++ ABI); the CLI gives enough structure for offline work. Option 3 is a fallback for radios QDMR lacks; its `MODE="666"` udev rule must not be adopted. Option 4 is out of scope.

## Licence notes

QDMR is GPL-3.0-or-later and compatible with Squawk's GPL-3.0-only. It is **not bundled or vendored**: the user installs it, and Squawk runs it as a separate program. Bundling it later would bring Qt (LGPL/GPL) and yaml-cpp (MIT) notice and source obligations. The worker's only Python dependency is PyYAML 6.0.3 (MIT), hash-pinned in a private virtual environment created by `scripts/qdmr-dev-setup.sh`. Squawk's QDMR test fixtures (`tests/fixtures/qdmr/`) were written for Squawk and are not copied from QDMR's examples.

## Portability notes

- **macOS:** Homebrew only. The bottle is ad-hoc signed and pulls in Qt.
- **Linux:** flatpak or distro packages; udev `dialout` group membership needed for reads.
- **Windows:** no binary in the inspected releases; it would need a build. Not tested.

## Risks and open items

- `dmrconf read` is untested on hardware: errors are classified from its stderr text, which may vary by radio.
- HID radios (Radioddity/Baofeng GD-77 family) do not appear as serial ports. Squawk's discovery lists serial ports only, so reading them needs a device-path decision before the physical test.
- Per-model fidelity varies by firmware. QDMR drift is per radio and may change between QDMR versions; the drift matrix is asserted in tests for 0.15.1 only.
- Importing a QDMR YAML for a radio that cannot hold all of it drops the excess during import (dmrconf's encode). Squawk reports this only through the conversion preview, not at import time (open item).
- There is no signed macOS distribution of QDMR upstream.

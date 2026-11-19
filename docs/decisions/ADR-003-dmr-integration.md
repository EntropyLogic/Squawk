# ADR-003 — DMR codeplug integration mode (QDMR `dmrconf` vs library vs dmrconfig)

- **Status:** Provisional / **blocked on execution evidence**. `dmrconf` was not run in Phase 0.
- **Date:** 2026-11-19
- **Roadmap decision:** D-003, "QDMR `dmrconf` CLI vs C++ library integration"
- **Evidence:** [docs/evidence/phase-0/spikes/qdmr.md](../evidence/phase-0/spikes/qdmr.md)
- **Pinned upstream inspected:** hmatuschek/qdmr tag `v0.15.1` → commit `68adc0372b8701bdd5832180ca311f4e2cb4857f`; LICENSE SHA-256 `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`

## Context

Phase 2 needs DMR codeplug read, decode, encode, validation and (later, gated) write for at least one model. QDMR is C++/Qt (GPL-3.0-or-later) with a CLI, `dmrconf`. dmrconfig (OpenRTX fork, BSD-3-Clause) is a smaller C alternative.

## Options considered

1. **`dmrconf` as a supervised subprocess**: YAML is the interchange format; binary `.dfu` files hold device images.
2. **Link libqdmr (C++/Qt)** into a native helper with a Squawk-specific JSON protocol.
3. **dmrconfig** (C, libusb) as a subprocess.
4. Reimplement codeplug formats in Rust.

## Observed evidence

- **No upstream macOS binary.** v0.14.0–v0.15.1 publish only a Linux x86_64 flatpak; older releases have no assets. Homebrew has `qdmr` 0.15.1 (bottled, GPL-3.0-or-later), but it needs 56 transitive formulae (the Qt 6 stack). It was not installed in this spike, so no `dmrconf` command was executed.
- From the pinned source (`cli/main.cc`): the commands are `detect, verify, read, write, write-db, encode, encode-db, decode, info`, with `--yaml/--csv/--bin`, `--radio`, `--device`, `--list-radios`, `--manufacturer`, and the risky flags `--init-codeplug`, `--update-device-clock`, `--ignore-limits` and `--auto-enable-gps/roaming`. The `--radio` help warns that overriding detection "when writing to the device" may write "an incompatible code-plug". `write` defaults to a read-merge-write update.
- Offline `encode` (YAML/CSV → binary) and `decode` (binary/manufacturer file → YAML) exist in source for **19 radio keys** (AnyTone D168UV/D578UV/D868UVE/D878UV/D878UVII, DM1701, DM32UV, DMR6X2UV/2, DR1801UV, GD73, GD77, MD2017, MD390, OpenGD77, OpenRTX, OpenUV380, RD5R, UV390). Upstream ships example YAML codeplugs suitable as round-trip fixtures.
- Upstream udev rules use `MODE="660", GROUP="dialout"` and ModemManager ignores. dmrconfig's rules use `MODE="666"`. Generic IDs such as STM32 DFU `0483:df11` and Prolific `067b:23a3` are shared across unrelated devices.

## Decision (provisional)

Prefer **option 1: `dmrconf` as a supervised subprocess**, with YAML as the decode/encode interchange and the device binary as the immutable backup, *conditional on* the Phase 2 entry spike producing execution evidence:

1. `brew install qdmr` (with user approval), record `dmrconf --version`, `--list-radios`, and the `codesign`/`spctl` status of the Homebrew binary.
2. Run an offline round trip on one target model, e.g. `dmrconf encode -y --radio=d878uv examples/minimal.yaml out.dfu` then `dmrconf decode --radio=d878uv out.dfu out.yaml`. Diff the YAML and hash the binaries.
3. Only then design the Squawk ⇄ QDMR YAML mapping and the lossless/opaque-field strategy.

Supervisor rules that already follow from source review:

- The argument vector is built only from typed enums; untrusted strings never reach `--radio`, `--device` or file names.
- `write`, `write-db`, `--init-codeplug`, `--update-device-clock`, `--ignore-limits` and `--auto-enable-*` are not reachable before the Phase 2 gate. When they are enabled, `--radio` override during write is forbidden unless it matches the detected identity, and `--update-device-clock` needs its own explicit approval.
- `detect`/`info` are discovery and run only from `discover()` behind the policy gate, never from `probe()`.

Option 2 is deferred: it is heavier (Qt build, C++ ABI) and only worth it if the CLI cannot report progress, cancel, or give structured errors. Option 3 is a fallback for models QDMR lacks; its 666 udev rule must not be adopted. Option 4 is out of scope.

## Licence notes

QDMR: GPL-3.0 text in `LICENSE`; README says "version 3 … or any later version" (GPL-3.0-or-later), compatible with Squawk GPL-3.0-only. Qt (LGPL/GPL) and yaml-cpp (MIT) notices apply if bundled. dmrconfig: BSD-3-Clause (attribution required). Per-file headers in `lib/` were sampled, not exhaustively audited.

## Portability notes

- **macOS:** Homebrew only (bottles are not notarized; it pulls in a large Qt dependency set).
- **Linux:** flatpak plus distro packages; udev `dialout` group membership needed.
- **Windows:** no binary in the inspected releases; it would need a build.

## Risks

- No signed macOS distribution upstream.
- Large Qt dependency footprint.
- Per-model codeplug fidelity varies by firmware.
- Hidden device-state flags (clock update).
- VID:PID collisions make USB IDs unusable as identity proof.

## Unknowns / not tested

- Everything about `dmrconf` execution: version output, the radio list, encode/decode fidelity, error format, exit codes, progress reporting, cancellation, and behaviour without a device.
- macOS signing of the Homebrew build.
- Windows availability.
- The dmrconfig build on macOS.

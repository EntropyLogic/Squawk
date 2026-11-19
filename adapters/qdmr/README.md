# QDMR digital codeplug research

Upstream: https://github.com/hmatuschek/qdmr (GPL-3.0-or-later). `dmrconf` is its CLI. **No radio IO in this starter.**

Phase 0 spike result ([evidence](../../docs/evidence/phase-0/spikes/qdmr.md), [ADR-003](../../docs/decisions/ADR-003-dmr-integration.md)): **blocked on execution evidence.** QDMR publishes no macOS binary (v0.14–v0.15.1 ship only a Linux flatpak). Homebrew's `qdmr` 0.15.1 needs a 56-formula Qt stack and was not installed. The CLI surface was reviewed from source at v0.15.1:

- Commands: `detect, verify, read, write, write-db, encode, encode-db, decode, info`.
- Offline `encode`/`decode` support 19 radio keys.
- Risky flags that must stay unreachable until the Phase 2 gate: `write`, `write-db`, `--init-codeplug`, `--update-device-clock` (changes the device clock), `--ignore-limits`, `--auto-enable-*`, and `--radio` override while writing.
- `detect`/`info` are device discovery. They belong in `discover()` behind the policy gate, never in a probe.

USB VID:PID values (e.g. the generic STM32 DFU `0483:df11`) are not radio identity. Do not adopt dmrconfig's `MODE="666"` udev rule.

`probe.py` looks for `dmrconf` on PATH and in known macOS locations, and runs only `dmrconf --version` (5 s timeout).

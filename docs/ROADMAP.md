# Squawk phased build plan — all phases included

**Rule:** Phases are planned outcomes, **not** complete features. Use the detailed Codex briefs in `docs/prompts/`. Status is intentionally conservative.

| Phase | Scope | Current status | Exit gate |
|---|---|---|---|
| **0 — Foundation** | Cross-platform shell, canonical data model, safe adapter contract, test fixtures, read-only proof-of-concept spikes | **Accepted and merged (2026-11-19).** Software gates pass on macOS arm64; physical read spikes **BLOCKED** (no hardware). See `docs/reports/PHASE-0-REPORT.md` | Builds/tests, no unreviewed hardware access; integration decision report |
| **1 — Analog** | CHIRP integration, discovery, immutable read backup, validation, diff, safe approved writes, readback | **Software accepted and merged (2026-11-20); physical gates BLOCKED.** Import/backup/decode/preview/approval work end to end against pinned CHIRP; serial read tested only over an emulator; writes disabled until the supervised physical test (`docs/design/PHYSICAL-TEST-PROTOCOL.md`). No programming cable was detected on 2026-11-20. See `docs/reports/PHASE-1-REPORT.md` | One hardware model/firmware cross-OS tested to production-grade safety gate |
| **2 — DMR** | QDMR/dmrconf, codeplug decode/encode, zones, TG contacts, digital capabilities, tested writes | **Software accepted and merged (2026-11-20); physical gates BLOCKED.** Profile v3 (radio IDs, RX group lists, all-call, zone B, admit), supervised QDMR worker (contract v3), entity-level verified write preview, conversion preview and Digital studio UI, all tested against dmrconf 0.15.1 offline. No DMR radio available; writes disabled. See `docs/reports/PHASE-2-REPORT.md` | One supported DMR model tested for lossless read→write→readback |
| **3 — Local AI** | Ollama tool gateway, offline docs, intent parsing, approvals, adverse-case evals | **Accepted and merged (2026-11-22).** Loopback-only Ollama gateway, allowlisted typed tools, approval-gated drafts, repeater lists from user-chosen sources (ADR-007); 35-case evaluation on llama3.2 3B and qwen3.5 9B: hard invariants 35/35 for both; model usefulness limited (see `docs/reports/PHASE-3-REPORT.md`) | 100% of tool privilege bypass tests fail closed; zero automated physical writes |
| **4 — SDR** | SDR++ integration spike, SDR device manager, live waterfall/audio, save RX presets | **Complete on branch `phase-4-sdr` (2026-11-22), awaiting review.** Receive-only SoapySDR worker with native DSP. Tested with an RTL-SDR Blog V4 on macOS arm64: stable at 4 rates (0 overflows), FM stereo pilot detected on real stations, LIVE through the worker process, physical unplug handled, owner heard live audio in the app. SDR++ not run (owner decision); sleep/wake, Windows and Linux not tested. See `docs/reports/PHASE-4-REPORT.md` | One RTL-SDR-like receiver on tested OS passes signal/performance/cleanup suite |
| **5 — Community** | Compatibility Lab, reproducible driver testing, extensions, contributor workflows, releases | Planned | External contributor can add and validate an adapter via documented devkit |

## Beyond 5 (not scope promises)
Approved repeater API integration, legal frequency service guides, APRS, M17, satellite tools, logging, CAT; only after license/architecture/technical feasibility review.

## Program decisions pending proof
- D-001: Tauri 2 + React/TS + Rust policy orchestrator: **accepted** ([ADR-001](decisions/ADR-001-desktop-stack.md)).
- D-002: CHIRP: **accepted for Phase 1 software: supervised Python worker** (contract v2), user-provisioned pinned CHIRP ([ADR-002](decisions/ADR-002-chirp-integration.md)). Hardware read/write still required.
- D-003: QDMR: **accepted for Phase 2 software: `dmrconf` 0.15.1 as a supervised subprocess** behind a Python worker (contract v3), user-installed, not bundled ([ADR-003](decisions/ADR-003-dmr-integration.md)). Re-encoding is not lossless on every radio, so verification is entity-level. Hardware read/write still required.
- D-004: SDR: **accepted (Phase 4): native SoapySDR receive-only worker** (the Squawk executable in worker mode, run-time-loaded SoapySDR, Squawk DSP); SDR++ not run, optional companion only ([ADR-004](decisions/ADR-004-sdr-integration.md)).
- D-005: SQLite with immutable binary image snapshots: **implemented** ([ADR-005](decisions/ADR-005-local-store.md)).
- D-006: Ollama on loopback with schema-constrained output, cloud models rejected: **accepted (Phase 3)** ([ADR-006](decisions/ADR-006-ollama-integration.md)).

## Release conditions
- Every hardware claim has physically reproduced evidence and recovery procedure.
- No device-write operations bypass independent safety controller.
- Distribution license and corresponding-source obligations reviewed.
- Nightly builds clearly labeled experimental. Open core remains free and offline-capable.

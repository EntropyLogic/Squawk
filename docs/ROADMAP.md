# Squawk phased build plan — all phases included

**Rule:** Phases are planned outcomes, **not** complete features. Use the detailed Codex briefs in `docs/prompts/`. Status is intentionally conservative.

| Phase | Scope | Current status | Exit gate |
|---|---|---|---|
| **0 — Foundation** | Cross-platform shell, canonical data model, safe adapter contract, test fixtures, read-only proof-of-concept spikes | **Starter scaffold** | Builds/tests, no unreviewed hardware access; integration decision report |
| **1 — Analog** | CHIRP integration, discovery, immutable read backup, validation, diff, safe approved writes, readback | Planned | One hardware model/firmware cross-OS tested to production-grade safety gate |
| **2 — DMR** | QDMR/dmrconf, codeplug decode/encode, zones, TG contacts, digital capabilities, tested writes | Planned | One supported DMR model tested for lossless read→write→readback |
| **3 — Local AI** | Ollama tool gateway, offline docs, intent parsing, approvals, adverse-case evals | Planned | 100% of tool privilege bypass tests fail closed; zero automated physical writes |
| **4 — SDR** | SDR++ integration spike, SDR device manager, live waterfall/audio, save RX presets | Planned | One RTL-SDR-like receiver on tested OS passes signal/performance/cleanup suite |
| **5 — Community** | Compatibility Lab, reproducible driver testing, extensions, contributor workflows, releases | Planned | External contributor can add and validate an adapter via documented devkit |

## Beyond 5 (not scope promises)
Approved repeater API integration, legal frequency service guides, APRS, M17, satellite tools, logging, CAT; only after license/architecture/technical feasibility review.

## Program decisions pending proof
- D-001: Tauri 2 + React/TS + Rust policy orchestrator (**tentative chosen architecture**).
- D-002: Python CHIRP as supervised sidecar vs Python runtime embed (**phase-0 spike required**).
- D-003: QDMR `dmrconf` CLI vs C++ library integration (**phase-0 spike required**).
- D-004: SDR++ managed companion process vs new SoapySDR DSP backend (**phase-0/4 spike required**).
- D-005: SQLite with immutable binary image snapshots (**Phase-0 implementation**).
- D-006: Ollama local model with allowlisted typed tools; no direct hardware access (**Phase-3 implementation**).

## Release conditions
- Every hardware claim has physically reproduced evidence and recovery procedure.
- No device-write operations bypass independent safety controller.
- Distribution license and corresponding-source obligations reviewed.
- Nightly builds clearly labeled experimental. Open core remains free and offline-capable.

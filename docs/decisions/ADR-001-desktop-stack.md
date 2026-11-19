# ADR-001 — Desktop stack: Tauri 2 + React/TypeScript + Rust core

- **Status:** Accepted for Phase 0 (was "tentative" as D-001); revisit only if a Phase 1–4 gate cannot be met on this stack.
- **Date:** 2026-11-19
- **Evidence:** `docs/evidence/phase-0/native-launch.md`; `cargo test` (44) and `vitest` (106) results in `docs/reports/PHASE-0-REPORT.md`

## Decision

Keep the starter's architecture. The webview is untrusted UI. The Rust core is authoritative for storage, validation, policy and adapter supervision. Hardware engines run as separate supervised processes.

## Evidence from Phase 0

- The baseline shell and the extended core both build and launch on macOS 26.5.2 arm64 with Rust 1.93.1 (`tauri 2.12.7`). Incremental dev build: 3.3 s.
- The capability set stays `core:default` with no plugins. IPC commands are allowlisted, and tests reject hardware- or process-like command names.
- The Rust core re-parses every profile from the webview against the same 43-case conformance corpus as the TypeScript code, so the trust boundary is real, not nominal.
- The async supervisor (tokio) gives timeouts, cancellation and kill-on-drop without blocking the UI thread. All storage commands are `async`.

## Consequences

- Two implementations of profile rules (TS for instant UI feedback, Rust as authority), kept in lock-step by the shared corpus, an Ajv equivalence test and property tests.
- Linux CI needs WebKitGTK packages; the Rust CI job runs on macOS first.
- Windows and Linux native launches are **not yet tested** (Phase 1 entry task).

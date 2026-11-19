# Test and verification matrix

Status words: **PASS** (reproduced with evidence) · **BLOCKED** (cannot be tested without something not available; not passed) · **NOT TESTED** · **N/A**.

Last full run: 2026-11-19, macOS 26.5.2 arm64, Node 20.20.1, Python 3.14.8, Rust 1.93.1. Raw output: [`docs/evidence/phase-0/test-run.txt`](evidence/phase-0/test-run.txt).

## Automated suites (Phase 0)

| Suite | Command | Result |
|---|---|---|
| TypeScript typecheck | `npm run check` | PASS |
| Web tests (vitest) | `npm run test` | PASS: 106 tests in 7 files |
| Production web build | `npm run build` | PASS |
| Adapter probes + protocol simulator (Python) | `python3 -m unittest discover -s adapters -p "test_*.py"` | PASS: 16 tests |
| Rust core (store, profile, supervisor, policy, commands) | `cargo test --manifest-path src-tauri/Cargo.toml --lib` | PASS: 44 tests |
| Rust lint | `cargo clippy … --all-targets -- -D warnings` | PASS |
| GitHub Actions CI (`frontend` + new `core` job) | `.github/workflows/ci.yml` | NOT TESTED: no remote; first run happens on push |

## Starter checklist

- [x] `npm run check` passes
- [x] `npm run test` passes
- [x] `npm run build` passes
- [x] `python -m unittest discover -s adapters -p 'test_*.py'` passes
- [x] Tauri native shell builds and launches on macOS arm64; the UI reached the Rust core and SQLite over IPC ([native-launch.md](evidence/phase-0/native-launch.md)). Windows/Linux: NOT TESTED.
- [x] UI prominently labels demo/illustrative functionality (screenshots in [`evidence/phase-0/screenshots/`](evidence/phase-0/screenshots/); `tests/reachability.test.ts` pins the labels and disabled hardware buttons)
- [x] Assistant cannot write to hardware; it only returns typed proposals (`tests/agent.test.ts`; no write method or command exists)
- [x] Browser local backup/export does not claim an EEPROM backup (notice text in the screenshot `browser-10-snapshot-notice.png`; repository `info()` label test)

## Phase 0 acceptance gates

| Gate | Status | Evidence |
|---|---|---|
| Local UI + native app launch and pass automated tests on the development OS | **PASS** (macOS arm64) | test-run.txt; native-launch.md; browser screenshots + network log (27 requests, 0 off-origin) |
| Persistent schema migrations; read/write tests on storage (not hardware); immutable backups with checksums | **PASS** | `store::migrations::tests::*` (4), `store::tests::*` (14): lossless round trip of every valid corpus profile, CHECK constraints, optimistic concurrency, immutable/idempotent revisions, backup immutability, tamper detection by SHA-256, audit hash chain, on-disk persistence |
| Adapter contract validates hostile input, supports cancellation and timeouts | **PASS** (against the simulator and hostile inline workers) | `adapters::supervisor_tests::*` (16), `adapters::protocol::tests::*` (2), `test_sim_worker.py` (6); profile parser: 43-case corpus in both TS and Rust, Ajv equivalence + fast-check properties (6 schema mutations verified caught) |
| No hardware write / firmware / transmit command reachable | **PASS** | `policy::tests::every_guarded_operation_is_denied`; `Method` enum has no write; command allowlist tests (Rust and TS); `core:default` only; no serial/USB/shell/fs/http crates or plugins; native core held no sockets or device handles |
| Integration decision records for CHIRP/QDMR/SDR++ with actual CLI/library evidence and licence risks; unknowns listed | **PASS with one gap**: QDMR `dmrconf` was **not executed** (no upstream macOS binary; the Homebrew install awaits approval) | ADR-002/003/004/006 + `evidence/phase-0/spikes/*.md` |
| `TEST-MATRIX.md` updated; demo/live labels honest | **PASS** | this file; reachability tests |

## Fault simulations (simulator, no hardware)

| Fault | Normalized result | Test |
|---|---|---|
| Disconnect mid-read | `DISCONNECTED` | `read_faults_are_normalized` |
| Worker crash (exit 3) | `WORKER_EXITED` | same |
| Wrong model | `WRONG_MODEL` | same |
| Partial binary (3000/4096 bytes) | `PARTIAL_READ`, nothing stored | same |
| Corrupt checksum | `CHECKSUM_MISMATCH` | same |
| Invalid DMR IDs (0, 16777216) in decoded data | `INVALID_PROFILE` with `dmr.contact-id` | `invalid_dmr_ids_in_decoded_data_are_rejected` |
| Hang | `TIMEOUT` within the bound, worker killed | `hung_worker_times_out_and_is_killed` |
| User cancel (cooperative / hung) | `CANCELLED`; worker kept / killed | two cancellation tests |
| Garbage, oversized, wrong id, unknown field, spoofed supervisor code, bad events | `PROTOCOL_ERROR` / `MESSAGE_TOO_LARGE`, worker poisoned, no retry | several tests |
| Worker claims write capability or advertises a write method | `POLICY_VIOLATION` | two tests |
| Contract version mismatch | `UNSUPPORTED_CONTRACT` | `contract_version_mismatch_is_refused` |
| Stderr flood | success, no deadlock, tail bounded | `stderr_flood_does_not_deadlock_and_is_bounded` |
| Environment leakage (HOME, USER, SSH_AUTH_SOCK…) | none passed to the worker | `environment_is_scrubbed` |

## Physical hardware gates

No radio, codeplug cable or SDR was attached during Phase 0. **Every physical gate is BLOCKED, not passed.**

### Radio adapter physical test record

| Field | Value |
|---|---|
| Adapter + pinned upstream commit | BLOCKED (CHIRP candidate pin `86e9d31`, QDMR candidate `v0.15.1`/`68adc03`; no device run) |
| Model + hardware revision | BLOCKED: no hardware supplied |
| Firmware and protocol | BLOCKED |
| Cable or USB vendor/product | BLOCKED |
| OS version/architecture | macOS 26.5.2 arm64 available; others NOT TESTED |
| Read backup SHA-256 | BLOCKED (storage path proven with the simulator image `af286929…afc9b`) |
| Encode preserves opaque fields? | NOT TESTED (no encode in contract v1) |
| Exact diff preview approved? | N/A in Phase 0 (writes disabled) |
| Write + readback result | N/A in Phase 0 (writes disabled) |
| Recovery drill | BLOCKED |
| Operator approval | N/A in Phase 0 |

### SDR receiver test record

Discovery stack only (SoapySDR 0.9.0 + SoapyRTLSDR 0.3.4, macOS arm64): `SoapySDRUtil --find` → "No devices found!". Model, antenna, sampling rates, signal observation, FFT latency, dropped samples, audio, disconnect/sleep, permissions, CPU/RAM: **BLOCKED** (no receiver).

### AI security/evaluation test record

Phase 3 scope. Phase 0 observation only: Ollama 0.40.16 on loopback; one schema-constrained request to `llama3.2` validated against `agent-plan-v1.schema.json` (one sample, not an evaluation). Malformed tool output, prompt injection, hallucinated TX, revision race, timeout recovery: NOT TESTED (Phase 3). The existing deterministic demo parser cannot produce write/TX/firmware/shell actions (`tests/agent.test.ts`).

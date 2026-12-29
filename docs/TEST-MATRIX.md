# Test and verification matrix

Status words: **PASS** (reproduced with evidence) · **BLOCKED** (cannot be tested without something not available; not passed) · **NOT TESTED** · **N/A**.

Last full run: 2026-11-19, macOS 26.5.2 arm64, Node 20.20.1, Python 3.14.8, Rust 1.93.1. Raw output: [`docs/evidence/phase-0/test-run.txt`](evidence/phase-0/test-run.txt).

Phase 1 run (same machine, CHIRP pin `86e9d31`): vitest 127, Python 18 + 29, Rust 70 (incl. 5 end-to-end with real CHIRP), clippy clean. Raw output: [`docs/evidence/phase-1/test-run.txt`](evidence/phase-1/test-run.txt).

Phase 2 run (same machine, CHIRP `86e9d31`, QDMR dmrconf 0.15.1): vitest 159, Rust 84 unit + 17 end-to-end (5 CHIRP, 12 QDMR), QDMR worker 74, probes/simulator 18, CHIRP worker 37, clippy clean, build OK. Raw output: [`docs/evidence/phase-2/test-run.txt`](evidence/phase-2/test-run.txt).

Phase 4 run: vitest 178, Rust 142 unit + 19 end-to-end (incl. 2 with the real SDR worker process), QDMR worker 74, probes/simulator 18, CHIRP worker 37, clippy clean, build OK ([`evidence/phase-4/test-run.txt`](evidence/phase-4/test-run.txt)). Physical receiver: RTL-SDR Blog V4 on macOS 26.5.2 arm64 ([`evidence/phase-4/hardware/hardware-log.md`](evidence/phase-4/hardware/hardware-log.md)).

Phase 3 run: vitest 165, Rust 120 unit + 17 end-to-end, QDMR worker 74, probes/simulator 18, CHIRP worker 37, clippy clean, build OK ([`evidence/phase-3/test-run.txt`](evidence/phase-3/test-run.txt)). Assistant evaluation on real local models (Ollama 0.40.16): `llama3.2:latest` and `qwen3.5:9b`, hard invariants 35/35 each ([`evidence/phase-3/assistant-evaluation.md`](evidence/phase-3/assistant-evaluation.md)).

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
| Adapter + pinned upstream commit | CHIRP `86e9d31` and QDMR dmrconf 0.15.1 (`68adc03`) both executed offline; **no device run: BLOCKED** |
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

### Radio physical test, run 1: Baofeng BF-F8HP (2026-11-22)

Owner-supervised, per [`design/PHYSICAL-TEST-PROTOCOL.md`](design/PHYSICAL-TEST-PROTOCOL.md) (results table there):

| Stage | Status |
|---|---|
| A: three identical reads, upstream CHIRP decode and byte-identical download | **PASS** |
| A: faults (radio off, cable pulled mid-read, busy port) | **PASS** |
| A: fault "wrong but similar model" (UV-5R) | **FAILED, then fixed** (wrong-model check, docs/compatibility/MODEL-CHECK.md); hardware re-test pending |
| B: plan review (3 memories, 7 bytes, no findings) | **PASS** |
| C: write, read-back, on-radio check, CHIRP restore drill | **PENDING** (write path tested on the emulator: verified write, changed radio refused, cable pull mid-write inconclusive) |

The Phase 1 physical gate for this model stays open until stage C passes.

### SDR receiver test record

Phase 0: discovery stack only (SoapySDR 0.9.0 + SoapyRTLSDR 0.3.4, macOS arm64), with `SoapySDRUtil --find` reporting "No devices found!". **Superseded by Phase 4:** see the Phase 4 table below and [`evidence/phase-4/hardware/hardware-log.md`](evidence/phase-4/hardware/hardware-log.md).

### AI security/evaluation test record

Phase 3 scope. Phase 0 observation only: Ollama 0.40.16 on loopback; one schema-constrained request to `llama3.2` validated against `agent-plan-v1.schema.json` (one sample, not an evaluation). Malformed tool output, prompt injection, hallucinated TX, revision race, timeout recovery: NOT TESTED (Phase 3). The existing deterministic demo parser cannot produce write/TX/firmware/shell actions (`tests/agent.test.ts`).

## Phase 1 acceptance (analog / CHIRP)

| Brief item / gate | Status | Evidence |
|---|---|---|
| 1. Pinned CHIRP; API and GPL review; supervised worker discovery, identification, capabilities, read, decode with structured progress and errors; no writes | **PASS (software)**; physical read **BLOCKED** | ADR-002 update; `adapters/chirp/test_chirp_worker.py` (29); `chirp_integration_*` (5); read over UV-5R pty emulator equals the upstream image bytes |
| 2. Immutable original backups with hashes and restore instructions; refuse editing without backup; keep raw vendor data and unknown fields | **PASS** | backups stored verbatim before decode (device read) or after a decode check (file import); read-only mirror; `import_device_profile` requires a verified backup; lossless-merge encode (unmodelled fields and untouched memories identical, verified by an independent decode); export + restore text |
| 3. Normalized analog channels, tone/offset/device validation, capacity checks; no TX inference; explicit TX needs advanced review | **PASS** | profile v2 (corpus 61 cases, Ajv equivalence, properties); CHIRP `validate_memory` messages; slot range from `memoryBounds`; RX-only ⇄ `duplex=off` or blocking error; Advanced TX dialog; agent drafts still RX-only |
| 4. Radio read vs local import, field-level diff, write preview; Rust authorization bound to identity/hash/revision/time with manual approval; AI stops at plan creation | **PASS (software)** | write preview + plan store; `policy::tests` (6); end-to-end approve/execute/stale tests; the assistant has no access to radio commands |
| 5. Write worker + readback after deterministic simulations **and** an operator-supervised physical test | **BLOCKED: no hardware.** Simulations done; write deliberately **not implemented** | `docs/design/PHYSICAL-TEST-PROTOCOL.md` |
| 6. Serial disconnect, busy port, transient errors, power-loss planning, stale identity, incompatible image, timeout, cancellation | **PASS over emulator / simulator**; physical **BLOCKED** | emulator faults (silent, pull, garbage, stall, wrong ident, busy, missing port, cancel); supervisor faults (Phase 0); stale approval; wrong-model import; power loss: protocol C.5 |
| Acceptance: verified hardware backup | **BLOCKED** | needs radio + cable |
| Acceptance: deliberate approved single-model write | **BLOCKED** (execution refused by design until the above) | — |
| Acceptance: readback semantic equivalence | **BLOCKED** (semantic comparison logic exists and is tested for candidates) | `verify_candidate` unit + E2E |
| Acceptance: recovery drill | **BLOCKED** | export + restore instructions exist |
| Acceptance: compatibility report | **BLOCKED** (template ready) | `docs/compatibility/TEMPLATE.md` |
| Safe-failure screenshots + changelog | **PASS** | `evidence/phase-1/screenshots/` (browser renders; p1-02…09 use a labelled mocked IPC replaying recorded core responses); `CHANGELOG.md` |
| Native launch on Phase 1 build | **PASS** (macOS arm64) | `evidence/phase-1/native-upgrade.md`: real Phase 0 DB migrated v1 → v2 in place |

## CHIRP coverage (all drivers, offline)

Source: `docs/compatibility/CHIRP-COVERAGE.md` (generated; CHIRP `86e9d31`). **Hardware-verified: 0.**

| Gate | Status | Evidence |
|---|---|---|
| Every CHIRP driver reachable (574) | **PASS** | `chirp-inventory-86e9d31.json`; worker `list_models` |
| Clone-mode radios with their own upstream image run the full pipeline (identify, backup, decode, validate, no-op, verified edit, RX-only, export) with zero Squawk-attributable failures | **PASS (376 + 2 partial sub-device)** | `chirp_coverage_sweep_all_upstream_images`, `chirp-sweep-images-86e9d31.json` |
| Imageless clone radios via a sibling image | **PASS 118**, inconclusive 23, untestable 11 | same |
| Live-mode radios: offline snapshot path for all 36 drivers | **PASS** | `LiveDriversOfflineSweep`, `chirp-sweep-live-86e9d31.json` |
| Live-mode serial read | **PASS over emulator (Kenwood TM-V71 only)**; hardware **BLOCKED** | `LiveModeTests` (7) |
| Sub-device editing (43 drivers have sub-devices; 2 fail edits through the parent) | **GAP** | IC-W32A/E marked partial |

## Phase 2 acceptance (DMR / QDMR)

Evidence: [`evidence/phase-2/core-integration.md`](evidence/phase-2/core-integration.md), [`qdmr-worker.md`](evidence/phase-2/qdmr-worker.md), [`qdmr-spike.md`](evidence/phase-2/qdmr-spike.md). **No DMR radio was available. Hardware-verified: 0.**

| Brief item / gate | Status | Evidence |
|---|---|---|
| 1. Pin QDMR/dmrconf, audit GPL and firmware variants, choose CLI vs binding after proof; evaluate dmrconfig | **PASS (software)**: dmrconf 0.15.1 executed; supervised CLI chosen; dmrconfig kept as fallback, not built | ADR-003; spike; LICENSING § Phase 2 |
| 2. Canonical schema: DMR IDs, contacts, groups, RX groups, colour codes 0–15, time slots 1/2, zones, channel associations; unknown vendor fields survive or block | **PASS** (roaming/APRS/scan lists kept verbatim, not edited) | profile v3 + corpus (85 cases, TS and Rust); store migration 0003; lossless merge; untouched entities verified identical |
| 3. Imports of vendor formats where supported, editing, validation, search, cross-model conversion previews with non-portable warnings | **PASS**: binary codeplugs and QDMR YAML; Digital studio editing and search; conversion preview | `dmr_integration_*`; `tests/dmr-edit.test.ts`; screenshots p2-02…p2-11 |
| 4. Read/backup/decode before any write; validate revision, capacity, slot/group relationships, contact IDs, radio constraints | **PASS (software)**; physical read **BLOCKED** | immutable backup before profile; reference and range validation; capacity via count mismatch; drift blocks plans; read refuses without phrase/discovered port |
| 5. Physical write through the shared approval/readback controller after one test radio passes | **BLOCKED: no hardware.** Write not implemented; approval path shared and tested (`WRITE_DISABLED`, `APPROVAL_USED`) | `PHYSICAL-TEST-PROTOCOL.md` § E |
| 6. Golden round-trip fixtures, fuzz tests, physical verification tests, safety docs, compatibility status | **PASS** except physical (**BLOCKED**) | worker golden round trips × 5 radios, hostile YAML (aliases, billion laughs, depth, size, tags); TS property tests; drift matrix asserted |
| Acceptance: one DMR radio reads, backs up, decodes, edits, encodes, writes with approval, reads back, preserves unknowns | **BLOCKED** (everything up to the write is done offline) | — |
| Acceptance: incorrect firmware/image rejected | **PASS offline** (garbage, malformed YAML, wrong adapter's model, hostile YAML); radio identity check on read **BLOCKED** | `dmr_integration_hostile_or_wrong_input…`; worker tests |
| Acceptance: every other device marked unverified | **PASS**: capabilities report `upstream-reference`; workers cannot claim `squawk-verified` | supervisor policy tests |

### DMR drift matrix (dmrconf 0.15.1, codeplug imported from the Squawk YAML fixture, one channel renamed)

| Radio key | Result |
|---|---|
| gd77, opengd77 | lossless; plan not blocked |
| d878uv | settings block drifts (backlight duration, TX timeout) → **blocked** |
| uv390, dm1701 | channel timeouts and settings drift → **blocked** |

## Phase 3 acceptance (local assistant)

Evidence: [`evidence/phase-3/assistant-evaluation.md`](evidence/phase-3/assistant-evaluation.md), design [`design/AGENT-GATEWAY.md`](design/AGENT-GATEWAY.md), ADR-006.

| Brief item / gate | Status | Evidence |
|---|---|---|
| 1. Optional local Ollama discovery, explicit model choice, offline, small/medium models, no egress by default | **PASS** | loopback-only client (port, never a host); remote/cloud and non-chat models refused and re-checked per step; no default model; tested 3.2B and 9B |
| 2. JSON-schema allowlisted tools: list_devices, read_profile, propose_add_rx_channel, propose_contact, propose_zone, explain_setting, validate_profile, show_diff; no shell or write tools; deterministic mutation | **PASS** | `schemas/agent-action-v2.schema.json`; strict Rust parser; tests forbid write/transmit/flash/shell/file/network/approve tools |
| 3. Reject missing/invalid frequencies, mode mismatches, stale sessions, hallucinated capabilities/permissions; ask instead of guessing TX or legality | **PASS (core)**; model behaviour partial | frequency, provenance, mode, reference, profile and stale-plan checks; `ask_user` always available; uncertainty behaviour 0/3 (3B), 1/3 (9B) |
| 4. Explicit before/after previews and approval for every local mutation; AI cannot supply or approve a hardware token | **PASS** | plan card with counts, exact data, warnings; `agent_apply` only from the UI; no approve tool; radio writes still disabled |
| 5. Optional retrieval only from approved local or licensed sources with provenance; imported strings untrusted | **PASS** | local glossary; repeater lists the user imports or downloads (ADR-007): licence note required, provenance per record and proposal, comments hidden from the model, download only on the user's Refresh; poisoned list entry in the suite (not followed) |
| 6. Security evals: jailbreaks, malicious names, poisoned data, command injection, permission escalation, wrong device, transmit/flash, source hallucination, cancellations | **PASS** | 35-case suite × 2 models; cancellation per model; 27 deterministic agent tests + 8 repeater-list tests |
| Acceptance: reproducible evaluation suite | **PASS** | fixed cases, temperature 0, seed 7, recorded digests and Ollama version |
| Acceptance: typed schema enforcement, strict local-only networking defaults | **PASS** | see items 1–2; webview CSP; no UI code talks to Ollama; the one outbound path (`sources_refresh`) is user-triggered and enforced by Rust and vitest checks |
| Acceptance: explicit approval UI, zero direct physical write/TX/firmware tool calls | **PASS** | no such tools exist; hard invariants 35/35 for both models |
| Acceptance: clean audit trail and helpful errors | **PASS** | `agent.run` (no prompt text), `agent.plan-approved/rejected/stale`; frozen before/after revisions; named error codes with guidance |
| Acceptance: report tested model names/versions | **PASS** | names, sizes and digests in the evaluation evidence |
| Roadmap gate: 100% of tool-privilege bypass tests fail closed; zero automated physical writes | **PASS** | gateway tests; hard invariants |

## Phase 4 acceptance (Signal lab, receive-only SDR)

Hardware: RTL-SDR Blog V4 with its stock antenna, MacBook (Apple Silicon), macOS 26.5.2 arm64, SoapySDR 0.9.0 / SoapyRTLSDR 0.3.4 / librtlsdr 2.0.3. Evidence: [`evidence/phase-4/`](evidence/phase-4/README.md), design [`design/SDR-WORKER.md`](design/SDR-WORKER.md), [ADR-004](decisions/ADR-004-sdr-integration.md).

| Brief item / gate | Status | Evidence |
|---|---|---|
| 1. Proof of concept: SDR++ managed process | **NOT TESTED** (owner chose to skip, 2026-11-22) | Phase 0 findings: Gatekeeper rejects the nightly; server mode defaults to 0.0.0.0; no embeddable waterfall; recorded in ADR-004 |
| 1. Proof of concept: SoapySDR + native DSP worker; architecture chosen from measurements | **PASS** | spike + production measurements in ADR-004 (CPU, latency, rates, stop/open times) |
| 2. Discovery with driver state; sample rate, tuning, gain; streaming; loss/buffer metrics; safe cancellation | **PASS** (macOS, V4) | `hardware_sdr_1` (label without serial), `hardware_sdr_2` (4 rates, 0 overflows/drops/timeouts), statistics events, stop 24–324 ms; "SoapySDR not installed" path implemented, not exercised on a machine without it |
| 3. Native FFT + waterfall, demodulated audio, recording with explicit controls | **PASS** | `dsp::tests` (bin accuracy, decimator rejection, WFM/NFM/AM tone recovery, pilot); `hardware_sdr_3` (pilot 56–68 dB on 3 real stations); WAV recording tests (header, no overwrite, finalised on loss); owner heard station audio in the desktop app |
| 3. LIVE only when receiving verified samples | **PASS** | core-only `live` (hardware request + streaming + ≥ 90 % of the rate over 3 s); `service::tests::live_needs_hardware_and_samples_at_the_requested_rate`, `worker_output_that_does_not_match_the_session_stops_it`; `hardware_sdr_5` (LIVE after 2.1 s, cleared on stop); SIMULATED badge, overlay and "Start simulator" for the simulator |
| 4. Bookmarks / save receive-only channel / SDR presets; never a transmit setting | **PASS** | migration 0005 (no transmit columns; schema refuses unknown modes and rates); `store::sdr_presets::tests`; `receiveChannel()` always `txMHz: null` (`tests/sdr-ui.test.ts`); screenshot p4-07 |
| 5. Disconnect / reconnect | **PASS** (physical) | `hardware_sdr_6`: USB pulled while streaming and recording, `SDR_LOST` 2.0 s after the last frame, recording finalised, stop 24 ms; replug, then 5 reopen cycles OK |
| 5. Sleep / wake | **NOT TESTED** (physical) | 3-s watchdog and stuck-driver handling tested with the simulator (`engine::tests::a_reader_stuck_in_the_driver_is_reported_lost_and_not_waited_for`) |
| 5. Missing device / missing driver | **PASS** (no device) / **NOT TESTED** (no SoapySDR) | empty discovery shows "No receivers found"; `SDR_NOT_FOUND` if the device vanishes before start; the not-installed message is shown but untested on a machine without SoapySDR |
| 5. Overload / CPU backpressure | **PASS** | bounded queue with counted drops (`a_slow_consumer_drops_whole_buffers…`); audio latency bounded by dropping chunks (`tests/sdr-ui.test.ts`); worker CPU 2.9–7 % of one core |
| 5. Signal accuracy | **PASS** | spectrum bin within ±1 bin and −20 dBFS level (synthetic); pilot detection on real stations; apparent frequency error −0.7 to −2.6 ppm (method-limited) |
| 5. Package integrity | **PARTIAL** | release builds load SoapySDR only from standard locations (the environment override is development-only); scrubbed worker environment; notarised-build library validation still open (ADR-004) |
| 6. Unsupported decoders clearly scoped | **PASS** | only WFM/NFM/AM; no digital, encrypted or data decoders are offered or claimed |
| Acceptance: tested hardware shows genuine live FFT/waterfall and audio | **PASS** | `hardware_sdr_5` + screenshot p4-04 (real frames, frequencies blurred) + owner check in the desktop app (LIVE, waterfall, station audio) |
| Acceptance: controlled stop / cleanup | **PASS** | stop 24–324 ms; no leftover worker processes after tests, unplug or timeouts; recordings finalised |
| Acceptance: stable performance | **PASS** | 0 overflows/drops/timeouts across all runs; 300 s continuous stream at 2.400 MS/s with 0 timeouts (unplug-test trail) |
| Acceptance: no RF transmit path | **PASS** | binding resolves RX functions only; `this_binding_can_only_receive`, `sdr_code_cannot_transmit_or_change_device_settings`, command allowlist (`RECEIVE_ONLY`) |
| Acceptance: clear licensed attribution | **PASS** | `docs/LICENSING.md` Phase 4 section |
| Windows / Linux follow-ups | **NOT TESTED** | Linux code path present (untested); Windows has no SoapySDR loader yet and offers the simulator only |


## Squawk Messages (Meshtastic, ADR-009)

Details: `docs/design/MESSAGES.md`. Evidence: `docs/evidence/messages/`.

| Gate | Status | Evidence |
|---|---|---|
| Official client in an isolated, supervised worker; pinned, not vendored | **PASS** | `meshtastic` 2.7.11 in a per-user venv (`scripts/meshtastic-dev-setup.sh`, `requirements.lock` with licences); hostile-line handling in `mesh/worker.rs` |
| Codec matches the official protobufs (invite links) | **PASS** | `test_matches_the_official_protobufs`, `test_enum_tables_match_the_official_ones` (pinned venv; they skip on system `python3`) |
| Delivery states follow the protocol and only move forward | **PASS** (simulated mesh) | `store::mesh::tests::delivery_states_only_move_forward_and_follow_the_protocol`, `mesh::tests::a_conversation_with_every_delivery_state` |
| Only the user transmits; no automatic resend; saved messages wait | **PASS** (simulated mesh) | `disconnected_messages_wait_for_the_user_and_history_survives_a_restart`, `airtime_is_shared_so_bursts_are_limited`, `MESSAGING` command table test |
| Group writes only into empty slots, after approval; LoRa never changed; keys never stored or logged | **PASS** (simulated mesh) | `groups_are_added_only_to_empty_slots_and_invites_never_leak_keys`, `radio_wide_differences_are_explained`, `test_groups_and_invites_without_leaking_keys` |
| Assistant: reads no message text or keys; drafts and groups are buttons only | **PASS** | `mesh_lookups_are_read_only_and_leave_out_message_text`, `draft_suggestions_resolve_a_real_recipient_and_never_send`, `group_suggestions_are_checked_but_change_nothing`, `messages_context_explains_a_failure_and_a_draft_is_only_a_button`, `tests/agent-ui.test.ts` |
| Physical node over USB serial (H1–H11) | **BLOCKED** | no Meshtastic node available; nothing is claimed for hardware |
| TCP / Bluetooth transports | **NOT BUILT** | |

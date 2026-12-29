# Approval controller (plan)

**Status (2026-11-22): execution implemented for allowlisted models.** `ApprovalController` (src-tauri/src/policy.rs):

- mints in-core approvals only for non-blocking write plans with the exact typed phrase;
- binds each approval to every `WriteRequest` field;
- expires approvals after 120 s and allows each to be used once;
- re-derives the request from the store at execution time;
- `authorize` then requires the plan's (adapter, model) to be on `WRITE_ALLOWLIST`, which is pinned by a test and currently holds only `("chirp", "Baofeng_BF-F8HP")`, added for the supervised physical test.

`ChirpService::execute` (src-tauri/src/chirp.rs) then runs the write transaction, auditing every step (`write.started`, `write.aborted`, `write.result`):

1. **Port.** It must come from the latest discovery. The stored candidate must still hash to the approved value.
2. **Fresh read.** The radio must equal the plan's original backup **byte for byte** (`RADIO_CHANGED` otherwise; nothing is written). This is principle 4: a different radio, or changes made on the radio's keypad, stop the write.
3. **One upload** with CHIRP's driver (adapter contract v4 `write_image`). No retry.
4. **Read-back:**
   - stored as a new backup with its own profile (bindings are immutable);
   - compared with the approved image: `verified` (identical), `mismatch`, or `inconclusive` (write or read-back incomplete);
   - restore instructions with upstream CHIRP accompany every outcome.

QDMR (DMR) plans can still be approved, but `execute` always refuses them: there is no DMR write method.

## Guarded operations

`radio-write`, `backup-restore` (Phase 1/2); `firmware-flash`, `transmit` and `sdr-transmit` stay permanently denied in v1.

## Principles

1. **The Rust core is the only authority.** The webview submits a *request*; it cannot construct, forge or replay a token. The assistant can at most create a draft and a `request_radio_write` *proposal*, which the human approves or rejects in a separate UI step that the model cannot drive.
2. **Bind the approval to exactly what the human saw.** A token is valid only for one `WriteRequest` (see `policy.rs`):
   `device_id`, a hash of the corroborated device identity (vendor/model/hardware revision/firmware/interface), the original backup SHA-256, `profile_id` + `profile_revision`, the candidate image SHA-256, the diff SHA-256, and the adapter id + version.
3. **Short-lived and single-use.** Expires 120 s after approval; consumed on first use; never persisted, never logged in full.
4. **Re-validate immediately before IO.** At execution time the core re-reads identity from the device, re-verifies the backup hash from the store, recomputes the candidate and diff hashes from the current revision, and checks the token binding. Any mismatch aborts with no write and an audit entry.
5. **No automatic retry.** A failed or inconclusive write ends the transaction. The user sees the diagnostic, the backup path and hash, and the model-specific recovery procedure.
6. **Read back and compare.** The result is `verified`, `mismatch` or `inconclusive`. Squawk never reports success without a readback comparison.

## Flow

```text
UI: "Write to radio" (enabled only when a model is squawk-verified for write on this OS)
 → core: build WriteRequest from current revision + stored backup + fresh identity read
 → core: validation (schema, model capacity, firmware rules, frequency/TX review warnings)
 → UI: review screen — exact device, backup hash, full diff, warnings, rollback plan
 → human: types/clicks explicit confirmation (not pre-focused, not keyboard-repeatable)
 → core: mint token { request_hash, nonce, expires } held in memory only; audit "approval.granted"
 → core: lock device; re-validate (principle 4); worker.write(candidate) with progress, timeout, no retry
 → core: worker.read_image → compare → audit "write.result" {verified|mismatch|inconclusive}
 → token destroyed regardless of outcome
```

## Tests required before enabling (Phase 1 gate)

- A token cannot be created from TypeScript or from model output (no command returns or accepts one).
- Every binding field, changed after approval, aborts the write (one test per field).
- An expired or reused token is rejected; a revision race (head changed after approval) is rejected.
- Cancelling an approval or closing the review never writes.
- A worker crash, disconnect or timeout mid-write is never retried and yields `inconclusive` plus recovery guidance.
- The audit chain records request, approval, execution and result, with personal data redacted.
- Adversarial: injected text in repeater or channel names cannot alter the review screen or the bound request.

The Phase 0 tests that must keep passing are `policy::tests::every_guarded_operation_is_denied`, `protocol::tests::method_enum_matches_protocol_schema_and_has_no_write`, the command allowlist tests (Rust and `tests/reachability.test.ts`) and the supervisor's capability clamp tests. They are changed only together with this controller's tests.

## Phase 1 test coverage of this spec

| Requirement | Test |
|---|---|
| Token cannot be created from TS/model output | `ApprovalToken` has private fields; no command returns it; the UI only names a plan id (`tests/reachability.test.ts`) |
| Every binding field change aborts | `policy::tests::every_binding_field_change_aborts` (9 fields) |
| Expired / reused / replaced approvals rejected | `approvals_expire`, `approval_then_execute_is_still_write_disabled`, `missing_or_replaced_approvals_are_refused` |
| Revision race | `chirp_integration_import_preview_approve_execute_is_write_disabled` (REVISION_CONFLICT after a profile edit) |
| Blocked plans cannot be approved | `blocked_plans_and_wrong_confirmation_are_refused`; DJ596 end-to-end |
| Audit records request, approval, refusal | end-to-end test checks `write.preview`, `write.approval-refused`, `write.approved`, `write.blocked`; chain verified intact |
| Device re-identification before IO (fresh read must equal the original) | `chirp_integration_write_refuses_a_radio_that_no_longer_matches_the_backup` (emulator) |
| Write + read-back verification, single use | `chirp_integration_write_is_verified_by_read_back_and_single_use` (emulator) |
| Disconnect mid-write: no retry, `inconclusive`, recovery guidance | `chirp_integration_cable_pulled_mid_write_is_inconclusive_and_not_retried` (emulator) |
| Only allowlisted models write | `policy::tests::non_write_operations_are_always_denied_and_the_allowlist_is_pinned`, `approval_authorizes_only_allowlisted_models_and_only_once` |
| The same on a physical radio | pending: stage C of PHYSICAL-TEST-PROTOCOL.md with the owner's BF-F8HP |

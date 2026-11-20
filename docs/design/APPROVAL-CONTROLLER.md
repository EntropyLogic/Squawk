# Approval controller (plan)

**Status (Phase 1):** implemented up to, but not including, execution. `ApprovalController` (src-tauri/src/policy.rs):

- mints in-core approvals only for non-blocking write plans with the exact typed phrase;
- binds each approval to every `WriteRequest` field;
- expires approvals after 120 s and allows each to be used once;
- re-derives the request from the store at execution time.

`write_execute` verifies the binding and then always returns `WRITE_DISABLED`: `HARDWARE_WRITES_ENABLED` is `false` and the adapter contract has no write method. The remaining items below (device re-identification at execution, the write worker, readback, recovery) wait for the operator-supervised physical test (docs/design/PHYSICAL-TEST-PROTOCOL.md).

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
| Device re-identification before IO; write; readback; crash/disconnect mid-write | **BLOCKED**: needs hardware |

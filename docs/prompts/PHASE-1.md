# CODEX BRIEF — PHASE 1: CHIRP analog programming

**Prerequisite:** Phase 0 accepted. **Objective:** safe end-to-end analog workflows without replacing proven CHIRP radio protocols.

1. Pin a known-good CHIRP release/commit; review Python CLI/driver APIs and GPL obligations. Implement supervised worker discovery, identification, capabilities, model-specific read/download and decode with structured progress/errors. No writes initially.
2. Implement immutable original-image backups with hashes and restore instructions; refuse editing without backup. Keep raw vendor data and unknown fields.
3. Add normalized analog channels, tone/offset/device validations and memory-capacity checks; no automatic inference of TX; explicit user-entered TX requires advanced review.
4. Build radio read vs local profile import, field-level diff and write preview. Add Rust write authorization bound to exact device identity/hash/revision/time and manual approval. All AI routes stop at plan creation.
5. Add write worker and readback verification only after deterministic simulations and an operator-supervised physical test on a known model, cable, firmware and OS. No silent retry or background write.
6. Cover serial disconnection, busy port, transient errors, power loss planning, stale target identity, incompatible image, timeout, cancellation.

**Acceptance:** verified hardware backup, deliberate approved single-model write, readback semantic equivalence, recovery drill and compatibility report. Other CHIRP-listed models stay 'upstream reference' until tested. Add safe failure screenshots and changelog.

Branch `phase-1-analog`.

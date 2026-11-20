//! Hardware policy gate and approval controller (authoritative; the webview and
//! the AI cannot bypass it).
//!
//! Phase 1 status (docs/design/APPROVAL-CONTROLLER.md):
//! - A human can approve a *radio write plan*. The approval is held inside the core
//!   (never sent to the webview), bound to every hash in `WriteRequest`, single-use,
//!   and expires after `APPROVAL_TTL`.
//! - Executing an approved plan re-checks the binding and is then refused with
//!   `WRITE_DISABLED`: the Phase 1 physical gate (operator-supervised test on a known
//!   radio/cable/firmware/OS) has not passed, and no write method exists in the
//!   adapter contract.
//! - Firmware flashing and transmit are denied at request time, permanently in v1.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const HARDWARE_WRITES_ENABLED: bool = false;
pub const APPROVAL_TTL: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GuardedOperation { RadioWrite, FirmwareFlash, Transmit, SdrTransmit, BackupRestore }

impl GuardedOperation {
    pub const ALL: [GuardedOperation; 5] = [GuardedOperation::RadioWrite, GuardedOperation::FirmwareFlash, GuardedOperation::Transmit, GuardedOperation::SdrTransmit, GuardedOperation::BackupRestore];
}

/// Everything an approval is bound to. Any difference at execution time aborts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    pub plan_id: String,
    pub device_id: String,
    pub device_identity_sha256: String,
    pub original_backup_sha256: String,
    pub profile_id: String,
    pub profile_revision: i64,
    pub candidate_image_sha256: String,
    pub diff_sha256: String,
    pub adapter_id: String,
    pub adapter_version: String,
}

impl WriteRequest {
    /// Canonical hash of every binding field (order-independent canonical JSON).
    pub fn binding_sha256(&self) -> String {
        let v = serde_json::to_value(self).expect("request serializes");
        crate::util::sha256_hex(crate::profile::canonical_json(&v).as_bytes())
    }
}

/// Proof of a human approval. Fields are private and there is no public
/// constructor: only `ApprovalController::approve` creates one, and it never
/// leaves the Rust core.
#[derive(Debug)]
pub struct ApprovalToken { plan_id: String, nonce: u64 }

impl ApprovalToken {
    pub fn plan_id(&self) -> &str { &self.plan_id }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{operation:?} refused ({code}): {reason}")]
pub struct PolicyDenied { pub operation: GuardedOperation, pub code: &'static str, pub reason: String }

fn denied(operation: GuardedOperation, code: &'static str, reason: impl Into<String>) -> PolicyDenied {
    PolicyDenied { operation, code, reason: reason.into() }
}

/// Phase 0 entry point kept for non-write operations: always denies.
pub fn request_approval(operation: GuardedOperation, _request: &WriteRequest) -> Result<ApprovalToken, PolicyDenied> {
    Err(match operation {
        GuardedOperation::FirmwareFlash => denied(operation, "WRITE_DISABLED", "firmware flashing is excluded from initial releases"),
        GuardedOperation::Transmit | GuardedOperation::SdrTransmit => denied(operation, "WRITE_DISABLED", "Squawk never transmits RF"),
        GuardedOperation::RadioWrite | GuardedOperation::BackupRestore => denied(operation, "WRITE_DISABLED", "use ApprovalController for radio write plans; execution stays disabled until the Phase 1 physical gate passes"),
    })
}

#[derive(Debug)]
struct Pending { binding: String, nonce: u64, expires: Instant, used: bool }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalReceipt { pub plan_id: String, pub binding_sha256: String, pub expires_in_seconds: u64 }

/// Holds approvals in memory only. Not persisted, not serializable, not logged in full.
#[derive(Default)]
pub struct ApprovalController { pending: Mutex<HashMap<String, Pending>>, counter: Mutex<u64> }

impl ApprovalController {
    pub fn new() -> Self { Self::default() }

    /// The exact phrase a person must type to approve this request.
    pub fn confirmation_phrase(model: &str, changed_memories: usize) -> String {
        format!("WRITE {changed_memories} MEMORIES TO {model}")
    }

    /// Records a human approval. Refused if the plan has blocking findings or the
    /// typed confirmation does not match exactly.
    pub fn approve(&self, req: &WriteRequest, plan_blocking: bool, typed: &str, expected_phrase: &str, now: Instant) -> Result<(ApprovalToken, ApprovalReceipt), PolicyDenied> {
        let op = GuardedOperation::RadioWrite;
        if plan_blocking { return Err(denied(op, "PLAN_BLOCKED", "the write preview has blocking findings")); }
        if typed != expected_phrase { return Err(denied(op, "CONFIRMATION_MISMATCH", "the typed confirmation does not match")); }
        let nonce = { let mut c = self.counter.lock().unwrap(); *c += 1; *c };
        let binding = req.binding_sha256();
        self.pending.lock().unwrap().insert(req.plan_id.clone(), Pending { binding: binding.clone(), nonce, expires: now + APPROVAL_TTL, used: false });
        Ok((ApprovalToken { plan_id: req.plan_id.clone(), nonce }, ApprovalReceipt { plan_id: req.plan_id.clone(), binding_sha256: binding, expires_in_seconds: APPROVAL_TTL.as_secs() }))
    }

    /// Looks up the in-core approval for a plan (the webview only ever names the plan).
    pub fn token_for(&self, plan_id: &str) -> Option<ApprovalToken> {
        self.pending.lock().unwrap().get(plan_id).map(|p| ApprovalToken { plan_id: plan_id.into(), nonce: p.nonce })
    }

    pub fn revoke(&self, plan_id: &str) { self.pending.lock().unwrap().remove(plan_id); }

    /// Verifies the approval against the *current* request (re-derived from the device,
    /// store and plan at execution time) and consumes it. Single use.
    pub fn verify_and_consume(&self, token: &ApprovalToken, current: &WriteRequest, now: Instant) -> Result<(), PolicyDenied> {
        let op = GuardedOperation::RadioWrite;
        let mut pending = self.pending.lock().unwrap();
        let p = pending.get_mut(&token.plan_id).ok_or_else(|| denied(op, "NO_APPROVAL", "no approval exists for this plan"))?;
        if p.nonce != token.nonce { return Err(denied(op, "NO_APPROVAL", "approval was replaced")); }
        if p.used { return Err(denied(op, "APPROVAL_USED", "approvals are single-use")); }
        if now > p.expires { pending.remove(&token.plan_id); return Err(denied(op, "APPROVAL_EXPIRED", "approval expired; review the plan again")); }
        if current.plan_id != token.plan_id || current.binding_sha256() != p.binding {
            pending.remove(&token.plan_id);
            return Err(denied(op, "BINDING_CHANGED", "device, backup, profile revision, candidate or diff changed after approval"));
        }
        p.used = true;
        Ok(())
    }

    /// Phase 1: after a successful binding check the write is still refused.
    pub fn execute(&self, token: &ApprovalToken, current: &WriteRequest, now: Instant) -> Result<(), PolicyDenied> {
        self.verify_and_consume(token, current, now)?;
        Err(denied(GuardedOperation::RadioWrite, "WRITE_DISABLED",
            "approval verified, but radio writes stay disabled until the Phase 1 physical gate (operator-supervised test on a known radio, cable, firmware and OS) passes; the adapter contract has no write method"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> WriteRequest {
        WriteRequest { plan_id: "wp-1".into(), device_id: "file:bk-1".into(), device_identity_sha256: "1".repeat(64), original_backup_sha256: "2".repeat(64),
            profile_id: "p".into(), profile_revision: 4, candidate_image_sha256: "3".repeat(64), diff_sha256: "4".repeat(64), adapter_id: "chirp".into(), adapter_version: "0.2.0".into() }
    }
    const PHRASE: &str = "WRITE 2 MEMORIES TO Baofeng_UV-5R";

    #[test]
    #[allow(clippy::assertions_on_constants)] // intentional: pins the compile-time switch
    fn non_write_operations_are_always_denied_and_writes_stay_disabled() {
        assert!(!HARDWARE_WRITES_ENABLED);
        for op in GuardedOperation::ALL {
            let d = request_approval(op, &req()).unwrap_err();
            assert_eq!((d.code, d.operation), ("WRITE_DISABLED", op));
        }
    }

    #[test]
    fn approval_then_execute_is_still_write_disabled() {
        let c = ApprovalController::new();
        let now = Instant::now();
        let (token, receipt) = c.approve(&req(), false, PHRASE, PHRASE, now).unwrap();
        assert_eq!(receipt.binding_sha256, req().binding_sha256());
        assert_eq!(c.execute(&token, &req(), now).unwrap_err().code, "WRITE_DISABLED");
        // Single use: the consumed approval cannot be replayed.
        assert_eq!(c.execute(&c.token_for("wp-1").unwrap(), &req(), now).unwrap_err().code, "APPROVAL_USED");
    }

    #[test]
    fn blocked_plans_and_wrong_confirmation_are_refused() {
        let c = ApprovalController::new();
        assert_eq!(c.approve(&req(), true, PHRASE, PHRASE, Instant::now()).unwrap_err().code, "PLAN_BLOCKED");
        assert_eq!(c.approve(&req(), false, "write 2 memories to baofeng_uv-5r", PHRASE, Instant::now()).unwrap_err().code, "CONFIRMATION_MISMATCH");
        assert!(c.token_for("wp-1").is_none());
    }

    #[test]
    fn every_binding_field_change_aborts() {
        type Mutator = fn(&mut WriteRequest);
        let mutations: [(&str, Mutator); 9] = [
            ("device_id", |r| r.device_id.push('x')),
            ("device_identity", |r| r.device_identity_sha256 = "9".repeat(64)),
            ("backup", |r| r.original_backup_sha256 = "9".repeat(64)),
            ("profile", |r| r.profile_id.push('x')),
            ("revision", |r| r.profile_revision += 1),
            ("candidate", |r| r.candidate_image_sha256 = "9".repeat(64)),
            ("diff", |r| r.diff_sha256 = "9".repeat(64)),
            ("adapter", |r| r.adapter_id.push('x')),
            ("adapter_version", |r| r.adapter_version.push('x')),
        ];
        for (name, mutate) in mutations {
            let c = ApprovalController::new();
            let now = Instant::now();
            let (token, _) = c.approve(&req(), false, PHRASE, PHRASE, now).unwrap();
            let mut changed = req();
            mutate(&mut changed);
            assert_eq!(c.execute(&token, &changed, now).unwrap_err().code, "BINDING_CHANGED", "{name}");
            assert!(c.token_for("wp-1").is_none(), "{name}: approval discarded after a binding failure");
        }
    }

    #[test]
    fn approvals_expire() {
        let c = ApprovalController::new();
        let now = Instant::now();
        let (token, _) = c.approve(&req(), false, PHRASE, PHRASE, now).unwrap();
        assert_eq!(c.execute(&token, &req(), now + APPROVAL_TTL + Duration::from_secs(1)).unwrap_err().code, "APPROVAL_EXPIRED");
    }

    #[test]
    fn missing_or_replaced_approvals_are_refused() {
        let c = ApprovalController::new();
        let now = Instant::now();
        let (old, _) = c.approve(&req(), false, PHRASE, PHRASE, now).unwrap();
        let (_new, _) = c.approve(&req(), false, PHRASE, PHRASE, now).unwrap();
        assert_eq!(c.execute(&old, &req(), now).unwrap_err().code, "NO_APPROVAL");
        c.revoke("wp-1");
        assert!(c.token_for("wp-1").is_none());
    }

    #[test]
    fn confirmation_phrase_names_model_and_count() {
        assert_eq!(ApprovalController::confirmation_phrase("Baofeng_UV-5R", 2), PHRASE);
    }
}

//! Hardware policy gate (authoritative; the webview and the AI cannot bypass it).
//!
//! Phase 0 status: every guarded operation is DENIED. `ApprovalToken` has a
//! private field and no constructor, so no code outside this module can create
//! one, and this module never does. The binding fields below are the design for
//! the Phase 1 approval controller (docs/design/APPROVAL-CONTROLLER.md).

use serde::Serialize;

pub const HARDWARE_WRITES_ENABLED: bool = false;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum GuardedOperation { RadioWrite, FirmwareFlash, Transmit, SdrTransmit, BackupRestore }

impl GuardedOperation {
    pub const ALL: [GuardedOperation; 5] = [GuardedOperation::RadioWrite, GuardedOperation::FirmwareFlash, GuardedOperation::Transmit, GuardedOperation::SdrTransmit, GuardedOperation::BackupRestore];
}

/// Everything an approval must be bound to (Phase 1 design; unused in Phase 0).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WriteRequest {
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

/// Proof of a human approval. Unconstructible in this build.
#[derive(Debug)]
pub struct ApprovalToken { _private: () }

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{operation:?} is disabled in this build: {reason}")]
pub struct PolicyDenied { pub operation: GuardedOperation, pub code: &'static str, pub reason: &'static str }

/// The only entry point for guarded operations. Always denies in Phase 0.
pub fn request_approval(operation: GuardedOperation, _request: &WriteRequest) -> Result<ApprovalToken, PolicyDenied> {
    Err(PolicyDenied {
        operation,
        code: "WRITE_DISABLED",
        reason: match operation {
            GuardedOperation::FirmwareFlash => "firmware flashing is excluded from initial releases",
            GuardedOperation::Transmit | GuardedOperation::SdrTransmit => "Squawk never transmits RF",
            GuardedOperation::RadioWrite | GuardedOperation::BackupRestore => "radio writes stay disabled until the Phase 1 safety gates pass on physical hardware",
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req() -> WriteRequest {
        WriteRequest { device_id: "d".into(), device_identity_sha256: "0".repeat(64), original_backup_sha256: "0".repeat(64), profile_id: "p".into(), profile_revision: 1,
            candidate_image_sha256: "0".repeat(64), diff_sha256: "0".repeat(64), adapter_id: "sim".into(), adapter_version: "0".into() }
    }

    #[test]
    #[allow(clippy::assertions_on_constants)] // intentional: pins the compile-time switch
    fn every_guarded_operation_is_denied() {
        assert!(!HARDWARE_WRITES_ENABLED);
        for op in GuardedOperation::ALL {
            let denied = request_approval(op, &req()).unwrap_err();
            assert_eq!(denied.code, "WRITE_DISABLED");
            assert_eq!(denied.operation, op);
        }
    }
}

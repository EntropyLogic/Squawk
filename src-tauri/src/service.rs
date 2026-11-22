//! Types and helpers shared by the adapter services (CHIRP in Phase 1, QDMR in Phase 2).

use crate::adapters::protocol::{AdapterError, AdapterInfo, ModelInfo, ProbeResult, Unmapped, UpstreamInfo};
use crate::policy::PolicyDenied;
use crate::profile::RadioProfile;
use crate::store::{BackupMeta, DeviceBinding, Store, StoreError, WritePlanMeta};
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex as StdMutex;

pub const MAX_IMPORT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    #[error(transparent)]
    Adapter(#[from] AdapterError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Policy(#[from] PolicyDenied),
    #[error("{message}")]
    Rejected { code: &'static str, message: String },
}

pub(crate) fn rejected(code: &'static str, message: impl Into<String>) -> ServiceError { ServiceError::Rejected { code, message: message.into() } }

impl ServiceError {
    /// The error code, as the UI and the audit log show it.
    pub fn code(&self) -> String {
        match self {
            ServiceError::Adapter(a) => a.code.as_str(),
            ServiceError::Store(s) => s.code().to_string(),
            ServiceError::Policy(p) => p.code.to_string(),
            ServiceError::Rejected { code, .. } => code.to_string(),
        }
    }
}

/// Records a failed radio read in the audit log (code only; no port name, which can carry a
/// cable serial). Successful reads are recorded by `backup.store`.
pub(crate) fn audit_failed_read(store: &StdMutex<Store>, adapter: &str, model: &str, error: &ServiceError) {
    if let Ok(mut st) = store.lock() {
        let _ = st.append_audit(crate::store::AuditActor::User, "device.read", None, crate::store::Outcome::Error, serde_json::json!({ "adapter": adapter, "model": model, "code": error.code() }));
    }
}

pub(crate) fn lock(store: &StdMutex<Store>) -> Result<std::sync::MutexGuard<'_, Store>, ServiceError> {
    store.lock().map_err(|_| rejected("STORE_UNAVAILABLE", "store lock poisoned"))
}

/// One preview finding. `number` is a device memory number (CHIRP) or null; `key` is a
/// codeplug entity key such as "channel:ch3" (QDMR) or null.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub level: &'static str,
    pub code: &'static str,
    pub number: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub text: String,
}

pub(crate) fn finding(level: &'static str, code: &'static str, number: Option<i64>, text: impl Into<String>) -> Finding {
    Finding { level, code, number, key: None, text: text.into() }
}

pub(crate) fn entity_finding(level: &'static str, code: &'static str, key: impl Into<String>, text: impl Into<String>) -> Finding {
    Finding { level, code, number: None, key: Some(key.into()), text: text.into() }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult { pub backup: BackupMeta, pub binding: DeviceBinding, pub profile: RadioProfile, pub unmapped: Vec<Unmapped> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult { pub file_name: String, pub image_b64: String, pub sha256: String, pub restore_instructions: String }

/// A write preview. `changed_memories` counts changed device memories (CHIRP) or
/// changed codeplug entities (QDMR); the confirmation phrase names which.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub plan: Option<WritePlanMeta>,
    pub findings: Vec<Finding>,
    pub diff: Value,
    pub changed_memories: usize,
    pub confirmation_phrase: Option<String>,
    pub writes_enabled: bool,
}

impl Preview {
    pub(crate) fn without_plan(findings: Vec<Finding>) -> Preview {
        Preview { plan: None, findings, diff: serde_json::json!({}), changed_memories: 0, confirmation_phrase: None, writes_enabled: false }
    }
}

/// Private per-session HOME for a worker so upstream tools never touch the user's home.
pub fn session_home(adapter: &str) -> std::io::Result<PathBuf> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!("squawk-{adapter}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

/// Worker status as shown in the UI (no absolute paths: they may contain a user name).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterStatus {
    pub ready: bool,
    pub missing: Vec<String>,
    pub adapter: Option<AdapterInfo>,
    pub upstream: Option<UpstreamInfo>,
    pub contract: Option<u32>,
    pub probe: Option<ProbeResult>,
    pub error: Option<AdapterError>,
}

impl AdapterStatus {
    pub(crate) fn unavailable(missing: Vec<String>, error: Option<AdapterError>) -> AdapterStatus {
        AdapterStatus { ready: false, missing, adapter: None, upstream: None, contract: None, probe: None, error }
    }
}

/// The editable profile created from a decoded image: its identity comes from the
/// immutable backup it is bound to, never from the worker.
pub(crate) fn profile_from_decode(mut p: RadioProfile, backup: &BackupMeta, info: &ModelInfo) -> RadioProfile {
    p.id = format!("radio-{}", backup.id.trim_start_matches("bk-"));
    let label = if backup.source == "device-read" { "read" } else { "import" };
    p.name = format!("{} {} {} {}", info.vendor, info.model, label, &backup.created_at[..10]).chars().take(70).collect();
    p.revision = 1.0;
    p.target_radio_model = Some(info.id.clone());
    p.updated_at = backup.created_at.clone();
    p
}

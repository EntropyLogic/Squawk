pub mod adapters;
pub mod policy;
pub mod profile;
pub mod store;
pub mod util;

use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{Manager, State};

/// Every command the webview may invoke. Kept as a constant so tests (Rust and
/// tests/reachability.test.ts) can assert no hardware/firmware/transmit/shell
/// command is reachable. Keep in sync with `generate_handler!` below.
pub const COMMANDS: &[&str] = &[
    "native_status", "storage_status", "profile_load", "profile_save", "profile_snapshot", "profile_revisions", "audit_recent", "backups_list",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeStatus {
    app: &'static str,
    version: &'static str,
    hardware_writes_enabled: bool,
    driver_backends_connected: bool,
    storage: &'static str,
    message: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    issues: Option<Vec<profile::Issue>>,
}

impl From<store::StoreError> for CommandError {
    fn from(e: store::StoreError) -> Self {
        let issues = if let store::StoreError::Invalid(i) = &e { Some(i.clone()) } else { None };
        CommandError { code: e.code().into(), message: e.to_string(), issues }
    }
}

pub struct AppState {
    store: Result<Mutex<store::Store>, String>,
}

impl AppState {
    fn store(&self) -> Result<std::sync::MutexGuard<'_, store::Store>, CommandError> {
        match &self.store {
            Ok(m) => m.lock().map_err(|_| CommandError { code: "STORE_UNAVAILABLE".into(), message: "store lock poisoned".into(), issues: None }),
            Err(reason) => Err(CommandError { code: "STORE_UNAVAILABLE".into(), message: reason.clone(), issues: None }),
        }
    }
}

#[tauri::command]
fn native_status(state: State<'_, AppState>) -> NativeStatus {
    NativeStatus {
        app: "Squawk",
        version: env!("CARGO_PKG_VERSION"),
        hardware_writes_enabled: policy::HARDWARE_WRITES_ENABLED,
        driver_backends_connected: false,
        storage: if state.store.is_ok() { "sqlite" } else { "unavailable" },
        message: "Native shell initialized; device integrations require separately verified adapters.",
    }
}

#[tauri::command]
async fn storage_status(state: State<'_, AppState>) -> Result<store::StoreStatus, CommandError> { Ok(state.store()?.status()?) }

#[tauri::command]
async fn profile_load(state: State<'_, AppState>, id: String) -> Result<Option<profile::RadioProfile>, CommandError> { Ok(state.store()?.load_profile(&id)?) }

/// The webview is untrusted: the profile is re-parsed and re-validated here.
#[tauri::command]
async fn profile_save(state: State<'_, AppState>, profile: Value, expected_head: Option<i64>) -> Result<store::SaveOutcome, CommandError> {
    let parsed = profile::parse_profile_value(profile).map_err(|e| CommandError { code: e.code().into(), message: e.to_string(), issues: None })?;
    Ok(state.store()?.save_profile(&parsed, expected_head, store::RevisionActor::User)?)
}

#[tauri::command]
async fn profile_snapshot(state: State<'_, AppState>, id: String) -> Result<store::RevisionMeta, CommandError> { Ok(state.store()?.snapshot_profile(&id, store::RevisionActor::User)?) }

#[tauri::command]
async fn profile_revisions(state: State<'_, AppState>, id: String) -> Result<Vec<store::RevisionMeta>, CommandError> { Ok(state.store()?.list_revisions(&id)?) }

#[tauri::command]
async fn audit_recent(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<store::AuditEntry>, CommandError> { Ok(state.store()?.recent_audit(limit.unwrap_or(50))?) }

#[tauri::command]
async fn backups_list(state: State<'_, AppState>) -> Result<Vec<store::BackupMeta>, CommandError> { Ok(state.store()?.list_backups()?) }

fn open_store(app: &tauri::App) -> Result<store::Store, String> {
    let dir = app.path().app_data_dir().map_err(|e| format!("no app data directory: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create app data directory: {}", e.kind()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    store::Store::open(&dir.join("squawk.sqlite3")).map_err(|e| e.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let store = open_store(app);
            if let Err(reason) = &store { eprintln!("squawk: local store unavailable: {reason}"); }
            app.manage(AppState { store: store.map(Mutex::new) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            native_status, storage_status, profile_load, profile_save, profile_snapshot, profile_revisions, audit_recent, backups_list
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Squawk desktop application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn command_allowlist_matches_handler_and_has_no_hardware_commands() {
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").unwrap() + "generate_handler![".len();
        let end = start + src[start..].find(']').unwrap();
        let mut registered: Vec<&str> = src[start..end].split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
        let mut declared = super::COMMANDS.to_vec();
        registered.sort();
        declared.sort();
        assert_eq!(registered, declared);
        for c in super::COMMANDS {
            for bad in ["write", "flash", "transmit", "upload", "shell", "exec", "spawn", "serial", "usb", "worker", "firmware"] {
                assert!(!c.contains(bad), "{c} looks like a hardware/process command");
            }
        }
    }
}

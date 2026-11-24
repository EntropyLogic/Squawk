pub mod adapters;
pub mod agent;
pub mod chirp;
pub mod dmr;
pub mod mesh;
pub mod policy;
pub mod profile;
pub mod sdr;
pub mod service;
pub mod sources;
pub mod store;
pub mod util;

use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

/// Every command the webview may invoke. Kept as a constant so tests (Rust and
/// tests/reachability.test.ts) can assert exactly what is reachable. Keep in sync
/// with `generate_handler!` below.
pub const COMMANDS: &[&str] = &[
    "native_status", "storage_status", "profile_load", "profile_save", "profile_snapshot", "profile_revisions", "profiles_list", "audit_recent",
    "backups_list", "backup_export", "device_binding_get",
    "chirp_status", "chirp_models", "chirp_capabilities", "chirp_discover", "chirp_identify_image", "chirp_import_image", "chirp_read_radio", "chirp_cancel",
    "dmr_status", "dmr_models", "dmr_capabilities", "dmr_discover", "dmr_identify_codeplug", "dmr_import_codeplug", "dmr_read_radio", "dmr_cancel", "dmr_convert_preview",
    "write_preview", "write_approve", "write_execute",
    "agent_status", "agent_model_details", "agent_run", "agent_cancel", "agent_apply", "agent_reject", "agent_reset",
    "sources_list", "sources_import_file", "sources_add_web", "sources_add_preset", "sources_refresh", "sources_remove", "repeaters_search", "repeaters_lookup",
    "sdr_status", "sdr_discover", "sdr_start", "sdr_tune", "sdr_gain", "sdr_demod", "sdr_record", "sdr_stop", "sdr_presets_list", "sdr_preset_save", "sdr_preset_delete",
    "mesh_status", "mesh_discover", "mesh_connect", "mesh_disconnect", "mesh_conversations", "mesh_messages", "mesh_send", "mesh_queue", "mesh_resend", "mesh_read",
    "mesh_draft", "mesh_nodes", "mesh_alias", "mesh_open_direct", "mesh_group_add", "mesh_invite", "mesh_invite_parse", "mesh_invite_join",
    "mesh_config_plan", "mesh_config_apply", "mesh_backups", "mesh_restore_plan", "mesh_restore_apply",
    "mesh_team_create", "mesh_teams", "mesh_team_link", "mesh_team_delete",
];

/// Squawk Messages commands (ADR-009) and what each does to the radio. A test requires every
/// `mesh_*` command to be listed, and pins which ones transmit and which write the node's
/// configuration. Transmissions happen only when the user presses Send or Retry; configuration
/// writes only after the user approved the exact change.
pub const MESSAGING: &[(&str, &str, &str)] = &[
    ("mesh_status", "local", "reads the core's session and stored history"),
    ("mesh_discover", "local", "lists serial ports in a short-lived worker; opens nothing"),
    ("mesh_connect", "connect", "opens a session with one node (reads its identity, channels and node list)"),
    ("mesh_disconnect", "connect", "closes the session"),
    ("mesh_conversations", "local", "reads stored conversations"),
    ("mesh_messages", "local", "reads stored messages"),
    ("mesh_send", "transmit", "sends one message through the node; only when the user pressed Send"),
    ("mesh_queue", "local", "saves a message to send later; nothing is transmitted"),
    ("mesh_resend", "transmit", "sends a failed, unconfirmed or queued message again; only when the user pressed Retry or Send"),
    ("mesh_read", "local", "marks a conversation read"),
    ("mesh_draft", "local", "saves a draft"),
    ("mesh_nodes", "local", "reads the stored node list"),
    ("mesh_alias", "local", "saves the user's own name for a node"),
    ("mesh_open_direct", "local", "finds or creates the conversation with a node"),
    ("mesh_group_add", "configure", "writes a new group into an empty channel slot, after the user approved the exact change"),
    ("mesh_invite", "local", "builds the invite link for a group (carries its key; never stored)"),
    ("mesh_invite_parse", "local", "reads an invite link; the key stays in the worker"),
    ("mesh_invite_join", "configure", "writes a group from an invite into an empty slot, after the user approved it"),
    ("mesh_config_plan", "local", "shows the exact change a node-settings request would make; writes nothing"),
    ("mesh_config_apply", "configure", "changes node settings the user approved (digest), after a backup; reads them back (ADR-010)"),
    ("mesh_backups", "local", "lists node backup files by name"),
    ("mesh_restore_plan", "local", "shows what restoring a backup would change; writes nothing"),
    ("mesh_restore_apply", "configure", "restores a backup the user approved (digest), after a fresh backup; reads it back (ADR-010)"),
    ("mesh_team_create", "local", "creates a team kit file on this computer (fresh keys); nothing is sent or written to a radio"),
    ("mesh_teams", "local", "lists teams and the radios set up from them"),
    ("mesh_team_link", "local", "builds a team's setup link for phones (carries its keys; never stored)"),
    ("mesh_team_delete", "local", "deletes a team kit file and its roster; radios keep their settings"),
];

/// Software-defined-radio commands (Phase 4, ADR-004), with why each is receive-only.
/// A test requires every `sdr_*` command to be listed here.
pub const RECEIVE_ONLY: &[(&str, &str)] = &[
    ("sdr_status", "reads the core's copy of the receiver state"),
    ("sdr_discover", "lists receivers in a short-lived worker process; opens nothing"),
    ("sdr_start", "starts an RX-only stream in the worker (the SoapySDR binding has no TX stream and no setting writes)"),
    ("sdr_tune", "changes the receive frequency of a running stream"),
    ("sdr_gain", "changes receive gain (or automatic gain) of a running stream"),
    ("sdr_demod", "changes the software demodulator; no device IO"),
    ("sdr_record", "starts or stops a WAV recording of demodulated audio in the app's recordings folder"),
    ("sdr_stop", "stops the stream and the worker process"),
    ("sdr_presets_list", "reads saved listening presets"),
    ("sdr_preset_save", "stores a listening preset (no transmit fields exist)"),
    ("sdr_preset_delete", "deletes a listening preset"),
];

/// Commands that can use the network beyond 127.0.0.1, with the reason each is acceptable.
/// A test fails if any other code path reaches `sources::fetch`.
pub const NETWORK: &[(&str, &str)] = &[
    ("sources_refresh", "downloads one https repeater list the user added, only when the user presses Refresh (sources/fetch.rs; ADR-007)"),
];

/// Commands whose names mention a hardware concept, with the reason each is safe.
/// Anything else matching a hardware word fails the allowlist test.
pub const HARDWARE_ADJACENT: &[(&str, &str)] = &[
    ("chirp_read_radio", "read-only clone download; exact typed confirmation; port must come from the latest discovery"),
    ("dmr_read_radio", "read-only dmrconf codeplug read (experimental, unverified on hardware); exact typed confirmation; port must come from the latest discovery"),
    ("write_preview", "builds an in-memory candidate image and stores the plan; no device IO"),
    ("write_approve", "records an in-core, single-use, expiring approval; no device IO"),
    ("write_execute", "writes an approved plan only for models on policy::WRITE_ALLOWLIST (Baofeng BF-F8HP via CHIRP), after a fresh read matches the original backup; never retried; read-back verified; DMR always refused"),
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
    #[serde(skip_serializing_if = "Option::is_none")]
    details: Option<Value>,
}

impl CommandError {
    fn new(code: impl Into<String>, message: impl Into<String>) -> Self { CommandError { code: code.into(), message: message.into(), issues: None, details: None } }
}

impl From<store::StoreError> for CommandError {
    fn from(e: store::StoreError) -> Self {
        let issues = if let store::StoreError::Invalid(i) = &e { Some(i.clone()) } else { None };
        CommandError { code: e.code().into(), message: e.to_string(), issues, details: None }
    }
}

impl From<service::ServiceError> for CommandError {
    fn from(e: service::ServiceError) -> Self {
        match e {
            service::ServiceError::Adapter(a) => CommandError { code: a.code.as_str(), message: a.message, issues: None, details: a.details },
            service::ServiceError::Store(s) => s.into(),
            service::ServiceError::Policy(p) => CommandError::new(p.code, p.reason),
            service::ServiceError::Rejected { code, message } => CommandError::new(code, message),
        }
    }
}

pub struct AppState {
    store: Result<std::sync::Arc<Mutex<store::Store>>, String>,
    mesh: std::sync::Arc<mesh::MeshService>,
    chirp: chirp::ChirpService,
    dmr: dmr::DmrService,
    agent: agent::AgentService,
    sdr: std::sync::Arc<sdr::service::SdrService>,
}

/// Which adapter service owns a stored backup, binding or plan. Unknown adapters are refused.
enum Owner { Chirp, Dmr }
fn owner(adapter_id: &str) -> Result<Owner, CommandError> {
    match adapter_id {
        chirp::ADAPTER_ID => Ok(Owner::Chirp),
        dmr::ADAPTER_ID => Ok(Owner::Dmr),
        _ => Err(CommandError::new("WRONG_ADAPTER", "this item belongs to an adapter this build does not have")),
    }
}

impl AppState {
    fn store_mutex(&self) -> Result<&Mutex<store::Store>, CommandError> {
        self.store.as_ref().map(|s| s.as_ref()).map_err(|reason| CommandError::new("STORE_UNAVAILABLE", reason.clone()))
    }
    fn store_arc(&self) -> Result<std::sync::Arc<Mutex<store::Store>>, CommandError> {
        self.store.as_ref().cloned().map_err(|reason| CommandError::new("STORE_UNAVAILABLE", reason.clone()))
    }
    fn store(&self) -> Result<std::sync::MutexGuard<'_, store::Store>, CommandError> {
        self.store_mutex()?.lock().map_err(|_| CommandError::new("STORE_UNAVAILABLE", "store lock poisoned"))
    }
}

fn decode_b64(s: &str) -> Result<Vec<u8>, CommandError> {
    if s.len() > chirp::MAX_IMPORT_BYTES / 3 * 4 + 4 { return Err(CommandError::new("BACKUP_SIZE", "image file is too large")); }
    base64::engine::general_purpose::STANDARD.decode(s.as_bytes()).map_err(|_| CommandError::new("parse.shape", "image is not valid base64"))
}

#[tauri::command]
fn native_status(state: State<'_, AppState>) -> NativeStatus {
    NativeStatus {
        app: "Squawk",
        version: env!("CARGO_PKG_VERSION"),
        hardware_writes_enabled: policy::any_writes_enabled(),
        driver_backends_connected: false,
        storage: if state.store.is_ok() { "sqlite" } else { "unavailable" },
        message: "Native shell initialized. Radio writes are disabled; CHIRP and QDMR reads are experimental and unverified on hardware. The assistant runs only on local Ollama models and can only propose drafts.",
    }
}

#[tauri::command]
async fn storage_status(state: State<'_, AppState>) -> Result<store::StoreStatus, CommandError> { Ok(state.store()?.status()?) }

#[tauri::command]
async fn profile_load(state: State<'_, AppState>, id: String) -> Result<Option<profile::RadioProfile>, CommandError> { Ok(state.store()?.load_profile(&id)?) }

/// The webview is untrusted: the profile is re-parsed and re-validated here.
#[tauri::command]
async fn profile_save(state: State<'_, AppState>, profile: Value, expected_head: Option<i64>) -> Result<store::SaveOutcome, CommandError> {
    let parsed = profile::parse_profile_value(profile).map_err(|e| CommandError::new(e.code(), e.to_string()))?;
    Ok(state.store()?.save_profile(&parsed, expected_head, store::RevisionActor::User)?)
}

#[tauri::command]
async fn profile_snapshot(state: State<'_, AppState>, id: String) -> Result<store::RevisionMeta, CommandError> { Ok(state.store()?.snapshot_profile(&id, store::RevisionActor::User)?) }

#[tauri::command]
async fn profile_revisions(state: State<'_, AppState>, id: String) -> Result<Vec<store::RevisionMeta>, CommandError> { Ok(state.store()?.list_revisions(&id)?) }

#[tauri::command]
async fn profiles_list(state: State<'_, AppState>) -> Result<Vec<store::ProfileSummary>, CommandError> { Ok(state.store()?.list_profiles()?) }

#[tauri::command]
async fn audit_recent(state: State<'_, AppState>, limit: Option<u32>) -> Result<Vec<store::AuditEntry>, CommandError> { Ok(state.store()?.recent_audit(limit.unwrap_or(50))?) }

#[tauri::command]
async fn backups_list(state: State<'_, AppState>) -> Result<Vec<store::BackupMeta>, CommandError> { Ok(state.store()?.list_backups()?) }

#[tauri::command]
async fn backup_export(state: State<'_, AppState>, backup_id: String) -> Result<chirp::ExportResult, CommandError> {
    let adapter = state.store()?.backup_meta(&backup_id)?.adapter_id;
    Ok(match owner(&adapter)? {
        Owner::Chirp => state.chirp.export_backup(state.store_mutex()?, &backup_id).await?,
        Owner::Dmr => state.dmr.export_backup(state.store_mutex()?, &backup_id).await?,
    })
}

#[tauri::command]
async fn device_binding_get(state: State<'_, AppState>, profile_id: String) -> Result<Option<store::DeviceBinding>, CommandError> { Ok(state.store()?.device_binding(&profile_id)?) }

#[tauri::command]
async fn chirp_status(state: State<'_, AppState>) -> Result<chirp::ChirpStatus, CommandError> { Ok(state.chirp.status().await) }

#[tauri::command]
async fn chirp_models(state: State<'_, AppState>) -> Result<Vec<adapters::protocol::ModelInfo>, CommandError> { Ok(state.chirp.models().await?) }

#[tauri::command]
async fn chirp_capabilities(state: State<'_, AppState>, model: String) -> Result<adapters::protocol::Capabilities, CommandError> { Ok(state.chirp.capabilities(&model).await?) }

#[tauri::command]
async fn chirp_discover(state: State<'_, AppState>) -> Result<Vec<adapters::protocol::Candidate>, CommandError> { Ok(state.chirp.discover().await?) }

#[tauri::command]
async fn chirp_identify_image(state: State<'_, AppState>, image_b64: String) -> Result<adapters::protocol::ImageIdentity, CommandError> {
    Ok(state.chirp.identify(&decode_b64(&image_b64)?).await?)
}

#[tauri::command]
async fn chirp_import_image(state: State<'_, AppState>, image_b64: String, model: String, allow_model_mismatch: Option<bool>) -> Result<chirp::ImportResult, CommandError> {
    let bytes = decode_b64(&image_b64)?;
    Ok(state.chirp.import_image_with(state.store_mutex()?, &bytes, &model, allow_model_mismatch == Some(true)).await?)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload { done: u64, total: u64, stage: String }

#[tauri::command]
async fn chirp_read_radio(app: tauri::AppHandle, state: State<'_, AppState>, port: String, model: String, confirmation: String, allow_model_mismatch: Option<bool>) -> Result<chirp::ImportResult, CommandError> {
    let mut on_progress = |e: adapters::protocol::AdapterEvent| {
        if let adapters::protocol::AdapterEvent::Progress { done, total, stage } = e { let _ = app.emit("chirp-progress", ProgressPayload { done, total, stage }); }
    };
    Ok(state.chirp.read_radio_with(state.store_mutex()?, &port, &model, &confirmation, allow_model_mismatch == Some(true), &mut on_progress).await?)
}

#[tauri::command]
fn chirp_cancel(state: State<'_, AppState>) -> bool { state.chirp.cancel() }

#[tauri::command]
async fn dmr_status(state: State<'_, AppState>) -> Result<service::AdapterStatus, CommandError> { Ok(state.dmr.status().await) }

#[tauri::command]
async fn dmr_models(state: State<'_, AppState>) -> Result<Vec<adapters::protocol::ModelInfo>, CommandError> { Ok(state.dmr.models().await?) }

#[tauri::command]
async fn dmr_capabilities(state: State<'_, AppState>, model: String) -> Result<adapters::protocol::Capabilities, CommandError> { Ok(state.dmr.capabilities(&model).await?) }

#[tauri::command]
async fn dmr_discover(state: State<'_, AppState>) -> Result<Vec<adapters::protocol::Candidate>, CommandError> { Ok(state.dmr.discover().await?) }

#[tauri::command]
async fn dmr_identify_codeplug(state: State<'_, AppState>, image_b64: String) -> Result<adapters::protocol::ImageIdentity, CommandError> {
    Ok(state.dmr.identify(&decode_b64(&image_b64)?).await?)
}

#[tauri::command]
async fn dmr_import_codeplug(state: State<'_, AppState>, image_b64: String, model: String) -> Result<service::ImportResult, CommandError> {
    let bytes = decode_b64(&image_b64)?;
    Ok(state.dmr.import_codeplug(state.store_mutex()?, &bytes, &model).await?)
}

#[tauri::command]
async fn dmr_read_radio(app: tauri::AppHandle, state: State<'_, AppState>, port: String, model: String, confirmation: String) -> Result<service::ImportResult, CommandError> {
    let mut on_progress = |e: adapters::protocol::AdapterEvent| {
        if let adapters::protocol::AdapterEvent::Progress { done, total, stage } = e { let _ = app.emit("dmr-progress", ProgressPayload { done, total, stage }); }
    };
    Ok(state.dmr.read_radio(state.store_mutex()?, &port, &model, &confirmation, &mut on_progress).await?)
}

#[tauri::command]
fn dmr_cancel(state: State<'_, AppState>) -> bool { state.dmr.cancel() }

#[tauri::command]
async fn dmr_convert_preview(state: State<'_, AppState>, profile_id: String, target_model: String) -> Result<dmr::ConversionPreview, CommandError> {
    Ok(state.dmr.convert_preview(state.store_mutex()?, &profile_id, &target_model).await?)
}

// ---- local assistant (Phase 3). The webview names a model; it never supplies a host or URL. ----

#[tauri::command]
async fn agent_status(state: State<'_, AppState>) -> Result<agent::AgentStatus, CommandError> { Ok(state.agent.status().await) }

#[tauri::command]
async fn agent_model_details(state: State<'_, AppState>, model: String) -> Result<agent::ModelDetails, CommandError> { Ok(state.agent.model_details(&model).await?) }

/// Runs one assistant request. Never changes the profile: proposals come back as a plan.
#[tauri::command]
async fn agent_run(state: State<'_, AppState>, profile_id: String, model: String, message: String, context: Option<agent::UiContext>) -> Result<agent::AgentTurn, CommandError> {
    Ok(state.agent.run_with_context(state.store_mutex()?, &profile_id, &model, &message, context.as_ref()).await?)
}

#[tauri::command]
fn agent_cancel(state: State<'_, AppState>) -> bool { state.agent.cancel() }

/// The user approved a plan in the UI. Only this command applies assistant proposals.
#[tauri::command]
fn agent_apply(state: State<'_, AppState>, plan_id: String) -> Result<profile::RadioProfile, CommandError> { Ok(state.agent.apply(state.store_mutex()?, &plan_id)?) }

#[tauri::command]
fn agent_reject(state: State<'_, AppState>, plan_id: String) -> Result<(), CommandError> { Ok(state.agent.reject(state.store_mutex()?, &plan_id)?) }

#[tauri::command]
fn agent_reset(state: State<'_, AppState>, profile_id: String) { state.agent.reset(&profile_id) }

// ---- repeater lists (Phase 3 retrieval, ADR-007) ----

#[tauri::command]
fn sources_list(state: State<'_, AppState>) -> Result<Vec<store::repeaters::SourceMeta>, CommandError> { Ok(sources::list(state.store_mutex()?)?) }

#[tauri::command]
fn sources_import_file(state: State<'_, AppState>, name: String, licence_note: String, acknowledged: bool, file_name: String, content_b64: String) -> Result<sources::ImportOutcome, CommandError> {
    let bytes = decode_b64(&content_b64)?;
    Ok(sources::import_file(state.store_mutex()?, &name, &licence_note, acknowledged, &file_name, &bytes)?)
}

/// Records a web source. Downloads nothing.
#[tauri::command]
fn sources_add_web(state: State<'_, AppState>, name: String, url: String, licence_note: String, acknowledged: bool) -> Result<store::repeaters::SourceMeta, CommandError> {
    Ok(sources::add_url(state.store_mutex()?, &name, &url, &licence_note, acknowledged)?)
}

/// The only network command (see NETWORK): the user pressed Refresh or Download on a web
/// source, or Squawk's first start downloads the built-in free directory (ADR-007, amended).
#[tauri::command]
async fn sources_refresh(state: State<'_, AppState>, source_id: String) -> Result<sources::ImportOutcome, CommandError> { Ok(sources::refresh(state.store_mutex()?, &source_id).await?) }

/// Records a built-in source (e.g. the HearHam directory). Downloads nothing; see sources_refresh.
#[tauri::command]
fn sources_add_preset(state: State<'_, AppState>, preset: String, acknowledged: bool) -> Result<store::repeaters::SourceMeta, CommandError> {
    Ok(sources::add_preset(state.store_mutex()?, &preset, acknowledged)?)
}

#[tauri::command]
fn sources_remove(state: State<'_, AppState>, source_id: String) -> Result<(), CommandError> { Ok(sources::remove(state.store_mutex()?, &source_id)?) }

#[tauri::command]
fn repeaters_search(state: State<'_, AppState>, query: Option<String>, band: Option<String>, mode: Option<String>, limit: Option<u32>) -> Result<Vec<store::repeaters::RepeaterHit>, CommandError> {
    Ok(sources::search(state.store_mutex()?, query.as_deref(), band.as_deref(), mode.as_deref(), limit.unwrap_or(50).clamp(1, 200) as usize)?)
}

/// The library's add-channel search (local lists only). Async so a near search over the
/// whole directory runs off the main thread.
#[tauri::command]
async fn repeaters_lookup(state: State<'_, AppState>, query: Option<String>, near: Option<String>, radius_km: Option<f64>, band: Option<String>, limit: Option<u32>) -> Result<sources::Lookup, CommandError> {
    Ok(sources::lookup(state.store_mutex()?, query.as_deref(), near.as_deref(), radius_km.unwrap_or(40.0), band.as_deref(), limit.unwrap_or(60) as usize)?)
}

// ---- Squawk Messages (ADR-009): Meshtastic ----

fn mesh_sink(app: &tauri::AppHandle) -> mesh::Sink {
    let app = app.clone();
    std::sync::Arc::new(move |e: mesh::MeshUiEvent| { let _ = app.emit("mesh-event", &e); })
}

#[tauri::command]
async fn mesh_status(state: State<'_, AppState>) -> Result<mesh::MeshStatus, CommandError> { Ok(state.mesh.status(state.store_mutex()?).await?) }

#[tauri::command]
async fn mesh_discover(state: State<'_, AppState>) -> Result<Vec<mesh::PortInfo>, CommandError> { Ok(state.mesh.discover().await?) }

#[tauri::command]
async fn mesh_connect(app: tauri::AppHandle, state: State<'_, AppState>, transport: String, port: Option<String>) -> Result<mesh::MeshStatus, CommandError> {
    Ok(state.mesh.connect(state.store_arc()?, &transport, port.as_deref(), mesh_sink(&app)).await?)
}

#[tauri::command]
async fn mesh_disconnect(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), CommandError> { Ok(state.mesh.disconnect(state.store_mutex()?, mesh_sink(&app)).await?) }

#[tauri::command]
async fn mesh_conversations(state: State<'_, AppState>) -> Result<Vec<store::mesh::Conversation>, CommandError> { Ok(state.mesh.conversations(state.store_mutex()?).await?) }

#[tauri::command]
fn mesh_messages(state: State<'_, AppState>, conversation_id: String) -> Result<Vec<store::mesh::Message>, CommandError> { Ok(state.store()?.mesh_messages(&conversation_id, 500)?) }

/// Transmits (see MESSAGING): the user pressed Send.
#[tauri::command]
async fn mesh_send(state: State<'_, AppState>, conversation_id: String, text: String) -> Result<store::mesh::Message, CommandError> {
    Ok(state.mesh.send(state.store_mutex()?, &conversation_id, &text).await?)
}

#[tauri::command]
fn mesh_queue(state: State<'_, AppState>, conversation_id: String, text: String) -> Result<store::mesh::Message, CommandError> {
    Ok(state.mesh.queue(state.store_mutex()?, &conversation_id, &text)?)
}

/// Transmits (see MESSAGING): the user pressed Retry, or Send on a queued message.
#[tauri::command]
async fn mesh_resend(state: State<'_, AppState>, message_id: String) -> Result<store::mesh::Message, CommandError> {
    Ok(state.mesh.resend(state.store_mutex()?, &message_id).await?)
}

#[tauri::command]
fn mesh_read(state: State<'_, AppState>, conversation_id: String) -> Result<(), CommandError> { Ok(state.store()?.mesh_mark_read(&conversation_id)?) }

#[tauri::command]
fn mesh_draft(state: State<'_, AppState>, conversation_id: String, text: Option<String>) -> Result<(), CommandError> { Ok(state.store()?.mesh_save_draft(&conversation_id, text.as_deref())?) }

#[tauri::command]
async fn mesh_nodes(state: State<'_, AppState>) -> Result<Vec<store::mesh::MeshNode>, CommandError> { Ok(state.mesh.nodes(state.store_mutex()?).await?) }

#[tauri::command]
async fn mesh_alias(state: State<'_, AppState>, num: i64, alias: Option<String>) -> Result<(), CommandError> { Ok(state.mesh.set_alias(state.store_mutex()?, num, alias.as_deref()).await?) }

#[tauri::command]
async fn mesh_open_direct(state: State<'_, AppState>, num: i64) -> Result<String, CommandError> { Ok(state.mesh.open_direct(state.store_mutex()?, num).await?) }

/// Writes the node's configuration (see MESSAGING), after the user approved this exact change.
#[tauri::command]
async fn mesh_group_add(app: tauri::AppHandle, state: State<'_, AppState>, device_id: String, index: i64, name: String, privacy: String) -> Result<store::mesh::MeshChannel, CommandError> {
    Ok(state.mesh.add_group(state.store_mutex()?, &device_id, index, &name, &privacy, &mesh_sink(&app)).await?)
}

#[tauri::command]
async fn mesh_invite(state: State<'_, AppState>, index: i64) -> Result<mesh::InviteLink, CommandError> { Ok(state.mesh.invite(state.store_mutex()?, index).await?) }

#[tauri::command]
async fn mesh_invite_parse(state: State<'_, AppState>, url: String) -> Result<mesh::InvitePreview, CommandError> { Ok(state.mesh.parse_invite(&url).await?) }

/// Writes the node's configuration (see MESSAGING), after the user approved it.
#[tauri::command]
async fn mesh_invite_join(app: tauri::AppHandle, state: State<'_, AppState>, device_id: String, token: String, channel: i64, index: i64) -> Result<store::mesh::MeshChannel, CommandError> {
    Ok(state.mesh.join_invite(state.store_mutex()?, &device_id, &token, channel, index, &mesh_sink(&app)).await?)
}

#[tauri::command]
async fn mesh_config_plan(state: State<'_, AppState>, request: mesh::settings::ConfigRequest) -> Result<mesh::settings::ConfigPlan, CommandError> { Ok(state.mesh.config_plan(&request).await?) }

/// Changes the node's settings (see MESSAGING): only the plan the user approved (its digest), after a backup.
#[tauri::command]
async fn mesh_config_apply(app: tauri::AppHandle, state: State<'_, AppState>, device_id: String, request: mesh::settings::ConfigRequest, digest: String) -> Result<mesh::settings::ApplyOutcome, CommandError> {
    Ok(state.mesh.config_apply(state.store_mutex()?, &device_id, &request, &digest, &mesh_sink(&app)).await?)
}

#[tauri::command]
fn mesh_backups(state: State<'_, AppState>) -> Result<Vec<mesh::settings::BackupInfo>, CommandError> { Ok(state.mesh.backups()?) }

#[tauri::command]
async fn mesh_restore_plan(state: State<'_, AppState>, file: String) -> Result<mesh::settings::ConfigPlan, CommandError> { Ok(state.mesh.restore_plan(&file).await?) }

/// Restores a node backup (see MESSAGING): only the plan the user approved (its digest), after a fresh backup.
#[tauri::command]
async fn mesh_restore_apply(app: tauri::AppHandle, state: State<'_, AppState>, device_id: String, file: String, digest: String) -> Result<mesh::settings::ApplyOutcome, CommandError> {
    Ok(state.mesh.restore_apply(state.store_mutex()?, &device_id, &file, &digest, &mesh_sink(&app)).await?)
}

#[tauri::command]
async fn mesh_team_create(state: State<'_, AppState>, spec: mesh::team::TeamSpec) -> Result<mesh::team::TeamInfo, CommandError> { Ok(state.mesh.team_create(state.store_mutex()?, &spec).await?) }

#[tauri::command]
fn mesh_teams(state: State<'_, AppState>) -> Result<Vec<mesh::team::TeamInfo>, CommandError> { Ok(state.mesh.teams(state.store_mutex()?)?) }

/// The team's setup link for phones. It carries the team's keys: returned, never stored.
#[tauri::command]
async fn mesh_team_link(state: State<'_, AppState>, file: String) -> Result<mesh::team::TeamLink, CommandError> { Ok(state.mesh.team_link(state.store_mutex()?, &file).await?) }

#[tauri::command]
fn mesh_team_delete(state: State<'_, AppState>, file: String) -> Result<(), CommandError> { Ok(state.mesh.team_delete(state.store_mutex()?, &file)?) }

// ---- SDR receiver (Phase 4, ADR-004): receive only ----

#[tauri::command]
fn sdr_status(state: State<'_, AppState>) -> Result<sdr::service::SdrStatus, CommandError> { Ok(state.sdr.status()?) }

/// Lists receivers in a short-lived worker process (the core never loads SoapySDR).
#[tauri::command]
async fn sdr_discover(state: State<'_, AppState>) -> Result<sdr::service::Discovery, CommandError> {
    let svc = state.sdr.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || svc.discover()).await.map_err(|_| CommandError::new("SDR_INTERNAL", "receiver search failed"))??)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn sdr_start(app: tauri::AppHandle, state: State<'_, AppState>, source: String, index: Option<usize>, rate_hz: u32, center_hz: f64, gain_db: Option<f64>, ppm: Option<f64>) -> Result<sdr::service::SdrStatus, CommandError> {
    let source = match (source.as_str(), index) {
        ("device", Some(index)) => sdr::engine::SourceSpec::Device { index },
        ("sim", None) => sdr::engine::SourceSpec::Sim { faults: Default::default() },
        _ => return Err(CommandError::new("SDR_INVALID", "source must be a discovered device or the simulator")),
    };
    let params = sdr::engine::StartParams { source, rate_hz, center_hz, gain_db, ppm: ppm.unwrap_or(0.0), fps: 20 };
    let sink: sdr::service::Sink = std::sync::Arc::new(move |e: sdr::service::UiEvent| { let _ = app.emit("sdr-event", &e); });
    let svc = state.sdr.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || svc.start(params, sink)).await.map_err(|_| CommandError::new("SDR_INTERNAL", "receiver start failed"))??)
}

#[tauri::command]
async fn sdr_tune(state: State<'_, AppState>, center_hz: f64) -> Result<(), CommandError> { Ok(state.sdr.tune(center_hz)?) }

#[tauri::command]
async fn sdr_gain(state: State<'_, AppState>, gain_db: Option<f64>) -> Result<(), CommandError> { Ok(state.sdr.gain(gain_db)?) }

#[tauri::command]
async fn sdr_demod(state: State<'_, AppState>, mode: sdr::dsp::Mode, offset_hz: f64, deemphasis_us: f32) -> Result<(), CommandError> { Ok(state.sdr.demod(mode, offset_hz, deemphasis_us)?) }

/// Starts (`on`) or stops a WAV recording; returns the new file name.
#[tauri::command]
async fn sdr_record(state: State<'_, AppState>, on: bool) -> Result<Option<String>, CommandError> { Ok(state.sdr.record(on)?) }

#[tauri::command]
async fn sdr_stop(state: State<'_, AppState>) -> Result<sdr::service::SdrStatus, CommandError> {
    let svc = state.sdr.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || svc.stop()).await.map_err(|_| CommandError::new("SDR_INTERNAL", "receiver stop failed"))??)
}

#[tauri::command]
fn sdr_presets_list(state: State<'_, AppState>) -> Result<Vec<store::sdr_presets::Preset>, CommandError> { Ok(state.store()?.list_sdr_presets()?) }

#[tauri::command]
fn sdr_preset_save(state: State<'_, AppState>, preset: store::sdr_presets::PresetInput) -> Result<store::sdr_presets::Preset, CommandError> { Ok(state.store()?.save_sdr_preset(&preset)?) }

#[tauri::command]
fn sdr_preset_delete(state: State<'_, AppState>, id: String) -> Result<(), CommandError> { Ok(state.store()?.delete_sdr_preset(&id)?) }

/// Write plans are dispatched by the adapter recorded in the store, never by the UI.
#[tauri::command]
async fn write_preview(state: State<'_, AppState>, profile_id: String) -> Result<service::Preview, CommandError> {
    let binding = state.store()?.device_binding(&profile_id)?.ok_or_else(|| CommandError::new("NOT_RADIO_PROFILE", "this profile was not read or imported from a radio image"))?;
    Ok(match owner(&binding.adapter_id)? {
        Owner::Chirp => state.chirp.preview(state.store_mutex()?, &profile_id).await?,
        Owner::Dmr => state.dmr.preview(state.store_mutex()?, &profile_id).await?,
    })
}

fn plan_owner(state: &AppState, plan_id: &str) -> Result<Owner, CommandError> {
    let (plan, _, _) = state.store()?.load_write_plan(plan_id)?;
    owner(&plan.adapter_id)
}

#[tauri::command]
fn write_approve(state: State<'_, AppState>, plan_id: String, confirmation: String) -> Result<policy::ApprovalReceipt, CommandError> {
    Ok(match plan_owner(&state, &plan_id)? {
        Owner::Chirp => state.chirp.approve(state.store_mutex()?, &plan_id, &confirmation)?,
        Owner::Dmr => state.dmr.approve(state.store_mutex()?, &plan_id, &confirmation)?,
    })
}

/// Writes an approved plan (allowlisted models only; see policy.rs and chirp.rs `execute`).
#[tauri::command]
async fn write_execute(app: tauri::AppHandle, state: State<'_, AppState>, plan_id: String, port: String) -> Result<chirp::WriteOutcome, CommandError> {
    match plan_owner(&state, &plan_id)? {
        Owner::Chirp => {
            let mut on_progress = |e: adapters::protocol::AdapterEvent| {
                if let adapters::protocol::AdapterEvent::Progress { done, total, stage } = e { let _ = app.emit("chirp-progress", ProgressPayload { done, total, stage }); }
            };
            Ok(state.chirp.execute(state.store_mutex()?, &plan_id, &port, &mut on_progress).await?)
        }
        Owner::Dmr => {
            state.dmr.execute(state.store_mutex()?, &plan_id)?;
            Err(CommandError::new("WRITE_DISABLED", "DMR codeplug writes are not available"))
        }
    }
}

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
            let recordings = app.path().app_data_dir().ok().map(|d| d.join("recordings"));
            let sdr = std::sync::Arc::new(sdr::service::SdrService::new(sdr::service::Launcher::current_exe(), recordings));
            let data = app.path().app_data_dir().ok();
            let mesh_cfg = mesh::MeshConfig { backup_dir: data.as_ref().map(|d| d.join("backups").join("meshtastic")), teams_dir: data.as_ref().map(|d| d.join("meshtastic-teams")),
                ..mesh::MeshConfig::resolve() };
            app.manage(AppState { store: store.map(|s| std::sync::Arc::new(Mutex::new(s))), mesh: std::sync::Arc::new(mesh::MeshService::new(mesh_cfg)), chirp: chirp::ChirpService::new(chirp::ChirpConfig::resolve()), dmr: dmr::DmrService::new(dmr::QdmrConfig::resolve()),
                agent: agent::AgentService::new(agent::ollama::Ollama::from_env(), agent::AgentConfig::default()), sdr });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            native_status, storage_status, profile_load, profile_save, profile_snapshot, profile_revisions, profiles_list, audit_recent,
            backups_list, backup_export, device_binding_get,
            chirp_status, chirp_models, chirp_capabilities, chirp_discover, chirp_identify_image, chirp_import_image, chirp_read_radio, chirp_cancel,
            dmr_status, dmr_models, dmr_capabilities, dmr_discover, dmr_identify_codeplug, dmr_import_codeplug, dmr_read_radio, dmr_cancel, dmr_convert_preview,
            write_preview, write_approve, write_execute,
            agent_status, agent_model_details, agent_run, agent_cancel, agent_apply, agent_reject, agent_reset,
            sources_list, sources_import_file, sources_add_web, sources_add_preset, sources_refresh, sources_remove, repeaters_search, repeaters_lookup,
            sdr_status, sdr_discover, sdr_start, sdr_tune, sdr_gain, sdr_demod, sdr_record, sdr_stop, sdr_presets_list, sdr_preset_save, sdr_preset_delete,
            mesh_status, mesh_discover, mesh_connect, mesh_disconnect, mesh_conversations, mesh_messages, mesh_send, mesh_queue, mesh_resend, mesh_read,
            mesh_draft, mesh_nodes, mesh_alias, mesh_open_direct, mesh_group_add, mesh_invite, mesh_invite_parse, mesh_invite_join,
            mesh_config_plan, mesh_config_apply, mesh_backups, mesh_restore_plan, mesh_restore_apply,
            mesh_team_create, mesh_teams, mesh_team_link, mesh_team_delete
        ])
        .run(tauri::generate_context!())
        .expect("failed to start Squawk desktop application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn command_allowlist_matches_handler_and_hardware_words_are_justified() {
        let src = include_str!("lib.rs");
        let start = src.find("generate_handler![").unwrap() + "generate_handler![".len();
        let end = start + src[start..].find(']').unwrap();
        let mut registered: Vec<&str> = src[start..end].split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
        let mut declared = super::COMMANDS.to_vec();
        registered.sort();
        declared.sort();
        assert_eq!(registered, declared);
        let justified: Vec<&str> = super::HARDWARE_ADJACENT.iter().map(|(c, _)| *c).collect();
        for c in super::COMMANDS {
            for bad in ["write", "read_radio", "flash", "transmit", "upload", "shell", "exec", "spawn", "serial", "usb", "firmware", "worker"] {
                if c.contains(bad) { assert!(justified.contains(c), "{c} contains '{bad}' but is not in HARDWARE_ADJACENT"); }
            }
        }
        for forbidden in ["flash", "transmit", "upload", "shell", "spawn", "firmware"] {
            assert!(!super::COMMANDS.iter().any(|c| c.contains(forbidden)), "no command may mention {forbidden}");
        }
        let receive_only: Vec<&str> = super::RECEIVE_ONLY.iter().map(|(c, _)| *c).collect();
        let sdr: Vec<&str> = super::COMMANDS.iter().copied().filter(|c| c.starts_with("sdr_")).collect();
        assert_eq!(sdr, receive_only, "every SDR command is listed (in order) with its receive-only reason");
        for c in &sdr { for bad in ["tx", "bias", "eeprom", "write", "setting", "register"] { assert!(!c.contains(bad), "{c} mentions {bad}"); } }
    }

    /// The SDR code never runs the rtl-sdr utilities (EEPROM, bias-tee) or anything else,
    /// and never resolves a SoapySDR function that changes device settings or transmits.
    #[test]
    fn sdr_code_cannot_transmit_or_change_device_settings() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src/sdr");
        for e in std::fs::read_dir(root).unwrap() {
            let p = e.unwrap().path();
            let full = std::fs::read_to_string(&p).unwrap();
            let code: String = full.split("#[cfg(test)]").next().unwrap().lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
            for banned in ["rtl_eeprom", "rtl_biast", "biastee", "SOAPY_SDR_TX", "writeSetting", "writeStream", "writeRegister", "Command::new(\"rtl"] {
                assert!(!code.contains(banned), "{}: {banned}", p.display());
            }
            if code.contains("Command::new(") { assert!(p.ends_with("service.rs"), "{} starts processes", p.display()); }
        }
    }

    /// The only path to the internet is the user's Refresh button: `sources_refresh` →
    /// `sources::refresh` → `fetch::fetch`. The HTTP client crate is used nowhere else, and
    /// the assistant module cannot reach any of it.
    #[test]
    fn network_egress_has_exactly_one_user_triggered_path() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        let mut files = vec![];
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap() { let p = e.unwrap().path(); if p.is_dir() { walk(&p, out) } else if p.extension().is_some_and(|x| x == "rs") { out.push(p) } }
        }
        walk(std::path::Path::new(root), &mut files);
        for f in &files {
            let full = std::fs::read_to_string(f).unwrap();
            let text = full.split("#[cfg(test)]").next().unwrap_or_default(); // production code only
            let rel = f.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if rel.ends_with("tests.rs") { continue; }
            if text.contains("ureq::") { assert_eq!(rel, "sources/fetch.rs", "HTTP client used outside sources/fetch.rs"); }
            if text.contains("fetch::fetch(") { assert_eq!(rel, "sources/mod.rs", "{rel} calls the downloader"); }
            if text.contains("sources::refresh(") { assert_eq!(rel, "lib.rs", "{rel} triggers a download"); }
            if rel.starts_with("agent/") { assert!(!text.contains("sources::refresh") && !text.contains("fetch::"), "{rel}: the assistant can reach the network"); }
            if text.contains("TcpStream::connect") { assert_eq!(rel, "agent/ollama.rs", "{rel} opens sockets"); }
        }
        assert_eq!(super::NETWORK.iter().map(|(c, _)| *c).collect::<Vec<_>>(), ["sources_refresh"]);
        let mesh: Vec<&str> = super::COMMANDS.iter().copied().filter(|c| c.starts_with("mesh_")).collect();
        assert_eq!(mesh, super::MESSAGING.iter().map(|(c, _, _)| *c).collect::<Vec<_>>(), "every mesh_* command is listed in MESSAGING, in order");
        let of = |kind: &str| super::MESSAGING.iter().filter(|(_, k, _)| *k == kind).map(|(c, _, _)| *c).collect::<Vec<_>>();
        assert_eq!(of("transmit"), ["mesh_send", "mesh_resend"], "only Send and Retry transmit");
        assert_eq!(of("configure"), ["mesh_group_add", "mesh_invite_join", "mesh_config_apply", "mesh_restore_apply"], "only approved changes write the node");
        assert!(super::MESSAGING.iter().all(|(_, k, _)| ["local", "connect", "transmit", "configure"].contains(k)));
    }
}

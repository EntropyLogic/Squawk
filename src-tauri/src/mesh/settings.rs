//! Node settings (ADR-010): changes to a Meshtastic node's channels and radio settings.
//!
//! 1. The user asks for a change (a typed `ConfigRequest`), and the worker answers with a plan:
//!    the exact rows that change, the frequency before and after, notes, blockers and a digest
//!    of the node's current state plus the change.
//! 2. The user approves that plan; the core sends the digest back with the request. If the node
//!    changed since the review, the worker refuses (STALE) and nothing is written.
//! 3. The worker writes a backup file first, then writes in one settings transaction, waits for
//!    the node to restart, reads everything back and reports any difference. Nothing is retried.
//!
//! Keys never pass through here: a request's keys are symbolic (default, copy of a slot, from a
//! backup), and the backup file is written by the worker. The core sees only the file's name.

use super::*;
use crate::service::lock;
use serde::Deserialize;

/// What the user asked to change. Each variant is a fixed recipe the worker expands against the
/// node's current settings.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "recipe", rename_all = "snake_case", deny_unknown_fields)]
pub enum ConfigRequest {
    /// Join the public mesh: the default public channel as the main channel, the LongFast
    /// preset, and the frequency that follows from them. The current main channel moves to a
    /// free slot with its key, unless the user chose to drop it.
    #[serde(rename_all = "camelCase")]
    PublicLongfast { keep_old_primary: bool },
    /// Remove an extra channel (slots 1–7); later channels move up a slot with their keys.
    #[serde(rename_all = "camelCase")]
    RemoveChannel { index: i64 },
    /// Set up this radio as a team member: the team's channels (keys from its kit file) and
    /// radio settings, and the radio's name.
    #[serde(rename_all = "camelCase")]
    ApplyTeam { team: String, long_name: String, short_name: String },
}

impl ConfigRequest {
    fn checked(&self) -> Result<(), ServiceError> {
        match self {
            ConfigRequest::ApplyTeam { team, .. } if !super::team::is_team_file(team) => Err(rejected("BAD_REQUEST", "unknown team")),
            _ => Ok(()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelSide { pub role: String, pub name: String, pub privacy: Option<String> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelChange { pub slot: i64, pub before: Option<ChannelSide>, pub after: Option<ChannelSide>, pub key: Option<String> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SettingChange { pub label: String, pub before: String, pub after: String }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Freq { pub slot: Option<i64>, pub mhz: f64 }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FrequencyChange { pub before: Option<Freq>, pub after: Option<Freq> }

/// The exact change, as the user reviews it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigPlan {
    pub digest: String,
    pub kind: String,
    pub channels: Vec<ChannelChange>,
    pub settings: Vec<SettingChange>,
    pub frequency: FrequencyChange,
    pub region: Option<String>,
    pub notes: Vec<String>,
    pub blockers: Vec<String>,
    pub restart: bool,
    pub nothing_to_do: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupRef { pub file: String, pub sha256: String }

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ApplyReply { verified: bool, problems: Vec<String>, backup: Option<BackupRef>, snapshot: Snapshot }

/// What happened, after the node was read back.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutcome { pub verified: bool, pub problems: Vec<String>, pub backup: Option<BackupRef>, pub status: MeshStatus }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo { pub file: String, pub device_id: String, pub created_at: String }

fn is_hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) }

/// "meshtastic-!0123abcd-20261124T015408Z.json" -> ("!0123abcd", "2026-11-24T01:54:08Z").
pub fn parse_backup_name(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix("meshtastic-")?.strip_suffix(".json")?;
    let (id, stamp) = rest.split_once('-')?;
    let ok_id = id.len() == 9 && id.starts_with('!') && id[1..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let b = stamp.as_bytes();
    let ok_stamp = b.len() == 16 && b[8] == b'T' && b[15] == b'Z' && b[..8].iter().chain(&b[9..15]).all(u8::is_ascii_digit);
    (ok_id && ok_stamp).then(|| (id.to_string(), format!("{}-{}-{}T{}:{}:{}Z", &stamp[0..4], &stamp[4..6], &stamp[6..8], &stamp[9..11], &stamp[11..13], &stamp[13..15])))
}

fn clip(s: &str, n: usize) -> String { s.chars().filter(|c| !c.is_control()).take(n).collect() }

/// The worker's plan, checked and trimmed before it reaches the UI.
fn checked_plan(v: Value) -> Result<ConfigPlan, ServiceError> {
    let mut p: ConfigPlan = serde_json::from_value(v).map_err(|_| rejected("WORKER_POISONED", "the change plan did not match the protocol"))?;
    if !is_hex64(&p.digest) || p.channels.len() > 8 || p.settings.len() > 32 || p.notes.len() > 16 || p.blockers.len() > 8 {
        return Err(rejected("WORKER_POISONED", "the change plan did not match the protocol"));
    }
    for c in &mut p.channels {
        for side in [&mut c.before, &mut c.after].into_iter().flatten() { side.name = clip(&side.name, 40); }
    }
    for t in p.notes.iter_mut().chain(p.blockers.iter_mut()) { *t = clip(t, 300); }
    for s in &mut p.settings { s.label = clip(&s.label, 60); s.before = clip(&s.before, 80); s.after = clip(&s.after, 80); }
    Ok(p)
}

impl MeshService {
    fn backup_dir(&self) -> Result<PathBuf, ServiceError> {
        self.cfg.backup_dir.clone().ok_or_else(|| rejected("BAD_REQUEST", "Squawk has no folder for node backups, so it won't change node settings"))
    }

    /// The exact change a request would make to the connected node. Reads only.
    pub async fn config_plan(&self, request: &ConfigRequest) -> Result<ConfigPlan, ServiceError> {
        request.checked()?;
        let teams = self.cfg.teams_dir.as_ref().map(|d| d.to_string_lossy().to_string());
        let mut guard = self.session.lock().await;
        let s = guard.as_mut().ok_or_else(|| rejected("NOT_CONNECTED", "connect your node first"))?;
        checked_plan(s.worker.call("config_plan", json!({ "request": request, "teamsDir": teams }), Duration::from_secs(20)).await.map_err(worker_err)?)
    }

    /// Writes the change the user approved (its digest), after a backup. See the module docs.
    pub async fn config_apply(&self, store: &StdMutex<Store>, device: &str, request: &ConfigRequest, digest: &str, sink: &Sink) -> Result<ApplyOutcome, ServiceError> {
        request.checked()?;
        let teams = self.cfg.teams_dir.as_ref().map(|d| d.to_string_lossy().to_string());
        let out = self.apply("config_apply", "mesh.config.apply", store, device, digest, json!({ "request": request, "teamsDir": teams }), sink).await?;
        if let (ConfigRequest::ApplyTeam { team, .. }, Some(d)) = (request, out.status.device.as_ref()) {
            // The roster: this radio, with the name it now reports, and whether the check passed.
            lock(store)?.mesh_team_member_upsert(team, &d.id, d.long_name.as_deref().unwrap_or(&d.id), d.short_name.as_deref().unwrap_or(""), out.verified).map_err(store_err)?;
        }
        Ok(out)
    }

    /// The node backups on this computer, newest first (names only; contents are never read here).
    pub fn backups(&self) -> Result<Vec<BackupInfo>, ServiceError> {
        let Some(dir) = self.cfg.backup_dir.clone() else { return Ok(vec![]) };
        let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(vec![]) };
        let mut out: Vec<BackupInfo> = entries.flatten().filter_map(|e| {
            let file = e.file_name().into_string().ok()?;
            let (device_id, created_at) = parse_backup_name(&file)?;
            Some(BackupInfo { file, device_id, created_at })
        }).collect();
        out.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        out.truncate(200);
        Ok(out)
    }

    /// What restoring a backup would change on the connected node. Reads only.
    pub async fn restore_plan(&self, file: &str) -> Result<ConfigPlan, ServiceError> {
        if parse_backup_name(file).is_none() { return Err(rejected("BAD_REQUEST", "unknown backup")); }
        let dir = self.backup_dir()?;
        let mut guard = self.session.lock().await;
        let s = guard.as_mut().ok_or_else(|| rejected("NOT_CONNECTED", "connect your node first"))?;
        checked_plan(s.worker.call("restore_plan", json!({ "file": file, "backupDir": dir.to_string_lossy() }), Duration::from_secs(20)).await.map_err(worker_err)?)
    }

    /// Restores a backup the user approved (its plan's digest), after a fresh backup.
    pub async fn restore_apply(&self, store: &StdMutex<Store>, device: &str, file: &str, digest: &str, sink: &Sink) -> Result<ApplyOutcome, ServiceError> {
        if parse_backup_name(file).is_none() { return Err(rejected("BAD_REQUEST", "unknown backup")); }
        self.apply("restore_apply", "mesh.config.restore", store, device, digest, json!({ "file": file }), sink).await
    }

    #[allow(clippy::too_many_arguments)]
    async fn apply(&self, method: &str, action: &str, store: &StdMutex<Store>, device: &str, digest: &str, mut params: Value, sink: &Sink) -> Result<ApplyOutcome, ServiceError> {
        if !is_hex64(digest) { return Err(rejected("BAD_REQUEST", "review the change first")); }
        let dir = self.backup_dir()?;
        params["digest"] = json!(digest);
        params["backupDir"] = json!(dir.to_string_lossy());
        let mut guard = self.session.lock().await;
        let s = Self::session_for(&mut guard, device)?;
        // Up to a minute and a half of this is the node restarting and being read again.
        let result = s.worker.call(method, params, Duration::from_secs(180)).await;
        let reply = match result.map_err(Err).and_then(|v| serde_json::from_value::<ApplyReply>(v).map_err(Ok)) {
            Ok(r) if r.snapshot.identity.id == device && r.backup.as_ref().is_none_or(|b| parse_backup_name(&b.file).is_some() && is_hex64(&b.sha256)) => r,
            other => {
                let err = match other {
                    Err(Err(e)) => e,
                    _ => WorkerError::Poisoned("unexpected answer to a settings change".into()),
                };
                let _ = lock(store)?.append_audit(AuditActor::User, action, Some(device), Outcome::Error, json!({ "code": err.code() }));
                // After a failed restart (or a broken worker) the session is gone: end it honestly.
                if matches!(err.code(), "RESTART_TIMEOUT" | "WORKER_GONE" | "WORKER_POISONED" | "TIMEOUT") {
                    let gen = self.generation.load(Ordering::SeqCst);
                    drop(guard);
                    self.end(gen, store, device, "lost", Some(err.to_string()), sink).await;
                }
                return Err(worker_err(err));
            }
        };
        {
            let mut st = lock(store)?;
            st.mesh_replace_channels(device, &reply.snapshot.channels).map_err(store_err)?;
            st.mesh_upsert_nodes(device, &reply.snapshot.nodes).map_err(store_err)?;
            st.mesh_follow_moved_groups(device, &reply.snapshot.channels).map_err(store_err)?;
            for c in reply.snapshot.channels.iter().filter(|c| c.role != "DISABLED") { st.mesh_group_conversation(device, c.index, &c.name).map_err(store_err)?; }
            let _ = st.append_audit(AuditActor::User, action, Some(device), Outcome::Ok, json!({
                "backup": reply.backup.as_ref().map(|b| b.file.clone()), "sha256": reply.backup.as_ref().map(|b| b.sha256.clone()),
                "verified": reply.verified, "problems": reply.problems.len() }));
        }
        s.snapshot = reply.snapshot;
        drop(guard);
        sink(MeshUiEvent::Conversations { device_id: device.into() });
        sink(MeshUiEvent::Nodes { device_id: device.into() });
        let problems = reply.problems.iter().take(16).map(|p| clip(p, 300)).collect();
        Ok(ApplyOutcome { verified: reply.verified, problems, backup: reply.backup, status: self.status(store).await? })
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn backup_names_are_strict() {
        assert_eq!(parse_backup_name("meshtastic-!5a0b0001-20261124T015408Z.json"), Some(("!5a0b0001".into(), "2026-11-24T01:54:08Z".into())));
        for bad in ["meshtastic-!5a0b0001-20261124T015408Z.json.bak", "../meshtastic-!5a0b0001-20261124T015408Z.json", "meshtastic-!5A0B0001-20261124T015408Z.json",
            "meshtastic-!5a0b0001-2026112XT015408Z.json", "meshtastic-5a0b0001-20261124T015408Z.json"] {
            assert_eq!(parse_backup_name(bad), None, "{bad}");
        }
    }

    #[test]
    fn requests_are_closed_recipes() {
        let ok: ConfigRequest = serde_json::from_value(json!({ "recipe": "public_longfast", "keepOldPrimary": true })).unwrap();
        assert!(matches!(ok, ConfigRequest::PublicLongfast { keep_old_primary: true }));
        let rm: ConfigRequest = serde_json::from_value(json!({ "recipe": "remove_channel", "index": 1 })).unwrap();
        assert!(matches!(rm, ConfigRequest::RemoveChannel { index: 1 }));
        let team: ConfigRequest = serde_json::from_value(json!({ "recipe": "apply_team", "team": "../x.json", "longName": "A", "shortName": "A" })).unwrap();
        assert!(team.checked().is_err(), "team files are checked before the worker sees them");
        for bad in [json!({ "recipe": "factory_reset" }), json!({ "recipe": "public_longfast", "keepOldPrimary": true, "psk": "AQ==" }), json!({ "recipe": "public_longfast" })] {
            assert!(serde_json::from_value::<ConfigRequest>(bad.clone()).is_err(), "{bad}");
        }
    }
}

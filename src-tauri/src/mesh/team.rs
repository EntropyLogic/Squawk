//! Teams (ADR-010): one set of channels and radio settings for many radios, for example an
//! emergency response team.
//!
//! A team kit is a private file (0600) the worker writes with fresh keys; the core never reads
//! it. The database keeps what the UI shows: names, privacy, radio settings, and the roster of
//! radios set up from the team. Setting up a radio is an ordinary node-settings change
//! (`ConfigRequest::ApplyTeam`) with the same plan, approval, backup, write and check.

use super::settings::Freq;
use super::*;
use crate::service::lock;
use serde::Deserialize;

fn default_preset() -> String { "LONG_FAST".into() }
fn default_hops() -> i64 { 3 }

/// What the user chose when creating a team.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamSpec {
    /// The team's main channel name (1–11 bytes).
    pub name: String,
    #[serde(default)]
    pub extra_channels: Vec<String>,
    pub region: String,
    #[serde(default = "default_preset")]
    pub modem_preset: String,
    /// "public" (the public mesh's frequency) or "separate" (one of its own).
    pub frequency: String,
    #[serde(default = "default_hops")]
    pub hop_limit: i64,
    /// Radio names: PREFIX-01, PREFIX-02, …
    pub prefix: String,
    /// Location on the team's channels: exact, approximate or off.
    pub location: String,
    /// Also keep the public LongFast channel (only on the public frequency).
    #[serde(default)]
    pub public_channel: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamChannel { pub name: String, pub privacy: String }

/// A kit as the worker describes it: no keys.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamSummary {
    pub file: String,
    pub name: String,
    pub channels: Vec<TeamChannel>,
    pub region: String,
    pub modem_preset: String,
    pub channel_num: i64,
    pub hop_limit: i64,
    pub frequency: Option<Freq>,
    pub prefix: String,
    pub location: String,
    pub public_channel: bool,
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember { pub device_id: String, pub long_name: String, pub short_name: String, pub set_up_at: String, pub verified: bool }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadioName { pub long_name: String, pub short_name: String }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamInfo {
    #[serde(flatten)]
    pub summary: TeamSummary,
    pub created_at: String,
    pub members: Vec<TeamMember>,
    /// The name the next radio gets (the user can change it).
    pub next_name: RadioName,
}

/// The link (QR) that sets up a radio in the Meshtastic app. It carries the team's keys:
/// shown in the team window, never stored or logged.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamLink { pub url: String, pub name: String }

/// "team-ert-0a1b2c3d.json"
pub fn is_team_file(f: &str) -> bool {
    let Some(rest) = f.strip_prefix("team-").and_then(|r| r.strip_suffix(".json")) else { return false };
    let Some((slug, tag)) = rest.rsplit_once('-') else { return false };
    (1..=16).contains(&slug.len()) && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && tag.len() == 8 && tag.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The next free radio name: PREFIX-NN, and a four-character short name (ER03).
pub fn next_name(prefix: &str, taken: &[String]) -> RadioName {
    for n in 1..1000u32 {
        let num = if n < 100 { format!("{n:02}") } else { n.to_string() };
        let long_name = format!("{prefix}-{num}");
        if taken.iter().any(|t| t.eq_ignore_ascii_case(&long_name)) { continue; }
        let letters: String = prefix.chars().filter(char::is_ascii_alphanumeric).take(4usize.saturating_sub(num.len())).collect::<String>().to_uppercase();
        return RadioName { long_name, short_name: format!("{letters}{num}").chars().take(4).collect() };
    }
    RadioName { long_name: format!("{prefix}-new"), short_name: "NEW".into() }
}

impl MeshService {
    pub(super) fn teams_dir(&self) -> Result<PathBuf, ServiceError> {
        self.cfg.teams_dir.clone().ok_or_else(|| rejected("BAD_REQUEST", "Squawk has no folder for team kits"))
    }

    /// A worker call that needs no radio: the session's worker when connected, otherwise a
    /// short-lived one.
    async fn helper_call(&self, method: &str, params: Value) -> Result<Value, ServiceError> {
        {
            let mut guard = self.session.lock().await;
            if let Some(s) = guard.as_mut() { return s.worker.call(method, params, Duration::from_secs(20)).await.map_err(worker_err); }
        }
        let (tx, _rx) = mpsc::unbounded_channel();
        let mut w = MeshWorker::spawn(&self.spec("simulator")?, tx).await.map_err(worker_err)?;
        let r = w.call(method, params, Duration::from_secs(20)).await;
        w.shutdown().await;
        r.map_err(worker_err)
    }

    /// Creates a team kit (fresh keys, in a private file the worker writes). Sends nothing.
    pub async fn team_create(&self, store: &StdMutex<Store>, spec: &TeamSpec) -> Result<TeamInfo, ServiceError> {
        let mut params = serde_json::to_value(spec).map_err(|_| rejected("BAD_REQUEST", "unreadable team"))?;
        params["teamsDir"] = json!(self.teams_dir()?.to_string_lossy());
        let v = self.helper_call("team_create", params).await?;
        let summary: TeamSummary = serde_json::from_value(v).map_err(|_| rejected("WORKER_POISONED", "the team's description did not match the protocol"))?;
        if !is_team_file(&summary.file) || summary.channels.len() > 8 { return Err(rejected("WORKER_POISONED", "the team's description did not match the protocol")); }
        {
            let mut st = lock(store)?;
            st.mesh_team_insert(&summary.file, &summary.name, &serde_json::to_value(&summary).unwrap_or_default()).map_err(store_err)?;
            let _ = st.append_audit(AuditActor::User, "mesh.team.create", Some(&summary.file), Outcome::Ok, json!({ "channels": summary.channels.len(), "region": summary.region }));
        }
        self.team(store, &summary.file)?.ok_or_else(|| rejected("NOT_FOUND", "the new team was not saved"))
    }

    fn team(&self, store: &StdMutex<Store>, file: &str) -> Result<Option<TeamInfo>, ServiceError> {
        Ok(self.teams(store)?.into_iter().find(|t| t.summary.file == file))
    }

    /// Teams on this computer, newest first, with the radios set up from each.
    pub fn teams(&self, store: &StdMutex<Store>) -> Result<Vec<TeamInfo>, ServiceError> {
        let st = lock(store)?;
        let mut out = vec![];
        for (file, _name, summary, created_at) in st.mesh_teams().map_err(store_err)? {
            let Ok(summary) = serde_json::from_value::<TeamSummary>(summary) else { continue };
            let members: Vec<TeamMember> = st.mesh_team_members(&file).map_err(store_err)?.into_iter()
                .map(|(device_id, long_name, short_name, set_up_at, verified)| TeamMember { device_id, long_name, short_name, set_up_at, verified }).collect();
            let taken: Vec<String> = members.iter().map(|m| m.long_name.clone()).collect();
            out.push(TeamInfo { next_name: next_name(&summary.prefix, &taken), summary, created_at, members });
        }
        Ok(out)
    }

    /// The team's setup link for phones (carries its keys; returned, never stored).
    pub async fn team_link(&self, store: &StdMutex<Store>, file: &str) -> Result<TeamLink, ServiceError> {
        if !is_team_file(file) { return Err(rejected("BAD_REQUEST", "unknown team")); }
        let v = self.helper_call("team_qr", json!({ "teamsDir": self.teams_dir()?.to_string_lossy(), "file": file })).await?;
        let url: String = v["url"].as_str().unwrap_or_default().chars().take(2048).collect();
        if !url.starts_with("https://meshtastic.org/e/#") { return Err(rejected("WORKER_POISONED", "unexpected answer")); }
        let _ = lock(store)?.append_audit(AuditActor::User, "mesh.team.link", Some(file), Outcome::Ok, json!({}));
        Ok(TeamLink { url, name: v["name"].as_str().unwrap_or_default().chars().take(40).collect() })
    }

    /// Deletes a team's kit file (its keys) and roster. Radios already set up keep their settings.
    pub fn team_delete(&self, store: &StdMutex<Store>, file: &str) -> Result<(), ServiceError> {
        if !is_team_file(file) { return Err(rejected("BAD_REQUEST", "unknown team")); }
        match std::fs::remove_file(self.teams_dir()?.join(file)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(rejected("DELETE_FAILED", "could not delete the team's file")),
        }
        let mut st = lock(store)?;
        st.mesh_team_delete(file).map_err(store_err)?;
        let _ = st.append_audit(AuditActor::User, "mesh.team.delete", Some(file), Outcome::Ok, json!({}));
        Ok(())
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    #[test]
    fn radio_names_count_up_and_fit_four_characters() {
        assert_eq!(next_name("ERT", &[]), RadioName { long_name: "ERT-01".into(), short_name: "ER01".into() });
        assert_eq!(next_name("ERT", &["ERT-01".into(), "ert-02".into()]).long_name, "ERT-03");
        assert_eq!(next_name("Search 1", &[]).short_name, "SE01");
        let many: Vec<String> = (1..100).map(|n| format!("T-{n:02}")).collect();
        assert_eq!(next_name("T", &many), RadioName { long_name: "T-100".into(), short_name: "T100".into() });
    }

    #[test]
    fn team_files_are_strict() {
        assert!(is_team_file("team-ert-0a1b2c3d.json"));
        for bad in ["team-ERT-0a1b2c3d.json", "../team-ert-0a1b2c3d.json", "team-ert-0a1b2c3.json", "team--0a1b2c3d.json", "team-ert-0a1b2c3d.json.bak"] {
            assert!(!is_team_file(bad), "{bad}");
        }
    }
}

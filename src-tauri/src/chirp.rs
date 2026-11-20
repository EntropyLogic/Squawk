//! CHIRP integration service (Phase 1). Orchestrates the supervised CHIRP worker,
//! the immutable store and the policy gate. Spec: docs/design/CHIRP-WORKER.md.
//!
//! Safety properties enforced here (in addition to the supervisor's):
//! - Every image is stored as an immutable, verified backup *before* it is decoded
//!   into an editable profile; the profile is bound to that backup atomically.
//! - A write preview is computed only against the bound backup, re-verified.
//! - The candidate image is decoded independently and compared with what the user
//!   asked for. Receive-only intent, frequencies, modes and squelch must match
//!   exactly; every memory the user did not touch must be identical. Any mismatch
//!   blocks the plan. Writes themselves remain disabled (policy.rs).

use crate::adapters::protocol::{AdapterError, ErrorCode};
use crate::profile::{Channel, RadioProfile};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

pub const CHIRP_PIN: &str = "86e9d31cd34f2caaf2a63e064810e2a9e52b1645";
pub const ADAPTER_ID: &str = "chirp";

/// Where the user-provisioned CHIRP lives (scripts/chirp-dev-setup.sh).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChirpConfig { pub home: PathBuf, pub python: PathBuf, pub chirp_src: PathBuf, pub worker: PathBuf }

impl ChirpConfig {
    pub fn resolve() -> ChirpConfig {
        let home = std::env::var_os("SQUAWK_CHIRP_HOME").map(PathBuf::from).unwrap_or_else(|| {
            let user = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
            user.join(".cache").join("squawk").join("chirp")
        }).join(CHIRP_PIN);
        let python = if cfg!(windows) { home.join("venv").join("Scripts").join("python.exe") } else { home.join("venv").join("bin").join("python3") };
        let worker = std::env::var_os("SQUAWK_CHIRP_WORKER").map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/chirp/chirp_worker.py")));
        ChirpConfig { chirp_src: home.join("src"), python, worker, home }
    }

    /// Missing pieces, as user-facing hints (no absolute paths: they may contain a user name).
    pub fn missing(&self) -> Vec<&'static str> {
        let mut out = vec![];
        if !self.python.is_file() { out.push("CHIRP Python environment not found: run scripts/chirp-dev-setup.sh"); }
        if !self.chirp_src.join("chirp").join("chirp_common.py").is_file() { out.push("pinned CHIRP source not found: run scripts/chirp-dev-setup.sh"); }
        if !self.worker.is_file() { out.push("CHIRP worker script not found (development builds only in Phase 1)"); }
        out
    }

    pub fn spec(&self, session_home: &std::path::Path) -> crate::adapters::supervisor::WorkerSpec {
        let s = |p: &std::path::Path| p.to_string_lossy().into_owned();
        crate::adapters::supervisor::WorkerSpec {
            program: self.python.clone(),
            args: vec!["-I".into(), "-B".into(), s(&self.worker), "--chirp-src".into(), s(&self.chirp_src)],
            env: vec![("CHIRP_TESTENV".into(), "1".into()), ("HOME".into(), s(session_home)), ("USERPROFILE".into(), s(session_home))],
        }
    }
}

/// Private per-session HOME for the worker so CHIRP never touches the user's ~/.chirp.
pub fn session_home() -> std::io::Result<PathBuf> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let dir = std::env::temp_dir().join(format!("squawk-chirp-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::create_dir_all(&dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(dir)
}

// ---- change computation (pure) --------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding { pub level: &'static str, pub code: &'static str, pub number: Option<i64>, pub text: String }

fn finding(level: &'static str, code: &'static str, number: Option<i64>, text: impl Into<String>) -> Finding { Finding { level, code, number, text: text.into() } }

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Changes { pub set: Vec<Channel>, pub erase: Vec<i64> }

/// The Squawk fields that map to device memory fields (docs/design/CHIRP-WORKER.md).
fn mapped_eq(a: &Channel, b: &Channel) -> bool {
    a.name == b.name && a.rx_mhz == b.rx_mhz && a.tx_mhz == b.tx_mhz && a.mode == b.mode
        && a.tx_squelch == b.tx_squelch && a.rx_squelch == b.rx_squelch && a.scan_skip.unwrap_or(false) == b.scan_skip.unwrap_or(false)
}

/// Compares the edited profile with the profile decoded from its bound backup.
/// Only slots whose mapped fields changed are sent to the adapter.
pub fn compute_changes(base: &RadioProfile, current: &RadioProfile, bounds: Option<[i64; 2]>) -> Result<Changes, Vec<Finding>> {
    let mut problems = vec![];
    let base_by_slot: BTreeMap<i64, &Channel> = base.channels.iter().filter_map(|c| c.slot.map(|s| (s as i64, c))).collect();
    let mut seen = BTreeSet::new();
    let mut set = vec![];
    for c in &current.channels {
        let Some(slot) = c.slot.map(|s| s as i64) else {
            problems.push(finding("error", "channel.slot-missing", None, format!("{} has no memory slot; assign one before previewing a radio write", c.name)));
            continue;
        };
        if let Some([lo, hi]) = bounds {
            if slot < lo || slot > hi { problems.push(finding("error", "channel.slot-range", Some(slot), format!("{}: slot {slot} is outside this radio's memories {lo}–{hi}", c.name))); continue; }
        }
        seen.insert(slot);
        match base_by_slot.get(&slot) {
            Some(b) if mapped_eq(b, c) => {}
            _ => set.push(c.clone()),
        }
    }
    let erase: Vec<i64> = base_by_slot.keys().filter(|s| !seen.contains(s)).copied().collect();
    if problems.is_empty() { Ok(Changes { set, erase }) } else { Err(problems) }
}

fn memory_map(memories: &[Value]) -> BTreeMap<i64, &Value> {
    memories.iter().filter_map(|m| m.get("number").and_then(Value::as_i64).map(|n| (n, m))).collect()
}

fn is_empty_memory(m: Option<&&Value>) -> bool {
    m.is_none_or(|v| v.get("empty").and_then(Value::as_bool).unwrap_or(false))
}

/// Independent check of the candidate: decode(candidate) must match the request and
/// leave every other memory identical to the original.
pub fn verify_candidate(base_mem: &[Value], cand_profile: &RadioProfile, cand_mem: &[Value], changes: &Changes) -> Vec<Finding> {
    let mut out = vec![];
    let cand_by_slot: BTreeMap<i64, &Channel> = cand_profile.channels.iter().filter_map(|c| c.slot.map(|s| (s as i64, c))).collect();
    let base_m = memory_map(base_mem);
    let cand_m = memory_map(cand_mem);
    let touched: BTreeSet<i64> = changes.set.iter().filter_map(|c| c.slot.map(|s| s as i64)).chain(changes.erase.iter().copied()).collect();
    for want in &changes.set {
        let slot = want.slot.map(|s| s as i64).unwrap_or(-1);
        let Some(got) = cand_by_slot.get(&slot) else {
            out.push(finding("error", "verify.missing", Some(slot), format!("memory {slot} would not contain a representable channel after encoding")));
            continue;
        };
        if got.tx_mhz != want.tx_mhz {
            let code = if want.tx_mhz.is_none() { "verify.rx-only-lost" } else { "verify.tx" };
            out.push(finding("error", code, Some(slot), match want.tx_mhz {
                None => "you set this channel receive-only, but the encoded memory would be able to transmit".to_string(),
                Some(_) => "the encoded transmit frequency differs from what you entered".to_string(),
            }));
        }
        if got.rx_mhz != want.rx_mhz { out.push(finding("error", "verify.rx", Some(slot), "the encoded receive frequency differs from what you entered")); }
        if got.mode != want.mode { out.push(finding("error", "verify.mode", Some(slot), "the encoded mode differs from what you entered")); }
        if got.tx_squelch != want.tx_squelch || got.rx_squelch != want.rx_squelch { out.push(finding("error", "verify.squelch", Some(slot), "the encoded tone/DCS settings differ from what you entered")); }
        if got.scan_skip.unwrap_or(false) != want.scan_skip.unwrap_or(false) { out.push(finding("error", "verify.skip", Some(slot), "the encoded scan-skip setting differs")); }
        if got.name != want.name { out.push(finding("warning", "verify.name", Some(slot), format!("the radio will store the name as \"{}\"", got.name))); }
    }
    for slot in &changes.erase {
        if !is_empty_memory(cand_m.get(slot)) { out.push(finding("error", "verify.erase", Some(*slot), "memory was supposed to be erased but is not empty")); }
    }
    let all: BTreeSet<i64> = base_m.keys().chain(cand_m.keys()).copied().collect();
    for n in all.difference(&touched) {
        if base_m.get(n) != cand_m.get(n) {
            out.push(finding("error", "verify.unexpected-change", Some(*n), "a memory you did not edit would change; the plan is blocked"));
        }
    }
    out
}

/// Field-level diff of the device memories that change.
pub fn memory_diff(base_mem: &[Value], cand_mem: &[Value]) -> Vec<Value> {
    let base_m = memory_map(base_mem);
    let cand_m = memory_map(cand_mem);
    let numbers: BTreeSet<i64> = base_m.keys().chain(cand_m.keys()).copied().collect();
    let mut rows = vec![];
    for n in numbers {
        let (b, c) = (base_m.get(&n), cand_m.get(&n));
        if b == c { continue; }
        let empty = Value::Object(Default::default());
        let (bo, co) = (b.copied().unwrap_or(&empty), c.copied().unwrap_or(&empty));
        let keys: BTreeSet<&String> = bo.as_object().into_iter().flat_map(|o| o.keys()).chain(co.as_object().into_iter().flat_map(|o| o.keys())).collect();
        for k in keys {
            if k == "number" { continue; }
            let (x, y) = (bo.get(k), co.get(k));
            if x != y { rows.push(json!({ "number": n, "field": k, "before": x.cloned().unwrap_or(Value::Null), "after": y.cloned().unwrap_or(Value::Null) })); }
        }
    }
    rows
}

/// Byte-level summary between the original raw image and the candidate.
pub fn byte_diff(base: &[u8], cand: &[u8]) -> Value {
    let n = base.len().max(cand.len());
    let mut ranges: Vec<[usize; 2]> = vec![];
    let mut changed = 0usize;
    for i in 0..n {
        if base.get(i) != cand.get(i) {
            changed += 1;
            match ranges.last_mut() { Some(r) if r[1] == i => r[1] = i + 1, _ => ranges.push([i, i + 1]) }
        }
    }
    let shown: Vec<[usize; 2]> = ranges.iter().take(50).copied().collect();
    json!({ "baseSize": base.len(), "candidateSize": cand.len(), "changedBytes": changed, "ranges": shown, "rangesTotal": ranges.len() })
}

pub fn not_installed(missing: &[&str]) -> AdapterError {
    AdapterError::new(ErrorCode::NotInstalled, missing.join("; "))
}

/// Model-specific manual recovery text for an exported original image.
pub fn restore_instructions(model: &str, file_name: &str, sha256: &str) -> String {
    if file_name.ends_with(".csv") {
        return format!(
            "Manual recovery with upstream CHIRP (Squawk cannot write to radios in this build).\n\
             {model} is a live-mode radio: CHIRP programs it memory by memory, so there is no image file. This export is CHIRP Generic CSV.\n\
             1. Verify the file: its SHA-256 must be {sha256}.\n\
             2. In CHIRP: connect to the radio (Radio → Download From Radio, model {model}) so a live tab opens.\n\
             3. File → Import → {file_name}, and import the memories into the live radio tab; review every changed row.\n\
             4. Radio-wide settings are not part of the snapshot and must be checked on the radio itself.\n\
             Only restore memories to the same radio model they were read from."
        );
    }
    format!(
        "Manual recovery with upstream CHIRP (Squawk cannot write to radios in this build).\n\
         1. Verify the file: its SHA-256 must be {sha256}.\n\
         2. Install CHIRP from the official project and connect the radio with the same cable used for the backup.\n\
         3. In CHIRP: File → Open → {file_name}. Confirm CHIRP shows the model {model}.\n\
         4. Radio → Upload To Radio, choose the same model and port. Do not change the model selection.\n\
         5. After upload, download the radio again into a new file and compare it before relying on it.\n\
         Only restore an image to the exact radio model and firmware it was read from."
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::{parse_profile_value, Squelch};

    fn base() -> RadioProfile {
        parse_profile_value(json!({
            "schemaVersion": 2, "id": "radio-1", "name": "Radio", "revision": 1, "targetRadioModel": "Baofeng_UV-5R",
            "channels": [
                { "id": "m0", "name": "CALL", "rxMHz": 146.52, "txMHz": 146.52, "mode": "FM", "slot": 0, "source": "import" },
                { "id": "m1", "name": "WX", "rxMHz": 162.55, "txMHz": null, "mode": "NFM", "slot": 1, "source": "import" },
                { "id": "m2", "name": "RPT", "rxMHz": 145.23, "txMHz": 144.63, "mode": "FM", "slot": 2, "txSquelch": { "type": "ctcss", "hz": 88.5 }, "source": "import" }
            ], "contacts": [], "zones": [], "updatedAt": "2026-11-19T00:00:00Z"
        })).unwrap()
    }
    fn mem(n: i64, name: &str) -> Value { json!({ "number": n, "empty": false, "name": name, "power": "High" }) }

    #[test]
    fn unchanged_profile_produces_no_changes() {
        assert_eq!(compute_changes(&base(), &base(), Some([0, 127])).unwrap(), Changes::default());
    }

    #[test]
    fn only_edited_slots_are_sent_and_removed_slots_are_erased() {
        let mut cur = base();
        cur.channels[1].name = "NOAA".into();
        cur.channels.remove(2);
        let ch = compute_changes(&base(), &cur, Some([0, 127])).unwrap();
        assert_eq!(ch.set.iter().map(|c| c.slot.unwrap() as i64).collect::<Vec<_>>(), vec![1]);
        assert_eq!(ch.erase, vec![2]);
    }

    #[test]
    fn channels_without_slots_or_out_of_range_block() {
        let mut cur = base();
        cur.channels[0].slot = None;
        cur.channels[1].slot = Some(500.0);
        let problems = compute_changes(&base(), &cur, Some([0, 127])).unwrap_err();
        let codes: Vec<_> = problems.iter().map(|f| f.code).collect();
        assert_eq!(codes, vec!["channel.slot-missing", "channel.slot-range"]);
    }

    #[test]
    fn verification_blocks_lost_receive_only_intent() {
        let mut want = base();
        want.channels[0].tx_mhz = None; // user made CALL receive-only
        let changes = Changes { set: vec![want.channels[0].clone()], erase: vec![] };
        let encoded_wrongly = base(); // adapter still produced a transmitting memory
        let f = verify_candidate(&[mem(0, "CALL")], &encoded_wrongly, &[mem(0, "CALL")], &changes);
        assert!(f.iter().any(|x| x.code == "verify.rx-only-lost" && x.level == "error"), "{f:?}");
    }

    #[test]
    fn verification_blocks_changes_to_untouched_memories_and_squelch_mismatch() {
        let mut want = base();
        want.channels[2].tx_squelch = Some(Squelch::Ctcss { hz: 100.0 });
        let changes = Changes { set: vec![want.channels[2].clone()], erase: vec![] };
        let cand_profile = base(); // squelch not applied
        let base_mem = vec![mem(0, "CALL"), mem(1, "WX"), mem(2, "RPT")];
        let mut cand_mem = base_mem.clone();
        cand_mem[1]["power"] = json!("Low"); // untouched memory 1 changed behind our back
        let codes: Vec<_> = verify_candidate(&base_mem, &cand_profile, &cand_mem, &changes).iter().map(|f| f.code).collect();
        assert!(codes.contains(&"verify.squelch") && codes.contains(&"verify.unexpected-change"), "{codes:?}");
    }

    #[test]
    fn name_normalization_is_a_warning_and_clean_encode_has_no_findings() {
        let mut want = base();
        want.channels[1].name = "Weather".into();
        let changes = Changes { set: vec![want.channels[1].clone()], erase: vec![] };
        let mut cand = want.clone();
        cand.channels[1].name = "WEATHER".into();
        let f = verify_candidate(&[mem(1, "WX")], &cand, &[mem(1, "WEATHER")], &changes);
        assert_eq!(f.iter().map(|x| (x.level, x.code)).collect::<Vec<_>>(), vec![("warning", "verify.name")]);
        let clean = verify_candidate(&[mem(1, "WX")], &want, &[mem(1, "Weather")], &changes);
        assert!(clean.is_empty());
    }

    #[test]
    fn erase_must_empty_the_memory() {
        let changes = Changes { set: vec![], erase: vec![2] };
        let f = verify_candidate(&[mem(2, "RPT")], &base(), &[mem(2, "RPT")], &changes);
        assert_eq!(f[0].code, "verify.erase");
        assert!(verify_candidate(&[mem(2, "RPT")], &base(), &[json!({ "number": 2, "empty": true })], &changes).is_empty());
    }

    #[test]
    fn diffs_report_fields_and_byte_ranges() {
        let d = memory_diff(&[mem(1, "WX"), mem(2, "RPT")], &[mem(1, "NOAA"), mem(2, "RPT")]);
        assert_eq!(d, vec![json!({ "number": 1, "field": "name", "before": "WX", "after": "NOAA" })]);
        let b = byte_diff(&[0, 1, 2, 3, 4], &[0, 9, 9, 3, 4, 5]);
        assert_eq!(b["changedBytes"], 3);
        assert_eq!(b["ranges"], json!([[1, 3], [5, 6]]));
    }

    #[test]
    fn config_resolution_points_at_the_pinned_tree() {
        let c = ChirpConfig::resolve();
        assert!(c.home.ends_with(CHIRP_PIN));
        assert!(c.chirp_src.ends_with("src"));
        let spec = c.spec(std::path::Path::new("/tmp/sess"));
        assert_eq!(spec.args[0..2], ["-I".to_string(), "-B".to_string()]);
        assert!(spec.env.iter().any(|(k, v)| k == "CHIRP_TESTENV" && v == "1"));
        assert!(spec.env.iter().any(|(k, v)| k == "HOME" && v == "/tmp/sess"));
    }
}

// ---- async service ------------------------------------------------------------------------------

use crate::adapters::protocol::{AdapterEvent, AdapterInfo, Candidate, Capabilities, ImageIdentity, ModelInfo, ProbeResult, Unmapped, UpstreamInfo};
use crate::adapters::supervisor::{CancelToken, Limits, Worker};
use crate::policy::{ApprovalController, ApprovalReceipt, PolicyDenied, WriteRequest};
use crate::store::{BackupMeta, DeviceBinding, NewBackup, NewWritePlan, Store, StoreError, WritePlanMeta};
use std::sync::Mutex as StdMutex;
use std::time::Instant;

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
fn rejected(code: &'static str, message: impl Into<String>) -> ServiceError { ServiceError::Rejected { code, message: message.into() } }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChirpStatus {
    pub ready: bool,
    pub missing: Vec<String>,
    pub adapter: Option<AdapterInfo>,
    pub upstream: Option<UpstreamInfo>,
    pub contract: Option<u32>,
    pub probe: Option<ProbeResult>,
    pub error: Option<AdapterError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult { pub backup: BackupMeta, pub binding: DeviceBinding, pub profile: RadioProfile, pub unmapped: Vec<Unmapped> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult { pub file_name: String, pub image_b64: String, pub sha256: String, pub restore_instructions: String }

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

#[derive(Default)]
struct Session { worker: Option<Worker>, home: Option<PathBuf>, ports: Vec<String>, models: Option<Vec<ModelInfo>> }

pub struct ChirpService {
    config: ChirpConfig,
    session: tokio::sync::Mutex<Session>,
    cancel: StdMutex<Option<CancelToken>>,
    pub approvals: ApprovalController,
}

fn lock(store: &StdMutex<Store>) -> Result<std::sync::MutexGuard<'_, Store>, ServiceError> {
    store.lock().map_err(|_| rejected("STORE_UNAVAILABLE", "store lock poisoned"))
}

impl ChirpService {
    pub fn new(config: ChirpConfig) -> Self {
        ChirpService { config, session: tokio::sync::Mutex::new(Session::default()), cancel: StdMutex::new(None), approvals: ApprovalController::new() }
    }

    async fn ensure_worker<'a>(&self, s: &'a mut Session) -> Result<&'a mut Worker, ServiceError> {
        if s.worker.as_ref().is_some_and(|w| w.is_poisoned()) { s.worker = None; }
        if s.worker.is_none() {
            let missing = self.config.missing();
            if !missing.is_empty() { return Err(not_installed(&missing).into()); }
            let home = match &s.home { Some(h) => h.clone(), None => session_home().map_err(|e| rejected("INTERNAL", format!("cannot create worker session dir: {}", e.kind())))? };
            s.home = Some(home.clone());
            let limits = Limits { hello_timeout: std::time::Duration::from_secs(30), ..Limits::default() };
            let w = Worker::spawn(&self.config.spec(&home), limits).await?;
            if w.contract() < 2 { return Err(rejected("UNSUPPORTED_CONTRACT", "the CHIRP worker must speak contract v2")); }
            s.worker = Some(w);
        }
        Ok(s.worker.as_mut().unwrap())
    }

    pub async fn status(&self) -> ChirpStatus {
        let missing: Vec<String> = self.config.missing().into_iter().map(String::from).collect();
        if !missing.is_empty() { return ChirpStatus { ready: false, missing, adapter: None, upstream: None, contract: None, probe: None, error: None }; }
        let mut s = self.session.lock().await;
        let w = match self.ensure_worker(&mut s).await {
            Ok(w) => w,
            Err(ServiceError::Adapter(e)) => return ChirpStatus { ready: false, missing, adapter: None, upstream: None, contract: None, probe: None, error: Some(e) },
            Err(e) => return ChirpStatus { ready: false, missing, adapter: None, upstream: None, contract: None, probe: None, error: Some(AdapterError::new(ErrorCode::Internal, e.to_string())) },
        };
        let (adapter, upstream, contract) = (Some(w.hello.adapter.clone()), Some(w.hello.upstream.clone()), Some(w.contract()));
        match w.probe().await {
            Ok(p) => ChirpStatus { ready: p.installed, missing, adapter, upstream, contract, probe: Some(p), error: None },
            Err(e) => ChirpStatus { ready: false, missing, adapter, upstream, contract, probe: None, error: Some(e) },
        }
    }

    pub async fn models(&self) -> Result<Vec<ModelInfo>, ServiceError> {
        let mut s = self.session.lock().await;
        if let Some(m) = &s.models { return Ok(m.clone()); }
        let models = self.ensure_worker(&mut s).await?.list_models().await?;
        s.models = Some(models.clone());
        Ok(models)
    }

    async fn model_info(&self, model: &str) -> Result<ModelInfo, ServiceError> {
        self.models().await?.into_iter().find(|m| m.id == model).ok_or_else(|| rejected("UNSUPPORTED", "unknown CHIRP model id"))
    }

    pub async fn capabilities(&self, model: &str) -> Result<Capabilities, ServiceError> {
        self.model_info(model).await?;
        let mut s = self.session.lock().await;
        Ok(self.ensure_worker(&mut s).await?.capabilities(model).await?)
    }

    /// Lists serial ports without opening them and remembers them: reads are only
    /// allowed on a port from the latest discovery (Squawk never guesses a port).
    pub async fn discover(&self) -> Result<Vec<Candidate>, ServiceError> {
        let mut s = self.session.lock().await;
        let c = self.ensure_worker(&mut s).await?.discover().await?;
        s.ports = c.iter().map(|x| x.port.clone()).collect();
        Ok(c)
    }

    pub async fn identify(&self, bytes: &[u8]) -> Result<ImageIdentity, ServiceError> {
        if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES { return Err(rejected("BACKUP_SIZE", "image file is empty or too large")); }
        let mut s = self.session.lock().await;
        Ok(self.ensure_worker(&mut s).await?.identify_image(bytes).await?)
    }

    fn profile_from_decode(mut p: RadioProfile, backup: &BackupMeta, info: &ModelInfo) -> RadioProfile {
        p.id = format!("radio-{}", backup.id.trim_start_matches("bk-"));
        let label = if backup.source == "device-read" { "read" } else { "import" };
        p.name = format!("{} {} {} {}", info.vendor, info.model, label, &backup.created_at[..10]).chars().take(70).collect();
        p.revision = 1.0;
        p.target_radio_model = Some(info.id.clone());
        p.updated_at = backup.created_at.clone();
        p
    }

    /// Offline import of a CHIRP image file chosen by the user. The file is decoded
    /// read-only first (model check), then stored verbatim as an immutable backup,
    /// then the editable profile is created and bound to it.
    pub async fn import_image(&self, store: &StdMutex<Store>, bytes: &[u8], model: &str) -> Result<ImportResult, ServiceError> {
        if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES { return Err(rejected("BACKUP_SIZE", "image file is empty or too large")); }
        let info = self.model_info(model).await?;
        let (decoded, adapter_version, upstream) = {
            let mut s = self.session.lock().await;
            let w = self.ensure_worker(&mut s).await?;
            let d = w.decode(model, bytes).await?;
            (d, w.hello.adapter.version.clone(), w.hello.upstream.version.clone())
        };
        let mut st = lock(store)?;
        let backup = st.insert_backup(&NewBackup { device_id: None, source: "file-import", adapter_id: ADAPTER_ID, adapter_version: &adapter_version,
            upstream_version: upstream.as_deref(), vendor: &info.vendor, model, firmware_version: None, image: bytes, expected_sha256: None })?;
        let profile = Self::profile_from_decode(decoded.profile, &backup, &info);
        let binding = st.import_device_profile(&profile, &backup.id, model, ADAPTER_ID)?;
        Ok(ImportResult { backup, binding, profile, unmapped: decoded.unmapped })
    }

    pub fn read_confirmation_phrase(model: &str, port: &str) -> String { format!("READ {model} FROM {port}") }

    /// Experimental: downloads a radio over serial with CHIRP's driver. Requires the
    /// exact typed confirmation and a port from the latest discovery. Read-only.
    pub async fn read_radio(&self, store: &StdMutex<Store>, port: &str, model: &str, typed: &str, on_progress: &mut (dyn FnMut(AdapterEvent) + Send)) -> Result<ImportResult, ServiceError> {
        if typed != Self::read_confirmation_phrase(model, port) { return Err(rejected("CONFIRMATION_MISMATCH", "the typed confirmation does not match")); }
        let info = self.model_info(model).await?;
        let token = CancelToken::new();
        *self.cancel.lock().unwrap() = Some(token.clone());
        let result = async {
            let mut s = self.session.lock().await;
            if !s.ports.iter().any(|p| p == port) { return Err(rejected("DEVICE_NOT_FOUND", "choose a port from the latest discovery; Squawk never guesses a port")); }
            let w = self.ensure_worker(&mut s).await?;
            let img = w.read_image(port, model, None, &token, on_progress).await?;
            Ok::<_, ServiceError>((img, w.hello.adapter.version.clone(), w.hello.upstream.version.clone()))
        }.await;
        *self.cancel.lock().unwrap() = None;
        let (img, adapter_version, upstream) = result?;
        // Store the original first: it is preserved even if decoding fails afterwards.
        let backup = lock(store)?.insert_backup(&NewBackup { device_id: None, source: "device-read", adapter_id: ADAPTER_ID, adapter_version: &adapter_version,
            upstream_version: upstream.as_deref(), vendor: &info.vendor, model, firmware_version: img.identity.firmware_version.as_deref(), image: &img.image,
            expected_sha256: Some(&img.sha256) })?;
        let decoded = { let mut s = self.session.lock().await; self.ensure_worker(&mut s).await?.decode(model, &img.image).await };
        let decoded = decoded.map_err(|e| { let id = backup.id.clone(); ServiceError::Adapter(e.with_details(json!({ "backupId": id, "note": "the original image was stored before decoding failed" }))) })?;
        let profile = Self::profile_from_decode(decoded.profile, &backup, &info);
        let binding = lock(store)?.import_device_profile(&profile, &backup.id, model, ADAPTER_ID)?;
        Ok(ImportResult { backup, binding, profile, unmapped: decoded.unmapped })
    }

    pub fn cancel(&self) -> bool {
        match self.cancel.lock().unwrap().as_ref() { Some(t) => { t.cancel(); true } None => false }
    }

    pub async fn export_backup(&self, store: &StdMutex<Store>, backup_id: &str) -> Result<ExportResult, ServiceError> {
        let (meta, image) = { let st = lock(store)?; (st.backup_meta(backup_id)?, st.read_backup(backup_id)?) };
        let (bytes, file_name) = { let mut s = self.session.lock().await; self.ensure_worker(&mut s).await?.export_image(&meta.model, &image).await? };
        use base64::Engine as _;
        let sha = crate::util::sha256_hex(&bytes);
        Ok(ExportResult { restore_instructions: restore_instructions(&meta.model, &file_name, &sha), file_name, sha256: sha, image_b64: base64::engine::general_purpose::STANDARD.encode(bytes) })
    }

    /// Builds and stores a write plan for a radio-bound profile. Never writes.
    pub async fn preview(&self, store: &StdMutex<Store>, profile_id: &str) -> Result<Preview, ServiceError> {
        let (binding, base, current) = {
            let st = lock(store)?;
            let binding = st.device_binding(profile_id)?.ok_or_else(|| rejected("NOT_RADIO_PROFILE", "this profile was not read or imported from a radio image"))?;
            let base = st.read_backup(&binding.backup_id)?;
            let current = st.load_profile(profile_id)?.ok_or_else(|| rejected("NOT_FOUND", "profile not found"))?;
            (binding, base, current)
        };
        let issues = crate::profile::validate_profile(&current);
        if crate::profile::has_errors(&issues) {
            let findings = issues.iter().filter(|i| i.level == crate::profile::Level::Error).map(|i| finding("error", i.code, None, i.detail.clone())).collect();
            return Ok(Preview { plan: None, findings, diff: json!({}), changed_memories: 0, confirmation_phrase: None, writes_enabled: false });
        }
        let model = binding.model.clone();
        let caps = self.capabilities(&model).await?;
        let bounds = caps.features.as_ref().map(|f| f.memory_bounds);
        let mut s = self.session.lock().await;
        let w = self.ensure_worker(&mut s).await?;
        let base_dec = w.decode(&model, &base).await?;
        let changes = match compute_changes(&base_dec.profile, &current, bounds) {
            Ok(c) => c,
            Err(findings) => return Ok(Preview { plan: None, findings, diff: json!({}), changed_memories: 0, confirmation_phrase: None, writes_enabled: false }),
        };
        if changes.set.is_empty() && changes.erase.is_empty() {
            return Ok(Preview { plan: None, findings: vec![finding("info", "plan.no-changes", None, "the profile matches the radio image; nothing to write")], diff: json!({}), changed_memories: 0, confirmation_phrase: None, writes_enabled: false });
        }
        let enc = w.encode(&model, &base, &changes.set, &changes.erase).await?;
        let cand_dec = w.decode(&model, &enc.image).await?;
        let raw_size = w.identify_image(&base).await.map(|i| i.raw_size as usize).unwrap_or(base.len());
        let (adapter_version, upstream) = (w.hello.adapter.version.clone(), w.hello.upstream.version.clone());
        drop(s);
        let mut findings: Vec<Finding> = enc.messages.iter().map(|m| finding(if m.level == "error" { "error" } else { "warning" }, "device.validation", Some(m.number), m.text.clone())).collect();
        findings.extend(verify_candidate(&base_dec.memories, &cand_dec.profile, &cand_dec.memories, &changes));
        let rows = memory_diff(&base_dec.memories, &cand_dec.memories);
        let changed: BTreeSet<i64> = rows.iter().filter_map(|r| r["number"].as_i64()).collect();
        let diff = json!({ "memories": rows, "bytes": byte_diff(&base[..raw_size.min(base.len())], &enc.image), "set": changes.set.iter().filter_map(|c| c.slot).collect::<Vec<_>>(), "erase": changes.erase });
        let blocking = findings.iter().any(|f| f.level == "error");
        let plan = lock(store)?.insert_write_plan(&NewWritePlan { profile_id, profile_revision: current.revision as i64, backup_id: &binding.backup_id, model: &model,
            adapter_id: ADAPTER_ID, adapter_version: &adapter_version, upstream_version: upstream.as_deref(), candidate_image: &enc.image, diff: &diff, blocking })?;
        let phrase = (!blocking).then(|| ApprovalController::confirmation_phrase(&model, changed.len()));
        Ok(Preview { plan: Some(plan), findings, diff, changed_memories: changed.len(), confirmation_phrase: phrase, writes_enabled: crate::policy::HARDWARE_WRITES_ENABLED })
    }

    /// Re-derives the binding from the store *now* (not from what the UI says).
    fn current_request(st: &Store, plan_id: &str) -> Result<(WriteRequest, WritePlanMeta, usize), ServiceError> {
        let (plan, _image, diff) = st.load_write_plan(plan_id)?;
        let backup = st.backup_meta(&plan.backup_id)?;
        st.read_backup(&plan.backup_id)?;
        let head = st.load_profile(&plan.profile_id)?.map(|p| p.revision as i64).unwrap_or(-1);
        let identity = crate::profile::canonical_json(&json!({ "vendor": backup.vendor, "model": backup.model, "firmware": backup.firmware_version, "source": backup.source }));
        let changed = diff["memories"].as_array().map(|r| r.iter().filter_map(|x| x["number"].as_i64()).collect::<BTreeSet<_>>().len()).unwrap_or(0);
        let req = WriteRequest {
            plan_id: plan.id.clone(), device_id: backup.device_id.clone().unwrap_or_else(|| format!("{}:{}", backup.source, backup.id)),
            device_identity_sha256: crate::util::sha256_hex(identity.as_bytes()), original_backup_sha256: backup.sha256.clone(),
            profile_id: plan.profile_id.clone(), profile_revision: head, candidate_image_sha256: plan.candidate_sha256.clone(), diff_sha256: plan.diff_sha256.clone(),
            adapter_id: plan.adapter_id.clone(), adapter_version: plan.adapter_version.clone(),
        };
        Ok((req, plan, changed))
    }

    pub fn approve(&self, store: &StdMutex<Store>, plan_id: &str, typed: &str) -> Result<ApprovalReceipt, ServiceError> {
        let mut st = lock(store)?;
        let (req, plan, changed) = Self::current_request(&st, plan_id)?;
        if req.profile_revision != plan.profile_revision { return Err(rejected("REVISION_CONFLICT", "the profile changed after this preview; create a new preview")); }
        let phrase = ApprovalController::confirmation_phrase(&plan.model, changed);
        match self.approvals.approve(&req, plan.blocking, typed, &phrase, Instant::now()) {
            Ok((_token, receipt)) => {
                st.append_audit(crate::store::AuditActor::User, "write.approved", Some(plan_id), crate::store::Outcome::Ok, json!({ "binding": receipt.binding_sha256 }))?;
                Ok(receipt)
            }
            Err(d) => {
                st.append_audit(crate::store::AuditActor::User, "write.approval-refused", Some(plan_id), crate::store::Outcome::Rejected, json!({ "code": d.code }))?;
                Err(d.into())
            }
        }
    }

    /// Always refused in Phase 1, after verifying the approval binding.
    pub fn execute(&self, store: &StdMutex<Store>, plan_id: &str) -> Result<(), ServiceError> {
        let mut st = lock(store)?;
        let (req, _plan, _) = Self::current_request(&st, plan_id)?;
        let outcome = match self.approvals.token_for(plan_id) {
            None => Err(PolicyDenied { operation: crate::policy::GuardedOperation::RadioWrite, code: "NO_APPROVAL", reason: "approve the plan first".into() }),
            Some(token) => self.approvals.execute(&token, &req, Instant::now()),
        };
        let denied = outcome.expect_err("Phase 1 never executes a radio write");
        st.append_audit(crate::store::AuditActor::User, "write.blocked", Some(plan_id), crate::store::Outcome::Rejected, json!({ "code": denied.code }))?;
        Err(denied.into())
    }
}

#[cfg(test)]
#[path = "chirp_integration_tests.rs"]
mod integration_tests;

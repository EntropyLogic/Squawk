//! QDMR (dmrconf) integration service (Phase 2). Orchestrates the supervised QDMR
//! worker (adapter contract v3), the immutable store and the policy gate.
//! Spec: docs/design/QDMR-WORKER.md.
//!
//! Safety properties enforced here (in addition to the supervisor's):
//! - Every codeplug is stored as an immutable, verified backup before it becomes an
//!   editable profile, and the profile is bound to it atomically.
//! - QDMR re-encoding is not lossless for every radio, so verification is entity-level:
//!   every codeplug entity (and the settings block) the user did not edit must be
//!   byte-for-byte identical in the independently decoded candidate. Any drift,
//!   unexpected entity, lost receive-only channel or field the radio did not store
//!   blocks the plan.
//! - Conversion previews never store anything.
//! - Writes remain disabled (policy.rs); there is no write method in contract v3.

use crate::adapters::protocol::{AdapterError, AdapterEvent, Candidate, Capabilities, ErrorCode, ImageIdentity, ModelInfo};
use crate::adapters::supervisor::{CancelToken, Limits, Worker, WorkerSpec};
use crate::policy::{ApprovalController, ApprovalReceipt, PolicyDenied, WriteRequest};
use crate::profile::{mhz_to_hz, RadioProfile};
use crate::service::{entity_finding, finding, lock, profile_from_decode, rejected, AdapterStatus, ExportResult, Finding, ImportResult, Preview, ServiceError, MAX_IMPORT_BYTES};
use crate::store::{NewBackup, NewWritePlan, Store, WritePlanMeta};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

pub const ADAPTER_ID: &str = "qdmr";
pub const EXPECTED_DMRCONF: &str = "0.15.1";
pub const MODEL_PREFIX: &str = "qdmr:";

// ---- configuration ----------------------------------------------------------------------------

/// Where the user-provisioned QDMR environment lives (scripts/qdmr-dev-setup.sh).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QdmrConfig { pub home: PathBuf, pub python: PathBuf, pub dmrconf: Option<PathBuf>, pub dmrconf_version: Option<String>, pub worker: PathBuf }

impl QdmrConfig {
    pub fn resolve() -> QdmrConfig {
        let home = std::env::var_os("SQUAWK_QDMR_HOME").map(PathBuf::from).unwrap_or_else(|| {
            let user = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default();
            user.join(".cache").join("squawk").join("qdmr")
        });
        let python = if cfg!(windows) { home.join("venv").join("Scripts").join("python.exe") } else { home.join("venv").join("bin").join("python") };
        let worker = std::env::var_os("SQUAWK_QDMR_WORKER").map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/qdmr/qdmr_worker.py")));
        // DMRCONF: two lines written by the setup script: the binary's path and its version.
        let record = std::fs::read_to_string(home.join("DMRCONF")).unwrap_or_default();
        let mut lines = record.lines().map(str::trim).filter(|l| !l.is_empty());
        let dmrconf = lines.next().map(PathBuf::from);
        let dmrconf_version = lines.next().map(String::from);
        QdmrConfig { home, python, dmrconf, dmrconf_version, worker }
    }

    /// Missing pieces, as user-facing hints (no absolute paths: they may contain a user name).
    pub fn missing(&self) -> Vec<&'static str> {
        let mut out = vec![];
        if !self.python.is_file() { out.push("QDMR worker Python environment not found: run scripts/qdmr-dev-setup.sh"); }
        if !self.dmrconf.as_ref().is_some_and(|p| p.is_file()) { out.push("dmrconf not found: install QDMR 0.15.1 (macOS: brew install qdmr), then run scripts/qdmr-dev-setup.sh"); }
        else if self.dmrconf_version.as_deref() != Some(EXPECTED_DMRCONF) { out.push("dmrconf is not version 0.15.1, the version Squawk is tested with"); }
        if !self.worker.is_file() { out.push("QDMR worker script not found (development builds only in Phase 2)"); }
        out
    }

    pub fn spec(&self, session_home: &std::path::Path) -> WorkerSpec {
        let s = |p: &std::path::Path| p.to_string_lossy().into_owned();
        WorkerSpec {
            program: self.python.clone(),
            args: vec!["-I".into(), "-B".into(), s(&self.worker), "--dmrconf".into(), self.dmrconf.as_deref().map(s).unwrap_or_default()],
            env: vec![("HOME".into(), s(session_home)), ("USERPROFILE".into(), s(session_home)), ("TMPDIR".into(), s(session_home)), ("LANG".into(), "C".into())],
        }
    }
}

// ---- entity-level verification (pure) ----------------------------------------------------------

/// Profile list → (entity kind used in view keys, fields Squawk maps and compares).
const ENTITY_KINDS: [(&str, &str, &[&str]); 5] = [
    ("radioIds", "radioId", &["name", "dmrId"]),
    ("contacts", "contact", &["name", "dmrId", "kind"]),
    ("groupLists", "groupList", &["name", "contactIds"]),
    ("channels", "channel", &["name", "rxMHz", "txMHz", "mode", "colorCode", "timeSlot", "contactId", "groupListId", "radioId", "admit", "txSquelch", "rxSquelch"]),
    ("zones", "zone", &["name", "channelIds", "channelIdsB"]),
];
const SETTINGS_KEY: &str = "settings:";

/// Normalizes a mapped field so equal radio semantics compare equal (Hz integers,
/// tones to 0.1 Hz, an absent zone B list equals an empty one).
fn normalize(field: &str, v: Option<&Value>) -> Value {
    let v = v.cloned().unwrap_or(Value::Null);
    match field {
        "rxMHz" | "txMHz" => v.as_f64().map(|m| json!(mhz_to_hz(m))).unwrap_or(Value::Null),
        "txSquelch" | "rxSquelch" => match v {
            Value::Object(mut o) => {
                if let Some(hz) = o.get("hz").and_then(Value::as_f64) { o.insert("hz".into(), json!((hz * 10.0).round() as i64)); }
                let is_dcs = o.get("type") == Some(&json!("dcs"));
                if is_dcs { o.entry("polarity").or_insert_with(|| json!("N")); }
                Value::Object(o)
            }
            other => other,
        },
        "channelIdsB" => if v.is_null() { json!([]) } else { v },
        _ => v,
    }
}

/// Every mapped entity of a profile keyed like the worker's entity views ("channel:d1"),
/// with its normalized mapped fields. The default radio ID lives in the settings block.
pub fn entity_projection(p: &RadioProfile) -> BTreeMap<String, Value> {
    let doc = serde_json::to_value(p).expect("profile serializes");
    let mut out = BTreeMap::new();
    for (list, kind, fields) in ENTITY_KINDS {
        for e in doc[list].as_array().into_iter().flatten() {
            let Some(id) = e["id"].as_str() else { continue };
            let proj: Map<String, Value> = fields.iter().map(|f| (f.to_string(), normalize(f, e.get(*f)))).collect();
            out.insert(format!("{kind}:{id}"), Value::Object(proj));
        }
    }
    out.insert(SETTINGS_KEY.into(), json!({ "defaultRadioId": doc.get("defaultRadioId").cloned().unwrap_or(Value::Null) }));
    out
}

/// Entity keys the user changed, added or removed relative to the decoded base.
pub fn touched_keys(base: &RadioProfile, current: &RadioProfile) -> BTreeSet<String> {
    let (b, c) = (entity_projection(base), entity_projection(current));
    b.keys().chain(c.keys()).filter(|k| b.get(*k) != c.get(*k)).cloned().collect()
}

fn view_map(views: &[Value]) -> BTreeMap<String, &Value> {
    views.iter().filter_map(|v| Some((v.get("key")?.as_str()?.to_string(), v.get("data")?))).collect()
}

fn kind_and_id(key: &str) -> (&str, &str) { key.split_once(':').unwrap_or((key, "")) }

fn label(key: &str) -> String {
    let (kind, id) = kind_and_id(key);
    if kind == "settings" { "the radio settings block".into() } else { format!("{kind} {id}") }
}

fn show(v: &Value) -> String {
    match v { Value::Null => "nothing".into(), Value::String(s) => format!("“{s}”"), other => other.to_string() }
}

/// Compares what the user asked for with what the candidate actually stores, field by
/// field. `strict` = write preview (mismatches block); otherwise a conversion preview.
pub fn semantic_findings(wanted: &RadioProfile, stored: &RadioProfile, strict: bool) -> Vec<Finding> {
    let (w, s) = (entity_projection(wanted), entity_projection(stored));
    let level = if strict { "error" } else { "warning" };
    let mut out = vec![];
    for key in w.keys().chain(s.keys().filter(|k| !w.contains_key(*k))) {
        match (w.get(key), s.get(key)) {
            (Some(_), None) => out.push(entity_finding(level, if strict { "dmr.not-stored" } else { "dmr.not-portable" }, key, format!("{} is not in the encoded codeplug", label(key)))),
            (None, Some(_)) => out.push(entity_finding(level, "dmr.unexpected-entity", key, format!("the encoded codeplug contains {} which is not in the profile", label(key)))),
            (Some(a), Some(b)) if a != b => {
                for (field, want) in a.as_object().into_iter().flatten() {
                    let got = b.get(field).unwrap_or(&Value::Null);
                    if got == want { continue; }
                    let text = format!("{}: {field} would be stored as {} instead of {}", label(key), show(got), show(want));
                    if field == "name" {
                        out.push(entity_finding("warning", "dmr.name-normalized", key, text));
                    } else if field == "txMHz" && want.is_null() {
                        out.push(entity_finding("error", "dmr.rx-only-lost", key, format!("{}: the receive-only setting would be lost; Squawk never lets a receive-only channel become able to transmit", label(key))));
                    } else {
                        out.push(entity_finding(level, if strict { "dmr.not-stored" } else { "dmr.not-portable" }, key, text));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

/// Entity-level verification of a candidate codeplug against its base:
/// untouched entities (and settings) must be identical, nothing may appear or vanish
/// unless the user added or removed it, and the candidate must store what was asked.
pub fn verify_candidate(base_views: &[Value], cand_views: &[Value], wanted: &RadioProfile, cand_profile: &RadioProfile, touched: &BTreeSet<String>) -> Vec<Finding> {
    let (base, cand) = (view_map(base_views), view_map(cand_views));
    let mut out = vec![];
    for (key, data) in &base {
        if touched.contains(key) { continue; }
        match cand.get(key) {
            None => out.push(entity_finding("error", "dmr.untouched-removed", key, format!("{} would disappear although you did not remove it", label(key)))),
            Some(d) if d != data => out.push(entity_finding("error", "dmr.drift", key, format!("{} would change although you did not edit it (QDMR re-encoding is not lossless for this radio)", label(key)))),
            _ => {}
        }
    }
    for key in cand.keys().filter(|k| !base.contains_key(*k) && !touched.contains(*k)) {
        out.push(entity_finding("error", "dmr.unexpected-entity", key, format!("{} would be added although you did not add it", label(key))));
    }
    out.extend(semantic_findings(wanted, cand_profile, true));
    out
}

/// Pseudo-key for a change of channel order (the worker orders channels by profile slot).
pub const ORDER_KEY: &str = "order:channels";

fn kind_ids<'a>(views: &'a [Value], kind: &str) -> Vec<&'a str> {
    views.iter().filter(|v| v["kind"] == kind).filter_map(|v| v["id"].as_str()).collect()
}

/// A diff row for the channel order when it changes (ids before and after).
pub fn order_row(base_views: &[Value], cand_views: &[Value]) -> Option<Value> {
    let (before, after) = (kind_ids(base_views, "channel"), kind_ids(cand_views, "channel"));
    let survivors: Vec<&str> = after.iter().copied().filter(|id| before.contains(id)).collect();
    let kept: Vec<&str> = before.iter().copied().filter(|id| after.contains(id)).collect();
    (survivors != kept).then(|| json!({ "key": ORDER_KEY, "kind": "order", "id": "channels", "change": "changed", "before": before, "after": after }))
}

/// Rows for every entity whose stored data differs between base and candidate.
pub fn entity_diff(base_views: &[Value], cand_views: &[Value]) -> Vec<Value> {
    let (base, cand) = (view_map(base_views), view_map(cand_views));
    let keys: BTreeSet<&String> = base.keys().chain(cand.keys()).collect();
    keys.into_iter().filter_map(|k| {
        let (b, c) = (base.get(k), cand.get(k));
        let change = match (b, c) { (None, Some(_)) => "added", (Some(_), None) => "removed", (Some(x), Some(y)) if x != y => "changed", _ => return None };
        let (kind, id) = kind_and_id(k);
        Some(json!({ "key": k, "kind": kind, "id": id, "change": change, "before": b, "after": c }))
    }).collect()
}

// ---- id alignment -------------------------------------------------------------------------------
//
// Binary codeplugs do not store entity ids: dmrconf assigns positional ids (ch1, cont1,
// grp1, id1, zone1, ...) on every decode, so deleting an entity renumbers every later
// one. The core therefore aligns the decoded candidate with the order it expects (the
// base order without removed entities, then added ones in the order the worker appends
// them) and maps candidate ids back before comparing anything. Count mismatches block.

const NO_TRANSLATE: [&str; 3] = ["name", "introLine1", "introLine2"];

fn is_list_kind(kind: &str) -> bool { kind != "settings" && kind != "other" }

fn ids_of(doc: &Value, list: &str) -> Vec<String> {
    doc[list].as_array().into_iter().flatten().filter_map(|e| e["id"].as_str().map(String::from)).collect()
}

/// Expected candidate id order per list kind.
pub fn expected_order(base_views: &[Value], base: &RadioProfile, current: &RadioProfile) -> BTreeMap<String, Vec<String>> {
    let (b, c) = (serde_json::to_value(base).expect("profile serializes"), serde_json::to_value(current).expect("profile serializes"));
    let mut removed: BTreeSet<(String, String)> = BTreeSet::new();
    let mut added: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (list, kind, _) in ENTITY_KINDS {
        let (base_ids, cur_ids): (BTreeSet<String>, BTreeSet<String>) = (ids_of(&b, list).into_iter().collect(), ids_of(&c, list).into_iter().collect());
        removed.extend(base_ids.difference(&cur_ids).map(|id| (kind.to_string(), id.clone())));
        // The worker appends new entities in profile order.
        added.insert(kind.to_string(), ids_of(&c, list).into_iter().filter(|id| !base_ids.contains(id)).collect());
    }
    let mut out: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for v in base_views {
        let (Some(kind), Some(id)) = (v["kind"].as_str(), v["id"].as_str()) else { continue };
        if !is_list_kind(kind) || removed.contains(&(kind.to_string(), id.to_string())) { continue; }
        out.entry(kind.to_string()).or_default().push(id.to_string());
    }
    for (kind, ids) in added { if !ids.is_empty() { out.entry(kind).or_default().extend(ids); } }
    // Channels then follow the profile's slot order, as the worker sorts them: mapped
    // channels by (integer slot, else last; profile position), and channels Squawk cannot
    // map keep their base position (after a mapped channel with the same number). Stable.
    if let Some(chs) = out.get_mut("channel") {
        let wanted: BTreeMap<String, (f64, usize)> = c["channels"].as_array().into_iter().flatten().enumerate().filter_map(|(i, e)| {
            let slot = e["slot"].as_f64().filter(|s| s.fract() == 0.0).unwrap_or(f64::INFINITY);
            Some((e["id"].as_str()?.to_string(), (slot, i)))
        }).collect();
        let base_index: BTreeMap<&str, usize> = kind_ids(base_views, "channel").into_iter().enumerate().map(|(i, id)| (id, i)).collect();
        let key = |pos: usize, id: &String| -> (f64, u8, f64) {
            match wanted.get(id) {
                Some((slot, i)) => (*slot, 0, *i as f64),
                None => (base_index.get(id.as_str()).map(|b| *b as f64).unwrap_or(f64::INFINITY), 1, pos as f64),
            }
        };
        let mut keyed: Vec<((f64, u8, f64), String)> = chs.iter().enumerate().map(|(pos, id)| (key(pos, id), id.clone())).collect();
        keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        *chs = keyed.into_iter().map(|(_, id)| id).collect();
    }
    out
}

/// Maps candidate ids to expected ids position by position, per list kind.
pub fn align_candidate(expected: &BTreeMap<String, Vec<String>>, cand_views: &[Value], level: &'static str) -> (BTreeMap<String, String>, Vec<Finding>) {
    let mut cand: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for v in cand_views {
        let (Some(kind), Some(id)) = (v["kind"].as_str(), v["id"].as_str()) else { continue };
        if is_list_kind(kind) { cand.entry(kind.to_string()).or_default().push(id.to_string()); }
    }
    let (mut map, mut findings) = (BTreeMap::new(), vec![]);
    let empty = vec![];
    for kind in expected.keys().chain(cand.keys().filter(|k| !expected.contains_key(*k))) {
        let (want, got) = (expected.get(kind).unwrap_or(&empty), cand.get(kind).unwrap_or(&empty));
        if want.len() != got.len() {
            findings.push(finding(level, "dmr.count-mismatch", None, format!("the encoded codeplug would hold {} {kind} entries instead of {}", got.len(), want.len())));
        }
        for (w, g) in want.iter().zip(got) {
            if map.insert(g.clone(), w.clone()).is_some_and(|prev| &prev != w) {
                findings.push(finding("error", "dmr.alignment", None, format!("codeplug id {g} is used by more than one entity list")));
            }
        }
    }
    (map, findings)
}

fn translate(v: &Value, map: &BTreeMap<String, String>) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), if NO_TRANSLATE.contains(&k.as_str()) { x.clone() } else { translate(x, map) })).collect()),
        Value::Array(a) => Value::Array(a.iter().map(|x| translate(x, map)).collect()),
        Value::String(s) => Value::String(map.get(s).cloned().unwrap_or_else(|| s.clone())),
        other => other.clone(),
    }
}

/// Candidate entity views with positional ids replaced by the ids they stand for.
pub fn translate_views(views: &[Value], map: &BTreeMap<String, String>) -> Vec<Value> {
    views.iter().map(|v| {
        let kind = v["kind"].as_str().unwrap_or_default();
        let id = v["id"].as_str().unwrap_or_default();
        let new_id = if is_list_kind(kind) { map.get(id).cloned().unwrap_or_else(|| id.to_string()) } else { id.to_string() };
        let key = if is_list_kind(kind) { format!("{kind}:{new_id}") } else { v["key"].as_str().unwrap_or_default().to_string() };
        json!({ "key": key, "kind": kind, "id": new_id, "data": translate(&v["data"], map) })
    }).collect()
}

/// The decoded candidate profile with positional ids (and references) mapped back.
pub fn translate_profile(p: &RadioProfile, map: &BTreeMap<String, String>) -> Result<RadioProfile, String> {
    let mut doc = serde_json::to_value(p).map_err(|e| e.to_string())?;
    let keep = (doc["id"].clone(), doc["targetRadioModel"].clone());
    doc = translate(&doc, map);
    (doc["id"], doc["targetRadioModel"]) = keep;
    crate::profile::parse_profile_value(doc).map_err(|e| e.to_string())
}

pub fn looks_like_yaml(bytes: &[u8]) -> bool {
    let head = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let start = head.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(head.len());
    head[start..].starts_with(b"---") || head[start..].starts_with(b"version:")
}

pub fn confirmation_phrase(model: &str, changed_entities: usize) -> String { format!("WRITE {changed_entities} CODEPLUG CHANGES TO {model}") }

pub fn restore_instructions(model: &str, file_name: &str, sha256: &str) -> String {
    format!(
        "Manual recovery with upstream QDMR (Squawk cannot write to radios):\n\
         1. Check the file: {file_name} has SHA-256 {sha256}.\n\
         2. Open it in QDMR (File → Open) or use it with dmrconf (QDMR 0.15.1).\n\
         3. Choose the radio model {model} exactly; never load a codeplug into a different model or firmware variant.\n\
         4. Review every setting in QDMR before writing with QDMR's own tools, and read the radio back afterwards.\n\
         Squawk keeps the original codeplug as an immutable backup."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> RadioProfile {
        crate::profile::parse_profile_value(json!({
            "schemaVersion": 3, "id": "p", "name": "P", "revision": 1, "targetRadioModel": "qdmr:gd77",
            "channels": [
                { "id": "d1", "name": "DMR", "rxMHz": 439.5625, "txMHz": 431.9625, "mode": "DMR", "colorCode": 1, "timeSlot": 1, "contactId": "tg9", "groupListId": "gl1", "admit": "color-code", "source": "import", "slot": 0 },
                { "id": "a1", "name": "FM", "rxMHz": 145.6, "txMHz": 145.0, "mode": "NFM", "txSquelch": { "type": "ctcss", "hz": 88.5 }, "source": "import", "slot": 1 }
            ],
            "contacts": [ { "id": "tg9", "name": "TG 9", "dmrId": 9, "kind": "group" }, { "id": "all", "name": "All", "dmrId": 16777215, "kind": "all-call" } ],
            "zones": [ { "id": "z1", "name": "Zone", "channelIds": ["d1"], "channelIdsB": ["a1"] } ],
            "radioIds": [ { "id": "rid1", "name": "ME", "dmrId": 1234567 } ], "defaultRadioId": "rid1",
            "groupLists": [ { "id": "gl1", "name": "Group", "contactIds": ["tg9", "all"] } ],
            "updatedAt": "2026-11-20T00:00:00Z"
        })).unwrap()
    }
    fn view(key: &str, data: Value) -> Value { let (k, i) = kind_and_id(key); json!({ "key": key, "kind": k, "id": i, "data": data }) }
    fn views() -> Vec<Value> {
        vec![view("settings:", json!({ "defaultID": "rid1", "micLevel": 3 })), view("channel:d1", json!({ "dmr": { "id": "d1", "name": "DMR" } })),
             view("channel:a1", json!({ "fm": { "id": "a1", "name": "FM" } })), view("other:anytone", json!({ "x": 1 }))]
    }

    #[test]
    fn unchanged_profile_touches_nothing() {
        assert!(touched_keys(&profile(), &profile()).is_empty());
    }

    #[test]
    fn edits_touch_exactly_the_edited_entities() {
        let base = profile();
        let mut cur = base.clone();
        cur.channels[0].name = "Renamed".into();
        cur.contacts.retain(|c| c.id != "all");
        cur.group_lists[0].contact_ids.retain(|c| c != "all");
        cur.default_radio_id = None;
        let t: Vec<String> = touched_keys(&base, &cur).into_iter().collect();
        assert_eq!(t, ["channel:d1", "contact:all", "groupList:gl1", "settings:"]);
    }

    #[test]
    fn normalization_ignores_representation_noise() {
        let base = profile();
        let mut cur = base.clone();
        cur.channels[0].rx_mhz = 439.562500000001;
        cur.channels[0].slot = Some(7.0); // order is checked separately (expected_order / order_row)
        cur.channels[0].source = crate::profile::Source::Manual;
        assert!(touched_keys(&base, &cur).is_empty());
        let mut empty_b = base.clone();
        empty_b.zones[0].channel_ids_b = Some(vec![]);
        let mut no_b = base.clone();
        no_b.zones[0].channel_ids_b = None;
        assert!(touched_keys(&empty_b, &no_b).is_empty(), "absent and empty B lists are the same on the radio");
    }

    #[test]
    fn untouched_drift_and_unexpected_entities_block() {
        let p = profile();
        let base = views();
        let mut cand = views();
        cand[0] = view("settings:", json!({ "defaultID": "rid1", "micLevel": 4 })); // drift in settings
        cand.remove(3); // vendor block vanished
        cand.push(view("scanList:s1", json!({})));
        let f = verify_candidate(&base, &cand, &p, &p, &BTreeSet::new());
        let codes: Vec<&str> = f.iter().map(|x| x.code).collect();
        assert_eq!(codes, ["dmr.untouched-removed", "dmr.drift", "dmr.unexpected-entity"], "keys are checked in sorted order");
        assert!(f.iter().all(|x| x.level == "error"));
        let keys: Vec<Option<&str>> = f.iter().map(|x| x.key.as_deref()).collect();
        assert_eq!(keys, [Some("other:anytone"), Some("settings:"), Some("scanList:s1")]);
    }

    #[test]
    fn touched_entities_may_change_and_clean_candidates_pass() {
        let p = profile();
        let mut cand = views();
        cand[1] = view("channel:d1", json!({ "dmr": { "id": "d1", "name": "Renamed" } }));
        let touched: BTreeSet<String> = ["channel:d1".to_string()].into();
        assert!(verify_candidate(&views(), &cand, &p, &p, &touched).is_empty());
        let rows = entity_diff(&views(), &cand);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0]["key"].as_str(), rows[0]["change"].as_str()), (Some("channel:d1"), Some("changed")));
    }

    #[test]
    fn candidate_must_store_what_was_asked() {
        let mut wanted = profile();
        wanted.channels[0].tx_mhz = None; // receive-only
        wanted.channels[0].color_code = Some(3.0);
        let mut stored = profile();
        stored.channels[0].name = "DMR".into();
        stored.contacts.retain(|c| c.id != "all");
        stored.group_lists[0].contact_ids.retain(|c| c != "all");
        let f = semantic_findings(&wanted, &stored, true);
        let codes: BTreeSet<&str> = f.iter().map(|x| x.code).collect();
        assert!(codes.contains("dmr.rx-only-lost") && codes.contains("dmr.not-stored"), "{f:?}");
        assert!(f.iter().any(|x| x.key.as_deref() == Some("contact:all") && x.level == "error"));
        let mut renamed = profile();
        renamed.channels[0].name = "DMR LONG NAME".into();
        let w = semantic_findings(&renamed, &profile(), true);
        assert_eq!((w.len(), w[0].code, w[0].level), (1, "dmr.name-normalized", "warning"));
        let conv = semantic_findings(&wanted, &stored, false);
        assert!(conv.iter().any(|x| x.code == "dmr.not-portable" && x.level == "warning"));
        assert!(conv.iter().any(|x| x.code == "dmr.rx-only-lost" && x.level == "error"), "losing receive-only is never just a warning");
    }

    #[test]
    fn deletion_renumbering_is_aligned_back_and_counts_must_match() {
        // Base codeplug as dmrconf decodes it: positional ids.
        let base_views = vec![
            view("contact:cont1", json!({ "dmr": { "id": "cont1", "name": "A" } })), view("contact:cont2", json!({ "dmr": { "id": "cont2", "name": "B" } })),
            view("contact:cont3", json!({ "dmr": { "id": "cont3", "name": "C" } })),
            view("channel:ch1", json!({ "dmr": { "id": "ch1", "name": "X", "contact": "cont3" } })), view("settings:", json!({ "defaultID": "id1" })),
        ];
        let mk = |contacts: Value, chan_contact: &str| crate::profile::parse_profile_value(json!({
            "schemaVersion": 3, "id": "p", "name": "P", "revision": 1, "targetRadioModel": "qdmr:gd77",
            "channels": [{ "id": "ch1", "name": "X", "rxMHz": 439.0, "txMHz": 431.4, "mode": "DMR", "colorCode": 1, "timeSlot": 1, "contactId": chan_contact, "source": "import", "slot": 0 }],
            "contacts": contacts, "zones": [], "radioIds": [], "groupLists": [], "updatedAt": "2026-11-20T00:00:00Z" })).unwrap();
        let base = mk(json!([{ "id": "cont1", "name": "A", "dmrId": 1, "kind": "group" }, { "id": "cont2", "name": "B", "dmrId": 2, "kind": "group" }, { "id": "cont3", "name": "C", "dmrId": 3, "kind": "group" }]), "cont3");
        // The user deletes B and adds D.
        let current = mk(json!([{ "id": "cont1", "name": "A", "dmrId": 1, "kind": "group" }, { "id": "cont3", "name": "C", "dmrId": 3, "kind": "group" }, { "id": "sq-d", "name": "D", "dmrId": 4, "kind": "group" }]), "cont3");
        let expected = expected_order(&base_views, &base, &current);
        assert_eq!(expected["contact"], ["cont1", "cont3", "sq-d"]);
        // dmrconf renumbers on decode: C becomes cont2, D becomes cont3; the channel follows.
        let cand_views = vec![
            view("contact:cont1", json!({ "dmr": { "id": "cont1", "name": "A" } })), view("contact:cont2", json!({ "dmr": { "id": "cont2", "name": "C" } })),
            view("contact:cont3", json!({ "dmr": { "id": "cont3", "name": "D" } })),
            view("channel:ch1", json!({ "dmr": { "id": "ch1", "name": "X", "contact": "cont2" } })), view("settings:", json!({ "defaultID": "id1" })),
        ];
        let (map, f) = align_candidate(&expected, &cand_views, "error");
        assert!(f.is_empty(), "{f:?}");
        let translated = translate_views(&cand_views, &map);
        let touched = touched_keys(&base, &current);
        let mut cand_profile = current.clone();
        cand_profile.contacts[1].id = "cont2".into();
        cand_profile.contacts[2].id = "cont3".into();
        cand_profile.channels[0].contact_id = Some("cont2".into());
        let cand_profile = translate_profile(&cand_profile, &map).unwrap();
        assert_eq!(cand_profile, current, "ids and references map back");
        assert!(verify_candidate(&base_views, &translated, &current, &cand_profile, &touched).is_empty(), "renumbering is not drift");
        let changes: Vec<(String, String)> = entity_diff(&base_views, &translated).iter().map(|r| (r["key"].as_str().unwrap().into(), r["change"].as_str().unwrap().into())).collect();
        assert_eq!(changes, [("contact:cont2".into(), "removed".into()), ("contact:sq-d".into(), "added".into())]);
        // A radio that cannot hold the third contact: the count mismatch blocks.
        let (_, f) = align_candidate(&expected, &cand_views[..2].iter().chain(&cand_views[3..]).cloned().collect::<Vec<_>>(), "error");
        assert_eq!(f[0].code, "dmr.count-mismatch");
    }

    #[test]
    fn channel_order_follows_profile_slots_and_unmapped_channels_keep_their_place() {
        let mk = |slots: [f64; 2]| crate::profile::parse_profile_value(json!({
            "schemaVersion": 3, "id": "p", "name": "P", "revision": 1, "targetRadioModel": "qdmr:gd77",
            "channels": [
                { "id": "ch1", "name": "A", "rxMHz": 145.0, "txMHz": null, "mode": "FM", "source": "import", "slot": slots[0] },
                { "id": "ch3", "name": "C", "rxMHz": 146.0, "txMHz": null, "mode": "FM", "source": "import", "slot": slots[1] },
                { "id": "sq-new", "name": "N", "rxMHz": 147.0, "txMHz": null, "mode": "FM", "source": "manual" }],
            "contacts": [], "zones": [], "radioIds": [], "groupLists": [], "updatedAt": "2026-11-20T00:00:00Z" })).unwrap();
        // Base codeplug: ch2 is a channel Squawk cannot map (absent from the profile).
        let base_views = vec![view("channel:ch1", json!({})), view("channel:ch2", json!({})), view("channel:ch3", json!({}))];
        let mut base = mk([0.0, 2.0]);
        base.channels.pop();
        let same = expected_order(&base_views, &base, &mk([0.0, 2.0]));
        assert_eq!(same["channel"], ["ch1", "ch2", "ch3", "sq-new"], "a no-op never reorders; new channels go last");
        let swapped = expected_order(&base_views, &base, &mk([2.0, 0.0]));
        assert_eq!(swapped["channel"], ["ch3", "ch2", "ch1", "sq-new"]);
        let cand: Vec<Value> = ["ch1", "ch2", "ch3", "ch4"].iter().map(|id| view(&format!("channel:{id}"), json!({}))).collect();
        let (map, f) = align_candidate(&swapped, &cand, "error");
        assert!(f.is_empty());
        let translated = translate_views(&cand, &map);
        let row = order_row(&base_views, &translated).expect("order changed");
        assert_eq!(row["after"], json!(["ch3", "ch2", "ch1", "sq-new"]));
        assert!(order_row(&base_views, &translate_views(&cand, &align_candidate(&same, &cand, "error").0)).is_none(), "appending is not a reorder");
    }

    #[test]
    fn yaml_detection_and_phrases() {
        assert!(looks_like_yaml(b"---\nversion: 0.15.1\n") && looks_like_yaml(b"\xef\xbb\xbf  version: 0.15.1") && !looks_like_yaml(&[0u8, 1, 2]));
        assert_eq!(confirmation_phrase("qdmr:gd77", 2), "WRITE 2 CODEPLUG CHANGES TO qdmr:gd77");
    }

    #[test]
    fn config_reads_the_setup_record_and_reports_missing_pieces_without_paths() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("DMRCONF"), "/nonexistent/dmrconf\n0.15.1\n").unwrap();
        let cfg = QdmrConfig { home: dir.path().into(), python: dir.path().join("venv/bin/python"), dmrconf: Some("/nonexistent/dmrconf".into()), dmrconf_version: Some("0.15.1".into()), worker: dir.path().join("w.py") };
        let missing = cfg.missing();
        assert_eq!(missing.len(), 3);
        assert!(missing.iter().all(|m| !m.contains('/') || m.contains("scripts/")), "no absolute paths in hints");
        let spec = cfg.spec(dir.path());
        assert_eq!(&spec.args[..2], ["-I", "-B"]);
        assert!(spec.args.iter().any(|a| a == "--dmrconf"));
        assert!(spec.env.iter().all(|(k, _)| matches!(k.as_str(), "HOME" | "USERPROFILE" | "TMPDIR" | "LANG")));
        assert!(spec.env.iter().any(|(k, v)| k == "TMPDIR" && v == &dir.path().to_string_lossy()), "worker temp files live in the session home");
    }
}

// ---- async service -----------------------------------------------------------------------------

#[derive(Default)]
struct Session { worker: Option<Worker>, home: Option<PathBuf>, ports: Vec<String>, models: Option<Vec<ModelInfo>> }

/// The worker is killed on drop (`kill_on_drop`); its private HOME goes with the session.
impl Drop for Session {
    fn drop(&mut self) {
        self.worker = None;
        if let Some(home) = self.home.take() { let _ = std::fs::remove_dir_all(home); }
    }
}

/// Result of a cross-model conversion preview. Nothing is stored.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionPreview {
    pub source_model: String,
    pub target_model: String,
    pub findings: Vec<Finding>,
    /// Entity keys present in the source codeplug that the target codeplug would not keep.
    pub dropped: Vec<String>,
    /// Entity keys whose stored data would differ (settings and vendor blocks included).
    pub changed: Vec<String>,
    pub added: Vec<String>,
    pub candidate_size: Option<usize>,
}

pub struct DmrService {
    config: QdmrConfig,
    session: tokio::sync::Mutex<Session>,
    cancel: StdMutex<Option<CancelToken>>,
    pub approvals: ApprovalController,
}

impl DmrService {
    pub fn new(config: QdmrConfig) -> Self {
        DmrService { config, session: tokio::sync::Mutex::new(Session::default()), cancel: StdMutex::new(None), approvals: ApprovalController::new() }
    }

    async fn ensure_worker<'a>(&self, s: &'a mut Session) -> Result<&'a mut Worker, ServiceError> {
        if s.worker.as_ref().is_some_and(|w| w.is_poisoned()) { s.worker = None; }
        if s.worker.is_none() {
            let missing = self.config.missing();
            if !missing.is_empty() {
                return Err(AdapterError::new(ErrorCode::NotInstalled, "the QDMR worker is not set up").with_details(json!({ "missing": missing })).into());
            }
            let home = match &s.home { Some(h) => h.clone(), None => crate::service::session_home("qdmr").map_err(|e| rejected("INTERNAL", format!("cannot create worker session dir: {}", e.kind())))? };
            s.home = Some(home.clone());
            // dmrconf reads emit heartbeats; the worker's own read timeout is 15 minutes.
            let limits = Limits { hello_timeout: Duration::from_secs(30), read_timeout: Duration::from_secs(16 * 60), ..Limits::default() };
            let w = Worker::spawn(&self.config.spec(&home), limits).await?;
            if w.contract() != 3 { return Err(rejected("UNSUPPORTED_CONTRACT", "the QDMR worker must speak contract v3")); }
            s.worker = Some(w);
        }
        Ok(s.worker.as_mut().unwrap())
    }

    pub async fn status(&self) -> AdapterStatus {
        let missing: Vec<String> = self.config.missing().into_iter().map(String::from).collect();
        if !missing.is_empty() { return AdapterStatus::unavailable(missing, None); }
        let mut s = self.session.lock().await;
        let w = match self.ensure_worker(&mut s).await {
            Ok(w) => w,
            Err(ServiceError::Adapter(e)) => return AdapterStatus::unavailable(missing, Some(e)),
            Err(e) => return AdapterStatus::unavailable(missing, Some(AdapterError::new(ErrorCode::Internal, e.to_string()))),
        };
        let (adapter, upstream, contract) = (Some(w.hello.adapter.clone()), Some(w.hello.upstream.clone()), Some(w.contract()));
        match w.probe().await {
            Ok(p) => AdapterStatus { ready: p.installed, missing, adapter, upstream, contract, probe: Some(p), error: None },
            Err(e) => AdapterStatus { ready: false, missing, adapter, upstream, contract, probe: None, error: Some(e) },
        }
    }

    pub async fn models(&self) -> Result<Vec<ModelInfo>, ServiceError> {
        let mut s = self.session.lock().await;
        if let Some(m) = &s.models { return Ok(m.clone()); }
        let models = self.ensure_worker(&mut s).await?.list_models().await?;
        if models.iter().any(|m| !m.id.starts_with(MODEL_PREFIX)) {
            return Err(AdapterError::new(ErrorCode::ProtocolError, "QDMR model ids must start with qdmr:").into());
        }
        s.models = Some(models.clone());
        Ok(models)
    }

    async fn model_info(&self, model: &str) -> Result<ModelInfo, ServiceError> {
        self.models().await?.into_iter().find(|m| m.id == model).ok_or_else(|| rejected("UNSUPPORTED", "unknown QDMR model id"))
    }

    pub async fn capabilities(&self, model: &str) -> Result<Capabilities, ServiceError> {
        self.model_info(model).await?;
        let mut s = self.session.lock().await;
        Ok(self.ensure_worker(&mut s).await?.capabilities(model).await?)
    }

    /// Lists serial ports without opening them (dmrconf detect is never run).
    pub async fn discover(&self) -> Result<Vec<Candidate>, ServiceError> {
        let mut s = self.session.lock().await;
        let c = self.ensure_worker(&mut s).await?.discover().await?;
        s.ports = c.iter().map(|x| x.port.clone()).collect();
        Ok(c)
    }

    pub async fn identify(&self, bytes: &[u8]) -> Result<ImageIdentity, ServiceError> {
        if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES { return Err(rejected("BACKUP_SIZE", "codeplug file is empty or too large")); }
        let mut s = self.session.lock().await;
        Ok(self.ensure_worker(&mut s).await?.identify_image(bytes).await?)
    }

    /// Offline import of a binary codeplug or QDMR YAML file for a model the user chose
    /// (binary codeplugs do not identify their model). Decoded first, then stored
    /// verbatim as an immutable backup, then bound to a new editable profile.
    pub async fn import_codeplug(&self, store: &StdMutex<Store>, bytes: &[u8], model: &str) -> Result<ImportResult, ServiceError> {
        if bytes.is_empty() || bytes.len() > MAX_IMPORT_BYTES { return Err(rejected("BACKUP_SIZE", "codeplug file is empty or too large")); }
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
        let profile = profile_from_decode(decoded.profile, &backup, &info);
        let binding = st.import_device_profile(&profile, &backup.id, model, ADAPTER_ID)?;
        Ok(ImportResult { backup, binding, profile, unmapped: decoded.unmapped })
    }

    pub fn read_confirmation_phrase(model: &str, port: &str) -> String { format!("READ {model} FROM {port}") }

    /// Experimental, unverified on hardware: reads a codeplug with `dmrconf read`.
    /// Requires the exact typed confirmation and a port from the latest discovery. Read-only.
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
        if let Err(e) = &result { crate::service::audit_failed_read(store, ADAPTER_ID, model, e); }
        let (img, adapter_version, upstream) = result?;
        let backup = lock(store)?.insert_backup(&NewBackup { device_id: None, source: "device-read", adapter_id: ADAPTER_ID, adapter_version: &adapter_version,
            upstream_version: upstream.as_deref(), vendor: &info.vendor, model, firmware_version: img.identity.firmware_version.as_deref(), image: &img.image,
            expected_sha256: Some(&img.sha256) })?;
        let decoded = { let mut s = self.session.lock().await; self.ensure_worker(&mut s).await?.decode(model, &img.image).await };
        let decoded = decoded.map_err(|e| { let id = backup.id.clone(); ServiceError::Adapter(e.with_details(json!({ "backupId": id, "note": "the original codeplug was stored before decoding failed" }))) })?;
        let profile = profile_from_decode(decoded.profile, &backup, &info);
        let binding = lock(store)?.import_device_profile(&profile, &backup.id, model, ADAPTER_ID)?;
        Ok(ImportResult { backup, binding, profile, unmapped: decoded.unmapped })
    }

    pub fn cancel(&self) -> bool {
        match self.cancel.lock().unwrap().as_ref() { Some(t) => { t.cancel(); true } None => false }
    }

    /// Exports a backup as QDMR YAML that QDMR and dmrconf can open.
    pub async fn export_backup(&self, store: &StdMutex<Store>, backup_id: &str) -> Result<ExportResult, ServiceError> {
        let (meta, image) = { let st = lock(store)?; (st.backup_meta(backup_id)?, st.read_backup(backup_id)?) };
        if meta.adapter_id != ADAPTER_ID { return Err(rejected("WRONG_ADAPTER", "this backup was not made with QDMR")); }
        let (bytes, file_name) = { let mut s = self.session.lock().await; self.ensure_worker(&mut s).await?.export_image(&meta.model, &image).await? };
        use base64::Engine as _;
        let sha = crate::util::sha256_hex(&bytes);
        Ok(ExportResult { restore_instructions: restore_instructions(&meta.model, &file_name, &sha), file_name, sha256: sha, image_b64: base64::engine::general_purpose::STANDARD.encode(bytes) })
    }

    fn bound(st: &Store, profile_id: &str) -> Result<(crate::store::DeviceBinding, Vec<u8>, RadioProfile), ServiceError> {
        let binding = st.device_binding(profile_id)?.ok_or_else(|| rejected("NOT_RADIO_PROFILE", "this profile was not read or imported from a codeplug"))?;
        if binding.adapter_id != ADAPTER_ID { return Err(rejected("WRONG_ADAPTER", "this profile is bound to an image from another adapter")); }
        let base = st.read_backup(&binding.backup_id)?;
        let current = st.load_profile(profile_id)?.ok_or_else(|| rejected("NOT_FOUND", "profile not found"))?;
        Ok((binding, base, current))
    }

    fn validation_findings(p: &RadioProfile) -> Option<Vec<Finding>> {
        let issues = crate::profile::validate_profile(p);
        crate::profile::has_errors(&issues).then(|| issues.iter().filter(|i| i.level == crate::profile::Level::Error).map(|i| finding("error", i.code, None, i.detail.clone())).collect())
    }

    /// Builds and stores a write plan for a codeplug-bound profile. Never writes.
    pub async fn preview(&self, store: &StdMutex<Store>, profile_id: &str) -> Result<Preview, ServiceError> {
        let (binding, base, current) = Self::bound(&*lock(store)?, profile_id)?;
        if let Some(f) = Self::validation_findings(&current) { return Ok(Preview::without_plan(f)); }
        let model = binding.model.clone();
        self.model_info(&model).await?;
        let mut s = self.session.lock().await;
        let w = self.ensure_worker(&mut s).await?;
        let base_dec = w.decode(&model, &base).await?;
        let mut touched = touched_keys(&base_dec.profile, &current);
        let expected = expected_order(&base_dec.memories, &base_dec.profile, &current);
        // A reorder of surviving channels is a change even if no channel's data changes.
        let (base_ch, exp_ch) = (kind_ids(&base_dec.memories, "channel"), expected.get("channel").cloned().unwrap_or_default());
        let survivors_now: Vec<&str> = base_ch.iter().copied().filter(|id| exp_ch.iter().any(|x| x == id)).collect();
        let survivors_after: Vec<&str> = exp_ch.iter().map(String::as_str).filter(|id| base_ch.contains(id)).collect();
        if survivors_now != survivors_after { touched.insert(ORDER_KEY.to_string()); }
        let mut findings = vec![];
        if touched.is_empty() {
            findings.push(finding("info", "plan.no-changes", None, "the profile matches the codeplug; nothing to write"));
            return Ok(Preview::without_plan(findings));
        }
        let enc = w.encode_profile(&model, &base, &current).await?;
        let cand_dec = w.decode(&model, &enc.image).await?;
        let (adapter_version, upstream) = (w.hello.adapter.version.clone(), w.hello.upstream.version.clone());
        drop(s);
        findings.extend(enc.messages.iter().map(|m| finding(if m.level == "error" { "error" } else { "warning" }, "device.validation", None, m.text.clone())));
        let (map, align_findings) = align_candidate(&expected, &cand_dec.memories, "error");
        findings.extend(align_findings);
        let cand_views = translate_views(&cand_dec.memories, &map);
        if view_map(&cand_views) != view_map(&enc.memories) {
            findings.push(finding("error", "dmr.worker-mismatch", None, "the worker's description of the candidate does not match Squawk's own decode of it"));
        }
        match translate_profile(&cand_dec.profile, &map) {
            Ok(cand_profile) => findings.extend(verify_candidate(&base_dec.memories, &cand_views, &current, &cand_profile, &touched)),
            Err(e) => findings.push(finding("error", "dmr.candidate-invalid", None, format!("the decoded candidate is not a valid profile: {e}"))),
        }
        let mut rows = entity_diff(&base_dec.memories, &cand_views);
        rows.extend(order_row(&base_dec.memories, &cand_views));
        if rows.is_empty() { findings.push(finding("error", "dmr.no-effect", None, "the encoded codeplug is identical to the original although the profile changed")); }
        let bytes = if looks_like_yaml(&base) { json!({ "baseFormat": "qdmr-yaml", "note": "the original is a QDMR YAML file; a byte comparison with the binary candidate is not meaningful" }) }
                    else { crate::chirp::byte_diff(&base, &enc.image) };
        let diff = json!({ "entities": rows, "bytes": bytes, "touched": touched });
        let blocking = findings.iter().any(|f| f.level == "error");
        let plan = lock(store)?.insert_write_plan(&NewWritePlan { profile_id, profile_revision: current.revision as i64, backup_id: &binding.backup_id, model: &model,
            adapter_id: ADAPTER_ID, adapter_version: &adapter_version, upstream_version: upstream.as_deref(), candidate_image: &enc.image, diff: &diff, blocking })?;
        let phrase = (!blocking).then(|| confirmation_phrase(&model, rows.len()));
        Ok(Preview { plan: Some(plan), findings, diff, changed_memories: rows.len(), confirmation_phrase: phrase, writes_enabled: false })
    }

    /// Shows what would be lost moving this profile to another QDMR radio model. The
    /// source codeplug is exported as QDMR YAML, encoded for the target radio with the
    /// profile merged in, and decoded again. Nothing is stored.
    pub async fn convert_preview(&self, store: &StdMutex<Store>, profile_id: &str, target_model: &str) -> Result<ConversionPreview, ServiceError> {
        let (binding, base, current) = Self::bound(&*lock(store)?, profile_id)?;
        let source_model = binding.model.clone();
        let mut out = ConversionPreview { source_model: source_model.clone(), target_model: target_model.to_string(), findings: vec![], dropped: vec![], changed: vec![], added: vec![], candidate_size: None };
        if let Some(f) = Self::validation_findings(&current) { out.findings = f; return Ok(out); }
        self.model_info(target_model).await?;
        let mut s = self.session.lock().await;
        let w = self.ensure_worker(&mut s).await?;
        let base_dec = w.decode(&source_model, &base).await?;
        let (yaml, _name) = w.export_image(&source_model, &base).await?;
        let enc = match w.encode_profile(target_model, &yaml, &current).await {
            Ok(e) => e,
            Err(e) if matches!(e.code, ErrorCode::InvalidImage | ErrorCode::Unsupported) => {
                out.findings.push(finding("error", "dmr.convert-failed", None, format!("QDMR cannot encode this codeplug for {target_model}: {}", e.message)));
                return Ok(out);
            }
            Err(e) => return Err(e.into()),
        };
        let cand = w.decode(target_model, &enc.image).await?;
        drop(s);
        out.candidate_size = Some(enc.image.len());
        out.findings.extend(enc.messages.iter().map(|m| finding(if m.level == "error" { "error" } else { "warning" }, "device.validation", None, m.text.clone())));
        let (map, align_findings) = align_candidate(&expected_order(&base_dec.memories, &base_dec.profile, &current), &cand.memories, "warning");
        out.findings.extend(align_findings);
        let cand_views = translate_views(&cand.memories, &map);
        match translate_profile(&cand.profile, &map) {
            Ok(p) => out.findings.extend(semantic_findings(&current, &p, false)),
            Err(e) => out.findings.push(finding("error", "dmr.candidate-invalid", None, format!("the converted codeplug is not a valid profile: {e}"))),
        }
        for row in entity_diff(&base_dec.memories, &cand_views) {
            let key = row["key"].as_str().unwrap_or_default().to_string();
            match row["change"].as_str() { Some("removed") => out.dropped.push(key), Some("added") => out.added.push(key), _ => out.changed.push(key) }
        }
        let vendor_dropped = out.dropped.iter().filter(|k| k.starts_with("other:")).count();
        if vendor_dropped > 0 { out.findings.push(finding("warning", "dmr.vendor-settings-dropped", None, format!("{vendor_dropped} radio-specific settings block(s) of {source_model} have no equivalent on {target_model}"))); }
        if out.changed.iter().any(|k| k == SETTINGS_KEY) { out.findings.push(finding("warning", "dmr.settings-differ", None, "general radio settings differ between the two models; review them in QDMR")); }
        Ok(out)
    }

    /// Re-derives the binding from the store now (not from what the UI says).
    fn current_request(st: &Store, plan_id: &str) -> Result<(WriteRequest, WritePlanMeta, usize), ServiceError> {
        let (plan, _image, diff) = st.load_write_plan(plan_id)?;
        if plan.adapter_id != ADAPTER_ID { return Err(rejected("WRONG_ADAPTER", "this plan belongs to another adapter")); }
        let backup = st.backup_meta(&plan.backup_id)?;
        st.read_backup(&plan.backup_id)?;
        let head = st.load_profile(&plan.profile_id)?.map(|p| p.revision as i64).unwrap_or(-1);
        let identity = crate::profile::canonical_json(&json!({ "vendor": backup.vendor, "model": backup.model, "firmware": backup.firmware_version, "source": backup.source }));
        let changed = diff["entities"].as_array().map(Vec::len).unwrap_or(0);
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
        let phrase = confirmation_phrase(&plan.model, changed);
        match self.approvals.approve(&req, plan.blocking, typed, &phrase, Instant::now()) {
            Ok((_token, receipt)) => {
                st.append_audit(crate::store::AuditActor::User, "write.approved", Some(plan_id), crate::store::Outcome::Ok, json!({ "binding": receipt.binding_sha256, "adapter": ADAPTER_ID }))?;
                Ok(receipt)
            }
            Err(d) => {
                st.append_audit(crate::store::AuditActor::User, "write.approval-refused", Some(plan_id), crate::store::Outcome::Rejected, json!({ "code": d.code, "adapter": ADAPTER_ID }))?;
                Err(d.into())
            }
        }
    }

    /// Always refused: DMR codeplug writes have no write path (no QDMR write method, and no
    /// DMR model is on the policy allowlist). The approval binding is still verified first.
    pub fn execute(&self, store: &StdMutex<Store>, plan_id: &str) -> Result<(), ServiceError> {
        let mut st = lock(store)?;
        let (req, plan, _) = Self::current_request(&st, plan_id)?;
        let outcome = match self.approvals.token_for(plan_id) {
            None => Err(PolicyDenied { operation: crate::policy::GuardedOperation::RadioWrite, code: "NO_APPROVAL", reason: "approve the plan first".into() }),
            Some(token) => self.approvals.authorize(&token, &req, Instant::now(), ADAPTER_ID, &plan.model)
                .and(Err::<(), _>(PolicyDenied { operation: crate::policy::GuardedOperation::RadioWrite, code: "WRITE_DISABLED", reason: "DMR codeplug writes are not available".into() })),
        };
        let denied = outcome.expect_err("DMR never executes a radio write");
        st.append_audit(crate::store::AuditActor::User, "write.blocked", Some(plan_id), crate::store::Outcome::Rejected, json!({ "code": denied.code, "adapter": ADAPTER_ID }))?;
        Err(denied.into())
    }
}

#[cfg(test)]
#[path = "dmr_integration_tests.rs"]
mod integration_tests;

#[cfg(test)]
mod session_tests {
    #[test]
    fn session_home_is_removed_with_the_session() {
        let home = crate::service::session_home("qdmr-test").unwrap();
        assert!(home.is_dir());
        drop(super::Session { worker: None, home: Some(home.clone()), ports: vec![], models: None });
        assert!(!home.exists());
    }
}

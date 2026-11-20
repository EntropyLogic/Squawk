//! End-to-end tests: real QDMR worker (dmrconf 0.15.1) + Rust supervisor + store +
//! policy, driven through `DmrService` exactly as the Tauri commands do.
//! No radio hardware: codeplugs come from the Squawk-authored fixture
//! tests/fixtures/qdmr/squawk-basic.yaml, encoded by dmrconf for each radio.
//!
//! Ignored by default because they need `scripts/qdmr-dev-setup.sh`. Run with:
//!   cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored dmr_integration
use super::{DmrService, QdmrConfig};
use crate::profile::RadioProfile;
use crate::service::ServiceError;
use crate::store::{RevisionActor, Store};
use std::sync::Mutex;

const GD77: &str = "qdmr:gd77";
const D878UV: &str = "qdmr:d878uv";
const FIXTURE: &str = include_str!("../../tests/fixtures/qdmr/squawk-basic.yaml");

fn setup() -> (DmrService, Mutex<Store>) {
    let config = QdmrConfig::resolve();
    assert!(config.missing().is_empty(), "QDMR not provisioned: {:?} (run scripts/qdmr-dev-setup.sh)", config.missing());
    (DmrService::new(config), Mutex::new(Store::open_in_memory().unwrap()))
}

fn code(e: ServiceError) -> String {
    match e {
        ServiceError::Adapter(a) => a.code.as_str(),
        ServiceError::Store(s) => s.code().to_string(),
        ServiceError::Policy(p) => p.code.to_string(),
        ServiceError::Rejected { code, .. } => code.to_string(),
    }
}

fn record(name: &str, value: &impl serde::Serialize) {
    if let Some(dir) = std::env::var_os("SQUAWK_EVIDENCE_DIR") {
        let dir = std::path::PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("{name}.json")), serde_json::to_string_pretty(value).unwrap() + "\n").unwrap();
    }
}

fn save_edit(store: &Mutex<Store>, mut p: RadioProfile, edit: impl FnOnce(&mut RadioProfile)) -> RadioProfile {
    let head = p.revision as i64;
    edit(&mut p);
    p.revision += 1.0;
    store.lock().unwrap().save_profile(&p, Some(head), RevisionActor::User).unwrap();
    p
}

/// Binary codeplugs carry no ids: dmrconf numbers entities by position (ch1, cont1, ...),
/// so fixture entities are found by name.
fn chan<'a>(p: &'a mut RadioProfile, name: &str) -> &'a mut crate::profile::Channel { p.channels.iter_mut().find(|c| c.name == name).unwrap_or_else(|| panic!("channel {name}")) }
fn cid(p: &RadioProfile, name: &str) -> String { p.contacts.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("contact {name}")).id.clone() }
fn chid(p: &RadioProfile, name: &str) -> String { p.channels.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("channel {name}")).id.clone() }

/// Imports the fixture YAML as a codeplug for `model`. The worker validates it with
/// `dmrconf encode` → `decode` for that radio before anything is stored.
async fn import_fixture(svc: &DmrService, store: &Mutex<Store>, model: &str) -> crate::service::ImportResult {
    svc.import_codeplug(store, FIXTURE.as_bytes(), model).await.unwrap()
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_status_models_and_capabilities() {
    let (svc, _store) = setup();
    let st = svc.status().await;
    assert!(st.ready, "{st:?}");
    assert_eq!(st.contract, Some(3));
    let models = svc.models().await.unwrap();
    assert!(models.iter().any(|m| m.id == GD77) && models.iter().any(|m| m.id == D878UV), "{models:?}");
    assert!(models.iter().all(|m| m.id.starts_with("qdmr:")));
    let caps = svc.capabilities(GD77).await.unwrap();
    assert_eq!((caps.write, caps.firmware, caps.transmit), ("disabled", "disabled", "disabled"));
    assert_eq!(code(svc.capabilities("qdmr:not-a-radio").await.unwrap_err()), "UNSUPPORTED");
    record("dmr-status", &st);
    record("dmr-models", &models);
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_import_maps_dmr_entities_and_stores_an_immutable_backup() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let p = &r.profile;
    assert_eq!(r.backup.adapter_id, "qdmr");
    assert_eq!(r.binding.model, GD77);
    assert_eq!(p.target_radio_model.as_deref(), Some(GD77));
    let me = p.radio_ids.iter().find(|x| x.dmr_id == 1234567.0).expect("radio ID decoded");
    assert_eq!(p.default_radio_id.as_deref(), Some(me.id.as_str()));
    assert!(p.contacts.iter().any(|c| c.kind == crate::profile::ContactKind::AllCall && c.dmr_id == 16777215.0));
    let g1 = p.group_lists.iter().find(|g| g.name == "SQK Group One").expect("group list");
    assert_eq!(g1.contact_ids, [cid(p, "SQK TG 91"), cid(p, "SQK Local 9")]);
    let listen = p.channels.iter().find(|c| c.name == "SQK DMR Listen").expect("listen channel");
    assert!(listen.tx_mhz.is_none(), "rxOnly: true decodes as receive-only");
    let z = p.zones.iter().find(|z| z.name == "SQK Zone DMR").expect("zone");
    assert_eq!(z.channel_ids_b.as_deref(), Some(&[listen.id.clone()][..]));
    let st = store.lock().unwrap();
    assert_eq!(st.read_backup(&r.backup.id).unwrap(), FIXTURE.as_bytes(), "the original file is kept byte-for-byte");
    assert_eq!(st.load_profile(&p.id).unwrap().as_ref(), Some(p));
    drop(st);
    record("dmr-import", &r);
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_no_edit_means_no_plan() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let pv = svc.preview(&store, &r.profile.id).await.unwrap();
    assert!(pv.plan.is_none());
    assert!(pv.findings.iter().any(|f| f.code == "plan.no-changes"), "{:?}", pv.findings);
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_rename_preview_approve_execute_is_write_disabled() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let d1 = chid(&r.profile, "SQK DMR TS1");
    let p = save_edit(&store, r.profile.clone(), |p| { chan(p, "SQK DMR TS1").name = "SQK RENAMED".into(); });
    let pv = svc.preview(&store, &p.id).await.unwrap();
    record("dmr-preview-rename-gd77", &pv);
    record("dmr-profile-rename-gd77", &p);
    record("dmr-binding-gd77", &r.binding);
    let plan = pv.plan.clone().expect("a plan is stored");
    let rows = pv.diff["entities"].as_array().unwrap();
    let keys: Vec<&str> = rows.iter().filter_map(|r| r["key"].as_str()).collect();
    assert!(!plan.blocking, "GD-77 round trips are lossless with dmrconf 0.15.1: {:?}", pv.findings);
    assert_eq!(keys, [format!("channel:{d1}")], "exactly one entity changes");
    let phrase = pv.confirmation_phrase.clone().unwrap();
    assert_eq!(phrase, format!("WRITE 1 CODEPLUG CHANGES TO {GD77}"));
    assert_eq!(code(svc.approve(&store, &plan.id, "write it").unwrap_err()), "CONFIRMATION_MISMATCH");
    let receipt = svc.approve(&store, &plan.id, &phrase).unwrap();
    record("dmr-approval-receipt", &receipt);
    let refusal = code(svc.execute(&store, &plan.id).unwrap_err());
    record("dmr-execute-refusal", &serde_json::json!({ "code": refusal }));
    assert_eq!(refusal, "WRITE_DISABLED");
    assert_eq!(code(svc.execute(&store, &plan.id).unwrap_err()), "APPROVAL_USED", "the approval is single-use");
    assert!(!pv.writes_enabled);
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_receive_only_edit_is_stored_without_inventing_a_tx_frequency() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let d1 = chid(&r.profile, "SQK DMR TS1");
    let p = save_edit(&store, r.profile.clone(), |p| { chan(p, "SQK DMR TS1").tx_mhz = None; });
    let pv = svc.preview(&store, &p.id).await.unwrap();
    record("dmr-preview-rx-only-gd77", &pv);
    assert!(!pv.findings.iter().any(|f| f.code == "dmr.rx-only-lost"), "{:?}", pv.findings);
    let row = pv.diff["entities"].as_array().unwrap().iter().find(|r| r["key"] == format!("channel:{d1}")).expect("channel changed").clone();
    let after = &row["after"]["dmr"];
    assert_eq!(after["rxOnly"], serde_json::json!(true));
    assert_eq!(after["txFrequency"], row["before"]["dmr"]["txFrequency"], "the stored TX frequency is kept, never derived");
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_adding_and_removing_entities_is_verified() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let (buddy, local9) = (cid(&r.profile, "SQK Buddy"), cid(&r.profile, "SQK Local 9"));
    let gl2 = r.profile.group_lists.iter().find(|g| g.name == "SQK Group Two").unwrap().id.clone();
    let d3 = chid(&r.profile, "SQK DMR Simplex");
    let p = save_edit(&store, r.profile.clone(), |p| {
        p.contacts.push(crate::profile::Contact { id: "tg3100".into(), name: "SQK TG 3100".into(), dmr_id: 3100.0, kind: crate::profile::ContactKind::Group });
        p.group_lists.iter_mut().find(|g| g.id == gl2).unwrap().contact_ids.push("tg3100".into());
        // The buddy contact is used only by the simplex channel: repoint it, then remove the contact.
        // Removing it renumbers every later contact in the binary codeplug (alignment test).
        chan(p, "SQK DMR Simplex").contact_id = Some(local9.clone());
        p.contacts.retain(|c| c.id != buddy);
    });
    let pv = svc.preview(&store, &p.id).await.unwrap();
    record("dmr-preview-add-remove-gd77", &pv);
    let rows = pv.diff["entities"].as_array().unwrap();
    let change = |k: &str| rows.iter().find(|r| r["key"] == k).and_then(|r| r["change"].as_str()).unwrap_or("none").to_string();
    assert_eq!(change("contact:tg3100"), "added");
    assert_eq!(change(&format!("contact:{buddy}")), "removed");
    assert_eq!(change(&format!("groupList:{gl2}")), "changed");
    assert_eq!(change(&format!("channel:{d3}")), "changed");
    assert_eq!(rows.len(), 4, "renumbered contacts are not reported as changes: {rows:?}");
    let blocking: Vec<_> = pv.findings.iter().filter(|f| f.level == "error").collect();
    assert!(blocking.iter().all(|f| f.code == "dmr.drift"), "only QDMR drift may block this: {blocking:?}");
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_drift_on_non_lossless_radios_is_reported_and_blocks() {
    let (svc, store) = setup();
    let mut drifting = vec![];
    for model in [GD77, "qdmr:opengd77", D878UV, "qdmr:uv390", "qdmr:dm1701"] {
        let r = import_fixture(&svc, &store, model).await;
        let p = save_edit(&store, r.profile.clone(), |p| { chan(p, "SQK FM CTCSS").name = "SQK FM EDIT".into(); });
        let pv = svc.preview(&store, &p.id).await.unwrap();
        let drift: Vec<String> = pv.findings.iter().filter(|f| f.code == "dmr.drift").filter_map(|f| f.key.clone()).collect();
        let blocking = pv.plan.as_ref().map(|x| x.blocking).unwrap_or(true);
        if !drift.is_empty() {
            assert!(blocking, "{model}: drift must block");
            assert!(pv.confirmation_phrase.is_none());
        }
        if model == D878UV {
            record("dmr-preview-drift-d878uv", &pv);
            record("dmr-profile-drift-d878uv", &p);
            record("dmr-binding-d878uv", &r.binding);
        }
        drifting.push(serde_json::json!({ "model": model, "blocking": blocking, "drift": drift, "findings": pv.findings }));
    }
    record("dmr-drift-matrix", &drifting);
    // Observed with dmrconf 0.15.1 (docs/evidence/phase-2): a behaviour change must be noticed.
    let blocked: Vec<&str> = drifting.iter().filter(|m| m["blocking"] == true).filter_map(|m| m["model"].as_str()).collect();
    assert_eq!(blocked, [D878UV, "qdmr:uv390", "qdmr:dm1701"], "{drifting:#?}");
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_hostile_or_wrong_input_is_rejected_and_nothing_is_stored() {
    let (svc, store) = setup();
    for bad in [&b"\x00\x01garbage"[..], b"---\nversion: 0.15.1\na: &x [1]\nb: *x\n", b"---\nversion: 0.15.1\nchannels: 3\n"] {
        let err = svc.import_codeplug(&store, bad, GD77).await.unwrap_err();
        let c = code(err);
        assert!(matches!(c.as_str(), "INVALID_IMAGE" | "UNSUPPORTED"), "{c}");
    }
    assert_eq!(code(svc.import_codeplug(&store, FIXTURE.as_bytes(), "Baofeng_UV-5R").await.unwrap_err()), "UNSUPPORTED");
    let st = store.lock().unwrap();
    assert!(st.list_backups().unwrap().is_empty(), "nothing stored for rejected input");
    assert!(st.list_profiles().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_reads_need_confirmation_and_a_discovered_port() {
    let (svc, store) = setup();
    let port = "/dev/cu.squawk-nonexistent";
    assert_eq!(code(svc.read_radio(&store, port, GD77, "yes", &mut |_| {}).await.unwrap_err()), "CONFIRMATION_MISMATCH");
    let phrase = DmrService::read_confirmation_phrase(GD77, port);
    assert_eq!(code(svc.read_radio(&store, port, GD77, &phrase, &mut |_| {}).await.unwrap_err()), "DEVICE_NOT_FOUND");
    assert!(store.lock().unwrap().list_backups().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_conversion_preview_reports_non_portable_settings_and_stores_nothing() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, D878UV).await;
    let before = store.lock().unwrap().list_backups().unwrap().len();
    let conv = svc.convert_preview(&store, &r.profile.id, GD77).await.unwrap();
    record("dmr-convert-d878uv-to-gd77", &conv);
    assert_eq!((conv.source_model.as_str(), conv.target_model.as_str()), (D878UV, GD77));
    assert!(!conv.findings.iter().any(|f| f.code == "dmr.rx-only-lost"), "{:?}", conv.findings);
    assert!(conv.findings.iter().any(|f| f.code == "dmr.count-mismatch"), "the GD-77 holds one radio ID; the second must be reported: {:?}", conv.findings);
    assert_eq!(store.lock().unwrap().list_backups().unwrap().len(), before, "conversion previews store nothing");
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_export_is_qdmr_yaml_and_adapters_do_not_cross() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let ex = svc.export_backup(&store, &r.backup.id).await.unwrap();
    assert!(ex.file_name.ends_with(".yaml"), "{}", ex.file_name);
    use base64::Engine as _;
    let yaml = base64::engine::general_purpose::STANDARD.decode(&ex.image_b64).unwrap();
    assert!(super::looks_like_yaml(&yaml));
    // A CHIRP service refuses a QDMR-bound profile before touching any worker.
    let chirp = crate::chirp::ChirpService::new(crate::chirp::ChirpConfig::resolve());
    assert_eq!(code(chirp.preview(&store, &r.profile.id).await.unwrap_err()), "WRONG_ADAPTER");
    assert_eq!(code(chirp.export_backup(&store, &r.backup.id).await.unwrap_err()), "WRONG_ADAPTER");
}

#[tokio::test]
#[ignore = "needs scripts/qdmr-dev-setup.sh"]
async fn dmr_integration_channel_reorder_follows_slots_and_is_verified() {
    let (svc, store) = setup();
    let r = import_fixture(&svc, &store, GD77).await;
    let (a, b) = (chid(&r.profile, "SQK DMR TS1"), chid(&r.profile, "SQK DMR TS2"));
    let p = save_edit(&store, r.profile.clone(), |p| {
        let (sa, sb) = (chan(p, "SQK DMR TS1").slot, chan(p, "SQK DMR TS2").slot);
        chan(p, "SQK DMR TS1").slot = sb;
        chan(p, "SQK DMR TS2").slot = sa;
    });
    let pv = svc.preview(&store, &p.id).await.unwrap();
    record("dmr-preview-reorder-gd77", &pv);
    let plan = pv.plan.clone().expect("a reorder is a change");
    assert!(!plan.blocking, "{:?}", pv.findings);
    let rows = pv.diff["entities"].as_array().unwrap();
    assert_eq!(rows.len(), 1, "only the order changes, no channel data: {rows:?}");
    assert_eq!(rows[0]["key"], super::ORDER_KEY);
    let after: Vec<&str> = rows[0]["after"].as_array().unwrap().iter().filter_map(|v| v.as_str()).collect();
    assert_eq!(&after[..2], [b.as_str(), a.as_str()]);
}

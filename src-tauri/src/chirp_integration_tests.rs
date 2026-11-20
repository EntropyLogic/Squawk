//! End-to-end tests: real CHIRP worker (pinned upstream) + Rust supervisor + store +
//! policy, driven through `ChirpService` exactly as the Tauri commands do.
//! No radio hardware: images are CHIRP's own upstream test images, read in place,
//! and the serial path uses the TEST-ONLY UV-5R pty emulator.
//!
//! Ignored by default because they need `scripts/chirp-dev-setup.sh`. Run with:
//!   cargo test --manifest-path src-tauri/Cargo.toml --lib -- --ignored chirp_integration
use crate::chirp::{ChirpConfig, ChirpService, ServiceError};
use crate::profile::{RadioProfile, Squelch};
use crate::store::{RevisionActor, Store};
use std::sync::Mutex;

const UV5R: &str = "Baofeng_UV-5R";
const DJ596: &str = "Alinco_DJ596";

fn setup() -> (ChirpService, Mutex<Store>, ChirpConfig) {
    let config = ChirpConfig::resolve();
    assert!(config.missing().is_empty(), "CHIRP not provisioned: {:?} (run scripts/chirp-dev-setup.sh)", config.missing());
    (ChirpService::new(config.clone()), Mutex::new(Store::open_in_memory().unwrap()), config)
}

fn image(config: &ChirpConfig, name: &str) -> Vec<u8> { std::fs::read(config.chirp_src.join("tests").join("images").join(name)).unwrap() }

fn code(e: ServiceError) -> String {
    match e {
        ServiceError::Adapter(a) => a.code.as_str(),
        ServiceError::Store(s) => s.code().to_string(),
        ServiceError::Policy(p) => p.code.to_string(),
        ServiceError::Rejected { code, .. } => code.to_string(),
    }
}

/// When SQUAWK_EVIDENCE_DIR is set, real core responses are recorded for the evidence pack.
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

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_status_models_and_capabilities() {
    let (svc, _store, _) = setup();
    let st = svc.status().await;
    assert!(st.ready, "{st:?}");
    assert_eq!(st.contract, Some(2));
    assert_eq!(st.upstream.as_ref().and_then(|u| u.version.clone()).as_deref(), Some(crate::chirp::CHIRP_PIN));
    let models = svc.models().await.unwrap();
    assert!(models.len() > 500 && models.iter().any(|m| m.id == UV5R));
    let caps = svc.capabilities(UV5R).await.unwrap();
    assert_eq!((caps.write, caps.firmware, caps.transmit), ("disabled", "disabled", "disabled"));
    let f = caps.features.unwrap();
    assert_eq!(f.memory_bounds, [0, 127]);
    assert!(f.rx_only_representable);
    assert!(!svc.capabilities(DJ596).await.unwrap().features.unwrap().rx_only_representable);
    assert_eq!(code(svc.capabilities("Not_A_Radio").await.unwrap_err()), "UNSUPPORTED");
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_import_preview_approve_execute_is_write_disabled() {
    let (svc, store, config) = setup();
    let file = image(&config, "Baofeng_UV-5R.img");
    let id = svc.identify(&file).await.unwrap();
    assert_eq!(id.model.as_deref(), Some(UV5R));

    let imported = svc.import_image(&store, &file, UV5R).await.unwrap();
    record("uv5r-identify", &id);
    record("uv5r-import", &imported);
    record("chirp-status", &svc.status().await);
    assert_eq!(imported.backup.source, "file-import");
    assert_eq!(imported.backup.sha256, crate::util::sha256_hex(&file));
    assert_eq!(store.lock().unwrap().read_backup(&imported.backup.id).unwrap(), file, "original stored verbatim");
    let profile = store.lock().unwrap().load_profile(&imported.profile.id).unwrap().unwrap();
    assert_eq!(profile, imported.profile);
    assert!(profile.channels.len() >= 30);

    // No edits: no plan.
    let p0 = svc.preview(&store, &profile.id).await.unwrap();
    assert!(p0.plan.is_none() && p0.findings.iter().any(|f| f.code == "plan.no-changes"), "{:?}", p0.findings);

    // Three edits: rename, make a transmitting memory receive-only, add an RX tone.
    let tx_idx = profile.channels.iter().position(|c| c.tx_mhz.is_some()).expect("image has a TX-capable memory");
    let edited = save_edit(&store, profile.clone(), |p| {
        p.channels[0].name = "SQUAWK".into();
        p.channels[tx_idx].tx_mhz = None;
        let other = (0..p.channels.len()).find(|i| *i != 0 && *i != tx_idx && p.channels[*i].rx_squelch.is_none()).unwrap();
        p.channels[other].rx_squelch = Some(Squelch::Ctcss { hz: 100.0 });
    });
    let pv = svc.preview(&store, &edited.id).await.unwrap();
    let errors: Vec<_> = pv.findings.iter().filter(|f| f.level == "error").collect();
    assert!(errors.is_empty(), "unexpected blocking findings: {errors:?}");
    let plan = pv.plan.clone().expect("plan created");
    assert!(!plan.blocking);
    assert!(pv.changed_memories >= 1 && pv.changed_memories <= 3, "changed {}", pv.changed_memories);
    let rows = pv.diff["memories"].as_array().unwrap();
    let tx_slot = edited.channels[tx_idx].slot.unwrap() as i64;
    assert!(rows.iter().any(|r| r["number"] == tx_slot && r["field"] == "duplex" && r["after"] == "off"), "RX-only must encode as duplex off: {rows:?}");
    assert!(pv.diff["bytes"]["changedBytes"].as_u64().unwrap() > 0);
    assert!(!pv.writes_enabled);
    let phrase = pv.confirmation_phrase.clone().unwrap();
    record("uv5r-preview", &pv);

    // Approval: exact phrase required; execution is still refused.
    assert_eq!(code(svc.approve(&store, &plan.id, "yes").unwrap_err()), "CONFIRMATION_MISMATCH");
    let receipt = svc.approve(&store, &plan.id, &phrase).unwrap();
    record("uv5r-approval-receipt", &receipt);
    assert_eq!(receipt.plan_id, plan.id);
    let refused = svc.execute(&store, &plan.id).unwrap_err();
    record("uv5r-execute-refusal", &serde_json::json!({ "error": refused.to_string() }));
    assert_eq!(code(refused), "WRITE_DISABLED");
    assert_eq!(code(svc.execute(&store, &plan.id).unwrap_err()), "APPROVAL_USED", "single use");
    let actions: Vec<String> = store.lock().unwrap().recent_audit(50).unwrap().into_iter().map(|e| e.action).collect();
    for a in ["profile.import", "write.preview", "write.approval-refused", "write.approved", "write.blocked"] { assert!(actions.iter().any(|x| x == a), "audit missing {a}: {actions:?}"); }
    assert!(store.lock().unwrap().verify_audit_chain().unwrap().intact);
    record("audit-log", &store.lock().unwrap().recent_audit(50).unwrap());
    record("backups", &store.lock().unwrap().list_backups().unwrap());

    // A stale approval: profile edited after the preview.
    let pv2 = svc.preview(&store, &edited.id).await.unwrap();
    let plan2 = pv2.plan.unwrap();
    save_edit(&store, edited.clone(), |p| p.channels[0].name = "OTHER".into());
    assert_eq!(code(svc.approve(&store, &plan2.id, pv2.confirmation_phrase.as_deref().unwrap()).unwrap_err()), "REVISION_CONFLICT");

    // Export for manual recovery with upstream CHIRP.
    let ex = svc.export_backup(&store, &imported.backup.id).await.unwrap();
    assert!(ex.file_name.ends_with(".img") && ex.restore_instructions.contains(&ex.sha256));
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_rx_only_on_radio_without_off_blocks_the_plan() {
    let (svc, store, config) = setup();
    let imported = svc.import_image(&store, &image(&config, "Alinco_DJ596.img"), DJ596).await.unwrap();
    let idx = imported.profile.channels.iter().position(|c| c.tx_mhz.is_some()).expect("a TX-capable memory");
    let edited = save_edit(&store, imported.profile.clone(), |p| p.channels[idx].tx_mhz = None);
    let pv = svc.preview(&store, &edited.id).await.unwrap();
    record("dj596-rx-only-blocked-preview", &pv);
    assert!(pv.findings.iter().any(|f| f.level == "error"), "{:?}", pv.findings);
    assert!(pv.plan.as_ref().is_some_and(|p| p.blocking));
    assert!(pv.confirmation_phrase.is_none());
    let plan = pv.plan.unwrap();
    assert_eq!(code(svc.approve(&store, &plan.id, "anything").unwrap_err()), "PLAN_BLOCKED");
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_wrong_model_import_is_rejected_and_nothing_is_stored() {
    let (svc, store, config) = setup();
    let err = svc.import_image(&store, &image(&config, "Baofeng_UV-5R.img"), "Yaesu_FT-60").await.unwrap_err();
    assert_eq!(code(err), "INVALID_IMAGE");
    assert!(store.lock().unwrap().list_backups().unwrap().is_empty());
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_read_over_pty_emulator_through_supervisor() {
    use crate::adapters::supervisor::{CancelToken, Limits, Worker};
    use std::io::BufRead;
    let (_svc, store, config) = setup();
    let img_path = config.chirp_src.join("tests").join("images").join("Baofeng_UV-5R.img");
    let emulator = concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/chirp/uv5r_emulator.py");
    let mut emu = std::process::Command::new(&config.python).args(["-I", "-B", emulator, "--image"]).arg(&img_path)
        .stdout(std::process::Stdio::piped()).spawn().unwrap();
    let mut port = String::new();
    std::io::BufReader::new(emu.stdout.as_mut().unwrap()).read_line(&mut port).unwrap();
    let port = port.trim().to_string();
    assert!(port.starts_with("/dev/"), "emulator printed {port:?}");

    let home = crate::chirp::session_home().unwrap();
    let mut w = Worker::spawn(&config.spec(&home), Limits { hello_timeout: std::time::Duration::from_secs(30), ..Limits::default() }).await.unwrap();
    let mut events = 0;
    let read = w.read_image(&port, UV5R, None, &CancelToken::new(), &mut |_| events += 1).await;
    let _ = emu.kill();
    let _ = emu.wait();
    let read = read.unwrap();
    let file = std::fs::read(&img_path).unwrap();
    assert_eq!(read.image, file[..0x1948].to_vec(), "downloaded bytes equal the upstream image's radio memory");
    assert_eq!(read.identity.model, UV5R);
    assert!(events > 10);
    let meta = store.lock().unwrap().insert_backup(&crate::store::NewBackup { device_id: None, source: "device-read", adapter_id: "chirp", adapter_version: &w.hello.adapter.version,
        upstream_version: w.hello.upstream.version.as_deref(), vendor: "Baofeng", model: UV5R, firmware_version: read.identity.firmware_version.as_deref(), image: &read.image, expected_sha256: Some(&read.sha256) }).unwrap();
    assert_eq!(store.lock().unwrap().read_backup(&meta.id).unwrap(), read.image);
    let decoded = w.decode(UV5R, &read.image).await.unwrap();
    assert!(decoded.profile.channels.len() >= 30);
    w.shutdown().await;
}

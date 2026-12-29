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
    assert_eq!(st.contract, Some(4));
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

    // Approval: exact phrase required; execution is refused (UV-5R is not on the write allowlist).
    assert_eq!(code(svc.approve(&store, &plan.id, "yes").unwrap_err()), "CONFIRMATION_MISMATCH");
    let receipt = svc.approve(&store, &plan.id, &phrase).unwrap();
    record("uv5r-approval-receipt", &receipt);
    assert_eq!(receipt.plan_id, plan.id);
    let refused = svc.execute(&store, &plan.id, "/dev/null-not-discovered", &mut |_| {}).await.unwrap_err();
    record("uv5r-execute-refusal", &serde_json::json!({ "error": refused.to_string() }));
    assert_eq!(code(refused), "WRITE_DISABLED");
    assert_eq!(code(svc.execute(&store, &plan.id, "/dev/null-not-discovered", &mut |_| {}).await.unwrap_err()), "APPROVAL_USED", "single use");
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
    let _ = std::fs::remove_dir_all(&home);
}

/// Coverage sweep: every upstream CHIRP test image through Squawk's real pipeline.
/// Writes one JSON row per image to $SQUAWK_COVERAGE_OUT (if set). Never stops at the
/// first failure; asserts at the end that no row failed for a Squawk-attributable reason.
#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh; ~minutes"]
async fn chirp_coverage_sweep_all_upstream_images() {
    use serde_json::json;
    let (svc, store, config) = setup();
    let dir = config.chirp_src.join("tests").join("images");
    // Jobs: every model with its own upstream image, plus imageless clone models decoded
    // from a sibling's raw memory (docs/compatibility/chirp-inventory-<pin>.json).
    let inventory: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(
        concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/compatibility/chirp-inventory-86e9d31.json")).unwrap()).unwrap();
    let mut jobs: Vec<(String, String, bool)> = vec![]; // (model, image file, via sibling)
    for m in inventory["models"].as_array().unwrap() {
        let id = m["id"].as_str().unwrap().to_string();
        if m["image"] == true { jobs.push((id.clone(), format!("{id}.img"), false)); }
        else if let Some(sib) = m["siblingImage"].as_str() { jobs.push((id, format!("{sib}.img"), true)); }
    }
    if let Ok(only) = std::env::var("SQUAWK_COVERAGE_ONLY") { jobs.retain(|(m, f, _)| m.contains(&only) || f.contains(&only)); }
    let models = svc.models().await.unwrap();
    let mut rows = vec![];
    const MAGIC: &[u8] = b"\x00\xffchirp\xeeimg\x00\x01";
    for (model, name, via_sibling) in &jobs {
        let model = model.clone();
        let sub = inventory["models"].as_array().unwrap().iter().find(|m| m["id"] == model.as_str()).map(|m| m["subDevices"] == true).unwrap_or(false);
        let mut row = json!({ "image": name, "model": model, "viaSibling": via_sibling, "subDevices": sub, "known": models.iter().any(|m| m.id == model) });
        let started = std::time::Instant::now();
        let mut bytes = std::fs::read(dir.join(name)).unwrap();
        if *via_sibling {
            // Strip the sibling's CHIRP metadata so its rclass does not override the model under test.
            if let Some(pos) = bytes.windows(MAGIC.len()).position(|w| w == MAGIC) { bytes.truncate(pos); }
        }
        row["identified"] = json!(svc.identify(&bytes).await.ok().and_then(|i| i.model));
        let caps = svc.capabilities(&model).await;
        row["rxOnlyRepresentable"] = json!(caps.as_ref().ok().and_then(|c| c.features.as_ref()).map(|f| f.rx_only_representable));
        let imported = match svc.import_image(&store, &bytes, &model).await {
            Ok(r) => r,
            Err(e) => {
                let c = code(e);
                // A sibling's layout not decoding with this class is inconclusive, not a Squawk fault.
                row["stage"] = json!(if *via_sibling && c == "INVALID_IMAGE" { "inconclusive-sibling-layout" } else { "import" });
                row["error"] = json!(c);
                rows.push(row); continue;
            }
        };
        row["channels"] = json!(imported.profile.channels.len());
        row["unmapped"] = json!(imported.unmapped.len());
        row["unmappedReasons"] = json!(imported.unmapped.iter().map(|u| u.reason.clone()).collect::<std::collections::BTreeSet<_>>());
        // 1. no-op preview must be a no-op (decode is stable and our mapping round-trips)
        match svc.preview(&store, &imported.profile.id).await {
            Ok(p) if p.plan.is_none() && p.findings.iter().all(|f| f.level != "error") => row["noop"] = json!("ok"),
            Ok(p) => { row["noop"] = json!("FAIL"); row["noopFindings"] = json!(p.findings); }
            Err(e) => { row["noop"] = json!("ERROR"); row["noopError"] = json!(code(e)); }
        }
        // 2. rename the first channel: exactly one memory may change, verified independently
        if let Some(first) = imported.profile.channels.first().cloned() {
            let edited = save_edit(&store, imported.profile.clone(), |p| p.channels[0].name = if first.name == "SQK1" { "SQK2".into() } else { "SQK1".into() });
            match svc.preview(&store, &edited.id).await {
                Ok(p) => {
                    let errors: Vec<_> = p.findings.iter().filter(|f| f.level == "error").map(|f| f.code).collect();
                    let numbers: std::collections::BTreeSet<i64> = p.diff["memories"].as_array().map(|r| r.iter().filter_map(|x| x["number"].as_i64()).collect()).unwrap_or_default();
                    let only_target = numbers.iter().all(|n| Some(*n as f64) == first.slot);
                    let device_only = !errors.is_empty() && errors.iter().all(|c| *c == "device.validation");
                    row["rename"] = json!(if errors.is_empty() && only_target && p.plan.is_some() { "ok" }
                        else if device_only && sub { "gap-sub-device-editing" }
                        else if device_only { "blocked-by-driver-validation" }
                        else { "FAIL" });
                    if !(errors.is_empty() && only_target) { row["renameDetail"] = json!({ "errors": errors, "changed": numbers, "findings": p.findings }); }
                    // 3. receive-only on a transmitting memory
                    if let Some(idx) = edited.channels.iter().position(|c| c.tx_mhz.is_some()) {
                        let rx = save_edit(&store, edited.clone(), |p| p.channels[idx].tx_mhz = None);
                        match svc.preview(&store, &rx.id).await {
                            Ok(p) => {
                                let blocked = p.findings.iter().any(|f| f.level == "error");
                                let fixed_by_radio = p.findings.iter().any(|f| f.level == "error" && f.text.contains("the radio fixes"));
                                let codes: std::collections::BTreeSet<&str> = p.findings.iter().filter(|f| f.level == "error").map(|f| f.code).collect();
                                let caught = !codes.is_empty() && codes.iter().all(|c| *c == "verify.rx-only-lost");
                                let device = !codes.is_empty() && codes.iter().all(|c| *c == "device.validation" || *c == "verify.rx-only-lost");
                                let supported = row["rxOnlyRepresentable"].as_bool().unwrap_or(false);
                                row["rxOnly"] = json!(match (supported, blocked) {
                                    (true, false) => "ok",
                                    (false, true) => "blocked-correctly",
                                    (true, true) if fixed_by_radio => "blocked-correctly (memory fixed by radio)",
                                    (true, true) if caught => "blocked-correctly (driver does not store receive-only; caught by verification)",
                                    (true, true) if device => "blocked-by-driver-validation",
                                    (true, true) => "FAIL",
                                    (false, false) => "FAIL-not-blocked",
                                });
                                if row["rxOnly"].as_str().unwrap().starts_with("FAIL") { row["rxOnlyFindings"] = json!(p.findings); }
                            }
                            Err(e) => { row["rxOnly"] = json!("ERROR"); row["rxOnlyError"] = json!(code(e)); }
                        }
                    } else { row["rxOnly"] = json!("n/a"); }
                }
                Err(e) => { row["rename"] = json!("ERROR"); row["renameError"] = json!(code(e)); }
            }
        } else { row["rename"] = json!("n/a (no mapped channels)"); }
        // 4. export is loadable and identifies as the same model
        match svc.export_backup(&store, &imported.backup.id).await {
            Ok(ex) => {
                use base64::Engine as _;
                let b = base64::engine::general_purpose::STANDARD.decode(ex.image_b64).unwrap();
                let id = svc.identify(&b).await.ok().and_then(|i| i.model);
                row["export"] = json!(if id.as_deref() == Some(model.as_str()) { "ok" } else { "FAIL" });
                if id.as_deref() != Some(model.as_str()) { row["exportIdentified"] = json!(id); }
            }
            Err(e) => { row["export"] = json!("ERROR"); row["exportError"] = json!(code(e)); }
        }
        row["ms"] = json!(started.elapsed().as_millis() as u64);
        rows.push(row);
    }
    if let Some(out) = std::env::var_os("SQUAWK_COVERAGE_OUT") {
        std::fs::write(out, serde_json::to_string_pretty(&rows).unwrap() + "\n").unwrap();
    }
    let squawk_fault = |r: &serde_json::Value| -> bool {
        if r["stage"] == "inconclusive-sibling-layout" { return false; }
        if r.get("stage").is_some() { return true; }
        ["noop", "rename", "rxOnly", "export"].iter().any(|k| {
            let failed = r[*k].as_str().is_some_and(|s| s.starts_with("FAIL") || s == "ERROR");
            if !failed { return false; }
            // For sibling rows, device-validation-only findings mean the sibling's memory does not
            // fit this model (band/power layout); inconclusive rather than a Squawk fault.
            let detail = &r[format!("{k}Detail")]; let findings = &r[format!("{k}Findings")];
            let only_device = |v: &serde_json::Value| v.as_array().is_some_and(|a| !a.is_empty() && a.iter().filter(|f| f["level"] == "error").all(|f| f["code"] == "device.validation"));
            !(r["viaSibling"] == true && (only_device(findings) || only_device(&detail["findings"])))
        })
    };
    let failing: Vec<String> = rows.iter().filter(|r| squawk_fault(r)).map(|r| format!("{} ({})", r["model"].as_str().unwrap(), r["image"].as_str().unwrap())).collect();
    eprintln!("coverage: {} jobs, {} Squawk-attributable failures", rows.len(), failing.len());
    assert!(failing.is_empty(), "{} failing: {:?}", failing.len(), failing);
}

// ---- writes (contract v4) on the TEST-ONLY emulator --------------------------------------

const F8HP: &str = "Baofeng_BF-F8HP";

/// A synthetic BF-F8HP image: CHIRP's public UV-5R test image with the firmware string a
/// real BF-F8HP reports (CHIRP tells the models apart by it). No personal data.
fn synthetic_f8hp(config: &ChirpConfig) -> Vec<u8> {
    let mut raw = image(config, "Baofeng_UV-5R.img")[..0x1948].to_vec();
    raw[0x1838..0x1846].copy_from_slice(b"N5R340BF8HP-1 ");
    raw
}

struct Emu { child: std::process::Child, port: String, _dir: tempfile::TempDir }
impl Drop for Emu { fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); } }

fn emulator(config: &ChirpConfig, image: &[u8], extra: &[&str]) -> Emu {
    use std::io::BufRead;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("radio.img");
    std::fs::write(&path, image).unwrap();
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/chirp/uv5r_emulator.py");
    let mut child = std::process::Command::new(&config.python).args(["-I", "-B", script, "--image"]).arg(&path).args(extra)
        .stdout(std::process::Stdio::piped()).spawn().unwrap();
    let mut port = String::new();
    std::io::BufReader::new(child.stdout.as_mut().unwrap()).read_line(&mut port).unwrap();
    let port = port.trim().to_string();
    assert!(port.starts_with("/dev/"), "emulator printed {port:?}");
    Emu { child, port, _dir: dir }
}

async fn read_f8hp(svc: &ChirpService, store: &Mutex<Store>, port: &str) -> crate::service::ImportResult {
    svc.allow_test_port(port).await;
    svc.read_radio(store, port, F8HP, &ChirpService::read_confirmation_phrase(F8HP, port), &mut |_| {}).await.unwrap()
}

async fn approved_plan(svc: &ChirpService, store: &Mutex<Store>, profile: RadioProfile) -> (String, String) {
    let idx = profile.channels.iter().position(|c| !c.name.is_empty()).unwrap();
    let edited = save_edit(store, profile, |p| p.channels[idx].name = "SQWK1".into());
    let pv = svc.preview(store, &edited.id).await.unwrap();
    assert!(pv.findings.iter().all(|f| f.level != "error"), "{:?}", pv.findings);
    assert!(pv.writes_enabled, "BF-F8HP is on the write allowlist");
    let plan = pv.plan.unwrap();
    svc.approve(store, &plan.id, pv.confirmation_phrase.as_deref().unwrap()).unwrap();
    (plan.id, plan.candidate_sha256)
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_write_is_verified_by_read_back_and_single_use() {
    let (svc, store, config) = setup();
    let emu = emulator(&config, &synthetic_f8hp(&config), &["--accept-writes"]);
    let read = read_f8hp(&svc, &store, &emu.port).await;
    assert!(read.backup.device_id.is_some(), "the backup records which radio and cable it came from");
    let (plan_id, candidate) = approved_plan(&svc, &store, read.profile.clone()).await;
    let mut stages = std::collections::BTreeSet::new();
    let outcome = svc.execute(&store, &plan_id, &emu.port, &mut |e| if let crate::adapters::protocol::AdapterEvent::Progress { stage, .. } = e { stages.insert(stage); }).await.unwrap();
    record("f8hp-write-outcome", &outcome);
    assert_eq!(outcome.result, "verified", "{}", outcome.message);
    assert_eq!(outcome.readback_sha256.as_deref(), Some(candidate.as_str()));
    assert_eq!(stages.into_iter().collect::<Vec<_>>(), ["checking", "verifying", "writing"]);
    let after = outcome.readback.expect("read-back stored with its own profile");
    assert!(after.profile.channels.iter().any(|c| c.name == "SQWK1"));
    assert_eq!(after.backup.sha256, candidate);
    // Single use: the same approval cannot write again.
    assert_eq!(code(svc.execute(&store, &plan_id, &emu.port, &mut |_| {}).await.unwrap_err()), "APPROVAL_USED");
    let actions: Vec<String> = store.lock().unwrap().recent_audit(80).unwrap().into_iter().map(|e| e.action).collect();
    for a in ["device.seen", "write.approved", "write.started", "write.result"] { assert!(actions.iter().any(|x| x == a), "audit missing {a}: {actions:?}"); }
    assert!(store.lock().unwrap().verify_audit_chain().unwrap().intact);
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_write_refuses_a_radio_that_no_longer_matches_the_backup() {
    let (svc, store, config) = setup();
    let original = synthetic_f8hp(&config);
    let first = emulator(&config, &original, &["--accept-writes"]);
    let read = read_f8hp(&svc, &store, &first.port).await;
    let (plan_id, _) = approved_plan(&svc, &store, read.profile.clone()).await;
    drop(first);
    // Another radio (or the same one changed on the keypad): one memory byte differs.
    let mut changed = original.clone();
    changed[0x10] ^= 0x01;
    let other = emulator(&config, &changed, &["--accept-writes"]);
    svc.allow_test_port(&other.port).await;
    let err = svc.execute(&store, &plan_id, &other.port, &mut |_| {}).await.unwrap_err();
    assert_eq!(code(err), "RADIO_CHANGED");
    // Nothing was written: the radio still holds exactly what it held.
    let again = svc.read_radio(&store, &other.port, F8HP, &ChirpService::read_confirmation_phrase(F8HP, &other.port), &mut |_| {}).await.unwrap();
    assert_eq!(again.backup.sha256, crate::util::sha256_hex(&changed));
    let actions: Vec<String> = store.lock().unwrap().recent_audit(80).unwrap().into_iter().map(|e| e.action).collect();
    assert!(actions.iter().any(|a| a == "write.aborted") && !actions.iter().any(|a| a == "write.result"), "{actions:?}");
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_cable_pulled_mid_write_is_inconclusive_and_not_retried() {
    let (svc, store, config) = setup();
    let emu = emulator(&config, &synthetic_f8hp(&config), &["--accept-writes", "--fault", "pull-write", "--after", "40"]);
    let read = read_f8hp(&svc, &store, &emu.port).await;
    let (plan_id, _) = approved_plan(&svc, &store, read.profile.clone()).await;
    let outcome = svc.execute(&store, &plan_id, &emu.port, &mut |_| {}).await.unwrap();
    record("f8hp-write-pulled", &outcome);
    assert_eq!(outcome.result, "inconclusive");
    assert!(outcome.message.contains("does not retry"), "{}", outcome.message);
    assert!(outcome.recovery.contains("CHIRP"), "recovery guidance present");
    assert!(outcome.readback.is_none());
}

#[tokio::test]
#[ignore = "needs scripts/chirp-dev-setup.sh"]
async fn chirp_integration_wrong_model_is_refused_and_an_override_can_never_be_written() {
    let (svc, store, config) = setup();
    let emu = emulator(&config, &synthetic_f8hp(&config), &[]);
    svc.allow_test_port(&emu.port).await;
    let phrase = ChirpService::read_confirmation_phrase(UV5R, &emu.port);
    let err = svc.read_radio(&store, &emu.port, UV5R, &phrase, &mut |_| {}).await.unwrap_err();
    assert_eq!(code(err), "WRONG_MODEL");
    assert!(store.lock().unwrap().list_backups().unwrap().is_empty(), "nothing stored");
    // The user insists: stored and audited, but the plan is blocked.
    let forced = svc.read_radio_with(&store, &emu.port, UV5R, &phrase, true, &mut |_| {}).await.unwrap();
    let edited = save_edit(&store, forced.profile.clone(), |p| p.channels[0].name = "X".into());
    let pv = svc.preview(&store, &edited.id).await.unwrap();
    assert!(pv.plan.is_none() && pv.findings.iter().any(|f| f.code == "model.mismatch"), "{:?}", pv.findings);
    // Imports follow the same rule.
    assert_eq!(code(svc.import_image(&store, &synthetic_f8hp(&config), UV5R).await.unwrap_err()), "WRONG_MODEL");
    let actions: Vec<String> = store.lock().unwrap().recent_audit(80).unwrap().into_iter().map(|e| e.action).collect();
    assert!(actions.iter().any(|a| a == "image.model-override"), "{actions:?}");
}


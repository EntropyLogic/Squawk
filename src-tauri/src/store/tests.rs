//! Storage tests: real SQLite (in-memory and on-disk), no hardware.
use super::*;
use crate::profile::parse_profile_value;
use serde_json::Value;

fn corpus_valid_profiles() -> Vec<RadioProfile> {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/profiles/conformance.json");
    let doc: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    doc["cases"].as_array().unwrap().iter()
        .filter(|c| c["expect"]["parse"] == true && c["expect"]["errors"].as_array().is_some_and(|e| e.is_empty()) && c.get("profile").is_some())
        .map(|c| parse_profile_value(c["profile"].clone()).unwrap())
        .collect()
}

fn base() -> RadioProfile { corpus_valid_profiles().remove(0) }

fn sim_image() -> Vec<u8> { (0..4096u32).map(|i| (i * 31 % 251) as u8).collect() }

fn backup(image: &[u8], expected: Option<&str>) -> NewBackup<'static> {
    let image: &'static [u8] = Box::leak(image.to_vec().into_boxed_slice());
    let expected: Option<&'static str> = expected.map(|s| &*Box::leak(s.to_string().into_boxed_str()));
    NewBackup { device_id: None, source: "simulator", adapter_id: "sim", adapter_version: "0.1.0", upstream_version: None, vendor: "Squawk Simulator", model: "SIM-UV1", firmware_version: Some("SIM-FW 1.0"), image, expected_sha256: expected }
}

#[test]
fn every_valid_corpus_profile_round_trips_losslessly() {
    let mut store = Store::open_in_memory().unwrap();
    let profiles = corpus_valid_profiles();
    assert!(profiles.len() >= 4);
    for (i, p) in profiles.into_iter().enumerate() {
        let mut p = p;
        p.id = format!("rt-{i}");
        store.save_profile(&p, None, RevisionActor::User).unwrap();
        assert_eq!(store.load_profile(&p.id).unwrap().unwrap(), p, "profile {i}");
    }
}

#[test]
fn frequencies_are_stored_as_integer_hertz() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::User).unwrap();
    let (rx, tx): (i64, Option<i64>) = store.raw().query_row("SELECT rx_hz, tx_hz FROM channels WHERE id = 'c1'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
    assert_eq!((rx, tx), (146_520_000, None));
}

#[test]
fn save_rejects_invalid_profiles_and_writes_nothing() {
    let mut store = Store::open_in_memory().unwrap();
    let mut p = base();
    p.contacts[0].dmr_id = 16_777_216.0;
    assert!(matches!(store.save_profile(&p, None, RevisionActor::User), Err(StoreError::Invalid(_))));
    assert!(store.load_profile(&p.id).unwrap().is_none());
}

#[test]
fn database_constraints_block_unsafe_rows_even_if_validation_is_bypassed() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::User).unwrap();
    let c = store.raw();
    let insert = |sql: &str| c.execute(sql, []).is_err();
    assert!(insert("INSERT INTO channels (profile_id,id,position,name,rx_hz,tx_hz,mode,source) VALUES ('conf-base','x',99,'X',146520000,146520000,'FM','agent-draft')"), "agent draft with TX");
    assert!(insert("INSERT INTO channels (profile_id,id,position,name,rx_hz,mode,source) VALUES ('conf-base','y',98,'Y',441000000,'DMR','manual')"), "DMR without colour code");
    assert!(insert("INSERT INTO contacts (profile_id,id,position,name,dmr_id,kind) VALUES ('conf-base','bad',9,'B',16777216,'group')"), "DMR id > 24 bits");
    assert!(insert("INSERT INTO channels (profile_id,id,position,name,rx_hz,mode,source) VALUES ('conf-base','z',97,'Z',0,'FM','manual')"), "zero rx");
}

#[test]
fn optimistic_concurrency_rejects_stale_and_conflicting_saves() {
    let mut store = Store::open_in_memory().unwrap();
    let mut p = base();
    assert!(store.save_profile(&p, None, RevisionActor::User).unwrap().created);
    // creating again without expected head conflicts
    assert!(matches!(store.save_profile(&p, None, RevisionActor::User), Err(StoreError::Conflict { .. })));
    // wrong expected head
    p.revision = 5.0;
    assert!(matches!(store.save_profile(&p, Some(1), RevisionActor::User), Err(StoreError::Conflict { found: Some(3), .. })));
    // same/older revision
    p.revision = 3.0;
    assert!(matches!(store.save_profile(&p, Some(3), RevisionActor::User), Err(StoreError::StaleRevision { .. })));
    p.revision = 4.0;
    p.name = "Renamed".into();
    assert_eq!(store.save_profile(&p, Some(3), RevisionActor::User).unwrap().head_revision, 4);
    assert_eq!(store.load_profile(&p.id).unwrap().unwrap().name, "Renamed");
}

#[test]
fn revisions_are_immutable_idempotent_and_checksummed() {
    let mut store = Store::open_in_memory().unwrap();
    let p = base();
    store.save_profile(&p, None, RevisionActor::User).unwrap();
    let a = store.snapshot_profile(&p.id, RevisionActor::User).unwrap();
    let b = store.snapshot_profile(&p.id, RevisionActor::User).unwrap();
    assert_eq!(a, b, "snapshot of unchanged head is idempotent");
    assert_eq!(store.load_revision(&p.id, a.revision).unwrap(), p);
    let c = store.raw();
    assert!(c.execute("UPDATE profile_revisions SET canonical_json = '{}'", []).unwrap_err().to_string().contains("immutable"));
    assert!(c.execute("DELETE FROM profile_revisions", []).unwrap_err().to_string().contains("immutable"));
    // Simulate an attacker with file access who drops the trigger and edits the row.
    c.execute_batch("DROP TRIGGER profile_revisions_no_update; UPDATE profile_revisions SET canonical_json = replace(canonical_json, 'RX simplex', 'RX simplez');").unwrap();
    assert!(matches!(store.load_revision(&p.id, a.revision), Err(StoreError::Integrity(_))));
}

#[test]
fn backups_store_exact_bytes_and_cannot_be_modified_or_deleted() {
    let mut store = Store::open_in_memory().unwrap();
    let image = sim_image();
    let meta = store.insert_backup(&backup(&image, Some(&crate::util::sha256_hex(&image)))).unwrap();
    assert_eq!(meta.size_bytes, 4096);
    assert_eq!(meta.sha256, crate::util::sha256_hex(&image));
    assert_eq!(store.read_backup(&meta.id).unwrap(), image);
    let c = store.raw();
    assert!(c.execute("UPDATE device_backups SET image = x'00'", []).unwrap_err().to_string().contains("immutable"));
    assert!(c.execute("UPDATE device_backups SET model = 'OTHER'", []).unwrap_err().to_string().contains("immutable"));
    assert!(c.execute("DELETE FROM device_backups", []).unwrap_err().to_string().contains("immutable"));
    assert_eq!(store.list_backups().unwrap().len(), 1);
}

#[test]
fn backup_tampering_is_detected_on_read() {
    let mut store = Store::open_in_memory().unwrap();
    let image = sim_image();
    let meta = store.insert_backup(&backup(&image, None)).unwrap();
    let mut flipped = image.clone();
    flipped[100] ^= 0xFF;
    store.raw().execute("DROP TRIGGER device_backups_no_update", []).unwrap();
    store.raw().execute("UPDATE device_backups SET image = ?1 WHERE id = ?2", rusqlite::params![flipped, meta.id]).unwrap();
    assert!(matches!(store.read_backup(&meta.id), Err(StoreError::Integrity(_))));
}

#[test]
fn backup_refuses_checksum_mismatch_empty_and_oversized_images() {
    let mut store = Store::open_in_memory().unwrap();
    let image = sim_image();
    let wrong = crate::util::sha256_hex(b"something else");
    assert!(matches!(store.insert_backup(&backup(&image, Some(&wrong))), Err(StoreError::ChecksumMismatch { .. })));
    assert!(matches!(store.insert_backup(&backup(&[], None)), Err(StoreError::BackupSize)));
    let big = vec![0u8; MAX_BACKUP_BYTES + 1];
    assert!(matches!(store.insert_backup(&backup(&big, None)), Err(StoreError::BackupSize)));
    assert!(store.list_backups().unwrap().is_empty(), "nothing stored on refusal");
}

#[test]
fn audit_chain_is_append_only_and_detects_tampering() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::User).unwrap();
    store.snapshot_profile("conf-base", RevisionActor::User).unwrap();
    store.insert_backup(&backup(&sim_image(), None)).unwrap();
    store.append_audit(AuditActor::System, "policy.write-denied", None, Outcome::Rejected, json!({ "op": "radio-write" })).unwrap();
    let v = store.verify_audit_chain().unwrap();
    assert!(v.intact && v.entries == 4, "{v:?}");
    let c = store.raw();
    assert!(c.execute("UPDATE audit_log SET outcome = 'ok'", []).is_err());
    assert!(c.execute("DELETE FROM audit_log WHERE seq = 2", []).is_err());
    c.execute_batch("DROP TRIGGER audit_log_no_delete; DELETE FROM audit_log WHERE seq = 2;").unwrap();
    let v = store.verify_audit_chain().unwrap();
    assert!(!v.intact);
    assert_eq!(v.first_bad_seq, Some(3));
}

#[test]
fn audit_detail_contains_no_profile_names_or_contact_names() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::AssistantApproved).unwrap();
    let all: Vec<String> = store.recent_audit(50).unwrap().iter().map(|e| e.detail.to_string()).collect();
    for s in all { assert!(!s.contains("Talkgroup") && !s.contains("RX simplex") && !s.contains("Conformance base"), "{s}"); }
}

#[test]
fn device_serials_are_never_stored_raw() {
    let mut store = Store::open_in_memory().unwrap();
    let d = store.upsert_device(&DeviceInput { id: "dev-1", vendor: "Squawk Simulator", model: "SIM-UV1", hardware_revision: None, firmware_version: Some("SIM-FW 1.0"),
        interface_kind: "simulated", usb_vid: None, usb_pid: None, raw_serial: Some("SN-123456"), adapter_id: "sim", support_level: "experimental" }).unwrap();
    assert_eq!(d.serial_fingerprint.as_ref().unwrap().len(), 64);
    let dump: String = store.raw().query_row("SELECT group_concat(quote(serial_fingerprint) || id || vendor) FROM devices", [], |r| r.get(0)).unwrap();
    assert!(!dump.contains("SN-123456"));
    assert!(store.raw().execute("UPDATE devices SET support_level = 'magic'", []).is_err(), "support level is constrained");
}

#[test]
fn on_disk_database_persists_across_reopen_and_reports_status() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("squawk.sqlite3");
    {
        let mut store = Store::open(&path).unwrap();
        store.save_profile(&base(), None, RevisionActor::User).unwrap();
        store.insert_backup(&backup(&sim_image(), None)).unwrap();
    }
    let store = Store::open(&path).unwrap();
    assert_eq!(store.load_profile("conf-base").unwrap().unwrap(), base());
    let st = store.status().unwrap();
    assert_eq!((st.schema_version, st.profiles, st.backups), (8, 1, 1));
    assert!(st.audit.intact);
}

#[test]
fn check_constraint_blocks_unknown_mode() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::User).unwrap();
    // load_profile additionally fails closed on unknown enum text (parse_mode/parse_source).
    assert!(store.raw().execute("UPDATE channels SET mode = 'SSB' WHERE id = 'c1'", []).is_err());
}

#[test]
fn backups_are_mirrored_as_read_only_content_addressed_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("squawk.sqlite3")).unwrap();
    let image = sim_image();
    let meta = store.insert_backup(&backup(&image, None)).unwrap();
    let mirror = dir.path().join("backups").join(format!("{}.img", meta.sha256));
    assert_eq!(std::fs::read(&mirror).unwrap(), image);
    assert!(std::fs::metadata(&mirror).unwrap().permissions().readonly(), "mirror must be read-only");
    // Same bytes again: idempotent mirror, second immutable row.
    store.insert_backup(&backup(&image, None)).unwrap();
    assert_eq!(std::fs::read_dir(dir.path().join("backups")).unwrap().count(), 1);
}

#[test]
fn backup_is_refused_when_mirror_cannot_be_written() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = Store::open(&dir.path().join("squawk.sqlite3")).unwrap();
    std::fs::write(dir.path().join("backups"), b"not a directory").unwrap();
    assert!(matches!(store.insert_backup(&backup(&sim_image(), None)), Err(StoreError::Mirror(_))));
    assert!(store.list_backups().unwrap().is_empty(), "fail closed: no row without its mirror");
}

fn device_profile(id: &str) -> RadioProfile {
    let mut p = base();
    p.id = id.into();
    p.target_radio_model = Some("Squawk_SIM-UV1".into());
    p
}

#[test]
fn device_profiles_are_bound_atomically_to_a_verified_backup() {
    let mut store = Store::open_in_memory().unwrap();
    let meta = store.insert_backup(&backup(&sim_image(), None)).unwrap();
    let binding = store.import_device_profile(&device_profile("radio-1"), &meta.id, "Squawk_SIM-UV1", "sim").unwrap();
    assert_eq!(store.device_binding("radio-1").unwrap().unwrap(), binding);
    assert_eq!(store.list_revisions("radio-1").unwrap()[0].actor, "import");
    assert!(store.raw().execute("UPDATE device_bindings SET backup_id = 'x'", []).unwrap_err().to_string().contains("immutable"));
    assert!(store.raw().execute("DELETE FROM device_bindings", []).is_err());
    // Missing backup: nothing is created.
    assert!(matches!(store.import_device_profile(&device_profile("radio-2"), "bk-missing", "Squawk_SIM-UV1", "sim"), Err(StoreError::NotFound(_))));
    assert!(store.load_profile("radio-2").unwrap().is_none());
}

#[test]
fn write_plans_bind_hashes_and_detect_tampering() {
    let mut store = Store::open_in_memory().unwrap();
    let meta = store.insert_backup(&backup(&sim_image(), None)).unwrap();
    store.import_device_profile(&device_profile("radio-1"), &meta.id, "Squawk_SIM-UV1", "sim").unwrap();
    let mut candidate = sim_image();
    candidate[100] ^= 1;
    let diff = serde_json::json!({ "memories": [{ "number": 3, "field": "name", "before": "A", "after": "B" }] });
    let plan = store.insert_write_plan(&NewWritePlan { profile_id: "radio-1", profile_revision: 3, backup_id: &meta.id, model: "Squawk_SIM-UV1",
        adapter_id: "sim", adapter_version: "0.1.0", upstream_version: None, candidate_image: &candidate, diff: &diff, blocking: false }).unwrap();
    assert_eq!(plan.base_sha256, meta.sha256);
    let (loaded, image, loaded_diff) = store.load_write_plan(&plan.id).unwrap();
    assert_eq!((loaded, image, loaded_diff), (plan.clone(), candidate.clone(), diff.clone()));
    // Wrong model for the binding is refused.
    assert!(matches!(store.insert_write_plan(&NewWritePlan { profile_id: "radio-1", profile_revision: 3, backup_id: &meta.id, model: "Other_Model",
        adapter_id: "sim", adapter_version: "0.1.0", upstream_version: None, candidate_image: &candidate, diff: &diff, blocking: false }), Err(StoreError::Integrity(_))));
    // Plans are immutable; tampering is detected on load.
    assert!(store.raw().execute("UPDATE write_plans SET blocking = 1", []).is_err());
    store.raw().execute_batch("DROP TRIGGER write_plans_no_update; UPDATE write_plans SET diff_json = '{}';").unwrap();
    assert!(matches!(store.load_write_plan(&plan.id), Err(StoreError::Integrity(_))));
}

#[test]
fn v2_squelch_slot_and_skip_round_trip_through_columns() {
    let mut store = Store::open_in_memory().unwrap();
    let p = base();
    assert!(p.channels.iter().any(|c| c.rx_squelch.is_some()) && p.channels.iter().any(|c| c.slot.is_some()));
    store.save_profile(&p, None, RevisionActor::User).unwrap();
    assert_eq!(store.load_profile(&p.id).unwrap().unwrap(), p);
    let (ty, code, pol): (String, i64, String) = store.raw().query_row("SELECT rx_sq_type, rx_sq_code, rx_sq_pol FROM channels WHERE id = 'c4'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
    assert_eq!((ty.as_str(), code, pol.as_str()), ("dcs", 23, "I"));
    assert!(store.raw().execute("UPDATE channels SET rx_sq_pol = NULL WHERE id = 'c4'", []).is_err(), "half-specified DCS rejected by CHECK");
}

#[test]
fn v3_dmr_entities_round_trip_through_tables() {
    let mut store = Store::open_in_memory().unwrap();
    let p = base();
    assert!(!p.radio_ids.is_empty() && !p.group_lists.is_empty() && p.zones.iter().any(|z| z.channel_ids_b.is_some()));
    store.save_profile(&p, None, RevisionActor::User).unwrap();
    assert_eq!(store.load_profile(&p.id).unwrap().unwrap(), p);
    let sides: Vec<(String, String)> = store.raw().prepare("SELECT side, channel_id FROM zone_channels ORDER BY side, position").unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().collect::<Result<_, _>>().unwrap();
    assert_eq!(sides, vec![("A".into(), "c1".into()), ("A".into(), "c2".into()), ("B".into(), "c3".into())]);

    // An empty B list and an absent B list are different documents and stay different.
    let mut empty_b = p.clone();
    empty_b.zones[0].channel_ids_b = Some(vec![]);
    empty_b.revision = p.revision + 1.0;
    store.save_profile(&empty_b, Some(p.revision as i64), RevisionActor::User).unwrap();
    let loaded = store.load_profile(&p.id).unwrap().unwrap();
    assert_eq!(loaded.zones[0].channel_ids_b, Some(vec![]));
    let mut no_b = loaded.clone();
    no_b.zones[0].channel_ids_b = None;
    no_b.revision = loaded.revision + 1.0;
    store.save_profile(&no_b, Some(loaded.revision as i64), RevisionActor::User).unwrap();
    assert_eq!(store.load_profile(&p.id).unwrap().unwrap().zones[0].channel_ids_b, None);
}

#[test]
fn v3_database_constraints_hold_even_if_validation_is_bypassed() {
    let mut store = Store::open_in_memory().unwrap();
    store.save_profile(&base(), None, RevisionActor::User).unwrap();
    let db = store.raw();
    assert!(db.execute("UPDATE contacts SET dmr_id = 9 WHERE id = 'k9'", []).is_err(), "all-call must keep 16777215");
    assert!(db.execute("UPDATE channels SET admit = 'whenever' WHERE id = 'c2'", []).is_err());
    assert!(db.execute("UPDATE zone_channels SET side = 'C' WHERE channel_id = 'c3'", []).is_err());
    assert!(db.execute("UPDATE radio_ids SET dmr_id = 0 WHERE id = 'r1'", []).is_err());
    assert!(db.execute("INSERT INTO group_list_contacts VALUES ('conf-base','g1',2,'k1')", []).is_err(), "duplicate member");
    assert!(db.execute("INSERT INTO group_list_contacts VALUES ('conf-base','gX',0,'k1')", []).is_err(), "unknown group list");
    // Deleting a contact cascades out of group lists (the core rejects dangling references before save).
    db.execute("DELETE FROM contacts WHERE id = 'k9'", []).unwrap();
    let n: i64 = db.query_row("SELECT COUNT(*) FROM group_list_contacts", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 1);
}

#[test]
fn profile_list_shows_each_profiles_model_and_channel_count() {
    let mut store = Store::open_in_memory().unwrap();
    let p = base();
    store.save_profile(&p, None, RevisionActor::User).unwrap();
    let mut list = p.clone();
    list.id = "list-test1".into();
    list.name = "Road trip".into();
    list.target_radio_model = Some("Baofeng_BF-F8HP".into());
    store.save_profile(&list, None, RevisionActor::User).unwrap();
    let all = store.list_profiles().unwrap();
    let got = all.iter().find(|s| s.id == "list-test1").unwrap();
    assert_eq!((got.name.as_str(), got.target_radio_model.as_deref(), got.channel_count), ("Road trip", Some("Baofeng_BF-F8HP"), p.channels.len() as i64));
    assert_eq!(all.iter().find(|s| s.id == p.id).unwrap().channel_count, p.channels.len() as i64);
}

//! Squawk Messages end to end against the simulated mesh: the real worker process (system
//! python3, no Meshtastic install needed), the real store, deterministic packets.

use super::*;
use crate::store::Store;
use std::sync::Mutex;

const ANA: i64 = 0x5A0B00A1;
const BEN: i64 = 0x5A0B00B2;
const CLEO: i64 = 0x5A0B00C3;

fn python() -> PathBuf {
    for name in ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"] {
        if std::path::Path::new(name).exists() { return PathBuf::from(name); }
    }
    panic!("python3 is required to run the Messages tests (CI installs it)");
}

fn service() -> Arc<MeshService> {
    Arc::new(MeshService::new(MeshConfig {
        venv_python: None,
        system_python: Some(python()),
        script: PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/meshtastic/meshtastic_worker.py")),
        extra_env: vec![("SQUAWK_MESH_SIM_SPEED".into(), "0.01".into())],
        backup_dir: None,
        teams_dir: None,
    }))
}

/// A simulated node set up for a private team (off the public mesh), with a backup folder.
fn team_service(backups: &std::path::Path) -> Arc<MeshService> {
    Arc::new(MeshService::new(MeshConfig {
        venv_python: None,
        system_python: Some(python()),
        script: PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/meshtastic/meshtastic_worker.py")),
        extra_env: vec![("SQUAWK_MESH_SIM_SPEED".into(), "0.01".into()), ("SQUAWK_MESH_SIM_PRIMARY".into(), "private".into())],
        backup_dir: Some(backups.to_path_buf()),
        teams_dir: Some(backups.join("teams")),
    }))
}

type Events = Arc<Mutex<Vec<MeshUiEvent>>>;
fn sink() -> (Sink, Events) {
    let events: Events = Arc::default();
    let e = events.clone();
    (Arc::new(move |ev| e.lock().unwrap().push(ev)), events)
}

async fn wait_until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Some(v) = f() { return v; }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn message(store: &StdMutex<Store>, id: &str) -> Message { store.lock().unwrap().mesh_message(id).unwrap().unwrap() }

#[tokio::test]
async fn a_conversation_with_every_delivery_state() {
    let store = Arc::new(StdMutex::new(Store::open_in_memory().unwrap()));
    let mesh = service();
    let (sink, events) = sink();
    let st = mesh.connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    assert!(st.connected && !st.installed && st.simulator_available);
    assert_eq!(st.device.as_ref().unwrap().id, "!5a0b0001");
    assert_eq!(st.channels.iter().map(|c| c.privacy.clone()).take(3).collect::<Vec<_>>(), [Some("public".to_string()), Some("private".to_string()), None]);
    assert_eq!(st.nodes, 4);

    // Ben's message was heard through two relays: one message, one unread conversation.
    let ben = wait_until("Ben's message", || mesh_conv(&store).into_iter().find(|c| c.peer_num == Some(BEN) && c.unread == 1)).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(store.lock().unwrap().mesh_messages(&ben.id, 50).unwrap().len(), 1, "duplicate dropped");
    assert_eq!((ben.title.as_str(), ben.last_text.as_deref()), ("Ben", Some("Are you on the trail net tonight?")));
    let convs = mesh_conv(&store);
    assert!(convs.iter().any(|c| c.kind == "group" && c.title == "Primary channel" && c.privacy.as_deref() == Some("public")));
    assert!(convs.iter().any(|c| c.kind == "group" && c.title == "Trailhead" && c.privacy.as_deref() == Some("private")));

    // Ana confirms with her node's key.
    let ana = mesh.open_direct(&store, ANA).await.unwrap();
    let m = mesh.send(&store, &ana, "On my way").await.unwrap();
    assert!(matches!(m.status.as_str(), "sending" | "delivered") && m.packet_id.is_some());
    let done = wait_until("Ana's ack", || Some(message(&store, &m.id)).filter(|m| m.status == "delivered")).await;
    assert_eq!(done.proof.as_deref(), Some("pki"));

    // Ben: relayed first, then confirmed.
    let ben_msg = mesh.send(&store, &ben.id, "Yes, from 7pm").await.unwrap();
    wait_until("relayed", || Some(message(&store, &ben_msg.id)).filter(|m| m.status == "relayed" || m.status == "delivered")).await;
    wait_until("delivered", || Some(message(&store, &ben_msg.id)).filter(|m| m.status == "delivered")).await;

    // Cleo never confirms: relayed, then failed with the mesh's reason. Retry is the user's choice.
    let cleo = mesh.open_direct(&store, CLEO).await.unwrap();
    let c = mesh.send(&store, &cleo, "Cleo, are you there?").await.unwrap();
    let failed = wait_until("failed", || Some(message(&store, &c.id)).filter(|m| m.status == "failed")).await;
    assert!(failed.status_detail.unwrap().contains("never confirmed"));
    let again = mesh.resend(&store, &c.id).await.unwrap();
    assert_eq!(again.attempts, 2);

    // A group broadcast: a neighbour relays it (delivered to the mesh) and Ana answers in the group.
    let trail = mesh_conv(&store).into_iter().find(|c| c.title == "Trailhead").unwrap();
    let g = mesh.send(&store, &trail.id, "Anyone near the ridge?").await.unwrap();
    wait_until("mesh", || Some(message(&store, &g.id)).filter(|m| m.status == "mesh")).await;
    wait_until("Ana's reply in the group", || store.lock().unwrap().mesh_messages(&trail.id, 50).unwrap().into_iter().find(|m| m.direction == "in" && m.text.starts_with("Copy that"))).await;

    // Limits: one packet, no control characters.
    assert_eq!(mesh.send(&store, &ana, &"x".repeat(201)).await.unwrap_err().code(), "TOO_LONG");
    assert_eq!(mesh.send(&store, &ana, "a\u{7}b").await.unwrap_err().code(), "BAD_REQUEST");

    // The UI heard about all of it, and no event or audit entry carries message text.
    let evs = events.lock().unwrap().clone();
    assert!(evs.iter().any(|e| matches!(e, MeshUiEvent::Message { .. })) && evs.iter().any(|e| matches!(e, MeshUiEvent::Status { .. })));
    let audit = store.lock().unwrap().recent_audit(200).unwrap();
    assert!(audit.iter().filter(|a| a.action == "mesh.send").count() >= 5);
    assert!(!serde_json::to_string(&audit).unwrap().contains("On my way"), "no message text in the audit log");
    mesh.disconnect(&store, sink).await.unwrap();
}

fn mesh_conv(store: &StdMutex<Store>) -> Vec<Conversation> { store.lock().unwrap().mesh_conversations("!5a0b0001").unwrap() }

#[tokio::test]
async fn disconnected_messages_wait_for_the_user_and_history_survives_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("squawk.db");
    let store = Arc::new(StdMutex::new(Store::open(&path).unwrap()));
    let mesh = service();
    let (sink, events) = sink();
    mesh.connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    let ana = mesh.open_direct(&store, ANA).await.unwrap();
    mesh.disconnect(&store, sink.clone()).await.unwrap();
    assert!(events.lock().unwrap().iter().any(|e| matches!(e, MeshUiEvent::Connection { state, .. } if state == "closed")));
    let st = mesh.status(&store).await.unwrap();
    assert!(!st.connected && st.last_device.is_some());

    // Disconnected: Send is refused; saving for later is allowed and is not sent.
    assert_eq!(mesh.send(&store, &ana, "later").await.unwrap_err().code(), "NOT_CONNECTED");
    let q = mesh.queue(&store, &ana, "Back at camp by 6").unwrap();
    assert_eq!(q.status, "queued");
    assert_eq!(mesh.status(&store).await.unwrap().queued, 1);
    assert!(!mesh.conversations(&store).await.unwrap().is_empty(), "history readable while disconnected");

    // Restart: a new store connection and a new service see the same history.
    drop(store);
    let store = Arc::new(StdMutex::new(Store::open(&path).unwrap()));
    let mesh = service();
    let (sink, _) = self::sink();
    assert_eq!(message(&store, &q.id).status, "queued", "still queued after a restart, not sent");
    mesh.connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    assert_eq!(message(&store, &q.id).status, "queued", "reconnecting does not send it");
    let sent = mesh.resend(&store, &q.id).await.unwrap();
    assert!(sent.status == "sending" || sent.status == "delivered");
    wait_until("delivered", || Some(message(&store, &q.id)).filter(|m| m.status == "delivered")).await;
    mesh.disconnect(&store, sink).await.unwrap();
}

#[tokio::test]
async fn groups_are_added_only_to_empty_slots_and_invites_never_leak_keys() {
    let store = Arc::new(StdMutex::new(Store::open_in_memory().unwrap()));
    let mesh = service();
    let (sink, _) = sink();
    mesh.connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    let ch = mesh.add_group(&store, "!5a0b0001", 2, "Ridge crew", "private", &sink).await.unwrap();
    assert_eq!((ch.index, ch.name.as_str(), ch.privacy.as_deref()), (2, "Ridge crew", Some("private")));
    assert!(mesh_conv(&store).iter().any(|c| c.title == "Ridge crew"));
    assert_eq!(mesh.add_group(&store, "!5a0b0001", 2, "Other", "private", &sink).await.unwrap_err().code(), "SLOT_IN_USE");
    assert_eq!(mesh.add_group(&store, "!5a0bffff", 3, "Other", "private", &sink).await.unwrap_err().code(), "NOT_CONNECTED", "approved for another node");

    let link = mesh.invite(&store, 2).await.unwrap();
    assert!(link.url.starts_with("https://meshtastic.org/e/?add=true#") && link.privacy == "private");
    let preview = mesh.parse_invite(&link.url).await.unwrap();
    assert_eq!(preview.channels, vec![json!({ "name": "Ridge crew", "privacy": "private" })]);
    assert!(preview.differences.is_empty(), "same radio settings");
    assert_eq!(preview.free_slots, vec![3, 4, 5, 6, 7]);
    assert_eq!(mesh.join_invite(&store, "!5a0b0001", &preview.token, 0, 3, &sink).await.unwrap_err().code(), "NAME_IN_USE");

    // Nothing stored or audited carries the link (and so the key).
    let audit = serde_json::to_string(&store.lock().unwrap().recent_audit(100).unwrap()).unwrap();
    let key_part = link.url.split('#').nth(1).unwrap();
    assert!(!audit.contains(key_part));
    assert!(audit.contains("mesh.group.add") && audit.contains("mesh.invite"));
    mesh.disconnect(&store, sink).await.unwrap();
}

#[tokio::test]
async fn airtime_is_shared_so_bursts_are_limited() {
    let store = Arc::new(StdMutex::new(Store::open_in_memory().unwrap()));
    let mesh = service();
    let (sink, _) = sink();
    mesh.connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    let ana = mesh.open_direct(&store, ANA).await.unwrap();
    for i in 0..BURST { mesh.send(&store, &ana, &format!("msg {i}")).await.unwrap(); }
    assert_eq!(mesh.send(&store, &ana, "one too many").await.unwrap_err().code(), "RATE_LIMIT");
    mesh.disconnect(&store, sink).await.unwrap();
}

#[test]
fn radio_wide_differences_are_explained() {
    let mine = LoraView { use_preset: Some(true), modem_preset: Some("LONG_FAST".into()), region: Some("US".into()), hop_limit: Some(3), tx_enabled: Some(true), channel_num: Some(0),
        override_frequency: None, slot: None, frequency_mhz: None };
    assert!(lora_differences(&mine, &mine.clone()).is_empty());
    let theirs = LoraView { modem_preset: Some("MEDIUM_FAST".into()), channel_num: Some(20), ..mine.clone() };
    assert_eq!(lora_differences(&mine, &theirs), ["Modem preset: this node uses Long Fast, the group uses Medium Fast.", "Frequency slot: this node uses slot 0, the group uses slot 20."]);
    assert_eq!(checked_text("  hi  ").unwrap(), "  hi");
    assert!(checked_text("   ").is_err());
}

#[tokio::test]
async fn joining_the_public_mesh_backs_up_writes_verifies_and_restores() {
    use settings::ConfigRequest;
    let dir = tempfile::tempdir().unwrap();
    let mesh = team_service(dir.path());
    let store = Arc::new(StdMutex::new(Store::open_in_memory().unwrap()));
    let (sink, _events) = sink();
    let st = mesh.clone().connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    let device = st.device.unwrap().id;
    let team = mesh.conversations(&store).await.unwrap().into_iter().find(|c| c.title == "Basecamp").expect("the team's group");
    assert_ne!(st.lora.as_ref().unwrap().frequency_mhz, Some(906.875), "a named main channel is off the public frequency");
    let req = ConfigRequest::PublicLongfast { keep_old_primary: true };
    let plan = mesh.config_plan(&req).await.unwrap();
    assert_eq!(plan.channels.iter().map(|c| (c.slot, c.after.as_ref().map(|a| a.name.as_str()))).collect::<Vec<_>>(), [(0, Some("")), (2, Some("Basecamp"))]);
    assert_eq!(plan.frequency.after, Some(settings::Freq { slot: Some(20), mhz: 906.875 }));
    // Refused without the reviewed digest, or for another node; nothing written, no backup.
    assert_eq!(mesh.config_apply(&store, &device, &req, &"0".repeat(64), &sink).await.unwrap_err().code(), "STALE");
    assert_eq!(mesh.config_apply(&store, "!5a0bffff", &req, &plan.digest, &sink).await.unwrap_err().code(), "NOT_CONNECTED");
    assert!(mesh.backups().unwrap().is_empty());
    let done = mesh.config_apply(&store, &device, &req, &plan.digest, &sink).await.unwrap();
    assert!(done.verified, "{:?}", done.problems);
    assert_eq!(done.status.lora.as_ref().unwrap().frequency_mhz, Some(906.875));
    assert_eq!(done.status.channels.iter().take(3).map(|c| (c.name.as_str(), c.privacy.as_deref())).collect::<Vec<_>>(),
        [("", Some("public")), ("Trailhead", Some("private")), ("Basecamp", Some("private"))]);
    let backups = mesh.backups().unwrap();
    assert_eq!(backups.len(), 1);
    assert_eq!(Some(backups[0].file.clone()), done.backup.as_ref().map(|b| b.file.clone()));
    // The team's conversation followed its group to the new slot.
    let convs = mesh.conversations(&store).await.unwrap();
    let moved = convs.iter().find(|c| c.id == team.id).unwrap();
    assert_eq!((moved.channel_index, moved.privacy.as_deref()), (Some(2), Some("private")));
    assert!(convs.iter().any(|c| c.channel_index == Some(0) && c.privacy.as_deref() == Some("public")));
    let audit = serde_json::to_string(&store.lock().unwrap().recent_audit(50).unwrap()).unwrap();
    assert!(audit.contains("mesh.config.apply") && !audit.contains("ZGVm"), "audited without keys");
    // Restore the backup: back where it started, after its own backup.
    let rplan = mesh.restore_plan(&backups[0].file).await.unwrap();
    let back = mesh.restore_apply(&store, &device, &backups[0].file, &rplan.digest, &sink).await.unwrap();
    assert!(back.verified, "{:?}", back.problems);
    assert_eq!(back.status.channels, st.channels);
    assert_eq!(mesh.backups().unwrap().len(), 2);
    assert_eq!(mesh.conversations(&store).await.unwrap().into_iter().find(|c| c.id == team.id).unwrap().channel_index, Some(0));
    assert_eq!(mesh.restore_plan("../../etc/passwd").await.unwrap_err().code(), "BAD_REQUEST");
}


#[tokio::test]
async fn a_team_kit_sets_up_radios_one_after_another() {
    use settings::ConfigRequest;
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(StdMutex::new(Store::open_in_memory().unwrap()));
    let mesh = Arc::new(MeshService::new(MeshConfig {
        venv_python: None, system_python: Some(python()),
        script: PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/meshtastic/meshtastic_worker.py")),
        extra_env: vec![("SQUAWK_MESH_SIM_SPEED".into(), "0.01".into()), ("SQUAWK_MESH_SIM_PRIMARY".into(), "fresh".into())],
        backup_dir: Some(dir.path().join("backups")), teams_dir: Some(dir.path().join("teams")),
    }));
    let spec: team::TeamSpec = serde_json::from_value(json!({ "name": "ERT", "extraChannels": ["Command"], "region": "US", "frequency": "public",
        "prefix": "ERT", "location": "exact", "publicChannel": true })).unwrap();
    // Creating a team needs no radio.
    let kit = mesh.team_create(&store, &spec).await.unwrap();
    assert_eq!(kit.summary.channels.iter().map(|c| c.privacy.as_str()).collect::<Vec<_>>(), ["private", "private", "public"]);
    assert_eq!((kit.next_name.long_name.as_str(), kit.next_name.short_name.as_str()), ("ERT-01", "ER01"));
    let file = kit.summary.file.clone();
    let (sink, _events) = sink();
    mesh.clone().connect(store.clone(), "simulator", None, sink.clone()).await.unwrap();
    let req = ConfigRequest::ApplyTeam { team: file.clone(), long_name: "ERT-01".into(), short_name: "ER01".into() };
    let plan = mesh.config_plan(&req).await.unwrap();
    assert!(plan.settings.iter().any(|s| s.label == "Region" && s.after == "US"), "{:?}", plan.settings);
    let done = mesh.config_apply(&store, "!5a0b0001", &req, &plan.digest, &sink).await.unwrap();
    assert!(done.verified, "{:?}", done.problems);
    assert_eq!(done.status.device.as_ref().unwrap().long_name.as_deref(), Some("ERT-01"));
    let teams = mesh.teams(&store).unwrap();
    assert_eq!(teams[0].members.iter().map(|m| (m.long_name.as_str(), m.verified)).collect::<Vec<_>>(), [("ERT-01", true)]);
    assert_eq!(teams[0].next_name.long_name, "ERT-02", "the next radio gets the next name");
    // The phone link carries the team; it is returned, not stored or audited.
    let link = mesh.team_link(&store, &file).await.unwrap();
    assert!(link.url.starts_with("https://meshtastic.org/e/#"));
    let audit = serde_json::to_string(&store.lock().unwrap().recent_audit(50).unwrap()).unwrap();
    assert!(audit.contains("mesh.team.create") && audit.contains("mesh.team.link") && !audit.contains(&link.url[26..]));
    assert_eq!(mesh.team_link(&store, "../team-x-00000000.json").await.unwrap_err().code(), "BAD_REQUEST");
    // Deleting the team removes its keys from this computer; the radio keeps its settings.
    mesh.team_delete(&store, &file).unwrap();
    assert!(mesh.teams(&store).unwrap().is_empty());
    assert!(!dir.path().join("teams").join(&file).exists());
}

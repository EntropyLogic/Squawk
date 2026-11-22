//! Supervisor integration tests against real child processes: the protocol
//! simulator (adapters/sim/sim_worker.py) and small hostile inline workers.
//! No hardware, ports or network are involved.
use super::protocol::*;
use super::supervisor::*;
use std::path::PathBuf;
use std::time::{Duration, Instant};

fn python() -> PathBuf {
    let path = std::env::var_os("PATH").expect("PATH");
    for dir in std::env::split_paths(&path) {
        for name in ["python3", "python3.exe", "python.exe"] {
            let p = dir.join(name);
            if p.is_file() { return p; }
        }
    }
    panic!("python3 is required to run supervisor tests (CI installs it)");
}

fn sim(fault: &str) -> WorkerSpec {
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../adapters/sim/sim_worker.py");
    WorkerSpec { program: python(), args: vec!["-I".into(), script.into(), "--fault".into(), fault.into(), "--delay".into(), "0.001".into()], env: vec![] }
}

fn inline(code: &str) -> WorkerSpec { WorkerSpec { program: python(), args: vec!["-I".into(), "-c".into(), code.into()], env: vec![] } }

fn fast() -> Limits { Limits { read_timeout: Duration::from_secs(10), call_timeout: Duration::from_secs(5), ..Limits::default() } }

async fn code_of<T>(r: Result<T, AdapterError>) -> ErrorCode { match r { Ok(_) => panic!("expected an error"), Err(e) => e.code } }

async fn read(w: &mut Worker) -> Result<ImageRead, AdapterError> {
    w.read_image("sim://0", "SIM-UV1", Some(4096), &CancelToken::new(), &mut |_| {}).await
}

#[tokio::test]
async fn happy_path_read_verify_decode_and_store_immutable_backup() {
    let mut w = Worker::spawn(&sim("none"), fast()).await.unwrap();
    assert!(w.hello.simulated);
    assert!(w.probe().await.unwrap().installed);
    let caps = w.capabilities("SIM-UV1").await.unwrap();
    assert_eq!((caps.write, caps.firmware, caps.transmit), ("disabled", "disabled", "disabled"));
    let candidates = w.discover().await.unwrap();
    assert_eq!(candidates[0].port, "sim://0");
    assert!(candidates[0].simulated);
    let mut progress = vec![];
    let img = w.read_image("sim://0", "SIM-UV1", caps.image_size, &CancelToken::new(), &mut |e| progress.push(e)).await.unwrap();
    assert_eq!(progress.len(), 16);
    assert_eq!(img.image.len(), 4096);
    assert_eq!(img.sha256, "af286929ee17c8cea387070c3d61f71375cd0690a7d60eb35c629880576afc9b", "matches adapters/sim/README.md");
    let decoded = w.decode("SIM-UV1", &img.image).await.unwrap();
    assert_eq!(decoded.profile.channels.len(), 5);
    assert!(decoded.profile.channels.iter().all(|c| c.tx_mhz.is_none()), "simulated memories are receive-only");
    assert_eq!(decoded.opaque["bytes"], 1624);

    let mut store = crate::store::Store::open_in_memory().unwrap();
    let meta = store.insert_backup(&crate::store::NewBackup {
        device_id: None, source: "simulator", adapter_id: &w.hello.adapter.id, adapter_version: &w.hello.adapter.version, upstream_version: None,
        vendor: &img.identity.vendor, model: &img.identity.model, firmware_version: img.identity.firmware_version.as_deref(), image: &img.image, expected_sha256: Some(&img.sha256),
    }).unwrap();
    assert_eq!(store.read_backup(&meta.id).unwrap(), img.image);
    w.shutdown().await;
}

#[tokio::test]
async fn contract_version_mismatch_is_refused() {
    assert_eq!(code_of(Worker::spawn(&sim("bad-version"), fast()).await).await, ErrorCode::UnsupportedContract);
}

#[tokio::test]
async fn malformed_output_kills_and_poisons_worker() {
    let mut w = Worker::spawn(&sim("garbage"), fast()).await.unwrap();
    assert_eq!(code_of(w.probe().await).await, ErrorCode::ProtocolError);
    assert!(w.is_poisoned());
    assert_eq!(code_of(w.probe().await).await, ErrorCode::WorkerExited, "no automatic restart or retry");
}

#[tokio::test]
async fn oversized_lines_are_cut_off_without_buffering_them() {
    let mut w = Worker::spawn(&sim("oversized"), fast()).await.unwrap();
    assert_eq!(code_of(w.probe().await).await, ErrorCode::MessageTooLarge);
}

#[tokio::test]
async fn mismatched_request_id_and_unknown_fields_are_protocol_errors() {
    for fault in ["wrong-id", "extra-field"] {
        let mut w = Worker::spawn(&sim(fault), fast()).await.unwrap();
        assert_eq!(code_of(w.probe().await).await, ErrorCode::ProtocolError, "{fault}");
    }
}

#[tokio::test]
async fn worker_claiming_write_capability_is_a_policy_violation() {
    let mut w = Worker::spawn(&sim("claims-write"), fast()).await.unwrap();
    assert_eq!(code_of(w.capabilities("SIM-UV1").await).await, ErrorCode::PolicyViolation);
    assert!(w.is_poisoned());
}

#[tokio::test]
async fn read_faults_are_normalized() {
    for (fault, want) in [
        ("wrong-model", ErrorCode::WrongModel), ("partial", ErrorCode::PartialRead), ("corrupt-hash", ErrorCode::ChecksumMismatch),
        ("disconnect", ErrorCode::Disconnected), ("crash", ErrorCode::WorkerExited), ("spoof-code", ErrorCode::ProtocolError),
    ] {
        let mut w = Worker::spawn(&sim(fault), fast()).await.unwrap();
        assert_eq!(code_of(read(&mut w).await).await, want, "{fault}");
    }
}

#[tokio::test]
async fn hung_worker_times_out_and_is_killed() {
    let limits = Limits { read_timeout: Duration::from_millis(400), ..fast() };
    let mut w = Worker::spawn(&sim("hang"), limits).await.unwrap();
    let started = Instant::now();
    assert_eq!(code_of(read(&mut w).await).await, ErrorCode::Timeout);
    assert!(started.elapsed() < Duration::from_secs(4), "timeout must be bounded: {:?}", started.elapsed());
    assert!(w.is_poisoned());
}

#[tokio::test]
async fn cancellation_stops_a_slow_read_and_keeps_worker_usable() {
    let mut w = Worker::spawn(&sim("slow"), fast()).await.unwrap();
    let token = CancelToken::new();
    let t2 = token.clone();
    tokio::spawn(async move { tokio::time::sleep(Duration::from_millis(300)).await; t2.cancel(); });
    let started = Instant::now();
    let mut events = 0;
    let r = w.read_image("sim://0", "SIM-UV1", Some(4096), &token, &mut |_| events += 1).await;
    assert_eq!(r.unwrap_err().code, ErrorCode::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(events < 16);
    assert!(!w.is_poisoned(), "a worker that acknowledges cancel can continue");
    assert!(w.probe().await.unwrap().installed);
}

#[tokio::test]
async fn cancelling_a_hung_worker_kills_it_after_the_grace_period() {
    let mut w = Worker::spawn(&sim("hang"), fast()).await.unwrap();
    let token = CancelToken::new();
    token.cancel();
    let started = Instant::now();
    assert_eq!(code_of(w.read_image("sim://0", "SIM-UV1", None, &token, &mut |_| {}).await).await, ErrorCode::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(3));
    assert!(w.is_poisoned());
}

#[tokio::test]
async fn invalid_dmr_ids_in_decoded_data_are_rejected() {
    let mut w = Worker::spawn(&sim("invalid-dmr"), fast()).await.unwrap();
    let img = read(&mut w).await.unwrap();
    let err = w.decode("SIM-UV1", &img.image).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::InvalidProfile);
    assert!(err.details.unwrap()["codes"].as_array().unwrap().iter().any(|c| c == "dmr.contact-id"));
}

#[tokio::test]
async fn stderr_flood_does_not_deadlock_and_is_bounded() {
    let mut w = Worker::spawn(&sim("stderr-flood"), fast()).await.unwrap();
    read(&mut w).await.unwrap();
    assert!(w.stderr_tail().len() <= Limits::default().stderr_tail_bytes);
}

#[tokio::test]
async fn missing_backend_is_not_installed() {
    let spec = WorkerSpec { program: "/nonexistent/squawk-adapter".into(), args: vec![], env: vec![] };
    assert_eq!(code_of(Worker::spawn(&spec, fast()).await).await, ErrorCode::NotInstalled);
}

const HELLO_OK: &str = r#"{"contractVersion":1,"adapter":{"id":"t","name":"t","version":"0"},"upstream":{"name":"none","version":null,"license":"GPL-3.0-only"},"methods":["hello","probe"]}"#;

#[tokio::test]
async fn worker_advertising_write_method_is_refused() {
    let code = r#"import sys,json
for line in sys.stdin:
    m=json.loads(line)
    print(json.dumps({"v":1,"id":m["id"],"ok":True,"result":{"contractVersion":1,"adapter":{"id":"t","name":"t","version":"0"},"upstream":{"name":"x","version":None,"license":"x"},"methods":["hello","write"]}}),flush=True)"#;
    assert_eq!(code_of(Worker::spawn(&inline(code), fast()).await).await, ErrorCode::PolicyViolation);
}

#[tokio::test]
async fn environment_is_scrubbed() {
    let code = format!(r#"import sys,json,os
for line in sys.stdin:
    m=json.loads(line)
    if m["method"]=="hello": print(json.dumps({{"v":1,"id":m["id"],"ok":True,"result":json.loads(r'''{HELLO_OK}''')}}),flush=True)
    else: print(json.dumps({{"v":1,"id":m["id"],"ok":True,"result":{{"installed":True,"version":",".join(sorted(os.environ))}}}}),flush=True)"#);
    let mut w = Worker::spawn(&inline(&code), fast()).await.unwrap();
    let keys = w.probe().await.unwrap().version.unwrap();
    for leaked in ["HOME", "USER", "SSH_AUTH_SOCK", "CARGO_MANIFEST_DIR"] { assert!(!keys.split(',').any(|k| k == leaked), "{leaked} leaked: {keys}"); }
}

#[tokio::test]
async fn malformed_events_and_mixed_envelopes_are_protocol_errors() {
    for bad in [
        r#"{"v":1,"id":ID,"event":"progress","data":{"done":5,"total":2}}"#,
        r#"{"v":1,"id":ID,"event":"progress","data":{"done":1,"total":2,"x":1}}"#,
        r#"{"v":1,"id":ID,"event":"shell","data":{}}"#,
        r#"{"v":1,"id":ID,"ok":true,"result":{"installed":true},"error":{"code":"INTERNAL","message":"x"}}"#,
        r#"{"v":1,"id":ID,"ok":true,"result":[1,2]}"#,
        r#"{"v":2,"id":ID,"ok":true,"result":{"installed":true}}"#,
    ] {
        let code = format!(r#"import sys,json
for line in sys.stdin:
    m=json.loads(line)
    if m["method"]=="hello": print(json.dumps({{"v":1,"id":m["id"],"ok":True,"result":json.loads(r'''{HELLO_OK}''')}}),flush=True)
    else: print('{}'.replace('ID', json.dumps(m["id"])),flush=True)"#, bad.replace('\'', "\\'"));
        let mut w = Worker::spawn(&inline(&code), fast()).await.unwrap();
        assert_eq!(code_of(w.probe().await).await, ErrorCode::ProtocolError, "{bad}");
    }
}

#[tokio::test]
async fn read_timeout_is_inactivity_based_while_progress_flows() {
    // 16 chunks x 200 ms = ~3.2 s total, but progress every 200 ms: a 2 s inactivity
    // timeout must not fire (live-mode radios legitimately take minutes). The window is 10x
    // the progress interval so a loaded machine (parallel test workers) cannot trip it.
    let limits = Limits { read_timeout: Duration::from_secs(2), ..fast() };
    let mut w = Worker::spawn(&sim("slow"), limits).await.unwrap();
    let started = Instant::now();
    let img = w.read_image("sim://0", "SIM-UV1", Some(4096), &CancelToken::new(), &mut |_| {}).await.unwrap();
    assert_eq!(img.image.len(), 4096);
    assert!(started.elapsed() > Duration::from_secs(2), "the read really outlived the 2 s window");
}

#[tokio::test]
async fn read_hard_cap_applies_even_with_progress() {
    let limits = Limits { read_timeout: Duration::from_secs(5), read_hard_cap: Duration::from_millis(700), ..fast() };
    let mut w = Worker::spawn(&sim("slow"), limits).await.unwrap();
    let started = Instant::now();
    assert_eq!(code_of(read(&mut w).await).await, ErrorCode::Timeout);
    assert!(started.elapsed() < Duration::from_secs(3));
}


// ---- contract v3 (QDMR entity views, encode_profile) ------------------------------------

/// A contract v3 worker whose decode/encode_profile answers are supplied by the test.
fn v3_worker(memories_json: &str, image: &[u8]) -> WorkerSpec {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD.encode(image);
    let sha = crate::util::sha256_hex(image);
    let code = format!(r#"import sys,json
MEM=json.loads(r'''{memories_json}''')
PROFILE={{"schemaVersion":3,"id":"p","name":"P","revision":1,"targetRadioModel":None,"channels":[],"contacts":[],"zones":[],"radioIds":[],"groupLists":[],"updatedAt":"2026-11-20T00:00:00.000Z"}}
for line in sys.stdin:
    m=json.loads(line)
    if m["method"]=="hello": r={{"contractVersion":3,"adapter":{{"id":"t","name":"t","version":"0"}},"upstream":{{"name":"x","version":None,"license":"x"}},"methods":["hello","decode","encode_profile"]}}
    elif m["method"]=="decode": r={{"profile":PROFILE,"opaque":{{}},"memories":MEM,"unmapped":[]}}
    elif m["method"]=="encode_profile":
        assert m["params"]["profile"]["schemaVersion"]==3
        r={{"imageB64":"{b64}","size":{size},"sha256":"{sha}","memories":MEM,"messages":[{{"number":-1,"level":"warning","text":"drift"}}]}}
    print(json.dumps({{"v":1,"id":m["id"],"ok":True,"result":r}}),flush=True)"#, size = image.len());
    inline(&code)
}

fn empty_v3_profile() -> crate::profile::RadioProfile {
    crate::profile::parse_profile_value(serde_json::json!({"schemaVersion":3,"id":"p","name":"P","revision":1,"targetRadioModel":null,"channels":[],"contacts":[],"zones":[],"radioIds":[],"groupLists":[],"updatedAt":"2026-11-20T00:00:00.000Z"})).unwrap()
}

#[tokio::test]
async fn v3_worker_entity_views_and_encode_profile_are_verified() {
    let views = r#"[{"key":"settings:","kind":"settings","id":"","data":{"intro":"x"}},{"key":"channel:ch1","kind":"channel","id":"ch1","data":{"dmr":{"id":"ch1"}}}]"#;
    let mut w = Worker::spawn(&v3_worker(views, b"codeplug-bytes"), fast()).await.unwrap();
    assert_eq!(w.contract(), 3);
    let d = w.decode("qdmr:gd77", b"base").await.unwrap();
    assert_eq!(d.memories.len(), 2);
    let e = w.encode_profile("qdmr:gd77", b"base", &empty_v3_profile()).await.unwrap();
    assert_eq!(e.image, b"codeplug-bytes");
    assert_eq!((e.messages[0].number, e.messages[0].level.as_str()), (-1, "warning"));
}

#[tokio::test]
async fn v3_worker_with_malformed_entity_views_is_poisoned() {
    for bad in [
        r#"[{"key":"a","kind":"x","id":"a","data":1},{"key":"a","kind":"x","id":"a","data":2}]"#, // duplicate key
        r#"[{"number":1}]"#,                                                                       // v1/v2 identity on a v3 worker
        r#"[{"key":"","kind":"x","id":"","data":1}]"#,                                             // empty key
        r#"[{"key":"a","kind":"x","id":"a"}]"#,                                                    // missing data
        r#"[{"key":"a","kind":"x","id":"a","data":1,"extra":true}]"#,                              // unknown field
    ] {
        let mut w = Worker::spawn(&v3_worker(bad, b"x"), fast()).await.unwrap();
        assert_eq!(code_of(w.decode("qdmr:gd77", b"base").await).await, ErrorCode::ProtocolError, "{bad}");
        assert!(w.is_poisoned());
    }
}

#[tokio::test]
async fn encode_profile_needs_contract_v3_and_cannot_be_advertised_earlier() {
    let mut w = Worker::spawn(&sim("none"), fast()).await.unwrap();
    assert_eq!(code_of(w.encode_profile("SIM-UV1", b"base", &empty_v3_profile()).await).await, ErrorCode::UnsupportedContract);
    assert!(!w.is_poisoned(), "refused before anything was sent");
    let code = r#"import sys,json
for line in sys.stdin:
    m=json.loads(line)
    print(json.dumps({"v":1,"id":m["id"],"ok":True,"result":{"contractVersion":2,"adapter":{"id":"t","name":"t","version":"0"},"upstream":{"name":"x","version":None,"license":"x"},"methods":["hello","encode_profile"]}}),flush=True)"#;
    assert_eq!(code_of(Worker::spawn(&inline(code), fast()).await).await, ErrorCode::PolicyViolation);
}

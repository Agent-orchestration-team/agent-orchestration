use agent_orchestration_lib::sidecar::{
    MAX_FRAME_BYTES, SidecarConfig, SidecarError, SidecarManager, StepStatusEvent,
};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::Duration,
};

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(0);
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "agent-workspace-{prefix}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn node_bin() -> OsString {
    std::env::var_os("AGENT_NODE_PATH")
        .filter(|path| !path.is_empty())
        .unwrap_or_else(|| "node".into())
}

fn project_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("desktop manifest must be in apps/desktop/src-tauri")
}

fn mock_node_config(script: &str) -> SidecarConfig {
    SidecarConfig {
        command: node_bin(),
        args: vec!["-e".into(), script.into()],
        cwd: None,
        runtime_db: None,
        ready_timeout: Duration::from_secs(5),
        request_timeout: Duration::from_secs(5),
    }
}

#[test]
fn oversized_outbound_request_fails_without_spawning() {
    let manager = SidecarManager::with_config(mock_node_config("process.exit(1)"));
    let huge = json!({ "goal": "a".repeat(MAX_FRAME_BYTES) });
    assert_eq!(
        manager.request("run.start", huge),
        Err(SidecarError::FrameTooLarge)
    );
    assert_eq!(manager.spawn_count(), 0);
}

#[test]
fn reuses_single_sidecar_and_matches_out_of_order_request_ids() {
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let held = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list', 'run.get'] }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.requestId === 'slow') {
          held = msg;
        } else {
          process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'event', requestId: msg.requestId, event: 'step.status', stepId: 'plan', status: 'Running' }) + '\n');
          process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: { order: 'first', id: msg.requestId } }) + '\n');
          if (held) {
            process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: held.requestId, ok: true, data: { order: 'second', id: held.requestId } }) + '\n');
            held = null;
          }
        }
      });
    "#;
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(script)));
    let events = Arc::new(Mutex::new(Vec::<StepStatusEvent>::new()));
    let events_ref = Arc::clone(&events);
    manager.set_event_sink(Some(Arc::new(move |ev| {
        events_ref.lock().unwrap().push(ev);
    })));

    let slow_mgr = Arc::clone(&manager);
    let t_slow = thread::spawn(move || slow_mgr.request_with_id("slow", "run.list", json!({})));
    // Give the slow request a moment to reach the child before sending the fast one.
    thread::sleep(Duration::from_millis(120));
    let fast_res = manager
        .request_with_id(
            "fast",
            "run.get",
            json!({ "runId": "00000000-0000-4000-8000-000000000000" }),
        )
        .unwrap();
    let slow_res = t_slow.join().unwrap().unwrap();

    assert_eq!(fast_res, json!({ "order": "first", "id": "fast" }));
    assert_eq!(slow_res, json!({ "order": "second", "id": "slow" }));
    assert_eq!(manager.spawn_count(), 1);
    assert_eq!(
        *events.lock().unwrap(),
        vec![StepStatusEvent {
            request_id: "fast".into(),
            step_id: "plan".into(),
            status: "Running".into(),
        }]
    );
    manager.shutdown();
}

#[test]
fn rejects_wrong_ready_protocol_version() {
    let script =
        r#"process.stdout.write(JSON.stringify({ protocolVersion: 2, type: 'ready', methods: [] }) + '\n');"#;
    let manager = SidecarManager::with_config(mock_node_config(script));
    let err = manager.request("run.list", json!({})).unwrap_err();
    assert!(
        matches!(err, SidecarError::InvalidProtocol(_)),
        "got {err:?}"
    );
}

#[test]
fn oversized_and_malformed_inbound_lines_error_and_respawn() {
    let dir = TempDir::new("sidecar-bad-frame");
    let flag = dir.path().join("seen");
    let flag_js = serde_json::to_string(&flag.to_string_lossy().into_owned()).unwrap();
    let script = format!(
        r#"
        const fs = require('fs');
        const readline = require('readline');
        const flag = {flag_js};
        const first = !fs.existsSync(flag);
        fs.writeFileSync(flag, '1');
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['run.list'] }}) + '\n');
        readline.createInterface({{ input: process.stdin }}).on('line', (line) => {{
          const msg = JSON.parse(line);
          if (first) {{
            process.stdout.write('a'.repeat(70000) + '\n');
          }} else {{
            process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: {{ recovered: true }} }}) + '\n');
          }}
        }});
        "#
    );
    let manager = SidecarManager::with_config(mock_node_config(&script));
    assert_eq!(
        manager.request("run.list", json!({})),
        Err(SidecarError::FrameTooLarge)
    );
    assert_eq!(
        manager.request("run.list", json!({})).unwrap(),
        json!({ "recovered": true })
    );
    assert_eq!(manager.spawn_count(), 2);
    manager.shutdown();

    let dir2 = TempDir::new("sidecar-bad-json");
    let flag2 = dir2.path().join("seen");
    let flag2_js = serde_json::to_string(&flag2.to_string_lossy().into_owned()).unwrap();
    let bad_json_script = format!(
        r#"
        const fs = require('fs');
        const readline = require('readline');
        const flag = {flag2_js};
        const first = !fs.existsSync(flag);
        fs.writeFileSync(flag, '1');
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['run.list'] }}) + '\n');
        readline.createInterface({{ input: process.stdin }}).on('line', (line) => {{
          const msg = JSON.parse(line);
          if (first) {{
            process.stdout.write('not-valid-json\n');
          }} else {{
            process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: {{ recovered: true }} }}) + '\n');
          }}
        }});
        "#
    );
    let manager2 = SidecarManager::with_config(mock_node_config(&bad_json_script));
    assert_eq!(
        manager2.request("run.list", json!({})),
        Err(SidecarError::InvalidJson)
    );
    assert_eq!(
        manager2.request("run.list", json!({})).unwrap(),
        json!({ "recovered": true })
    );
    assert_eq!(manager2.spawn_count(), 2);
    manager2.shutdown();
}

#[test]
fn abnormal_exit_fails_pending_and_respawns_on_next_request() {
    let dir = TempDir::new("sidecar-crash");
    let flag = dir.path().join("crashed");
    let flag_js = serde_json::to_string(&flag.to_string_lossy().into_owned()).unwrap();
    let script = format!(
        r#"
        const fs = require('fs');
        const readline = require('readline');
        const flag = {flag_js};
        const shouldCrash = !fs.existsSync(flag);
        fs.writeFileSync(flag, '1');
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['run.list'] }}) + '\n');
        readline.createInterface({{ input: process.stdin }}).on('line', (line) => {{
          const msg = JSON.parse(line);
          if (shouldCrash) {{
            setTimeout(() => process.exit(1), 50);
          }} else {{
            process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: {{ ok: true }} }}) + '\n');
          }}
        }});
        "#
    );
    let manager = SidecarManager::with_config(mock_node_config(&script));
    assert_eq!(
        manager.request("run.list", json!({})),
        Err(SidecarError::ProcessExited)
    );
    assert_eq!(
        manager.request("run.list", json!({})).unwrap(),
        json!({ "ok": true })
    );
    assert_eq!(manager.spawn_count(), 2);
    manager.shutdown();
    assert_eq!(
        manager.request("run.list", json!({})),
        Err(SidecarError::Shutdown)
    );
}

#[test]
fn real_sidecar_demo_run_start_roundtrip() {
    let dir = TempDir::new("sidecar-real-demo");
    let db_path = dir.path().join("runtime/agent-runtime.sqlite");
    let workflow_path = project_root().join("packages/agent-runtime/workflows/content-tools.json");
    let workflow: Value =
        serde_json::from_str(&std::fs::read_to_string(workflow_path).unwrap()).unwrap();

    let config = SidecarConfig {
        command: node_bin(),
        args: vec![
            "--env-file-if-exists=.env".into(),
            "--import".into(),
            "tsx".into(),
            "src/ipc/sidecar.ts".into(),
        ],
        cwd: Some(project_root().join("packages/agent-runtime")),
        runtime_db: Some(db_path.clone()),
        ready_timeout: Duration::from_secs(20),
        request_timeout: Duration::from_secs(30),
    };

    let events = Arc::new(Mutex::new(Vec::<StepStatusEvent>::new()));
    let events_ref = Arc::clone(&events);
    let manager = SidecarManager::with_config(config);
    manager.set_event_sink(Some(Arc::new(move |ev| {
        events_ref.lock().unwrap().push(ev);
    })));

    let started = manager
        .request_with_id(
            "kan19-demo-start",
            "run.start",
            json!({
                "mode": "demo",
                "goal": "KAN-19 Rust sidecar 연결 검증",
                "workflow": workflow,
            }),
        )
        .expect("run.start (mode: demo) should succeed");

    let run_id = started["run"]["runId"]
        .as_str()
        .expect("runId should be a string");
    assert_eq!(started["run"]["status"], "Completed");
    assert_eq!(manager.spawn_count(), 1);
    assert!(db_path.exists(), "AGENT_RUNTIME_DB file should be created");

    let fetched = manager
        .request_with_id("kan19-demo-get", "run.get", json!({ "runId": run_id }))
        .expect("run.get should succeed on the same sidecar");
    assert_eq!(fetched["run"]["runId"], run_id);
    assert_eq!(fetched["run"]["status"], "Completed");
    assert_eq!(manager.spawn_count(), 1);

    let captured = events.lock().unwrap();
    assert_eq!(captured.len(), 6);
    assert!(captured.iter().all(|e| e.request_id == "kan19-demo-start"));

    manager.shutdown();
}

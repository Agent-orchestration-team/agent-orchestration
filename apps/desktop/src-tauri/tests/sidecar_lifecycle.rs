use agent_orchestration_lib::sidecar::{
    AUTO_REQUEST_ID_PREFIX, DEFAULT_MAX_REQUESTS_PER_SESSION, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES,
    SidecarConfig, SidecarError, SidecarManager, StepStatusEvent,
};
use serde_json::{Map, Value, json};
use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, mpsc,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant},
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
        desktop_tasks_dir: None,
        ready_timeout: Duration::from_secs(5),
        request_timeout: Duration::from_secs(5),
        max_requests_per_session: DEFAULT_MAX_REQUESTS_PER_SESSION,
    }
}

#[test]
fn oversized_outbound_request_fails_without_spawning() {
    let manager = SidecarManager::with_config(mock_node_config("process.exit(1)"));
    let huge = json!({ "goal": "a".repeat(MAX_REQUEST_BYTES) });
    assert_eq!(
        manager.request("run.start", huge),
        Err(SidecarError::FrameTooLarge)
    );
    assert_eq!(manager.spawn_count(), 0);
}

#[test]
fn reuses_single_sidecar_and_matches_out_of_order_request_ids_with_signal_sync() {
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let held = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list', 'run.get'] }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.requestId === 'slow') {
          held = msg;
          process.stdout.write(JSON.stringify({
            protocolVersion: 1, type: 'event', requestId: msg.requestId,
            event: 'step.status', stepId: 'plan', status: 'Running',
            runId: 'run-sync', sequence: 1, reason: 'queued', reused: false, customFlag: 'ok'
          }) + '\n');
        } else {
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
    let (held_tx, held_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "slow" && ev.step_id == "plan" && ev.status == "Running" {
            let _ = held_tx.send(());
        }
        events_ref.lock().unwrap().push(ev);
    })));

    let slow_mgr = Arc::clone(&manager);
    let t_slow = thread::spawn(move || slow_mgr.request_with_id("slow", "run.list", json!({})));
    held_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("slow request should signal readiness via step.status event");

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
    let mut extra = Map::new();
    extra.insert("customFlag".into(), json!("ok"));
    assert_eq!(
        *events.lock().unwrap(),
        vec![StepStatusEvent {
            request_id: "slow".into(),
            step_id: "plan".into(),
            status: "Running".into(),
            run_id: Some("run-sync".into()),
            sequence: Some(1),
            reason: Some("queued".into()),
            reused: Some(false),
            extra,
        }]
    );
    manager.shutdown();
}

#[test]
fn allows_methods_from_ready_and_rejects_unadvertised_methods() {
    let script = r#"
      const readline = require('readline');
      process.stdout.write(JSON.stringify({
        protocolVersion: 1,
        type: 'ready',
        methods: ['task.run', 'task.resume', 'task.resumePlan']
      }) + '\n');
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line);
        process.stdout.write(JSON.stringify({
          protocolVersion: 1,
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          data: { method: msg.method }
        }) + '\n');
      });
    "#;
    let manager = SidecarManager::with_config(mock_node_config(script));
    for method in ["task.run", "task.resume", "task.resumePlan"] {
        let res = manager.request(method, json!({})).unwrap();
        assert_eq!(res["method"], method);
    }
    let err = manager.request("unknown.method", json!({})).unwrap_err();
    assert!(
        matches!(err, SidecarError::InvalidRequest(_)),
        "expected InvalidRequest for unadvertised method, got {err:?}"
    );
    assert_eq!(manager.spawn_count(), 1);
    manager.shutdown();
}

#[test]
fn large_demo_response_167714_bytes_succeeds_alongside_concurrent_request() {
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let held = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.start', 'run.get'] }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.requestId === 'waiter') {
          held = msg;
          process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'event', requestId: 'waiter', event: 'step.status', stepId: 'plan', status: 'Running' }) + '\n');
        } else {
          const base = { protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: { blob: '' } };
          const pad = 167714 - Buffer.byteLength(JSON.stringify(base));
          base.data.blob = 'x'.repeat(pad);
          process.stdout.write(JSON.stringify(base) + '\n');
          if (held) {
            process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: held.requestId, ok: true, data: { ok: true } }) + '\n');
            held = null;
          }
        }
      });
    "#;
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(script)));
    let (ready_tx, ready_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "waiter" {
            let _ = ready_tx.send(());
        }
    })));

    let waiter_mgr = Arc::clone(&manager);
    let t_waiter = thread::spawn(move || waiter_mgr.request_with_id("waiter", "run.get", json!({})));
    ready_rx.recv_timeout(Duration::from_secs(5)).unwrap();

    let big = manager.request_with_id("big", "run.start", json!({})).unwrap();
    assert!(big["blob"].as_str().unwrap().len() > 160_000);
    assert_eq!(t_waiter.join().unwrap().unwrap(), json!({ "ok": true }));
    assert_eq!(manager.spawn_count(), 1);
    manager.shutdown();
}

#[test]
fn duplicate_inflight_request_id_is_rejected_without_dropping_original() {
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let held = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list', 'run.get'] }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.requestId === 'dup-1' && !held) {
          held = msg;
          process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'event', requestId: 'dup-1', event: 'step.status', stepId: 'plan', status: 'Running' }) + '\n');
        } else if (msg.requestId === 'release') {
          process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: { released: true } }) + '\n');
          if (held) {
            process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: held.requestId, ok: true, data: { original: true } }) + '\n');
            held = null;
          }
        }
      });
    "#;
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(script)));
    let (held_tx, held_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "dup-1" {
            let _ = held_tx.send(());
        }
    })));

    let orig_mgr = Arc::clone(&manager);
    let t_orig = thread::spawn(move || orig_mgr.request_with_id("dup-1", "run.list", json!({})));
    held_rx.recv_timeout(Duration::from_secs(5)).unwrap();

    let dup_err = manager
        .request_with_id("dup-1", "run.get", json!({}))
        .unwrap_err();
    assert!(matches!(dup_err, SidecarError::InvalidRequest(_)), "got {dup_err:?}");

    assert_eq!(
        manager.request_with_id("release", "run.get", json!({})).unwrap(),
        json!({ "released": true })
    );
    assert_eq!(t_orig.join().unwrap().unwrap(), json!({ "original": true }));
    manager.shutdown();
}

#[test]
fn recycles_session_before_max_requests_per_session() {
    let script = r#"
      const readline = require('readline');
      const pid = process.pid;
      let count = 0;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list'] }) + '\n');
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line);
        count += 1;
        process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true, data: { pid, count } }) + '\n');
      });
    "#;
    let mut cfg = mock_node_config(script);
    cfg.max_requests_per_session = 3;
    let manager = SidecarManager::with_config(cfg);

    let r1 = manager.request("run.list", json!({})).unwrap();
    let r2 = manager.request("run.list", json!({})).unwrap();
    let r3 = manager.request("run.list", json!({})).unwrap();
    assert_eq!(r1["pid"], r2["pid"]);
    assert_eq!(r2["pid"], r3["pid"]);
    assert_eq!(r3["count"], 3);
    assert_eq!(manager.spawn_count(), 1);

    let r4 = manager.request("run.list", json!({})).unwrap();
    assert_ne!(r4["pid"], r1["pid"]);
    assert_eq!(r4["count"], 1);
    assert_eq!(manager.spawn_count(), 2);
    manager.shutdown();
}

#[test]
fn passes_agent_desktop_tasks_dir_and_creates_directory() {
    let dir = TempDir::new("sidecar-tasks-env");
    let tasks_dir = dir.path().join("desktop-tasks");
    let script = r#"
      const readline = require('readline');
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list'] }) + '\n');
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const msg = JSON.parse(line);
        process.stdout.write(JSON.stringify({
          protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: true,
          data: { tasksDir: process.env.AGENT_DESKTOP_TASKS_DIR || null }
        }) + '\n');
      });
    "#;
    let mut cfg = mock_node_config(script);
    cfg.desktop_tasks_dir = Some(tasks_dir.clone());
    let manager = SidecarManager::with_config(cfg);
    let res = manager.request("run.list", json!({})).unwrap();
    assert!(tasks_dir.exists(), "AGENT_DESKTOP_TASKS_DIR should be created before spawn");
    assert_eq!(res["tasksDir"], tasks_dir.to_string_lossy().as_ref());
    manager.shutdown();
}

#[test]
fn unread_stdin_is_covered_by_deadline_and_shutdown_does_not_block() {
    let script = r#"
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.start'] }) + '\n');
      setInterval(() => {}, 1000);
    "#;
    let mut cfg = mock_node_config(script);
    cfg.request_timeout = Duration::from_millis(200);
    let manager = SidecarManager::with_config(cfg);
    let start = Instant::now();
    let err = manager
        .request("run.start", json!({ "goal": "a".repeat(250_000) }))
        .unwrap_err();
    assert_eq!(err, SidecarError::Timeout);
    assert!(
        start.elapsed() < Duration::from_secs(3),
        "blocked stdin write should hit deadline promptly, took {:?}",
        start.elapsed()
    );
    let shutdown_start = Instant::now();
    manager.shutdown();
    assert!(shutdown_start.elapsed() < Duration::from_secs(1));
}

#[test]
fn shutdown_aborts_pending_ready_without_waiting_full_timeout() {
    let script = r#"setInterval(() => {}, 1000);"#;
    let mut cfg = mock_node_config(script);
    cfg.ready_timeout = Duration::from_secs(15);
    let manager = Arc::new(SidecarManager::with_config(cfg));
    let mgr_clone = Arc::clone(&manager);
    let t = thread::spawn(move || mgr_clone.request("run.list", json!({})));
    thread::sleep(Duration::from_millis(100));
    let start = Instant::now();
    manager.shutdown();
    assert_eq!(t.join().unwrap(), Err(SidecarError::Shutdown));
    assert!(
        start.elapsed() < Duration::from_secs(2),
        "shutdown should abort waiting ready quickly, took {:?}",
        start.elapsed()
    );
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
    let over_response = MAX_RESPONSE_BYTES + 10;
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
            process.stdout.write('a'.repeat({over_response}) + '\n');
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
    let tasks_dir = dir.path().join("desktop-tasks");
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
        desktop_tasks_dir: Some(tasks_dir.clone()),
        ready_timeout: Duration::from_secs(20),
        request_timeout: Duration::from_secs(30),
        max_requests_per_session: DEFAULT_MAX_REQUESTS_PER_SESSION,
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
    assert!(tasks_dir.exists(), "AGENT_DESKTOP_TASKS_DIR should be created");

    let fetched = manager
        .request_with_id("kan19-demo-get", "run.get", json!({ "runId": run_id }))
        .expect("run.get should succeed on the same sidecar");
    assert_eq!(fetched["run"]["runId"], run_id);
    assert_eq!(fetched["run"]["status"], "Completed");
    assert_eq!(manager.spawn_count(), 1);

    let captured = events.lock().unwrap();
    let sequence: Vec<(&str, &str, &str)> = captured
        .iter()
        .map(|e| (e.request_id.as_str(), e.step_id.as_str(), e.status.as_str()))
        .collect();
    assert_eq!(
        sequence,
        vec![
            ("kan19-demo-start", "plan", "Running"),
            ("kan19-demo-start", "plan", "Completed"),
            ("kan19-demo-start", "draft", "Running"),
            ("kan19-demo-start", "draft", "Completed"),
            ("kan19-demo-start", "review", "Running"),
            ("kan19-demo-start", "review", "Completed"),
        ]
    );

    manager.shutdown();
}

#[test]
fn idle_cancel_rejects_without_spawning_and_validates_id() {
    let manager = SidecarManager::with_config(mock_node_config("process.exit(1)"));
    assert_eq!(manager.cancel_run(None), Err(SidecarError::NotRunning));
    assert_eq!(
        manager.cancel_run(Some("missing-run".into())),
        Err(SidecarError::NotRunning)
    );
    assert!(matches!(
        manager.cancel_run(Some("bad id!".into())),
        Err(SidecarError::InvalidRequest(_))
    ));
    assert_eq!(manager.spawn_count(), 0);
    assert_eq!(manager.active_request_id(), None);
}

fn create_real_demo_plan(tasks_dir: &Path, request: &str) -> String {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = Command::new(node_bin())
        .args(["--env-file-if-exists=.env", "--import", "tsx", "src/task/desktop-cli.ts"])
        .current_dir(project_root().join("packages/agent-runtime"))
        .env("AGENT_DESKTOP_TASKS_DIR", tasks_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn desktop-cli to create demo plan");
    let body = serde_json::to_vec(&json!({
        "action": "plan",
        "request": request,
        "mode": "demo",
    }))
    .unwrap();
    child.stdin.take().unwrap().write_all(&body).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "desktop-cli plan failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(reply["mode"], "demo");
    assert_eq!(reply["status"], "draft");
    reply["taskId"].as_str().unwrap().to_owned()
}

#[test]
fn cancel_active_run_transitions_state_blocks_busy_and_allows_next_run() {
    let task_id = "550e8400-e29b-41d4-a716-446655440001";
    let script = format!(
        r#"
      const readline = require('readline');
      const rl = readline.createInterface({{ input: process.stdin }});
      const taskId = '{task_id}';
      let activeId = null;
      const seen = new Set();
      process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['task.run', 'run.cancel'] }}) + '\n');
      const emit = (requestId, stepId, status, extra = {{}}) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'event', requestId, event: 'step.status', stepId, status, ...extra }}) + '\n');
      const reply = (requestId, data) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId, ok: true, data }}) + '\n');
      const fail = (requestId, code, message) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId, ok: false, error: {{ code, message }} }}) + '\n');
      rl.on('line', (line) => {{
        const msg = JSON.parse(line);
        if (seen.has(msg.requestId)) {{
          fail(msg.requestId, 'DUPLICATE_REQUEST', 'duplicate requestId');
          return;
        }}
        seen.add(msg.requestId);
        if (msg.method === 'task.run' && msg.requestId === 'run-1') {{
          activeId = msg.requestId;
          emit(activeId, 'summarize', 'Running');
        }} else if (msg.method === 'run.cancel') {{
          if (activeId && msg.params.targetRequestId === activeId) {{
            const target = activeId;
            activeId = null;
            reply(msg.requestId, {{ targetRequestId: target, accepted: true }});
            emit(target, 'summarize', 'Cancelled');
            emit(target, 'compare', 'Skipped', {{ reason: 'cancelled' }});
            reply(target, {{
              artifacts: [],
              taskId,
              runId: '00000000-0000-4000-8000-000000000001',
              mode: 'demo',
              status: 'cancelled',
              markdown: '',
              draft: null,
              review: null,
              error: 'CANCELLED',
              issues: [],
              recordPath: '/tmp/desktop-tasks/' + taskId + '/runs/00000000-0000-4000-8000-000000000001/execution.json',
            }});
          }} else {{
            fail(msg.requestId, 'NOT_RUNNING', 'not running');
          }}
        }} else if (msg.method === 'task.run' && msg.requestId === 'run-2') {{
          emit(msg.requestId, 'summarize', 'Running');
          emit(msg.requestId, 'summarize', 'Completed');
          reply(msg.requestId, {{
            artifacts: [],
            taskId,
            runId: '00000000-0000-4000-8000-000000000002',
            mode: 'demo',
            status: 'completed',
            markdown: '# done',
            draft: null,
            review: null,
            error: null,
            issues: [],
            recordPath: '/tmp/desktop-tasks/' + taskId + '/runs/00000000-0000-4000-8000-000000000002/execution.json',
          }});
        }}
      }});
    "#
    );
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(&script)));
    let events = Arc::new(Mutex::new(Vec::<StepStatusEvent>::new()));
    let events_ref = Arc::clone(&events);
    let (started_tx, started_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "run-1" && ev.step_id == "summarize" && ev.status == "Running" {
            let _ = started_tx.send(());
        }
        events_ref.lock().unwrap().push(ev);
    })));

    let run1_mgr = Arc::clone(&manager);
    let t_run1 = thread::spawn(move || {
        run1_mgr.start_run(Some("run-1".into()), task_id, json!({}))
    });

    started_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("run-1 should emit summarize Running");
    assert_eq!(manager.active_request_id().as_deref(), Some("run-1"));
    assert_eq!(
        manager.start_run(Some("run-busy".into()), task_id, json!({})),
        Err(SidecarError::Busy)
    );
    assert_eq!(
        manager.cancel_run(Some("other-run".into())).unwrap_err().code(),
        "NOT_RUNNING"
    );

    let cancel_res = manager.cancel_run(Some("run-1".into())).unwrap();
    assert_eq!(
        cancel_res,
        json!({ "targetRequestId": "run-1", "accepted": true })
    );

    let (id1, data1) = t_run1.join().unwrap().unwrap();
    assert_eq!(id1, "run-1");
    assert_eq!(data1["status"], "cancelled");
    assert_eq!(data1["error"], "CANCELLED");
    assert_eq!(manager.active_request_id(), None);
    assert_eq!(
        manager.cancel_run(Some("run-1".into())).unwrap_err().code(),
        "NOT_RUNNING"
    );

    let (id2, data2) = manager
        .start_run(Some("run-2".into()), task_id, json!({}))
        .unwrap();
    assert_eq!(id2, "run-2");
    assert_eq!(data2["status"], "completed");
    assert_eq!(manager.active_request_id(), None);
    assert_eq!(manager.spawn_count(), 1);

    let captured = events.lock().unwrap();
    let sequence: Vec<(&str, &str, &str)> = captured
        .iter()
        .map(|e| (e.request_id.as_str(), e.step_id.as_str(), e.status.as_str()))
        .collect();
    assert_eq!(
        sequence,
        vec![
            ("run-1", "summarize", "Running"),
            ("run-1", "summarize", "Cancelled"),
            ("run-1", "compare", "Skipped"),
            ("run-2", "summarize", "Running"),
            ("run-2", "summarize", "Completed"),
        ]
    );
    manager.shutdown();
}

#[test]
fn auto_request_id_avoids_caller_collision_and_rejects_reserved_prefix() {
    let task_id = "550e8400-e29b-41d4-a716-446655440002";
    let script = format!(
        r#"
      const readline = require('readline');
      const rl = readline.createInterface({{ input: process.stdin }});
      const taskId = '{task_id}';
      const seen = new Set();
      let heldId = null;
      process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['task.run', 'run.cancel'] }}) + '\n');
      const emit = (requestId, stepId, status) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'event', requestId, event: 'step.status', stepId, status }}) + '\n');
      const reply = (requestId, data) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId, ok: true, data }}) + '\n');
      const fail = (requestId, code, message) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId, ok: false, error: {{ code, message }} }}) + '\n');
      rl.on('line', (line) => {{
        const msg = JSON.parse(line);
        if (seen.has(msg.requestId)) {{
          fail(msg.requestId, 'DUPLICATE_REQUEST', 'duplicate requestId');
          return;
        }}
        seen.add(msg.requestId);
        if (msg.method === 'task.run' && msg.requestId === 'req-1') {{
          heldId = msg.requestId;
          emit(heldId, 'summarize', 'Running');
        }} else if (msg.method === 'run.cancel') {{
          if (heldId && msg.params.targetRequestId === heldId) {{
            const target = heldId;
            heldId = null;
            reply(msg.requestId, {{ targetRequestId: target, accepted: true }});
            reply(target, {{
              artifacts: [],
              taskId,
              runId: '00000000-0000-4000-8000-000000000021',
              mode: 'demo',
              status: 'cancelled',
              markdown: '',
              draft: null,
              review: null,
              error: 'CANCELLED',
              issues: [],
              recordPath: '/tmp/execution.json',
            }});
          }} else {{
            fail(msg.requestId, 'NOT_RUNNING', 'not running');
          }}
        }} else if (msg.method === 'task.run') {{
          reply(msg.requestId, {{
            artifacts: [],
            taskId,
            runId: '00000000-0000-4000-8000-000000000022',
            mode: 'demo',
            status: 'completed',
            markdown: '# ok',
            draft: null,
            review: null,
            error: null,
            issues: [],
            recordPath: '/tmp/execution.json',
          }});
        }}
      }});
    "#
    );
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(&script)));
    assert!(matches!(
        manager.start_run(Some(format!("{AUTO_REQUEST_ID_PREFIX}1")), task_id, json!({})),
        Err(SidecarError::InvalidRequest(_))
    ));
    assert_eq!(manager.spawn_count(), 0);

    let (started_tx, started_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "req-1" && ev.status == "Running" {
            let _ = started_tx.send(());
        }
    })));
    let mgr_clone = Arc::clone(&manager);
    let t = thread::spawn(move || mgr_clone.start_run(Some("req-1".into()), task_id, json!({})));
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();

    // Auto-generated ID for run.cancel uses AUTO_REQUEST_ID_PREFIX and must not collide with req-1.
    let ack = manager.cancel_run(Some("req-1".into())).unwrap();
    assert_eq!(ack, json!({ "targetRequestId": "req-1", "accepted": true }));
    let (id1, res1) = t.join().unwrap().unwrap();
    assert_eq!(id1, "req-1");
    assert_eq!(res1["status"], "cancelled");

    // Subsequent ID-less start_run must not collide with req-1 (no DUPLICATE_REQUEST).
    let (id2, res2) = manager.start_run(None, task_id, json!({})).unwrap();
    assert!(id2.starts_with(AUTO_REQUEST_ID_PREFIX), "unexpected auto id: {id2}");
    assert_eq!(res2["status"], "completed");
    manager.shutdown();
}

#[test]
fn cancel_after_timeout_forwards_to_runtime_and_follows_response() {
    let task_id = "550e8400-e29b-41d4-a716-446655440003";
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let heldId = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.list', 'task.run', 'run.cancel'] }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'run.list') {
          process.stdout.write(JSON.stringify({
            protocolVersion: 1, type: 'response', requestId: msg.requestId,
            ok: true, data: { runs: [] }
          }) + '\n');
        } else if (msg.method === 'task.run') {
          heldId = msg.requestId;
          // Intentionally stay silent past client request_timeout.
        } else if (msg.method === 'run.cancel') {
          if (heldId && msg.params.targetRequestId === heldId) {
            const target = heldId;
            heldId = null;
            process.stdout.write(JSON.stringify({
              protocolVersion: 1, type: 'response', requestId: msg.requestId,
              ok: true, data: { targetRequestId: target, accepted: true }
            }) + '\n');
          } else {
            process.stdout.write(JSON.stringify({
              protocolVersion: 1, type: 'response', requestId: msg.requestId,
              ok: false, error: { code: 'NOT_RUNNING', message: 'runtime says not running' }
            }) + '\n');
          }
        }
      });
    "#;
    let mut cfg = mock_node_config(script);
    // Spawning Node on Windows can exceed 200ms under parallel load; warm up the session first
    // so `request_timeout` expires after `task.run` is actually sent to Runtime.
    cfg.request_timeout = Duration::from_millis(800);
    let manager = SidecarManager::with_config(cfg);
    assert_eq!(manager.request("run.list", json!({})).unwrap(), json!({ "runs": [] }));

    assert_eq!(
        manager.start_run(Some("to-1".into()), task_id, json!({})),
        Err(SidecarError::Timeout)
    );
    assert_eq!(manager.active_request_id(), None);

    // Explicit cancel after TIMEOUT must forward to Runtime instead of returning local NOT_RUNNING.
    let ack = manager.cancel_run(Some("to-1".into())).unwrap();
    assert_eq!(ack, json!({ "targetRequestId": "to-1", "accepted": true }));

    // Subsequent cancel forwards to Runtime and follows Runtime's NOT_RUNNING response.
    let err = manager.cancel_run(Some("to-1".into())).unwrap_err();
    assert_eq!(
        err,
        SidecarError::Remote {
            code: "NOT_RUNNING".into(),
            message: "runtime says not running".into(),
        }
    );

    // ID-less cancel after a second TIMEOUT also forwards the timed-out request ID.
    assert_eq!(
        manager.start_run(Some("to-2".into()), task_id, json!({})),
        Err(SidecarError::Timeout)
    );
    let ack2 = manager.cancel_run(None).unwrap();
    assert_eq!(ack2, json!({ "targetRequestId": "to-2", "accepted": true }));
    manager.shutdown();
}

#[test]
fn cancel_during_sidecar_startup_returns_not_running_and_allows_retry() {
    let task_id = "550e8400-e29b-41d4-a716-446655440004";
    let script = format!(
        r#"
      const readline = require('readline');
      const taskId = '{task_id}';
      let heldId = null;
      setTimeout(() => {{
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['task.run', 'run.cancel'] }}) + '\n');
        readline.createInterface({{ input: process.stdin }}).on('line', (line) => {{
          const msg = JSON.parse(line);
          if (msg.method === 'task.run') {{
            heldId = msg.requestId;
            process.stdout.write(JSON.stringify({{
              protocolVersion: 1, type: 'event', requestId: heldId, event: 'step.status', stepId: 'summarize', status: 'Running'
            }}) + '\n');
          }} else if (msg.method === 'run.cancel' && heldId === msg.params.targetRequestId) {{
            const target = heldId;
            heldId = null;
            process.stdout.write(JSON.stringify({{
              protocolVersion: 1, type: 'response', requestId: msg.requestId,
              ok: true, data: {{ targetRequestId: target, accepted: true }}
            }}) + '\n');
            process.stdout.write(JSON.stringify({{
              protocolVersion: 1, type: 'response', requestId: target,
              ok: true, data: {{
                artifacts: [],
                taskId,
                runId: '00000000-0000-4000-8000-000000000041',
                mode: 'demo',
                status: 'cancelled',
                markdown: '',
                draft: null,
                review: null,
                error: 'CANCELLED',
                issues: [],
                recordPath: '/tmp/execution.json',
              }}
            }}) + '\n');
          }}
        }});
      }}, 400);
    "#
    );
    let manager = Arc::new(SidecarManager::with_config(mock_node_config(&script)));
    let (started_tx, started_rx) = mpsc::channel();
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "startup-1" && ev.status == "Running" {
            let _ = started_tx.send(());
        }
    })));
    let mgr_clone = Arc::clone(&manager);
    let t = thread::spawn(move || mgr_clone.start_run(Some("startup-1".into()), task_id, json!({})));

    // Cancel while sidecar has not yet emitted `ready`: must return NOT_RUNNING promptly.
    thread::sleep(Duration::from_millis(80));
    let start = Instant::now();
    assert_eq!(
        manager.cancel_run(Some("startup-1".into())),
        Err(SidecarError::NotRunning)
    );
    assert!(start.elapsed() < Duration::from_millis(250));

    // Retrying once ready and running succeeds.
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let ack = manager.cancel_run(Some("startup-1".into())).unwrap();
    assert_eq!(ack, json!({ "targetRequestId": "startup-1", "accepted": true }));
    let (_, data) = t.join().unwrap().unwrap();
    assert_eq!(data["status"], "cancelled");
    manager.shutdown();
}

#[test]
fn real_sidecar_demo_start_run_emits_ordered_events_and_clears_active_state() {
    let dir = TempDir::new("sidecar-real-start-run");
    let db_path = dir.path().join("runtime/agent-runtime.sqlite");
    let tasks_dir = dir.path().join("desktop-tasks");
    let task_id = create_real_demo_plan(&tasks_dir, "KAN-20 Demo 순서 검증");

    let config = SidecarConfig {
        command: node_bin(),
        args: vec![
            "--env-file-if-exists=.env".into(),
            "--import".into(),
            "tsx".into(),
            "src/ipc/sidecar.ts".into(),
        ],
        cwd: Some(project_root().join("packages/agent-runtime")),
        runtime_db: Some(db_path),
        desktop_tasks_dir: Some(tasks_dir),
        ready_timeout: Duration::from_secs(20),
        request_timeout: Duration::from_secs(30),
        max_requests_per_session: DEFAULT_MAX_REQUESTS_PER_SESSION,
    };

    let events = Arc::new(Mutex::new(Vec::<StepStatusEvent>::new()));
    let events_ref = Arc::clone(&events);
    let manager = SidecarManager::with_config(config);
    manager.set_event_sink(Some(Arc::new(move |ev| {
        events_ref.lock().unwrap().push(ev);
    })));

    let (req_id, data) = manager
        .start_run(None, &task_id, json!({}))
        .expect("start_run (task.run mode: demo) should succeed");
    assert!(req_id.starts_with(AUTO_REQUEST_ID_PREFIX));
    assert_eq!(data["taskId"], task_id);
    assert_eq!(data["mode"], "demo");
    assert_eq!(data["status"], "completed");
    assert!(!data["markdown"].as_str().unwrap().is_empty());
    assert!(data.get("requestId").is_none());
    assert!(data["recordPath"].as_str().unwrap().ends_with("execution.json"));
    let run_id = data["runId"].as_str().unwrap().to_owned();
    assert_eq!(manager.active_request_id(), None);
    assert_eq!(
        manager.cancel_run(Some(req_id.clone())).unwrap_err().code(),
        "NOT_RUNNING"
    );

    let captured = events.lock().unwrap();
    let sequence: Vec<(&str, &str)> = captured
        .iter()
        .map(|e| (e.step_id.as_str(), e.status.as_str()))
        .collect();
    assert!(captured.iter().all(|e| e.request_id == req_id));
    assert!(captured.iter().all(|e| e.run_id.as_deref() == Some(run_id.as_str())));
    let seqs: Vec<Option<u64>> = captured.iter().map(|e| e.sequence).collect();
    assert_eq!(seqs, (1..=10).map(Some).collect::<Vec<_>>());
    assert_eq!(
        sequence,
        vec![
            ("summarize", "Running"),
            ("summarize", "Completed"),
            ("compare", "Running"),
            ("compare", "Completed"),
            ("recommend", "Running"),
            ("recommend", "Completed"),
            ("write", "Running"),
            ("write", "Completed"),
            ("review", "Running"),
            ("review", "Completed"),
        ]
    );
    manager.shutdown();
}

#[test]
fn real_sidecar_demo_cancel_run_stops_and_records_cancelled_status() {
    let dir = TempDir::new("sidecar-real-cancel-run");
    let db_path = dir.path().join("runtime/agent-runtime.sqlite");
    let tasks_dir = dir.path().join("desktop-tasks");
    let task_id = create_real_demo_plan(&tasks_dir, "KAN-20 Demo 취소 검증");

    let config = SidecarConfig {
        command: node_bin(),
        args: vec![
            "--env-file-if-exists=.env".into(),
            "--import".into(),
            "tsx".into(),
            "src/ipc/sidecar.ts".into(),
        ],
        cwd: Some(project_root().join("packages/agent-runtime")),
        runtime_db: Some(db_path),
        desktop_tasks_dir: Some(tasks_dir),
        ready_timeout: Duration::from_secs(20),
        request_timeout: Duration::from_secs(30),
        max_requests_per_session: DEFAULT_MAX_REQUESTS_PER_SESSION,
    };

    let events = Arc::new(Mutex::new(Vec::<StepStatusEvent>::new()));
    let events_ref = Arc::clone(&events);
    let (running_tx, running_rx) = mpsc::channel();
    let manager = Arc::new(SidecarManager::with_config(config));
    manager.set_event_sink(Some(Arc::new(move |ev| {
        if ev.request_id == "real-cancel-1" && ev.status == "Running" {
            let _ = running_tx.send(());
        }
        events_ref.lock().unwrap().push(ev);
    })));

    let run_mgr = Arc::clone(&manager);
    let run_task_id = task_id.clone();
    let t_run = thread::spawn(move || {
        run_mgr.start_run(Some("real-cancel-1".into()), &run_task_id, json!({}))
    });

    running_rx
        .recv_timeout(Duration::from_secs(20))
        .expect("real Demo task.run should emit first Running event");
    let ack = manager.cancel_run(Some("real-cancel-1".into())).unwrap();
    assert_eq!(
        ack,
        json!({ "targetRequestId": "real-cancel-1", "accepted": true })
    );

    let (req_id, data) = t_run.join().unwrap().unwrap();
    assert_eq!(req_id, "real-cancel-1");
    assert_eq!(data["taskId"], task_id);
    assert_eq!(data["status"], "cancelled");
    assert_eq!(data["error"], "CANCELLED");
    assert_eq!(data["markdown"], "");
    assert_eq!(manager.active_request_id(), None);
    let record: Value =
        serde_json::from_str(&std::fs::read_to_string(data["recordPath"].as_str().unwrap()).unwrap())
            .unwrap();
    assert_eq!(record["status"], "cancelled");
    assert_eq!(
        manager.cancel_run(Some("real-cancel-1".into())).unwrap_err().code(),
        "NOT_RUNNING"
    );

    let captured = events.lock().unwrap();
    assert!(captured.iter().all(|e| e.request_id == "real-cancel-1"));
    assert!(captured.iter().any(|e| e.status == "Cancelled"));
    manager.shutdown();
}

#[test]
fn abnormal_exit_during_start_run_clears_active_request_id() {
    let task_id = "550e8400-e29b-41d4-a716-446655440005";
    let script = r#"
      const readline = require('readline');
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['task.run'] }) + '\n');
      readline.createInterface({ input: process.stdin }).on('line', () => {
        setTimeout(() => process.exit(1), 50);
      });
    "#;
    let manager = SidecarManager::with_config(mock_node_config(script));
    assert_eq!(
        manager.start_run(Some("crash-1".into()), task_id, json!({})),
        Err(SidecarError::ProcessExited)
    );
    assert_eq!(manager.active_request_id(), None);
    manager.shutdown();
}

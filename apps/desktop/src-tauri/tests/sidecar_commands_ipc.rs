use agent_orchestration_lib::{
    register_commands,
    sidecar::{STEP_STATUS_EVENT, SidecarConfig, SidecarManager},
    sidecar_commands::install_step_event_emitter,
};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};
use tauri::{
    Listener, Manager,
    test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
};

#[cfg(any(windows, target_os = "android"))]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(any(windows, target_os = "android")))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

fn node_bin() -> OsString {
    std::env::var_os("AGENT_NODE_PATH")
        .filter(|path| !path.is_empty())
        .unwrap_or_else(|| "node".into())
}

fn mock_config(script: &str) -> SidecarConfig {
    SidecarConfig {
        command: node_bin(),
        args: vec!["-e".into(), script.into()],
        cwd: None,
        runtime_db: None,
        desktop_tasks_dir: None,
        ready_timeout: Duration::from_secs(5),
        request_timeout: Duration::from_secs(5),
        max_requests_per_session: 1_000,
    }
}

fn invoke(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    body: Value,
) -> Result<Value, Value> {
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: LOCAL_ORIGIN.parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        },
    )
    .map(|res| res.deserialize::<Value>().unwrap())
}

#[test]
fn sidecar_commands_forward_events_cancel_and_preserve_existing_commands() {
    let task_id = "550e8400-e29b-41d4-a716-446655440001";
    let run_ok_id = "00000000-0000-4000-8000-000000000010";
    let run_cancel_id = "00000000-0000-4000-8000-000000000011";
    let script = format!(
        r#"
      const readline = require('readline');
      const rl = readline.createInterface({{ input: process.stdin }});
      const taskId = '{task_id}';
      let heldId = null;
      process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'ready', methods: ['task.run', 'run.cancel'] }}) + '\n');
      const emit = (requestId, stepId, status, extra = {{}}) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'event', requestId, event: 'step.status', stepId, status, ...extra }}) + '\n');
      const reply = (requestId, data) =>
        process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId, ok: true, data }}) + '\n');
      rl.on('line', (line) => {{
        const msg = JSON.parse(line);
        if (msg.method === 'task.run' && msg.requestId === 'ipc-ok') {{
          emit(msg.requestId, 'summarize', 'Running', {{ runId: '{run_ok_id}', sequence: 1 }});
          emit(msg.requestId, 'summarize', 'Completed', {{ runId: '{run_ok_id}', sequence: 2, reused: true, customMeta: 'kept' }});
          emit(msg.requestId, 'review', 'Running', {{ runId: '{run_ok_id}', sequence: 3 }});
          emit(msg.requestId, 'review', 'Completed', {{ runId: '{run_ok_id}', sequence: 4 }});
          const recordPath = '/tmp/desktop-tasks/' + taskId + '/runs/{run_ok_id}/execution.json';
          const answerPath = '/tmp/desktop-tasks/' + taskId + '/runs/{run_ok_id}/answer.md';
          reply(msg.requestId, {{
            artifacts: [{{ name: 'answer.md', path: answerPath }}],
            taskId: msg.params.taskId,
            runId: '{run_ok_id}',
            mode: 'demo',
            status: 'completed',
            markdown: '# ok',
            draft: null,
            review: null,
            error: null,
            issues: [],
            recordPath,
          }});
        }} else if (msg.method === 'task.run' && msg.requestId === 'ipc-cancel') {{
          heldId = msg.requestId;
          emit(heldId, 'summarize', 'Running', {{ runId: '{run_cancel_id}', sequence: 1 }});
        }} else if (msg.method === 'run.cancel') {{
          if (heldId && msg.params.targetRequestId === heldId) {{
            const target = heldId;
            heldId = null;
            reply(msg.requestId, {{ targetRequestId: target, accepted: true }});
            emit(target, 'summarize', 'Cancelled', {{ runId: '{run_cancel_id}', sequence: 2 }});
            emit(target, 'review', 'Skipped', {{ runId: '{run_cancel_id}', sequence: 3, reason: 'cancelled' }});
            const recordPath = '/tmp/desktop-tasks/' + taskId + '/runs/{run_cancel_id}/execution.json';
            reply(target, {{
              artifacts: [],
              taskId,
              runId: '{run_cancel_id}',
              mode: 'demo',
              status: 'cancelled',
              markdown: '',
              draft: null,
              review: null,
              error: 'CANCELLED',
              issues: [],
              recordPath,
            }});
          }} else {{
            process.stdout.write(JSON.stringify({{ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: false, error: {{ code: 'NOT_RUNNING', message: 'not running' }} }}) + '\n');
          }}
        }}
      }});
    "#
    );

    let app = register_commands(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let manager = SidecarManager::with_config(mock_config(&script));
    install_step_event_emitter(&manager, app.handle().clone());
    app.manage(manager);

    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();

    let received = Arc::new(Mutex::new(Vec::<Value>::new()));
    let received_ref = Arc::clone(&received);
    let (cancel_ready_tx, cancel_ready_rx) = mpsc::channel();
    app.listen_any(STEP_STATUS_EVENT, move |event| {
        let payload: Value = serde_json::from_str(event.payload()).unwrap();
        if payload["requestId"] == "ipc-cancel" && payload["status"] == "Running" {
            let _ = cancel_ready_tx.send(());
        }
        received_ref.lock().unwrap().push(payload);
    });

    // Reject unknown fields including legacy `mode` (argument errors, not ACL rejections).
    let bad_start = invoke(
        &window,
        "sidecar_run_start",
        json!({ "request": { "taskId": task_id, "inputs": {}, "mode": "demo" } }),
    )
    .unwrap_err()
    .to_string();
    assert!(bad_start.contains("invalid args"), "{bad_start}");
    assert!(!bad_start.contains("not allowed"), "{bad_start}");

    let bad_cancel = invoke(
        &window,
        "sidecar_run_cancel",
        json!({ "request": { "targetRequestId": "x", "extra": true } }),
    )
    .unwrap_err()
    .to_string();
    assert!(bad_cancel.contains("invalid args"), "{bad_cancel}");
    assert!(!bad_cancel.contains("not allowed"), "{bad_cancel}");

    // Idle cancel returns structured NOT_RUNNING error; invalid ID returns INVALID_REQUEST.
    assert_eq!(
        invoke(&window, "sidecar_run_cancel", json!({ "request": {} })).unwrap_err()["code"],
        "NOT_RUNNING"
    );
    assert_eq!(
        invoke(
            &window,
            "sidecar_run_cancel",
            json!({ "request": { "targetRequestId": "bad id!" } })
        )
        .unwrap_err()["code"],
        "INVALID_REQUEST"
    );

    // Reserved auto requestId prefix is rejected on start.
    assert_eq!(
        invoke(
            &window,
            "sidecar_run_start",
            json!({ "request": { "requestId": "sc-auto-1", "taskId": task_id, "inputs": {} } })
        )
        .unwrap_err()["code"],
        "INVALID_REQUEST"
    );

    // task.run start forwards ordered events (with optional + unknown fields) and returns
    // { requestId, run } where `run` keeps Contract 3.9 / validateRun fields without requestId.
    let started = invoke(
        &window,
        "sidecar_run_start",
        json!({
            "request": {
                "requestId": "ipc-ok",
                "taskId": task_id,
                "inputs": { "source": "원문" }
            }
        }),
    )
    .unwrap();
    assert_eq!(started["requestId"], "ipc-ok");
    let run = &started["run"];
    assert_eq!(run["taskId"], task_id);
    assert_eq!(run["runId"], run_ok_id);
    assert_eq!(run["mode"], "demo");
    assert_eq!(run["status"], "completed");
    assert_eq!(run["markdown"], "# ok");
    assert!(run.get("requestId").is_none(), "run must not contain requestId for validateRun");

    // Concurrent cancel via IPC cancels the active run and emits Cancelled + Skipped.
    let cancel_win = window.clone();
    let cancel_task_id = task_id.to_owned();
    let t_start = thread::spawn(move || {
        invoke(
            &cancel_win,
            "sidecar_run_start",
            json!({
                "request": {
                    "requestId": "ipc-cancel",
                    "taskId": cancel_task_id,
                    "inputs": {}
                }
            }),
        )
    });
    cancel_ready_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("ipc-cancel should emit Running event");

    let cancelled_ack = invoke(
        &window,
        "sidecar_run_cancel",
        json!({ "request": { "targetRequestId": "ipc-cancel" } }),
    )
    .unwrap();
    assert_eq!(
        cancelled_ack,
        json!({ "targetRequestId": "ipc-cancel", "accepted": true })
    );

    let cancelled_run = t_start.join().unwrap().unwrap();
    assert_eq!(cancelled_run["requestId"], "ipc-cancel");
    assert_eq!(cancelled_run["run"]["status"], "cancelled");
    assert_eq!(cancelled_run["run"]["error"], "CANCELLED");
    assert_eq!(cancelled_run["run"]["markdown"], "");
    assert!(cancelled_run["run"].get("requestId").is_none());

    let events = received.lock().unwrap();
    assert_eq!(
        *events,
        vec![
            json!({ "requestId": "ipc-ok", "stepId": "summarize", "status": "Running", "runId": run_ok_id, "sequence": 1 }),
            json!({ "requestId": "ipc-ok", "stepId": "summarize", "status": "Completed", "runId": run_ok_id, "sequence": 2, "reused": true, "customMeta": "kept" }),
            json!({ "requestId": "ipc-ok", "stepId": "review", "status": "Running", "runId": run_ok_id, "sequence": 3 }),
            json!({ "requestId": "ipc-ok", "stepId": "review", "status": "Completed", "runId": run_ok_id, "sequence": 4 }),
            json!({ "requestId": "ipc-cancel", "stepId": "summarize", "status": "Running", "runId": run_cancel_id, "sequence": 1 }),
            json!({ "requestId": "ipc-cancel", "stepId": "summarize", "status": "Cancelled", "runId": run_cancel_id, "sequence": 2 }),
            json!({ "requestId": "ipc-cancel", "stepId": "review", "status": "Skipped", "runId": run_cancel_id, "sequence": 3, "reason": "cancelled" }),
        ]
    );

    // Existing commands remain registered and unaffected.
    let reception = invoke(
        &window,
        "receive_user_input",
        json!({ "request": { "requestId": "550e8400-e29b-41d4-a716-446655440000", "rawText": "ok" } }),
    )
    .unwrap();
    assert_eq!(reception["status"], "received");
    assert_eq!(
        invoke(
            &window,
            "workspace_query",
            json!({ "request": { "action": "get_artifact", "taskId": "bad", "runId": "bad", "name": "answer.md" } })
        )
        .unwrap_err(),
        json!("INVALID_ID")
    );

    app.state::<SidecarManager>().shutdown();
}

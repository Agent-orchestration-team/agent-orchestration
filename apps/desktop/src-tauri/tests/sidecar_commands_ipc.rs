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
    let script = r#"
      const readline = require('readline');
      const rl = readline.createInterface({ input: process.stdin });
      let heldId = null;
      process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'ready', methods: ['run.start', 'run.cancel'] }) + '\n');
      const emit = (requestId, stepId, status) =>
        process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'event', requestId, event: 'step.status', stepId, status }) + '\n');
      const reply = (requestId, data) =>
        process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId, ok: true, data }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method === 'run.start' && msg.requestId === 'ipc-ok') {
          emit(msg.requestId, 'plan', 'Running');
          emit(msg.requestId, 'plan', 'Completed');
          emit(msg.requestId, 'draft', 'Running');
          emit(msg.requestId, 'draft', 'Completed');
          reply(msg.requestId, { run: { runId: '00000000-0000-4000-8000-000000000010', status: 'Completed' } });
        } else if (msg.method === 'run.start' && msg.requestId === 'ipc-cancel') {
          heldId = msg.requestId;
          emit(heldId, 'plan', 'Running');
        } else if (msg.method === 'run.cancel') {
          if (heldId && msg.params.targetRequestId === heldId) {
            const target = heldId;
            heldId = null;
            reply(msg.requestId, { targetRequestId: target, accepted: true });
            emit(target, 'plan', 'Cancelled');
            reply(target, { run: { runId: '00000000-0000-4000-8000-000000000011', status: 'Cancelled' } });
          } else {
            process.stdout.write(JSON.stringify({ protocolVersion: 1, type: 'response', requestId: msg.requestId, ok: false, error: { code: 'NOT_RUNNING', message: 'not running' } }) + '\n');
          }
        }
      });
    "#;

    let app = register_commands(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let manager = SidecarManager::with_config(mock_config(script));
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

    // Reject unknown fields (argument errors, not ACL rejections).
    let bad_start = invoke(
        &window,
        "sidecar_run_start",
        json!({ "request": { "mode": "demo", "goal": "x", "workflow": {}, "extra": true } }),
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

    // Demo start forwards ordered events and returns { requestId, run }.
    let started = invoke(
        &window,
        "sidecar_run_start",
        json!({
            "request": {
                "requestId": "ipc-ok",
                "mode": "demo",
                "goal": "IPC 이벤트 확인",
                "workflow": { "schemaVersion": 1 }
            }
        }),
    )
    .unwrap();
    assert_eq!(started["requestId"], "ipc-ok");
    assert_eq!(started["run"]["status"], "Completed");

    // Concurrent cancel via IPC cancels the active run and emits Cancelled.
    let cancel_win = window.clone();
    let t_start = thread::spawn(move || {
        invoke(
            &cancel_win,
            "sidecar_run_start",
            json!({
                "request": {
                    "requestId": "ipc-cancel",
                    "mode": "demo",
                    "goal": "IPC 취소 확인",
                    "workflow": { "schemaVersion": 1 }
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
    assert_eq!(cancelled_run["run"]["status"], "Cancelled");

    let events = received.lock().unwrap();
    assert_eq!(
        *events,
        vec![
            json!({ "requestId": "ipc-ok", "stepId": "plan", "status": "Running" }),
            json!({ "requestId": "ipc-ok", "stepId": "plan", "status": "Completed" }),
            json!({ "requestId": "ipc-ok", "stepId": "draft", "status": "Running" }),
            json!({ "requestId": "ipc-ok", "stepId": "draft", "status": "Completed" }),
            json!({ "requestId": "ipc-cancel", "stepId": "plan", "status": "Running" }),
            json!({ "requestId": "ipc-cancel", "stepId": "plan", "status": "Cancelled" }),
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

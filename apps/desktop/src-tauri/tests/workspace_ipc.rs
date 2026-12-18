use agent_orchestration_lib::register_commands;
use serde_json::{Value, json};
use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets};

// tauri treats only this origin as the app's own; any other origin is rejected by the ACL.
#[cfg(any(windows, target_os = "android"))]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(any(windows, target_os = "android")))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

fn with_app(inspect: impl FnOnce(&dyn Fn(Value) -> Result<Value, String>)) {
    let app = register_commands(mock_builder())
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    inspect(&|request| {
        get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: "workspace_query".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: LOCAL_ORIGIN.parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(json!({"request":request})),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|body| body.deserialize::<Value>().unwrap())
        .map_err(|error| match error {
            Value::String(text) => text,
            other => other.to_string(),
        })
    });
}

#[test]
fn registered_reader_rejects_invalid_requests() {
    with_app(|call| {
        // Each request reaches the command; none is an ACL rejection.
        let argument_error = |request: Value| {
            let error = call(request).unwrap_err();
            assert!(error.contains("invalid args"), "{error}");
            assert!(!error.contains("not allowed"), "{error}");
        };
        argument_error(json!({"action":"unknown"}));
        argument_error(json!({"action":"list_workflows","root":"other"}));
        assert_eq!(
            call(json!({"action":"get_artifact","taskId":"invalid","runId":"invalid","name":"answer.md"})),
            Err("INVALID_ID".to_owned())
        );
    });
}

// A developer can opt into a read-only integration check against their local desktop records.
// Only counts are printed. Normal CI uses isolated synthetic data in workspace::tests.
#[test]
fn local_records_when_requested() {
    if std::env::var_os("WDI_VERIFY_EXISTING").is_none() {
        return;
    }
    let mut first = None;
    for _ in 0..2 {
        with_app(|call| {
            let mut counts = Vec::new();
            for (list, detail) in [
                ("list_workflows", "get_workflow"),
                ("list_runs", "get_run"),
                ("list_artifacts", "get_artifact"),
            ] {
                let summary = call(json!({"action":list})).unwrap();
                let items = summary["items"].as_array().unwrap();
                for item in items {
                    assert!(item.get("markdown").is_none() && item.get("steps").is_none());
                    let mut q = json!({"action":detail,"taskId":item["taskId"]});
                    for key in ["runId", "name"] {
                        if let Some(v) = item.get(key) {
                            q[key] = v.clone();
                        }
                    }
                    let page = call(q).unwrap();
                    assert!(
                        page["items"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .any(|row| row["kind"] == item["kind"]
                                && row["taskId"] == item["taskId"]
                                && row["runId"] == item["runId"]
                                && row["name"] == item["name"])
                    );
                }
                counts.push((items.len(), summary["warnings"].as_array().unwrap().len()));
            }
            println!("WDI local (items, warnings) workflow/run/artifact: {counts:?}");
            if let Some(ref earlier) = first {
                assert_eq!(earlier, &counts);
            } else {
                first = Some(counts);
            }
        });
    }
}

// The resume fields reach the screen through the registered command, not just the reader.
// Skipped while the opt-in check above reads the developer's own records, since both use the process environment.
#[test]
fn registered_reader_passes_resume_fields() {
    if std::env::var_os("WDI_VERIFY_EXISTING").is_some() {
        return;
    }
    let task = "00000000-0000-4000-8000-000000000011";
    let run = "00000000-0000-4000-8000-000000000012";
    let original = "00000000-0000-4000-8000-000000000013";
    let root = std::env::temp_dir().join(format!("agent-wdi-ipc-{}", std::process::id()));
    let dir = root.join("desktop-tasks").join(task);
    std::fs::create_dir_all(dir.join("runs").join(run)).unwrap();
    std::fs::write(dir.join("record.json"), json!({"request":{"request":"합성 요청"},"response":null,"outcome":"failed","started_at":"2026-11-01T00:00:00Z"}).to_string()).unwrap();
    std::fs::write(dir.join("session.json"), r#"{"mode":"demo"}"#).unwrap();
    std::fs::write(dir.join("runs").join(run).join("execution.json"), json!({
        "id":run,"status":"failed","updated_at":"2026-11-01T00:01:00Z","steps":[],"output":{},"error":"STEP_FAILED","snapshot":null,
        "resumed_from":original,"resume":{"kind":"resume","recovered_interrupted":true},
        "node_runs":[{"node_id":"draft","status":"failed","attempts":[{"sequence":3,"cause":"initial","status":"failed"}]}]
    }).to_string()).unwrap();
    // Only this test sets the variable in this test binary.
    unsafe { std::env::set_var("AGENT_WORKSPACE_DATA_DIR", &root) };
    with_app(|call| {
        let listed = call(json!({"action":"list_runs"})).unwrap();
        assert_eq!(listed["items"][0]["resumed_from"], original);
        assert_eq!(listed["items"][0]["hasPartial"], false);
        let detail = call(json!({"action":"get_run","taskId":task,"runId":run})).unwrap();
        let row = &detail["items"][0];
        assert_eq!(row["resume"], json!({"kind":"resume","recovered_interrupted":true}));
        assert_eq!(row["node_runs"][0]["attempts"][0]["sequence"], 3);
        assert!(row.get("partial").is_none());
    });
    unsafe { std::env::remove_var("AGENT_WORKSPACE_DATA_DIR") };
    std::fs::remove_dir_all(root).unwrap();
}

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

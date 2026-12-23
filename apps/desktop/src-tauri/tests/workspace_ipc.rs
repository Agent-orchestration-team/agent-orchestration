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

// Resume fields (KAN-60) through the registered command, and on into the screen's decode():
// the replies are kept in apps/desktop/tests/fixtures/workspace-resume.json, which
// tests/domain.test.ts decodes. Set UPDATE_WORKSPACE_FIXTURE=1 to rewrite it after a deliberate change.
// The data folder reaches the reader only through a child process's environment, so this
// process's environment is never changed while other tests run.
const CHILD_OUTPUT: &str = "WORKSPACE_IPC_RESUME_OUTPUT";
const TASK: &str = "00000000-0000-4000-8000-000000000011";
const ORIGINAL: &str = "00000000-0000-4000-8000-000000000010";
fn resume_runs() -> Vec<(&'static str, &'static str, String)> {
    let node_runs = json!([
        {"node_id":"draft","status":"skipped","skip_reason":"excluded","started_at":null,"completed_at":null,"attempts":[]},
        {"node_id":"merge","status":"blocked","blocked_by":["draft"],"started_at":null,"completed_at":null,"attempts":[]},
        {"node_id":"review","status":"completed","reused_from":{"run_id":ORIGINAL,"step_index":0},"attempts":[
            {"sequence":1,"cause":"initial","status":"failed","error":{"code":"PROVIDER_ERROR","phase":"step"}},
            {"sequence":2,"cause":"reused","status":"completed","step_index":0}]}
    ]);
    let mut zero = node_runs.clone();
    zero[2]["attempts"][0]["sequence"] = json!(0);
    let mut no_attempts = node_runs.clone();
    no_attempts[0].as_object_mut().unwrap().remove("attempts");
    let resumed = |minute: u8, runs: Value| json!({
        "id":"","status":"completed","updated_at":format!("2026-11-01T00:{minute:02}:00Z"),"steps":[],"output":{"answer":"최종"},"error":null,"snapshot":null,
        "resumed_from":ORIGINAL,"resume":{"kind":"partial","excluded":["draft"]},"partial":{"excluded":["draft"]},"node_runs":runs
    });
    let deep = format!("{}{}", "[".repeat(135), "]".repeat(135));
    let old = json!({"id":"","status":"failed","updated_at":"2026-11-01T00:01:00Z","steps":[],"output":{},"error":"STEP_FAILED","snapshot":null});
    vec![
        ("00000000-0000-4000-8000-000000000012", "resumed", resumed(5, node_runs.clone()).to_string()),
        ("00000000-0000-4000-8000-000000000013", "sequence 0", resumed(4, zero).to_string()),
        ("00000000-0000-4000-8000-000000000014", "no attempts", resumed(3, no_attempts).to_string()),
        ("00000000-0000-4000-8000-000000000015", "deep nesting", resumed(2, node_runs).to_string().replacen("\"node_runs\":", &format!("\"node_runs\":{deep},\"_node_runs\":"), 1)),
        (ORIGINAL, "old record", old.to_string()),
    ]
}
#[test]
fn registered_reader_passes_resume_fields_to_the_screen() {
    let root = std::env::temp_dir().join(format!("agent-wdi-ipc-{}", std::process::id()));
    let dir = root.join("desktop-tasks").join(TASK);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("record.json"), json!({"request":{"request":"합성 요청"},"response":null,"outcome":"failed","started_at":"2026-11-01T00:00:00Z"}).to_string()).unwrap();
    std::fs::write(dir.join("session.json"), r#"{"mode":"demo"}"#).unwrap();
    for (run, _, text) in resume_runs() {
        std::fs::create_dir_all(dir.join("runs").join(run)).unwrap();
        std::fs::write(dir.join("runs").join(run).join("execution.json"), text.replacen("\"id\":\"\"", &format!("\"id\":\"{run}\""), 1)).unwrap();
    }
    let output = root.join("replies.json");
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "resume_fields_child", "--test-threads=1"])
        .env("AGENT_WORKSPACE_DATA_DIR", &root)
        .env(CHILD_OUTPUT, &output)
        .env_remove("WDI_VERIFY_EXISTING")
        .status()
        .unwrap();
    assert!(status.success());
    let replies: Value = serde_json::from_slice(&std::fs::read(&output).unwrap()).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/workspace-resume.json");
    if std::env::var_os("UPDATE_WORKSPACE_FIXTURE").is_some() {
        std::fs::write(&fixture, serde_json::to_string_pretty(&replies).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_slice(&std::fs::read(&fixture).unwrap()).unwrap();
    assert_eq!(replies, kept, "the reply changed: check it, then rerun with UPDATE_WORKSPACE_FIXTURE=1");
    // Malformed node runs (sequence 0, no attempts, nested past the parser limit) drop only node_runs.
    let cases = replies.as_array().unwrap();
    for case in &cases[1..] {
        let row = &case["reply"]["items"][0];
        assert!(row["status"].is_string(), "{}", case["name"]);
        let expect = ["resumed"].contains(&case["name"].as_str().unwrap());
        assert_eq!(row.get("node_runs").is_some(), expect, "{}", case["name"]);
    }
    assert_eq!(cases[0]["reply"]["items"].as_array().unwrap().len(), 5);
}
#[test]
fn resume_fields_child() {
    let Some(output) = std::env::var_os(CHILD_OUTPUT) else {
        return;
    };
    with_app(|call| {
        let mut replies = vec![json!({"name":"list","query":{"action":"list_runs"},"reply":call(json!({"action":"list_runs"})).unwrap()})];
        for (run, name, _) in resume_runs() {
            let query = json!({"action":"get_run","taskId":TASK,"runId":run});
            replies.push(json!({"name":name,"query":query,"reply":call(query.clone()).unwrap()}));
        }
        std::fs::write(&output, Value::Array(replies).to_string()).unwrap();
    });
}

// KAN-64, PR #128 review 7: the second link of stored record → Rust query → screen check. The waiting record the Runtime
// writes (apps/desktop/tests/fixtures/approval-waiting-record.json, kept by packages/agent-runtime/tests/approval-wait.test.ts)
// is read through the registered command; the replies are kept in approval-waiting-reply.json, which tests/domain.test.ts
// decodes and resolves. Set UPDATE_WORKSPACE_FIXTURE=1 to rewrite it after a deliberate change.
const APPROVAL_OUTPUT: &str = "WORKSPACE_IPC_APPROVAL_OUTPUT";
const APPROVAL_TASK: &str = "00000000-0000-4000-8000-000000000020";
const APPROVAL_RUN: &str = "00000000-0000-4000-8000-000000000021";
#[test]
fn registered_reader_passes_approval_references_to_the_screen() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures");
    let record = std::fs::read(fixtures.join("approval-waiting-record.json")).unwrap();
    let root = std::env::temp_dir().join(format!("agent-wdi-approval-{}", std::process::id()));
    let dir = root.join("desktop-tasks").join(APPROVAL_TASK);
    std::fs::create_dir_all(dir.join("runs").join(APPROVAL_RUN)).unwrap();
    std::fs::write(dir.join("record.json"), json!({"request":{"request":"합성 요청"},"response":null,"outcome":"failed","started_at":"2026-11-01T00:00:00Z"}).to_string()).unwrap();
    std::fs::write(dir.join("session.json"), r#"{"mode":"demo"}"#).unwrap();
    std::fs::write(dir.join("runs").join(APPROVAL_RUN).join("execution.json"), &record).unwrap();
    let output = root.join("replies.json");
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "approval_fields_child", "--test-threads=1"])
        .env("AGENT_WORKSPACE_DATA_DIR", &root)
        .env(APPROVAL_OUTPUT, &output)
        .env_remove("WDI_VERIFY_EXISTING")
        .status()
        .unwrap();
    assert!(status.success());
    let replies: Value = serde_json::from_slice(&std::fs::read(&output).unwrap()).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    let fixture = fixtures.join("approval-waiting-reply.json");
    if std::env::var_os("UPDATE_WORKSPACE_FIXTURE").is_some() {
        std::fs::write(&fixture, serde_json::to_string_pretty(&replies).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_slice(&std::fs::read(&fixture).unwrap()).unwrap();
    assert_eq!(replies, kept, "the reply changed: check it, then rerun with UPDATE_WORKSPACE_FIXTURE=1");
    // Listed with no warning, and the detail carries the references and what they point at.
    let list = &replies[0]["reply"];
    assert_eq!(list["warnings"], json!([]));
    assert_eq!(list["items"][0]["status"], "waiting_approval");
    let run = &replies[1]["reply"]["items"][0];
    let waiting = run["node_runs"].as_array().unwrap().iter().find(|n| n["status"] == "waiting_approval").unwrap();
    let refs = waiting["approval_request"]["input_refs"].as_object().unwrap();
    assert!(!refs.is_empty());
    for r in refs.values() {
        let value = match r.get("step_index") {
            Some(i) => &run["steps"][i.as_u64().unwrap() as usize]["outputs"][r["port"].as_str().unwrap()],
            None => &run["inputs"][r["port"].as_str().unwrap()],
        };
        assert!(value.is_string(), "{r}");
    }
}
#[test]
fn approval_fields_child() {
    let Some(output) = std::env::var_os(APPROVAL_OUTPUT) else {
        return;
    };
    with_app(|call| {
        let list = json!({"action":"list_runs"});
        let get = json!({"action":"get_run","taskId":APPROVAL_TASK,"runId":APPROVAL_RUN});
        let replies = json!([
            {"name":"list","query":list,"reply":call(list.clone()).unwrap()},
            {"name":"waiting","query":get,"reply":call(get.clone()).unwrap()},
        ]);
        std::fs::write(&output, replies.to_string()).unwrap();
    });
}

// KAN-72: the same chain for rejecting. approval-rejected-records.json (packages/agent-runtime/tests/approval-reject.test.ts)
// holds two waiting runs and the runs that rejected in them (one with a result, one ended by the rejection).
const REJECTED_OUTPUT: &str = "WORKSPACE_IPC_REJECTED_OUTPUT";
const REJECTED_TASK: &str = "00000000-0000-4000-8000-000000000030";
const REJECTED_RUNS: [&str; 4] = [
    "00000000-0000-4000-8000-000000000031",
    "00000000-0000-4000-8000-000000000032",
    "00000000-0000-4000-8000-000000000033",
    "00000000-0000-4000-8000-000000000034",
];
#[test]
fn registered_reader_passes_rejections_to_the_screen() {
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures");
    let records: Vec<Value> = serde_json::from_slice(&std::fs::read(fixtures.join("approval-rejected-records.json")).unwrap()).unwrap();
    let root = std::env::temp_dir().join(format!("agent-wdi-rejected-{}", std::process::id()));
    let dir = root.join("desktop-tasks").join(REJECTED_TASK);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("record.json"), json!({"request":{"request":"합성 요청"},"response":null,"outcome":"failed","started_at":"2026-11-01T00:00:00Z"}).to_string()).unwrap();
    std::fs::write(dir.join("session.json"), r#"{"mode":"demo"}"#).unwrap();
    for (record, id) in records.iter().zip(REJECTED_RUNS) {
        assert_eq!(record["id"], id);
        let run = dir.join("runs").join(id);
        std::fs::create_dir_all(&run).unwrap();
        std::fs::write(run.join("execution.json"), record.to_string()).unwrap();
        // The files the Runtime writes beside these records.
        match record["status"].as_str().unwrap() {
            "completed" => std::fs::write(run.join("answer.md"), "결과").unwrap(),
            "cancelled" => std::fs::write(run.join("draft.md"), "초안").unwrap(),
            _ => (),
        }
    }
    let output = root.join("replies.json");
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "rejection_fields_child", "--test-threads=1"])
        .env("AGENT_WORKSPACE_DATA_DIR", &root)
        .env(REJECTED_OUTPUT, &output)
        .env_remove("WDI_VERIFY_EXISTING")
        .status()
        .unwrap();
    assert!(status.success());
    let replies: Value = serde_json::from_slice(&std::fs::read(&output).unwrap()).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
    let fixture = fixtures.join("approval-rejected-reply.json");
    if std::env::var_os("UPDATE_WORKSPACE_FIXTURE").is_some() {
        std::fs::write(&fixture, serde_json::to_string_pretty(&replies).unwrap() + "\n").unwrap();
    }
    let kept: Value = serde_json::from_slice(&std::fs::read(&fixture).unwrap()).unwrap();
    assert_eq!(replies, kept, "the reply changed: check it, then rerun with UPDATE_WORKSPACE_FIXTURE=1");
    // No warnings; both waiting runs are decided and the two others are not marked.
    assert_eq!(replies[0]["reply"]["warnings"], json!([]));
    for row in replies[0]["reply"]["items"].as_array().unwrap() {
        assert_eq!(row.get("approvalDecided").is_some(), row["status"] == "waiting_approval", "{row}");
    }
}
#[test]
fn rejection_fields_child() {
    let Some(output) = std::env::var_os(REJECTED_OUTPUT) else {
        return;
    };
    with_app(|call| {
        let list = json!({"action":"list_runs"});
        let mut replies = vec![json!({"name":"list","query":list,"reply":call(list.clone()).unwrap()})];
        for run in REJECTED_RUNS {
            let get = json!({"action":"get_run","taskId":REJECTED_TASK,"runId":run});
            replies.push(json!({"name":run,"query":get,"reply":call(get.clone()).unwrap()}));
        }
        std::fs::write(&output, Value::Array(replies).to_string()).unwrap();
    });
}

use super::*;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
const TASK: &str = "00000000-0000-4000-8000-000000000001";
const RUN: &str = "00000000-0000-4000-8000-000000000002";
const OTHER: &str = "00000000-0000-4000-8000-000000000003";
static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(0);
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "agent-wdi-{}-{}-{}",
            NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed),
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn task(&self) -> PathBuf {
        self.0.join("desktop-tasks").join(TASK)
    }
    fn run(&self, id: &str) -> PathBuf {
        self.task().join("runs").join(id)
    }
    fn ask(&self, a: Value) -> Result<Value> {
        query(
            &self.0,
            serde_json::from_value(a).map_err(|_| "INVALID_QUERY")?,
        )
    }
    fn list(&self, action: &str) -> Value {
        self.ask(json!({"action":action})).unwrap()
    }
    fn detail(&self, action: &str) -> Result<Value> {
        let mut q = json!({"action":action,"taskId":TASK});
        if action != "get_workflow" {
            q["runId"] = json!(RUN)
        }
        if action == "get_artifact" {
            q["name"] = json!("answer.md")
        }
        self.ask(q)
    }
    fn populate(&self) {
        let task = self.task();
        fs::create_dir_all(&task).unwrap();
        let flow = json!({"name":"저장 계획","nodes":[{"id":"review","name":"검토","type":"work_step"}],"edges":[]});
        let mut rec = json!({"request":{"request":"합성 요청"},"response":{"intent":{"goal":"목표"},"workflow":flow},"outcome":"draft","started_at":"2026-11-01T00:00:00Z"});
        fs::write(task.join("record.json"), rec.to_string()).unwrap();
        fs::write(task.join("session.json"), r#"{"mode":"demo"}"#).unwrap();
        fs::write(task.join("plan.md"), "# 실제 저장 계획").unwrap();
        rec["response"]["workflow"]["name"] = json!("실행 당시 계획");
        for (id, status) in [(RUN, "completed"), (OTHER, "needs_review")] {
            let dir = self.run(id);
            fs::create_dir_all(&dir).unwrap();
            let verdict = if id == RUN { "pass" } else { "needs_revision" };
            let exec = json!({"id":id,"status":status,"updated_at":"2026-11-01T00:01:00Z","steps":[{"node_id":"review","attempt":1,"outputs":{"answer":"결과"},"verdict":verdict,"issues":[]}],"output":{"answer":"최종"},"error":null,"snapshot":{"version":1,"generation":rec}});
            fs::write(dir.join("execution.json"), exec.to_string()).unwrap();
            let (name, body) = if id == RUN {
                ("answer.md", "# 결과\n\n본문 😀")
            } else {
                ("review.md", "# 수정 필요")
            };
            fs::write(dir.join(name), body).unwrap();
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let temp = std::env::temp_dir().canonicalize().unwrap();
        let root = self.0.canonicalize().unwrap();
        assert_eq!(root.parent(), Some(temp.as_path()));
        fs::remove_dir_all(root).unwrap();
    }
}
fn contents(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    for item in fs::read_dir(root).unwrap() {
        let p = item.unwrap().path();
        if p.is_dir() {
            files.extend(contents(&p))
        } else {
            files.insert(p.clone(), fs::read(p).unwrap());
        }
    }
    files
}
#[test]
fn all_six_queries_snapshot_relations_review_and_immutable_files() {
    let f = Fixture::new();
    f.populate();
    let original = contents(&f.0);
    let workflows = f.list("list_workflows");
    assert_eq!(workflows["items"][0]["taskId"], TASK);
    assert!(workflows["items"][0].get("markdown").is_none());
    let detail = f.detail("get_workflow").unwrap();
    let rows = detail["items"].as_array().unwrap();
    let plan = rows.iter().find(|r| r["kind"] == "workflow").unwrap();
    assert_eq!(plan["markdown"], "# 실제 저장 계획");
    assert_eq!(plan["goal"], "목표");
    assert_eq!(rows.len(), 3);
    let runs = f.list("list_runs");
    assert_eq!(runs["items"].as_array().unwrap().len(), 2);
    assert!(
        runs["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["taskId"] == TASK
                && r.get("steps").is_none()
                && r["title"] == "실행 당시 계획")
    );
    assert_eq!(
        f.detail("get_run").unwrap()["items"][0]["steps"][0]["verdict"],
        "pass"
    );
    let review = f
        .ask(json!({"action":"get_run","taskId":TASK,"runId":OTHER}))
        .unwrap();
    assert_eq!(review["items"][0]["steps"][0]["verdict"], "needs_revision");
    let list = f.list("list_artifacts");
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert!(
        list["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|i| i.get("markdown").is_none())
    );
    let artifact = f.detail("get_artifact").unwrap();
    assert_eq!(
        artifact["items"][0]["markdown"],
        fs::read_to_string(f.run(RUN).join("answer.md")).unwrap()
    );
    assert_eq!(artifact["items"][0]["runId"], RUN);
    assert_eq!(workflows, f.list("list_workflows"));
    assert_eq!(original, contents(&f.0));
}
#[test]
fn missing_partial_malformed_legacy_and_size_limits() {
    let f = Fixture::new();
    assert_eq!(f.list("list_runs")["items"], json!([]));
    assert!(!f.task().exists());
    f.populate();
    let t = f.task();
    fs::remove_file(t.join("plan.md")).unwrap();
    fs::remove_file(t.join("session.json")).unwrap();
    let page = f.detail("get_workflow").unwrap();
    assert!(
        page["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["file"] == "plan.md")
    );
    assert!(
        page["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x["mode"] == "unknown")
    );
    fs::write(t.join("session.json"), r#"{"mode":"live"}"#).unwrap();
    assert_eq!(f.list("list_workflows")["items"][0]["mode"], "live");
    fs::write(f.run(OTHER).join("execution.json"), "broken").unwrap();
    let page = f.list("list_runs");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["warnings"][0]["code"], "INVALID_RECORD");
    fs::remove_file(f.run(RUN).join("answer.md")).unwrap();
    assert_eq!(f.list("list_artifacts")["items"], json!([]));
    assert_eq!(f.detail("get_artifact"), Err("MISSING"));
    fs::write(f.run(RUN).join("answer.md"), vec![255u8; 4]).unwrap();
    assert_eq!(f.detail("get_artifact"), Err("INVALID_TEXT"));
    fs::write(t.join("plan.md"), vec![b'A'; store::LIMIT + 1]).unwrap();
    let page = f.detail("get_workflow").unwrap();
    assert!(
        page["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|w| w["code"] == "SIZE_LIMIT")
    );
    fs::write(t.join("record.json"), "broken").unwrap();
    let orphan = f.detail("get_run").unwrap();
    assert_eq!(orphan["items"][0]["hasWorkflow"], false);
    assert_eq!(orphan["items"][0]["title"], "실행 당시 계획");
}
#[test]
fn reject_invalid_identifiers_and_wrong_parent() {
    let f = Fixture::new();
    f.populate();
    for q in [
        json!({"action":"list_runs","path":"outside"}),
        json!({"action":"get_workflow","taskId":"../other"}),
        json!({"action":"get_run","taskId":TASK,"runId":"Z:\\other"}),
        json!({"action":"get_artifact","taskId":TASK,"runId":RUN,"name":"../answer.md"}),
    ] {
        assert!(f.ask(q).is_err())
    }
    assert_eq!(
        f.ask(json!({"action":"get_run","taskId":OTHER,"runId":RUN})),
        Err("MISSING")
    );
    let dir = f.run(RUN);
    let mut e: Value =
        serde_json::from_slice(&fs::read(dir.join("execution.json")).unwrap()).unwrap();
    e["id"] = json!(OTHER);
    fs::write(dir.join("execution.json"), e.to_string()).unwrap();
    assert_eq!(f.detail("get_run"), Err("INVALID_RECORD"));
}
#[test]
fn readers_allow_atomic_replacement_and_enforce_the_response_budget() {
    use std::io::Read;
    let f = Fixture::new();
    f.populate();
    let task = f.task();
    let dir = Dir::anchor(&task).unwrap();
    let mut reader = dir.file("plan.md").unwrap();
    fs::write(task.join("new-plan.md"), "새 계획").unwrap();
    // Windows may temporarily defer replacement while the old file is open.
    // Exercise the same bounded retry behavior as execution/store.ts.
    std::thread::scope(|scope| {
        let (started, wait) = std::sync::mpsc::channel();
        let task = &task;
        let writer = scope.spawn(move || {
            for attempt in 0..=8 {
                let result = fs::rename(task.join("new-plan.md"), task.join("plan.md"));
                if attempt == 0 {
                    started.send(()).unwrap();
                }
                match result {
                    Ok(()) => return,
                    Err(e)
                        if cfg!(windows)
                            && attempt < 8
                            && matches!(e.raw_os_error(), Some(5 | 32 | 33)) =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(
                            (25 << attempt).min(500),
                        ))
                    }
                    Err(e) => panic!("fixture replacement failed: {e}"),
                }
            }
        });
        wait.recv().unwrap();
        let mut old = String::new();
        reader.read_to_string(&mut old).unwrap();
        assert_eq!(old, "# 실제 저장 계획");
        drop(reader);
        drop(dir);
        writer.join().unwrap();
    });
    assert_eq!(
        content(&Dir::anchor(&task).unwrap(), "plan.md").unwrap(),
        "새 계획"
    );
    fs::write(task.join("plan.md"), vec![b'x'; store::LIMIT]).unwrap();
    assert_eq!(f.detail("get_workflow"), Err("RESPONSE_LIMIT"));
}
#[test]
fn failed_generation_keeps_the_request_without_exposing_broken_graph_edges() {
    let f = Fixture::new();
    f.populate();
    let path = f.task().join("record.json");
    let mut record: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    record["outcome"] = json!("failed");
    record["response"]["workflow"]["edges"] = json!([{"source_node":"absent","target_node":"review","source_port":"a","target_port":"b"}]);
    fs::write(path, record.to_string()).unwrap();
    let list = f.list("list_workflows");
    assert_eq!(list["items"][0]["status"], "failed");
    assert_eq!(list["warnings"][0]["code"], "REJECTED_GRAPH");
    let details = f.detail("get_workflow").unwrap();
    let w = details["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["kind"] == "workflow")
        .unwrap();
    assert!(w["graph"].is_null());
    assert_eq!(w["request"], "합성 요청");
}
#[test]
fn refuse_redirected_task_directory() {
    let f = Fixture::new();
    f.populate();
    let external = Fixture::new();
    external.populate();
    let link = f.task().parent().unwrap().join(OTHER);
    #[cfg(windows)]
    {
        let status = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:WDI_LINK -Target $env:WDI_FIXTURE | Out-Null"])
            .env("WDI_LINK", &link)
            .env("WDI_FIXTURE", external.task())
            .output()
            .unwrap()
            .status;
        assert!(status.success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(external.task(), &link).unwrap();
    let reply = f.ask(json!({"action":"get_workflow","taskId":OTHER}));
    #[cfg(windows)]
    fs::remove_dir(&link).unwrap();
    #[cfg(unix)]
    fs::remove_file(&link).unwrap();
    assert!(reply.is_err());
}

#[test]
fn offline_desktop_writer_and_reader_share_new_records() {
    use std::process::Command;
    let f = Fixture::new();
    assert_eq!(f.list("list_workflows")["items"], json!([]));
    let runtime = crate::project_root().join("packages/agent-runtime");
    let storage = f.0.join("desktop-tasks");
    let script = r#"
      import { desktopTask } from './src/task/desktop.ts';
      const [root, action, id] = process.argv.slice(1);
      globalThis.fetch = () => { throw Error('network disabled for demo verification'); };
      const options = {root,env:{}};
      const req = action === 'plan'
        ? {action,request:'격리된 WDI 검증 계획',mode:'demo'}
        : {action,taskId:id,inputs:{}};
      const r = await desktopTask(req, options);
      process.stdout.write(JSON.stringify({taskId:r.taskId,runId:r.runId,status:r.status}));
    "#;
    let write = |action: &str, id: &str| {
        let output =
            Command::new(std::env::var_os("AGENT_NODE_PATH").unwrap_or_else(|| "node".into()))
                .current_dir(&runtime)
                .args(["--import", "tsx", "--input-type=module", "-e", script])
                .arg(&storage)
                .arg(action)
                .arg(id)
                .output()
                .expect("Node 24 required");
        assert!(
            output.status.success(),
            "isolated desktop runtime failed; install Runtime dependencies first"
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let plan = write("plan", "");
    assert_eq!(plan["status"], "draft");
    let task = plan["taskId"].as_str().unwrap();
    assert_eq!(f.list("list_workflows")["items"][0]["taskId"], task);
    assert_eq!(f.list("list_runs")["items"], json!([]));
    let run = write("run", task);
    assert_eq!(run["status"], "completed");
    let id = run["runId"].as_str().unwrap();
    let original = contents(&f.0);
    assert_eq!(f.list("list_runs")["items"][0]["runId"], id);
    assert_eq!(f.list("list_artifacts")["items"][0]["name"], "answer.md");
    let result = f
        .ask(json!({"action":"get_artifact","taskId":task,"runId":id,"name":"answer.md"}))
        .unwrap();
    assert_eq!(
        result["items"][0]["markdown"],
        fs::read_to_string(storage.join(task).join("runs").join(id).join("answer.md")).unwrap()
    );
    assert_eq!(original, contents(&f.0));
}
#[test]
fn workflow_detail_carries_port_and_task_summaries_for_the_inspector() {
    let f = Fixture::new();
    f.populate();
    let task = f.task();
    let port = json!({"name":"user_request","description":"요청","type":"text","required":true,"fields":[]});
    let flow = json!({"name":"상세 계획","nodes":[
        {"id":"input","name":"입력","type":"input","input_ports":[],"output_ports":[port],"task":null},
        {"id":"review","name":"검토","type":"work_step","input_ports":[],"output_ports":[],
         "task":{"kind":"final_review","purpose":"확인","instructions":"대조한다","completion_criteria":["완료"],"required_tools":[]}}
    ],"edges":[{"source_node":"input","source_port":"user_request","target_node":"review","target_port":"data"}]});
    let rec = json!({"request":{"request":"합성 요청"},"response":{"intent":{"goal":"목표"},"workflow":flow},"outcome":"draft","started_at":"2026-11-02T00:00:00Z"});
    fs::write(task.join("record.json"), rec.to_string()).unwrap();
    let detail = f.detail("get_workflow").unwrap();
    let plan = detail["items"].as_array().unwrap().iter().find(|r| r["kind"] == "workflow").unwrap().clone();
    let nodes = &plan["graph"]["nodes"];
    assert_eq!(nodes[0]["output_ports"][0], json!({"name":"user_request","description":"요청","required":true,"type":"text"}));
    assert!(nodes[0]["task"].is_null());
    // Records written before task.partial_input (KAN-48) read it as false.
    assert_eq!(nodes[1]["task"], json!({"kind":"final_review","purpose":"확인","instructions":"대조한다","partial_input":false}));
    let mut partial = rec.clone();
    partial["response"]["workflow"]["nodes"][1]["task"]["partial_input"] = json!(true);
    fs::write(task.join("record.json"), partial.to_string()).unwrap();
    let detail = f.detail("get_workflow").unwrap();
    let plan = detail["items"].as_array().unwrap().iter().find(|r| r["kind"] == "workflow").unwrap().clone();
    assert_eq!(plan["graph"]["nodes"][1]["task"]["partial_input"], json!(true));
    // Records written before port details were read keep the id/name/type shape.
    f.populate();
    let legacy = f.detail("get_workflow").unwrap();
    let node = &legacy["items"].as_array().unwrap().iter().find(|r| r["kind"] == "workflow").unwrap()["graph"]["nodes"][0];
    assert_eq!(node["input_ports"], json!([]));
    assert!(node["task"].is_null());
}
#[test]
fn run_detail_snapshot_carries_partial_input_for_the_run_inspector() {
    let f = Fixture::new();
    f.populate();
    let task = |partial: Option<bool>| {
        let mut t = json!({"kind":"work","purpose":"합친다","instructions":"갈래 결과를 합친다"});
        if let Some(v) = partial {
            t["partial_input"] = json!(v);
        }
        t
    };
    // "merge" is marked, "write" was written before task.partial_input (KAN-48) existed.
    let flow = json!({"name":"실행 당시 계획","nodes":[
        {"id":"write","name":"작성","type":"work_step","task":task(None)},
        {"id":"merge","name":"합치기","type":"work_step","task":task(Some(true))}
    ],"edges":[]});
    let rec = json!({"request":{"request":"합성 요청"},"response":{"intent":{"goal":"목표"},"workflow":flow},"outcome":"draft","started_at":"2026-11-01T00:00:00Z"});
    let exec = json!({"id":RUN,"status":"completed","updated_at":"2026-11-01T00:01:00Z","steps":[],"output":{"answer":"최종"},"error":null,"snapshot":{"version":1,"generation":rec}});
    fs::write(f.run(RUN).join("execution.json"), exec.to_string()).unwrap();
    let detail = f.detail("get_run").unwrap();
    let run = detail["items"].as_array().unwrap().iter().find(|r| r["kind"] == "run").unwrap().clone();
    let nodes = &run["graph"]["nodes"];
    assert_eq!(nodes[0]["task"]["partial_input"], json!(false));
    assert_eq!(nodes[1]["task"]["partial_input"], json!(true));
}
#[test]
fn folder_open_failures_name_the_folder() {
    let f = Fixture::new();
    f.populate();
    let files = |page: Value| -> Vec<String> {
        page["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| w["file"].as_str().unwrap().to_owned())
            .collect()
    };
    // A regular file where a folder is expected cannot be opened as a folder on any OS.
    let broken = "00000000-0000-4000-8000-000000000004";
    fs::write(f.0.join("desktop-tasks").join(broken), "not a folder").unwrap();
    assert_eq!(files(f.list("list_workflows")), [format!("{broken}/")]);
    fs::remove_dir_all(f.run(OTHER)).unwrap();
    fs::write(f.run(OTHER), "not a folder").unwrap();
    let page = f.list("list_runs");
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    // Tasks are visited in ID order: TASK (…0001) before the broken one (…0004).
    assert_eq!(
        files(page),
        [format!("{TASK}/runs/{OTHER}/"), format!("{broken}/")]
    );
    fs::remove_dir_all(f.task().join("runs")).unwrap();
    fs::write(f.task().join("runs"), "not a folder").unwrap();
    assert_eq!(
        files(f.list("list_runs")),
        [format!("{TASK}/runs/"), format!("{broken}/")]
    );
    // A broken record is still reported against record.json.
    fs::write(f.task().join("record.json"), "broken").unwrap();
    assert_eq!(
        files(f.list("list_workflows")),
        ["record.json".to_owned(), format!("{broken}/")]
    );
}
#[test]
fn run_rows_carry_resume_fields_under_the_record_names() {
    let f = Fixture::new();
    f.populate();
    let path = f.run(RUN).join("execution.json");
    let mut exec: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    let run_row = |page: Value| -> Value {
        page["items"].as_array().unwrap().iter().find(|r| r["kind"] == "run" && r["runId"] == RUN).unwrap().clone()
    };
    // An old record (before KAN-45) has none of the fields: the rows stay as they were.
    let old = run_row(f.detail("get_run").unwrap());
    let old_list = run_row(f.list("list_runs"));
    for key in ["resumed", "hasPartial", "resumed_from", "resume", "partial", "node_runs"] {
        assert!(old.get(key).is_none() && old_list.get(key).is_none(), "{key}");
    }
    // A run made by "continue with the results kept" (KAN-49), as packages/agent-runtime writes it.
    exec["resumed_from"] = json!(OTHER);
    exec["resume"] = json!({"kind":"partial","excluded":["draft"]});
    exec["partial"] = json!({"excluded":["draft"]});
    exec["node_runs"] = json!([
        {"node_id":"draft","status":"skipped","skip_reason":"excluded","started_at":null,"completed_at":null,"attempts":[]},
        {"node_id":"merge","status":"blocked","blocked_by":["draft"],"started_at":null,"completed_at":null,"attempts":[]},
        {"node_id":"review","status":"completed","reused_from":{"run_id":OTHER,"step_index":0},"started_at":"2026-11-01T00:00:10Z","completed_at":"2026-11-01T00:00:20Z","attempts":[
            {"sequence":1,"cause":"initial","status":"failed","started_at":"2026-11-01T00:00:10Z","completed_at":"2026-11-01T00:00:11Z","error":{"code":"PROVIDER_ERROR","phase":"step"}},
            {"sequence":2,"cause":"reused","status":"completed","started_at":"2026-11-01T00:00:12Z","completed_at":"2026-11-01T00:00:20Z","step_index":0}
        ]}
    ]);
    fs::write(&path, exec.to_string()).unwrap();
    // List rows carry only the two flags; the original run ID is in the run detail.
    let listed = run_row(f.list("list_runs"));
    assert_eq!(listed["resumed"], json!(true));
    assert_eq!(listed["hasPartial"], json!(true));
    for key in ["resumed_from", "resume", "partial", "node_runs"] {
        assert!(listed.get(key).is_none(), "{key}");
    }
    let run = run_row(f.detail("get_run").unwrap());
    assert_eq!(run["resumed_from"], json!(OTHER));
    assert_eq!(run["resume"], json!({"kind":"partial","excluded":["draft"]}));
    assert_eq!(run["partial"], json!({"excluded":["draft"]}));
    // Times, errors and outputs stay in the record; only the listed fields are passed on.
    assert_eq!(run["node_runs"], json!([
        {"node_id":"draft","status":"skipped","skip_reason":"excluded","attempts":[]},
        {"node_id":"merge","status":"blocked","blocked_by":["draft"],"attempts":[]},
        {"node_id":"review","status":"completed","reused_from":{"run_id":OTHER,"step_index":0},"attempts":[
            {"sequence":1,"cause":"initial","status":"failed"},
            {"sequence":2,"cause":"reused","status":"completed","step_index":0}
        ]}
    ]));
    // A field that does not match contract 3.10 reads as absent; the rest of the run is still read.
    // One malformed node run drops the whole node_runs, so the screen never sees a partial list.
    let good = exec["node_runs"].clone();
    let deep = format!("{}{}", "[".repeat(135), "]".repeat(135));
    for (key, bad) in [
        ("resume", json!({"kind":1})),
        ("resumed_from", json!(null)),
        ("node_runs", json!("broken")),
        ("node_runs", { let mut n = good.clone(); n[2]["attempts"][0]["sequence"] = json!(0); n }),
        ("node_runs", { let mut n = good.clone(); n[0].as_object_mut().unwrap().remove("attempts"); n }),
        ("node_runs", { let mut n = good.clone(); n[2]["reused_from"]["step_index"] = json!(-1); n }),
    ] {
        let mut broken = exec.clone();
        broken[key] = bad;
        fs::write(&path, broken.to_string()).unwrap();
        let run = run_row(f.detail("get_run").unwrap());
        assert!(run.get(key).is_none(), "{key}");
        assert_eq!(run["partial"], json!({"excluded":["draft"]}));
        assert_eq!(run["steps"][0]["node_id"], "review");
    }
    // Nested past serde_json's depth limit (128): still only that field is dropped (review of PR #115).
    for key in ["resumed_from", "resume", "partial", "node_runs"] {
        let text = exec.to_string().replacen(&format!("\"{key}\":"), &format!("\"{key}\":{deep},\"_{key}\":"), 1);
        fs::write(&path, text).unwrap();
        let run = run_row(f.detail("get_run").unwrap());
        assert!(run.get(key).is_none(), "{key}");
        assert_eq!(run["status"], "completed");
        assert_eq!(run_row(f.list("list_runs"))["runId"], RUN);
    }
}
#[test]
fn a_large_run_list_of_resumed_runs_stays_within_the_response_limit() {
    // Review of PR #115: 2,500 resumed runs under a 180-character Korean title were listed before KAN-60
    // (1,882,525 bytes) and hit RESPONSE_LIMIT when every row carried resumed_from and hasPartial.
    let f = Fixture::new();
    fs::create_dir_all(f.task()).unwrap();
    let rec = json!({"request":{"request":"가".repeat(180)},"response":null,"outcome":"failed","started_at":"2026-11-01T00:00:00Z"});
    fs::write(f.task().join("record.json"), rec.to_string()).unwrap();
    fs::write(f.task().join("session.json"), r#"{"mode":"demo"}"#).unwrap();
    for n in 0..2500u32 {
        let id = format!("00000000-0000-4000-8000-{n:012}");
        let dir = f.run(&id);
        fs::create_dir_all(&dir).unwrap();
        let exec = json!({"id":id,"status":"failed","updated_at":"2026-11-01T00:01:00Z","steps":[],"output":{},"error":"STEP_FAILED","snapshot":null,"resumed_from":OTHER});
        fs::write(dir.join("execution.json"), exec.to_string()).unwrap();
    }
    let page = f.list("list_runs");
    assert_eq!(page["items"].as_array().unwrap().len(), 2500);
    assert!(page["items"].as_array().unwrap().iter().all(|r| r["resumed"] == true && r.get("resumed_from").is_none()));
    assert!(serde_json::to_vec(&page).unwrap().len() < store::LIMIT);
}
#[test]
fn waiting_approval_runs_read_without_error_and_carry_the_approval_fields() {
    // KAN-64: a run that stopped before an approval point, as packages/agent-runtime writes it.
    let f = Fixture::new();
    f.populate();
    let before_list = f.list("list_runs");
    let before_artifacts = f.list("list_artifacts");
    // The decision marks sit beside runs/ (contract 3.9): they never show in lists or file lists.
    let approvals = f.task().join("approvals");
    fs::create_dir_all(&approvals).unwrap();
    fs::write(approvals.join(format!("{OTHER}.json")), r#"{"run_id":"x","decided_at":"t","approved":["review"]}"#).unwrap();
    fs::write(approvals.join(format!("{OTHER}.1.abandoned.json")), "{}").unwrap();
    assert_eq!(f.list("list_runs"), before_list);
    assert_eq!(f.list("list_artifacts"), before_artifacts);
    assert_eq!(f.list("list_workflows"), {
        fs::remove_dir_all(&approvals).unwrap();
        let without = f.list("list_workflows");
        fs::create_dir_all(&approvals).unwrap();
        without
    });

    let flow = json!({"name":"실행 당시 계획","nodes":[
        {"id":"write","name":"작성","type":"work_step","task":{"kind":"work","purpose":"쓴다","instructions":"쓴다","hitl_policy":"before_run","hitl_reason":"보내기 전에 확인"}},
        {"id":"review","name":"검토","type":"work_step","task":{"kind":"final_review","purpose":"본다","instructions":"본다"}}
    ],"edges":[]});
    let rec = json!({"request":{"request":"합성 요청"},"response":{"intent":{"goal":"목표"},"workflow":flow},"outcome":"draft","started_at":"2026-11-01T00:00:00Z"});
    let big = "가".repeat(20000);
    // Values are referenced, not copied: an Input port (the run's inputs) or a step output (steps[step_index]).
    let request = json!({"requested_at":"2026-11-01T00:00:30Z","reason":"보내기 전에 확인",
        "input_refs":{"source":{"node_id":"input","port":"source"},"draft":{"node_id":"plan","port":"result","step_index":0,"kind":"step"}},
        "missing":[{"port":"d","source_node":"x","reason":"excluded"}],"kind":"step"});
    let path = f.run(OTHER).join("execution.json");
    fs::remove_file(f.run(OTHER).join("review.md")).unwrap();
    let exec = json!({"id":OTHER,"status":"waiting_approval","updated_at":"2026-11-01T00:01:00Z","completed_at":"2026-11-01T00:01:00Z",
        "steps":[{"node_id":"plan","attempt":1,"outputs":{"result":big},"verdict":null,"issues":[]}],"output":{},"error":null,
        "snapshot":{"version":1,"generation":rec,"inputs":{"source":big}},
        "resumed_from":RUN,"resume":{"kind":"approval","approved":["write"]},
        "approvals":[{"node_id":"write","decision":"approved","decided_at":"2026-11-01T00:00:40Z","asked_in":RUN,"kind":"step"}],
        "node_runs":[
            {"node_id":"write","status":"waiting_approval","approval_request":request,"started_at":null,"completed_at":null,"attempts":[]},
            {"node_id":"review","status":"pending","started_at":null,"completed_at":null,"attempts":[]}
        ]});
    fs::write(&path, exec.to_string()).unwrap();
    // The list reads both runs with no warning; the waiting run has no files.
    let list = f.list("list_runs");
    assert_eq!(list["warnings"], json!([]));
    let row = list["items"].as_array().unwrap().iter().find(|r| r["runId"] == OTHER).unwrap().clone();
    assert_eq!(row["status"], "waiting_approval");
    assert_eq!(row["files"], json!([]));
    assert_eq!(row["resumed"], json!(true));
    assert!(row.get("approvals").is_none());
    // The detail passes the approval fields under the record's names.
    let detail = f.ask(json!({"action":"get_run","taskId":TASK,"runId":OTHER})).unwrap();
    let run = detail["items"].as_array().unwrap().iter().find(|r| r["kind"] == "run").unwrap().clone();
    assert_eq!(run["resume"], json!({"kind":"approval","approved":["write"]}));
    // Unknown fields (a later "kind") are dropped, not refused.
    assert_eq!(run["approvals"], json!([{"node_id":"write","decision":"approved","decided_at":"2026-11-01T00:00:40Z","asked_in":RUN}]));
    let waiting = &run["node_runs"][0];
    assert_eq!(waiting["status"], "waiting_approval");
    assert_eq!(waiting["approval_request"]["reason"], "보내기 전에 확인");
    assert_eq!(waiting["approval_request"]["input_refs"], json!({"source":{"node_id":"input","port":"source"},"draft":{"node_id":"plan","port":"result","step_index":0}}));
    // The values they point at come with the run: its Input values and its steps.
    assert_eq!(run["inputs"]["source"].as_str().unwrap().chars().count(), 20000);
    assert_eq!(run["steps"][0]["outputs"]["result"].as_str().unwrap().chars().count(), 20000);
    assert_eq!(waiting["approval_request"]["missing"], json!([{"port":"d","source_node":"x","reason":"excluded"}]));
    assert!(waiting["approval_request"].get("kind").is_none());
    assert_eq!(run["node_runs"][1].get("approval_request"), None);
    assert_eq!(run["graph"]["nodes"][0]["task"]["hitl_policy"], "before_run");
    assert_eq!(run["graph"]["nodes"][0]["task"]["hitl_reason"], "보내기 전에 확인");
    assert!(run["graph"]["nodes"][1]["task"].get("hitl_policy").is_none());
    // Each value is in the reply once (no copy in the request).
    assert!(serde_json::to_vec(&detail).unwrap().len() < 200_000);
    // A reason of null stays null; a malformed request drops node_runs only.
    let mut null_reason = exec.clone();
    null_reason["node_runs"][0]["approval_request"]["reason"] = json!(null);
    fs::write(&path, null_reason.to_string()).unwrap();
    let run = f.ask(json!({"action":"get_run","taskId":TASK,"runId":OTHER})).unwrap()["items"][0].clone();
    assert_eq!(run["node_runs"][0]["approval_request"]["reason"], json!(null));
    let mut broken = exec.clone();
    broken["node_runs"][0]["approval_request"]["input_refs"]["draft"]["step_index"] = json!(-1);
    fs::write(&path, broken.to_string()).unwrap();
    let run = f.ask(json!({"action":"get_run","taskId":TASK,"runId":OTHER})).unwrap()["items"][0].clone();
    assert!(run.get("node_runs").is_none());
    assert_eq!(run["status"], "waiting_approval");
}
#[test]
fn waiting_runs_say_whether_they_are_decided() {
    // KAN-72: the waiting record never changes; a run that continues it by approval is its decision (contract 3.12).
    let f = Fixture::new();
    f.populate();
    let third = "00000000-0000-4000-8000-0000000000aa";
    let write = |id: &str, extra: Value| {
        let dir = f.run(id);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let mut exec = json!({"id":id,"status":"waiting_approval","updated_at":"2026-12-22T00:00:00Z","steps":[],"output":{},"error":null,"snapshot":null});
        for (k, v) in extra.as_object().unwrap() {
            exec[k] = v.clone();
        }
        fs::write(dir.join("execution.json"), exec.to_string()).unwrap();
    };
    let row = |id: &str| f.list("list_runs")["items"].as_array().unwrap().iter().find(|r| r["runId"] == id).cloned();
    let detail = |id: &str| f.ask(json!({"action":"get_run","taskId":TASK,"runId":id})).unwrap()["items"][0].clone();
    write(OTHER, json!({}));
    // No run continues it. A decision mark alone is not read, and other kinds of resume are not decisions.
    let approvals = f.task().join("approvals");
    fs::create_dir_all(&approvals).unwrap();
    fs::write(approvals.join(format!("{OTHER}.json")), r#"{"run_id":"x","decided_at":"t","approved":["a"]}"#).unwrap();
    for extra in [
        json!({"status":"cancelled"}),
        json!({"status":"cancelled","resumed_from":OTHER,"resume":{"kind":"from_step","from":["a"]}}),
        json!({"status":"cancelled","resumed_from":RUN,"resume":{"kind":"approval","approved":["a"]}}),
        json!({"status":"cancelled","resumed_from":7,"resume":{"kind":"approval"}}),
    ] {
        write(third, extra.clone());
        assert!(row(OTHER).unwrap().get("approvalDecided").is_none(), "{extra}");
        assert!(detail(OTHER).get("approvalDecided").is_none(), "{extra}");
    }
    // Approved or rejected, whatever became of the new run, in the list, the run and the plan's own query.
    for extra in [
        json!({"status":"cancelled","error":"APPROVAL_REJECTED","resumed_from":OTHER,"resume":{"kind":"approval","rejected":["a"]}}),
        json!({"status":"running","resumed_from":OTHER,"resume":{"kind":"approval","approved":["a"]}}),
        json!({"resumed_from":OTHER,"resume":{"kind":"approval","approved":["a"]}}),
        // Refused as a run (its row is missing, with a warning), still a decision for the Runtime.
        json!({"status":"later","resumed_from":OTHER,"resume":{"kind":"approval"}}),
        json!({"steps":7,"resumed_from":OTHER,"resume":{"kind":"approval"}}),
        // A resume this reader drops for its other fields.
        json!({"resumed_from":OTHER,"resume":{"kind":"approval","approved":7}}),
    ] {
        write(third, extra.clone());
        assert_eq!(row(OTHER).unwrap()["approvalDecided"], json!(true), "{extra}");
        assert_eq!(detail(OTHER)["approvalDecided"], json!(true), "{extra}");
        let flow = f.ask(json!({"action":"get_workflow","taskId":TASK})).unwrap();
        assert!(flow["items"].as_array().unwrap().iter().any(|r| r["runId"] == OTHER && r["approvalDecided"] == true), "{extra}");
        // The deciding run itself is not marked, even when it waits again.
        assert!(row(third).is_none_or(|r| r.get("approvalDecided").is_none()), "{extra}");
    }
}
#[test]
fn a_decision_counts_only_in_its_own_plan() {
    let f = Fixture::new();
    f.populate();
    let run = |id: &str, status: &str| json!({"id":id,"status":status,"updated_at":"t","steps":[],"output":{},"error":null,"snapshot":null});
    fs::write(f.run(OTHER).join("execution.json"), run(OTHER, "waiting_approval").to_string()).unwrap();
    // Another plan, read before this one, with a run that names the waiting run.
    let mut other = run(RUN, "completed");
    other["resumed_from"] = json!(OTHER);
    other["resume"] = json!({"kind":"approval","approved":["a"]});
    let dir = f.0.join("desktop-tasks/00000000-0000-4000-8000-000000000000/runs").join(RUN);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("execution.json"), other.to_string()).unwrap();
    let list = f.list("list_runs");
    let row = list["items"].as_array().unwrap().iter().find(|r| r["runId"] == OTHER).unwrap();
    assert!(row.get("approvalDecided").is_none());
}
#[test]
fn decision_reads_count_toward_the_read_limit() {
    // KAN-72: get_run reads the plan's other runs only until it finds the decision, within the 4,096 reads of one query.
    let f = Fixture::new();
    f.populate();
    let write = |id: &str, extra: Value| {
        let mut exec = json!({"id":id,"status":"waiting_approval","updated_at":"t","steps":[],"output":{},"error":null,"snapshot":null});
        for (k, v) in extra.as_object().unwrap() {
            exec[k] = v.clone();
        }
        fs::create_dir_all(f.run(id)).unwrap();
        fs::write(f.run(id).join("execution.json"), exec.to_string()).unwrap();
    };
    let get = || f.ask(json!({"action":"get_run","taskId":TASK,"runId":OTHER})).map(|r| r["items"][0].get("approvalDecided").cloned());
    let filler = |n: usize| format!("00000000-0000-4000-8000-1{n:011x}");
    write(OTHER, json!({}));
    // RUN, OTHER and 4,093 empty folders: with the plan itself, exactly 4,096 reads.
    for n in 0..4093 {
        fs::create_dir(f.run(&filler(n))).unwrap();
    }
    assert_eq!(get(), Ok(None));
    // The list reads each run once, waiting rows or not.
    assert!(f.ask(json!({"action":"list_runs"})).is_ok());
    // One more run is over the limit: refused as any other query that reads too much, not answered as undecided.
    fs::create_dir(f.run(&filler(4093))).unwrap();
    assert_eq!(get(), Err("ENTRY_LIMIT"));
    assert_eq!(f.ask(json!({"action":"list_runs"})), Err("ENTRY_LIMIT"));
    // A decision found on the way ends the reading, so the rest does not count.
    let decided = json!({"resumed_from":OTHER,"resume":{"kind":"approval","approved":["a"]}});
    write(RUN, decided.clone());
    assert_eq!(get(), Ok(Some(json!(true))));
    // The last run is past the limit even when it is the decision.
    write(RUN, json!({}));
    write(&filler(4093), decided);
    assert_eq!(get(), Err("ENTRY_LIMIT"));
}
#[test]
fn rejection_fields_are_passed_on() {
    // KAN-72: resume.rejected, partial.rejected and reject_impact keep the record's names; a broken impact drops node_runs only.
    let f = Fixture::new();
    f.populate();
    let path = f.run(RUN).join("execution.json");
    let mut exec: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    let impact = json!({"blocked":["c"],"partial":["m"],"final_review_blocked":false});
    exec["resumed_from"] = json!(OTHER);
    exec["resume"] = json!({"kind":"approval","rejected":["a"]});
    exec["partial"] = json!({"excluded":[],"rejected":["a"]});
    exec["approvals"] = json!([{"node_id":"a","decision":"rejected","decided_at":"t","asked_in":OTHER}]);
    exec["node_runs"] = json!([
        {"node_id":"a","status":"skipped","skip_reason":"rejected","attempts":[]},
        {"node_id":"b","status":"waiting_approval","attempts":[],"approval_request":{"requested_at":"t","reason":null,"input_refs":{},"reject_impact":impact}},
    ]);
    let ask = |exec: &Value| {
        fs::write(&path, exec.to_string()).unwrap();
        f.ask(json!({"action":"get_run","taskId":TASK,"runId":RUN})).unwrap()["items"][0].clone()
    };
    let run = ask(&exec);
    assert_eq!(run["hasPartial"], json!(true));
    for key in ["resume", "partial", "approvals"] {
        assert_eq!(run[key], exec[key], "{key}");
    }
    assert_eq!(run["node_runs"][0]["skip_reason"], "rejected");
    assert_eq!(run["node_runs"][1]["approval_request"]["reject_impact"], impact);
    exec["node_runs"][1]["approval_request"]["reject_impact"] = json!({"blocked":"c"});
    let run = ask(&exec);
    assert!(run.get("node_runs").is_none());
    assert_eq!(run["resume"], exec["resume"]);
}

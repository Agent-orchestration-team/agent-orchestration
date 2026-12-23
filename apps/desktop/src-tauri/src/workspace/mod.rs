mod store;
#[cfg(test)]
mod tests;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};
use store::{Dir, Result, content};

const FILES: [&str; 3] = ["answer.md", "draft.md", "review.md"];
#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Query {
    ListWorkflows {},
    GetWorkflow {
        task_id: String,
    },
    ListRuns {},
    GetRun {
        task_id: String,
        run_id: String,
    },
    ListArtifacts {},
    GetArtifact {
        task_id: String,
        run_id: String,
        name: String,
    },
}
impl Query {
    fn task(&self) -> Option<&str> {
        match self {
            Self::GetWorkflow { task_id }
            | Self::GetRun { task_id, .. }
            | Self::GetArtifact { task_id, .. } => Some(task_id),
            _ => None,
        }
    }
    fn run(&self) -> Option<&str> {
        match self {
            Self::GetRun { run_id, .. } | Self::GetArtifact { run_id, .. } => Some(run_id),
            _ => None,
        }
    }
    fn list(&self) -> bool {
        self.task().is_none()
    }
}
fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.as_bytes()[14] == b'4'
        && matches!(
            s.as_bytes()[19].to_ascii_lowercase(),
            b'8' | b'9' | b'a' | b'b'
        )
        && s.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
fn parse<T: serde::de::DeserializeOwned>(d: &Dir, name: &str) -> Result<T> {
    serde_json::from_str(&content(d, name)?).map_err(|_| "INVALID_RECORD")
}
#[derive(Deserialize)]
struct Request {
    request: String,
}
#[derive(Deserialize)]
struct Intent {
    goal: String,
}
#[derive(Deserialize, Serialize)]
struct Port {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    required: bool,
    #[serde(rename = "type", default)]
    kind: String,
}
/// The read-only details the preview inspector shows. Other task fields stay on disk.
#[derive(Deserialize, Serialize)]
struct Task {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    purpose: String,
    #[serde(default)]
    instructions: String,
    #[serde(default)]
    partial_input: bool,
    // Approval point (KAN-63/64): passed on only when the plan has it. A value that does not read reads as absent.
    #[serde(default, deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
    hitl_policy: Option<String>,
    #[serde(default, deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
    hitl_reason: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct Node {
    id: String,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    input_ports: Vec<Port>,
    #[serde(default)]
    output_ports: Vec<Port>,
    #[serde(default)]
    task: Option<Task>,
}
#[derive(Deserialize, Serialize)]
struct Edge {
    source_node: String,
    target_node: String,
    source_port: String,
    target_port: String,
}
#[derive(Deserialize, Serialize)]
struct Graph {
    name: String,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
}
#[derive(Deserialize)]
struct Response {
    intent: Intent,
    workflow: Option<Graph>,
}
#[derive(Deserialize)]
struct Record {
    request: Request,
    response: Option<Response>,
    outcome: String,
    started_at: String,
    mode: Option<String>,
}
#[derive(Deserialize)]
struct Session {
    mode: String,
}
#[derive(Deserialize)]
struct Generation {
    response: Option<Response>,
}
#[derive(Deserialize)]
struct Snapshot {
    version: u8,
    generation: Generation,
    // The run's Input values (contract 3.10): what an approval request's Input references point at (KAN-64).
    #[serde(default, deserialize_with = "lenient")]
    inputs: Option<BTreeMap<String, String>>,
}
#[derive(Deserialize, Serialize)]
struct Step {
    node_id: String,
    attempt: u32,
    outputs: BTreeMap<String, String>,
    verdict: Option<String>,
    issues: Vec<String>,
}
#[derive(Deserialize)]
struct Run {
    id: String,
    status: String,
    updated_at: String,
    steps: Vec<Step>,
    output: BTreeMap<String, String>,
    error: Option<String>,
    snapshot: Option<Snapshot>,
    // Resume fields (contract 3.10, KAN-45~49) are passed on under the record's names.
    // A missing field, or one that does not match contract 3.10 (as checked again by the
    // screen's decode), reads as absent: it never makes the whole run unreadable.
    #[serde(default, deserialize_with = "lenient")]
    resumed_from: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    resume: Option<Resume>,
    #[serde(default, deserialize_with = "lenient")]
    partial: Option<Partial>,
    #[serde(default, deserialize_with = "lenient")]
    node_runs: Option<Vec<NodeRun>>,
    // Approval decisions of the run chain (KAN-64, contract 3.10), read leniently like the resume fields.
    #[serde(default, deserialize_with = "lenient")]
    approvals: Option<Vec<Approval>>,
}
fn lenient<'de, D, T>(d: D) -> std::result::Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    // Captured as raw text first, so even a value nested past the parser's depth limit
    // only drops this field, as an unknown field would be skipped.
    let raw = <Box<serde_json::value::RawValue>>::deserialize(d)?;
    Ok(serde_json::from_str(raw.get()).ok())
}
#[derive(Deserialize, Serialize)]
struct Resume {
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovered_interrupted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    excluded: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approved: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rejected: Option<Vec<String>>,
}
/// The two fields that tell whether a run is the decision on a waiting run (KAN-72, contract 3.12). Read leniently:
/// a record this reader refuses otherwise still counts, as it does for the Runtime.
#[derive(Deserialize)]
struct Decision {
    #[serde(default, deserialize_with = "lenient")]
    resumed_from: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    resume: Option<DecisionKind>,
}
#[derive(Deserialize)]
struct DecisionKind {
    kind: String,
}
#[derive(Deserialize, Serialize)]
struct Approval {
    node_id: String,
    decision: String,
    decided_at: String,
    asked_in: String,
}
/// What a step waiting for approval would run with (KAN-64): the plan's reason, where each input port's value is in the
/// same run (an Input port in the run's `inputs`, or a step output in `steps`), its empty ports.
#[derive(Deserialize, Serialize)]
struct ApprovalRequest {
    requested_at: String,
    reason: Option<String>,
    input_refs: BTreeMap<String, InputRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    missing: Option<Vec<MissingInput>>,
    // Records made before KAN-72 have none.
    #[serde(skip_serializing_if = "Option::is_none")]
    reject_impact: Option<RejectImpact>,
}
/// What rejecting this step alone would do (KAN-72), as the Runtime computed it when the step began to wait.
#[derive(Deserialize, Serialize)]
struct RejectImpact {
    blocked: Vec<String>,
    partial: Vec<String>,
    final_review_blocked: bool,
}
/// An Input node port (no `step_index`) or a work step's output port in `steps[step_index]`.
#[derive(Deserialize, Serialize)]
struct InputRef {
    node_id: String,
    port: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    step_index: Option<u32>,
}
#[derive(Deserialize, Serialize)]
struct MissingInput {
    port: String,
    source_node: String,
    reason: String,
}
#[derive(Deserialize, Serialize)]
struct Partial {
    excluded: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    rejected: Option<Vec<String>>,
}
// Only what the screen needs: times, errors and step outputs stay in the record.
#[derive(Deserialize, Serialize)]
struct NodeRun {
    node_id: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked_by: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skip_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reused_from: Option<ReusedFrom>,
    #[serde(skip_serializing_if = "Option::is_none")]
    approval_request: Option<ApprovalRequest>,
    attempts: Vec<Attempt>,
}
#[derive(Deserialize, Serialize)]
struct ReusedFrom {
    run_id: String,
    step_index: u32,
}
#[derive(Deserialize, Serialize)]
struct Attempt {
    sequence: std::num::NonZeroU32,
    cause: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    step_index: Option<u32>,
}
fn valid_graph(graph: &Graph) -> bool {
    let ids: std::collections::HashSet<_> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
    !graph.name.is_empty()
        && !ids.is_empty()
        && ids.len() == graph.nodes.len()
        && graph.nodes.len() <= 30
        && graph.edges.len() <= 200
        && graph.nodes.iter().all(|n| {
            !n.id.is_empty()
                && !n.name.is_empty()
                && matches!(n.kind.as_str(), "input" | "work_step" | "output")
        })
        && graph
            .edges
            .iter()
            .all(|e| ids.contains(e.source_node.as_str()) && ids.contains(e.target_node.as_str()))
}
fn graph(response: &Option<Response>) -> Option<&Graph> {
    response.as_ref()?.workflow.as_ref()
}
fn brief(s: &str) -> String {
    s.chars().take(180).collect()
}

#[derive(Default)]
struct Page {
    items: Vec<Value>,
    warnings: Vec<Value>,
    size: usize,
    reads: usize,
    /// The runs of the current plan that a record already read continues by approval (KAN-72).
    decided: Vec<String>,
}
impl Page {
    fn add(&mut self, item: Value) -> Result<()> {
        self.size += serde_json::to_vec(&item)
            .map_err(|_| "INVALID_RECORD")?
            .len();
        if self.size > 2_000_000 {
            return Err("RESPONSE_LIMIT");
        }
        self.items.push(item);
        Ok(())
    }
    fn warn(&mut self, task: &str, run: Option<&str>, file: &str, code: &str) {
        if self.warnings.len() < 64 {
            self.warnings
                .push(json!({"taskId":task,"runId":run,"file":file,"code":code}));
        } else if self.warnings.len() == 64 {
            self.warnings.push(
                json!({"taskId":task,"runId":null,"file":"workspace","code":"WARNING_LIMIT"}),
            );
        }
    }
    fn count(&mut self) -> Result<()> {
        self.reads += 1;
        if self.reads > 4096 {
            Err("ENTRY_LIMIT")
        } else {
            Ok(())
        }
    }
}
fn ids(dir: &Dir) -> Result<Vec<String>> {
    let mut names = dir.names()?;
    names.retain(|v| uuid(v));
    names.sort();
    Ok(names)
}

/// A task that could not be read, and the entry (relative to `desktop-tasks`) that failed.
/// Folders end with `/`; any other failure is reported against `record.json`.
struct Failure {
    file: String,
    code: &'static str,
}
impl From<&'static str> for Failure {
    fn from(code: &'static str) -> Self {
        Self {
            file: "record.json".into(),
            code,
        }
    }
}
fn at(file: String) -> impl FnOnce(&'static str) -> Failure {
    move |code| Failure { file, code }
}

fn visit_task(
    root: &Dir,
    task: &str,
    q: &Query,
    page: &mut Page,
) -> std::result::Result<(), Failure> {
    page.count()?;
    let folder = root.dir(task).map_err(at(format!("{task}/")))?;
    let read_record = || {
        let r: Record = parse(&folder, "record.json")?;
        let flow = graph(&r.response);
        if !matches!(
            r.outcome.as_str(),
            "draft" | "needs_clarification" | "failed"
        ) || r.started_at.is_empty()
            || r.request.request.is_empty()
            || (r.outcome == "draft" && flow.is_none())
            || (r.outcome == "draft" && flow.is_some_and(|g| !valid_graph(g)))
        {
            return Err("INVALID_RECORD");
        }
        Ok(r)
    };
    let record = match read_record() {
        Ok(r) => Some(r),
        Err(code) => {
            if matches!(q, Query::GetWorkflow { .. } | Query::ListWorkflows {}) {
                return Err(code.into());
            }
            page.warn(task, None, "record.json", code);
            None
        }
    };
    let candidate = record.as_ref().and_then(|r| graph(&r.response));
    // A failed generation can legitimately retain its rejected candidate for diagnosis.
    if candidate.is_some_and(|g| !valid_graph(g)) {
        page.warn(task, None, "record.json", "REJECTED_GRAPH");
    }
    let flow = candidate.filter(|g| valid_graph(g));
    let title = brief(
        flow.map(|g| g.name.as_str())
            .or_else(|| record.as_ref().map(|r| r.request.request.as_str()))
            .unwrap_or(task),
    );
    let session = parse::<Session>(&folder, "session.json");
    if let Err(code) = session.as_ref() {
        page.warn(task, None, "session.json", code);
    }
    let mode = session
        .ok()
        .map(|s| s.mode)
        .or_else(|| record.as_ref().and_then(|r| r.mode.clone()));
    let mode = match mode.as_deref() {
        Some("demo") => "demo",
        Some("live") => "live",
        _ => "unknown",
    };
    if let Some(record) = record
        .as_ref()
        .filter(|_| matches!(q, Query::ListWorkflows {} | Query::GetWorkflow { .. }))
    {
        let mut item = json!({"kind":"workflow","taskId":task,"title":title,"status":record.outcome,"time":record.started_at,"mode":mode});
        if matches!(q, Query::ListWorkflows {}) {
            return Ok(page.add(item)?);
        }
        item["request"] = json!(record.request.request);
        item["goal"] = json!(record.response.as_ref().map(|r| &r.intent.goal));
        item["graph"] = json!(flow);
        match content(&folder, "plan.md") {
            Ok(md) => item["markdown"] = json!(md),
            Err(code) => {
                item["markdown"] = Value::Null;
                page.warn(task, None, "plan.md", code)
            }
        }
        page.add(item)?;
    }
    let runs = match folder.dir("runs") {
        Ok(d) => d,
        Err("MISSING") if q.run().is_none() => return Ok(()),
        Err(code) => return Err(at(format!("{task}/runs/"))(code)),
    };
    let run_ids = match q.run() {
        Some(id) => vec![id.to_owned()],
        None => ids(&runs).map_err(at(format!("{task}/runs/")))?,
    };
    let first = page.items.len();
    page.decided.clear();
    for id in run_ids {
        page.count()?;
        let result = match runs.dir(&id) {
            Ok(dir) => visit_run(&dir, task, &id, &title, mode, record.is_some(), q, page)
                .map_err(|code| ("execution.json".to_owned(), code)),
            Err(code) => Err((format!("{task}/runs/{id}/"), code)),
        };
        if let Err((file, code)) = result {
            if q.run().is_some() || matches!(code, "RESPONSE_LIMIT" | "ENTRY_LIMIT") {
                return Err(code.into());
            }
            page.warn(task, Some(&id), &file, code);
        }
    }
    mark_decided(&runs, q, page, first).map_err(at(format!("{task}/runs/")))?;
    Ok(())
}
/// The run this record decides on: the one it continues by approval (KAN-72, contract 3.12).
fn decision(text: &str) -> Option<String> {
    let record: Decision = serde_json::from_str(text).ok()?;
    record
        .resume
        .filter(|r| r.kind == "approval")
        .and(record.resumed_from)
}
/// Adds `approvalDecided: true` to the rows of waiting runs that already have a decision (KAN-72): a run of the same plan
/// continues them by approval. The waiting record itself never changes, and the decision marks in `approvals/` are not
/// read. A list has read every run of the plan by now; `get_run` has read one, so the others are read here, within the
/// same read limit, until the decision is found.
fn mark_decided(runs: &Dir, q: &Query, page: &mut Page, first: usize) -> Result<()> {
    let waits = |r: &Value| r["kind"] == "run" && r["status"] == "waiting_approval";
    if !page.items[first..].iter().any(waits) {
        return Ok(());
    }
    if let Some(run) = q.run() {
        for id in ids(runs)?.iter().filter(|id| *id != run) {
            if page.decided.iter().any(|d| d == run) {
                break;
            }
            page.count()?;
            // A record that cannot be read says nothing about a decision (its own row already warns).
            if let Ok(text) = runs.dir(id).and_then(|dir| content(&dir, "execution.json")) {
                page.decided.extend(decision(&text));
            }
        }
    }
    for row in page.items[first..].iter_mut().filter(|r| waits(r)) {
        if page.decided.iter().any(|d| row["runId"] == d.as_str()) {
            row["approvalDecided"] = json!(true);
        }
    }
    Ok(())
}
// Grouping these into a struct changes the reader's structure, not just its style.
// Left for a separate refactor; KAN-4 also changes this signature.
#[allow(clippy::too_many_arguments)]
fn visit_run(
    dir: &Dir,
    task: &str,
    id: &str,
    title: &str,
    mode: &str,
    has_workflow: bool,
    q: &Query,
    page: &mut Page,
) -> Result<()> {
    let text = content(dir, "execution.json")?;
    // Before the checks below: a record refused as a run can still be a decision.
    if !matches!(q, Query::ListArtifacts {} | Query::GetArtifact { .. }) {
        page.decided.extend(decision(&text));
    }
    let run: Run = serde_json::from_str(&text).map_err(|_| "INVALID_RECORD")?;
    if run.id != id
        || run.updated_at.is_empty()
        || !matches!(
            run.status.as_str(),
            "checked"
                | "running"
                | "completed"
                | "needs_review"
                | "failed"
                | "cancelled"
                | "waiting_approval"
        )
        || run.steps.iter().any(|s| {
            s.node_id.is_empty()
                || s.attempt == 0
                || !matches!(s.verdict.as_deref(), None | Some("pass" | "needs_revision"))
        })
    {
        return Err("INVALID_RECORD");
    }
    let snapshot = run
        .snapshot
        .as_ref()
        .and_then(|s| graph(&s.generation.response));
    if run.snapshot.as_ref().is_some_and(|s| s.version != 1)
        || snapshot.is_some_and(|g| !valid_graph(g))
    {
        return Err("INVALID_RECORD");
    }
    let title = snapshot
        .map(|g| brief(&g.name))
        .unwrap_or_else(|| title.to_owned());
    let mut artifacts = Vec::new();
    for name in FILES {
        let expected = match name {
            "answer.md" => run.status == "completed",
            // A run waiting for approval (KAN-64) writes no unfinished draft or review: approving continues it.
            "draft.md" => {
                !matches!(run.status.as_str(), "completed" | "running" | "waiting_approval")
                    && run.steps.iter().any(|s| s.verdict.is_none())
            }
            _ => {
                !matches!(run.status.as_str(), "completed" | "running" | "waiting_approval")
                    && run.steps.iter().any(|s| s.verdict.is_some())
            }
        };
        let metadata = dir
            .file(name)
            .and_then(|f| f.metadata().map_err(|_| "UNREADABLE"));
        match metadata {
            Ok(m) if m.len() <= store::LIMIT as u64 => artifacts.push(name),
            Err("MISSING") if !expected => (),
            other => {
                let code = other.err().unwrap_or("SIZE_LIMIT");
                if matches!(q, Query::GetArtifact{name: requested,..} if requested == name) {
                    return Err(code);
                }
                page.warn(task, Some(id), name, code);
            }
        }
    }
    let base = json!({"taskId":task,"runId":id,"title":title,"hasWorkflow":has_workflow,"status":run.status,"time":run.updated_at,"mode":mode});
    if !matches!(q, Query::ListArtifacts {} | Query::GetArtifact { .. }) {
        let mut row = base.clone();
        row["kind"] = json!("run");
        row["files"] = json!(artifacts);
        // List flags are written only when true, so rows of runs without them keep their old size.
        if run.resumed_from.is_some() {
            row["resumed"] = json!(true);
        }
        if run.partial.is_some() {
            row["hasPartial"] = json!(true);
        }
        if matches!(q, Query::GetRun { .. }) {
            row["steps"] = json!(run.steps);
            row["graph"] = json!(snapshot);
            row["output"] = json!(run.output);
            row["error"] = json!(run.error);
            for (key, value) in [
                ("resumed_from", json!(run.resumed_from)),
                ("resume", json!(run.resume)),
                ("partial", json!(run.partial)),
                ("node_runs", json!(run.node_runs)),
                ("approvals", json!(run.approvals)),
                (
                    "inputs",
                    json!(run.snapshot.as_ref().and_then(|s| s.inputs.as_ref())),
                ),
            ] {
                if !value.is_null() {
                    row[key] = value;
                }
            }
        }
        page.add(row)?;
    }
    if matches!(q, Query::ListArtifacts {} | Query::GetArtifact { .. }) {
        for name in artifacts {
            let mut row = base.clone();
            row["kind"] = json!("artifact");
            row["name"] = json!(name);
            if let Query::GetArtifact { name: wanted, .. } = q {
                if wanted != name {
                    continue;
                }
                row["markdown"] = json!(content(dir, name)?);
            }
            page.add(row)?;
        }
    }
    Ok(())
}

pub(super) fn query(data: &Path, q: Query) -> Result<Value> {
    if q.task().is_some_and(|s| !uuid(s))
        || q.run().is_some_and(|s| !uuid(s))
        || matches!(&q,Query::GetArtifact{name,..} if !FILES.contains(&name.as_str()))
    {
        return Err("INVALID_ID");
    }
    let mut page = Page::default();
    let read = (|| {
        let anchor = Dir::anchor(data)?;
        let root = anchor.dir("desktop-tasks")?;
        let tasks = match q.task() {
            Some(id) => vec![id.to_owned()],
            None => ids(&root)?,
        };
        for task in tasks {
            if let Err(Failure { file, code }) = visit_task(&root, &task, &q, &mut page) {
                if !q.list() || matches!(code, "RESPONSE_LIMIT" | "ENTRY_LIMIT") {
                    return Err(code);
                }
                page.warn(&task, None, &file, code);
            }
        }
        Ok(())
    })();
    if let Err(code) = read
        && !(code == "MISSING" && q.list())
    {
        return Err(code);
    }
    if !q.list() && page.items.is_empty() {
        return Err("MISSING");
    }
    page.items
        .sort_by(|a, b| b["time"].as_str().cmp(&a["time"].as_str()));
    let reply = json!({"items":page.items,"warnings":page.warnings});
    if serde_json::to_vec(&reply)
        .map_err(|_| "INVALID_RECORD")?
        .len()
        > store::LIMIT
    {
        return Err("RESPONSE_LIMIT");
    }
    Ok(reply)
}
#[tauri::command]
pub async fn workspace_query<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: Query,
) -> Result<Value> {
    let data = crate::data_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || query(&data, request))
        .await
        .map_err(|_| "QUERY_FAILED")?
}

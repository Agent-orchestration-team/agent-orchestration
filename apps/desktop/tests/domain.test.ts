import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeFailure, validatePlan } from "../src/domain/plan";
import { inputProblem, runErrorMessage, validateRun } from "../src/domain/run";
import { decode, formatTime } from "../src/domain/workspace";
import { composeRequest, readTextFiles } from "../src/domain/attachments";
import { pathOf, routeOf } from "../src/app/routes";
import { requestProblem } from "../src/app/store";
import { defaultPositions, stepLabel } from "../src/components/Graph";
import { nodeStatuses } from "../src/domain/stepStatus";
import { planInputs } from "../src/features/Workflow";
import fixture from "../src/platform/browserDemo.fixture.json";
import type { Graph, Query, Run } from "../src/domain/workspace";
import replies from "./fixtures/workspace-resume.json";
import approvalReplies from "./fixtures/approval-waiting-reply.json";
import rejectedReplies from "./fixtures/approval-rejected-reply.json";

const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const runId = "33333333-aaaa-4aaa-8aaa-333333333333";
const folder = "/tasks/" + taskId + "/runs/" + runId + "/";
const draft = { taskId, mode: "demo", status: "draft", inputs: [], markdown: "# 계획\n\n1. 조사" };
const completed = {
  status: "completed", mode: "demo", taskId, runId, markdown: "## 답변\n\n- 결과", draft: null, review: null, error: null,
  issues: [], artifacts: [{ name: "answer.md", path: folder + "answer.md" }], recordPath: folder + "execution.json",
};
const graph = fixture.graph as Graph;
afterEach(() => vi.restoreAllMocks());

describe("plan replies", () => {
  it("shows only trusted diagnostic labels when graph validation is exhausted", () => {
    const result = validatePlan({ status: "failed", error: "VALIDATION_FAILED",
      validationCodes: ["INVALID_PREREQUISITE", "BOUNDARY_COUNT", "private test value"], message: "private test value" }, "live");
    expect(result).toMatchObject({ kind: "failed", message: expect.stringContaining("입력 선행 조건 참조") });
    expect(JSON.stringify(result)).not.toMatch(/private test value|Provider 설정/);
  });
  it("names what to check for the parallel (DAG) plan rules", () => {
    const message = (codes: string[]) => {
      const reply = validatePlan({ status: "failed", error: "VALIDATION_FAILED", validationCodes: codes }, "live");
      return reply.kind === "failed" ? reply.message : "";
    };
    expect(message(["UNREACHABLE_NODE"])).toBe(
      "생성된 계획이 검증을 통과하지 못했습니다. 확인 항목: 입력에서 이어지지 않는 단계. (VALIDATION_FAILED)");
    expect(message(["NOT_REVIEWED"])).toContain("확인 항목: 최종 검토로 이어지지 않는 단계.");
    expect(message(["NOT_REVIEWED", "UNREACHABLE_NODE"])).toContain(
      "확인 항목: 입력에서 이어지지 않는 단계, 최종 검토로 이어지지 않는 단계.");
    expect(message(["BOUNDARY_ORDER"])).toContain("확인 항목: 입력에서 출력까지의 연결.");
    expect(message(["REVIEW_NOT_LAST"])).toContain("확인 항목: 최종 검토 뒤의 연결(출력으로만 이어져야 함).");
    expect(message(["REVIEW_RESULT_MISSING"])).toContain("확인 항목: 최종 검토가 받지 않은 작업 결과.");
    expect(message(["PARTIAL_INPUT_NOT_FAN_IN"])).toContain("확인 항목: 일부 입력 허용 표시(앞 작업이 둘 이상인 단계에만 가능).");
    expect(message(["NON_SEQUENTIAL_GRAPH"])).toBe(
      "생성된 계획이 구조 또는 정책 검증을 통과하지 못했습니다. (VALIDATION_FAILED)");
  });
  it("classifies Provider and Runtime failures without exposing untrusted messages", () => {
    for (const error of ["CONFIG_INVALID", "HTTP_401", "RUNTIME_TIMEOUT"]) {
      const reply = validatePlan({ status: "failed", error, message: "private test value" }, "live");
      expect(reply).toMatchObject({ kind: "failed", message: expect.stringContaining(error) });
      expect(JSON.stringify(reply)).not.toContain("private test value");
    }
  });
  it.each([null, [], "json", { ...draft, markdown: "  " }, { ...draft, taskId: undefined },
    { ...draft, mode: "live" }, { ...draft, status: "completed" }, { ...draft, requestId: "unrelated" },
    { ...draft, inputs: [{ required: "yes" }] }, { status: "failed", error: 3 },
  ])("rejects an invalid plan envelope %#", value => {
    expect(validatePlan(value, "demo")).toMatchObject({ kind: "failed", message: expect.stringContaining("형식") });
  });
  it("keeps input metadata and readiness blockers", () => {
    const reply = validatePlan({ ...draft, inputs: [{ name: "notes", description: "회의록", required: true }], blockers: ["TOOLS_NOT_SUPPORTED"] }, "demo");
    expect(reply).toEqual({ kind: "generated", taskId, markdown: draft.markdown, blockers: ["TOOLS_NOT_SUPPORTED"],
      inputs: [{ name: "notes", description: "회의록", required: true, type: "text" }] });
  });
});

describe("run replies", () => {
  it("recognizes actual blocked readiness and sanitizes CLI/provider failures", () => {
    const failed = { ...completed, status: "failed", error: "MISSING_INPUT", markdown: "", artifacts: [],
      issues: [{ code: "MISSING_INPUT", node_id: "input", detail: "private value" }] };
    expect(validateRun(failed, taskId, "demo")).toMatchObject({ kind: "blocked" });
    const error = validateRun({ ...failed, error: "API_HTTP_401", issues: [], message: "private value" }, taskId, "demo");
    expect(error.message).toContain("401");
    expect(JSON.stringify(error)).not.toContain("private value");
    expect(validateRun({ status: "failed", error: "RUNTIME_TIMEOUT" }, taskId, "demo").message).toContain("제한 시간");
  });
  it("tells the person's cancellation from the run time limit (KAN-42)", () => {
    const stopped = { ...completed, status: "cancelled", markdown: "", artifacts: [] };
    const cancelled = validateRun({ ...stopped, error: "CANCELLED" }, taskId, "demo");
    expect(cancelled).toMatchObject({ kind: "failed" });
    expect(cancelled.message).toContain("취소됨");
    expect(cancelled.message).not.toContain("제한 시간");
    const timedOut = validateRun({ ...stopped, error: "RUN_TIMEOUT" }, taskId, "demo");
    expect(timedOut.message).toBe("실행 제한 시간이 지났습니다. 실행 기록을 확인하세요.");
    // Records saved before KAN-42 keep the time-limit message they always had.
    expect(validateRun({ ...stopped, error: "CANCELLED_OR_TIMEOUT" }, taskId, "demo").message).toBe(timedOut.message);
    expect(runErrorMessage("CANCELLED")).toBe("취소됨: 실행을 멈췄습니다. 실행 기록을 확인하세요.");
  });
  it("accepts legacy replies without artifact metadata", () => {
    const { artifacts, ...legacy } = completed;
    expect(artifacts).toHaveLength(1);
    expect(validateRun(legacy, taskId, "demo")).toMatchObject({ kind: "completed", recordPath: legacy.recordPath, artifacts: [] });
  });
  it("rejects a reply for another plan or mode", () => {
    expect(validateRun(completed, runId, "demo").kind).toBe("failed");
    expect(validateRun(completed, taskId, "live").message).toContain("일치하지");
  });
  it("orders input problems the way a person fixes them", () => {
    const fields = [{ name: "notes", description: "회의록", required: true, type: "text" }];
    expect(inputProblem(fields, ["TOOLS_NOT_SUPPORTED"], {})).toContain("도구");
    expect(inputProblem(fields, [], {})).toContain("필수 자료");
    expect(inputProblem(fields, [], { notes: "x".repeat(20001) })).toContain("20,000자");
    expect(inputProblem(fields, [], { notes: "내용" })).toBe("");
    expect(inputProblem([{ ...fields[0], type: "file_ref" }], [], {})).toContain("자료형");
  });
});

describe("workspace query", () => {
  const plan = { kind: "workflow", taskId, title: "계획 이름", mode: "demo", status: "draft", time: "2026-11-30T01:00:00Z" };
  const run = { ...plan, kind: "run", hasWorkflow: true, runId, status: "completed", files: ["answer.md"] };
  const artifact = { ...run, kind: "artifact", name: "answer.md" };
  const page = (...items: unknown[]) => ({ items, warnings: [] });
  it("rejects mismatched identities, malformed details and bad graph references", () => {
    const q = { action: "get_artifact", taskId, runId, name: "answer.md" } as const;
    for (const payload of [null, page(), page({ ...artifact, markdown: 1 }), page({ ...artifact, markdown: "ok", taskId: runId }),
      page({ ...artifact, markdown: "ok", name: "draft.md" }), { items: [], warnings: [null] }])
      expect(() => decode(payload, q)).toThrow();
    expect(() => decode(page({ ...plan, goal: null, markdown: null, request: "x", graph: { name: "x", nodes: [], edges: [{ source_node: "x" }] } }),
      { action: "get_workflow", taskId })).toThrow();
  });
  it("accepts node details from the current query and the older id/name/type shape", () => {
    const detail = { ...plan, goal: null, markdown: null, request: "x" };
    expect(decode(page({ ...detail, graph }), { action: "get_workflow", taskId }).items).toHaveLength(1);
    const legacy = { ...graph, nodes: graph.nodes.map(({ id, name, type }) => ({ id, name, type })) };
    expect(decode(page({ ...detail, graph: legacy }), { action: "get_workflow", taskId }).items).toHaveLength(1);
    const partial = { ...graph, nodes: graph.nodes.map(node => ({ ...node, task: { kind: "work", partial_input: true } })) };
    expect(decode(page({ ...detail, graph: partial }), { action: "get_workflow", taskId }).items).toHaveLength(1);
    const badPartial = { ...graph, nodes: graph.nodes.map(node => ({ ...node, task: { kind: "work", partial_input: "true" } })) };
    expect(() => decode(page({ ...detail, graph: badPartial }), { action: "get_workflow", taskId })).toThrow();
    const badTask = { ...graph, nodes: graph.nodes.map(node => ({ ...node, task: { purpose: 3 } })) };
    expect(() => decode(page({ ...detail, graph: badTask }), { action: "get_workflow", taskId })).toThrow();
  });
  it("accepts resume fields under the record names and still reads runs without them", () => {
    const q = { action: "get_run", taskId, runId } as const;
    const detail = { ...run, steps: [], graph: null, output: {}, error: null };
    expect(decode(page(detail), q).items).toHaveLength(1);
    expect(decode(page(run), { action: "list_runs" }).items).toHaveLength(1);
    expect(decode(page({ ...run, resumed: true, hasPartial: true }), { action: "list_runs" }).items).toHaveLength(1);
    const resumed = {
      ...detail, resumed: true, hasPartial: true, resumed_from: taskId, resume: { kind: "partial", excluded: ["draft"] }, partial: { excluded: ["draft"] },
      node_runs: [
        { node_id: "draft", status: "skipped", skip_reason: "excluded", attempts: [] },
        { node_id: "merge", status: "blocked", blocked_by: ["draft"], attempts: [] },
        { node_id: "review", status: "completed", reused_from: { run_id: taskId, step_index: 0 }, attempts: [
          { sequence: 1, cause: "initial", status: "failed" }, { sequence: 2, cause: "reused", status: "completed", step_index: 0 }] },
      ],
    };
    expect(decode(page(resumed), q).items[0]).toEqual(resumed);
    expect(decode(page({ ...detail, resume: { kind: "resume", recovered_interrupted: true } }), q).items).toHaveLength(1);
    expect(decode(page({ ...detail, resume: { kind: "from_step", from: ["review"] } }), q).items).toHaveLength(1);
    const review = resumed.node_runs[2];
    for (const bad of [{ hasPartial: "yes" }, { resumed: 1 }, { resumed_from: null }, { resume: { kind: 1 } }, { resume: { kind: "resume", from: "review" } },
      { partial: { excluded: "draft" } }, { node_runs: {} }, { node_runs: [{ node_id: "draft", status: "skipped" }] },
      { node_runs: [{ ...review, blocked_by: "draft" }] }, { node_runs: [{ ...review, reused_from: { run_id: taskId, step_index: -1 } }] },
      { node_runs: [{ ...review, attempts: [{ sequence: 0, cause: "initial", status: "failed" }] }] },
      { node_runs: [{ ...review, attempts: [{ sequence: 1, cause: "initial", status: "completed", step_index: "0" }] }] }])
      expect(() => decode(page({ ...detail, ...bad }), q), JSON.stringify(bad)).toThrow();
  });
  it("reads a run waiting for approval and its approval fields without error (KAN-64)", () => {
    const q = { action: "get_run", taskId, runId } as const;
    const detail = { ...run, steps: [{ node_id: "draft", attempt: 1, outputs: { result: "초안" }, issues: [], verdict: null }], graph: null, output: {}, error: null };
    const waiting = {
      ...detail, status: "waiting_approval", inputs: { source: "원본" }, resumed: true, resumed_from: taskId, resume: { kind: "approval", approved: ["write"] },
      approvals: [{ node_id: "write", decision: "approved", decided_at: "2026-12-18T00:00:00.000Z", asked_in: taskId }],
      node_runs: [
        { node_id: "write", status: "waiting_approval", attempts: [], approval_request: { requested_at: "2026-12-18T00:00:01.000Z",
          reason: "보내기 전에 확인", input_refs: { source: { node_id: "input", port: "source" }, draft: { node_id: "draft", port: "result", step_index: 0 } }, missing: [{ port: "extra", source_node: "draft", reason: "excluded" }] } },
        { node_id: "review", status: "pending", attempts: [] },
      ],
      graph: { name: "계획", nodes: [{ id: "write", name: "작성", type: "work_step", task: { kind: "work", hitl_policy: "before_run", hitl_reason: "보내기 전에 확인" } }], edges: [] },
    };
    expect(decode(page(waiting), q).items[0]).toEqual(waiting);
    expect(decode(page({ ...run, status: "waiting_approval" }), { action: "list_runs" }).items).toHaveLength(1);
    const reasonNull = { ...waiting.node_runs[0], approval_request: { ...waiting.node_runs[0].approval_request, reason: null, missing: undefined } };
    expect(decode(page({ ...waiting, node_runs: [reasonNull] }), q).items).toHaveLength(1);
    // Unknown fields (a later kind for tool approvals) are not refused.
    expect(decode(page({ ...waiting, approvals: [{ ...waiting.approvals[0], kind: "step" }],
      node_runs: [{ ...waiting.node_runs[0], approval_request: { ...waiting.node_runs[0].approval_request, kind: "step" } }] }), q).items).toHaveLength(1);
    const request = waiting.node_runs[0].approval_request;
    for (const bad of [{ resume: { kind: "approval", approved: "write" } }, { approvals: {} }, { approvals: [{ node_id: "write" }] },
      { node_runs: [{ ...waiting.node_runs[0], approval_request: { ...request, input_refs: { source: "원본" } } }] },
      { node_runs: [{ ...waiting.node_runs[0], approval_request: { ...request, input_refs: { draft: { node_id: "draft", port: "result", step_index: -1 } } } }] },
      { node_runs: [{ ...waiting.node_runs[0], approval_request: { ...request, input_refs: undefined } }] },
      { inputs: { source: 1 } },
      { node_runs: [{ ...waiting.node_runs[0], approval_request: { ...request, reason: 3 } }] },
      { node_runs: [{ ...waiting.node_runs[0], approval_request: { ...request, missing: [{ port: "x" }] } }] },
      { graph: { ...waiting.graph, nodes: [{ ...waiting.graph.nodes[0], task: { hitl_policy: true } }] } }])
      expect(() => decode(page({ ...waiting, ...bad }), q), JSON.stringify(bad)).toThrow();
  });
  it("reads an agent_task reply that stopped before an approval point (KAN-64)", () => {
    const waiting = { ...completed, status: "waiting_approval", markdown: "", artifacts: [] };
    expect(validateRun(waiting, taskId, "demo")).toMatchObject({ kind: "waiting_approval", runId, recordPath: folder + "execution.json" });
    expect(validateRun({ ...waiting, error: "X" }, taskId, "demo").kind).toBe("failed");
    expect(validateRun({ ...waiting, markdown: "x" }, taskId, "demo")).toMatchObject({ kind: "failed", message: expect.stringContaining("형식") });
    expect(validateRun({ ...waiting, draft: "초안", artifacts: [{ name: "draft.md", path: folder + "draft.md" }] }, taskId, "demo").message).toContain("형식");
  });
  it("decodes the Rust reader's reply for a waiting record the Runtime wrote, and resolves its input references (KAN-64)", () => {
    // Last link of the chain: approval-waiting-record.json (written by packages/agent-runtime/tests/approval-wait.test.ts)
    // → registered workspace_query (src-tauri/tests/workspace_ipc.rs) → approval-waiting-reply.json → decode() here.
    const [list, detail] = approvalReplies as { name: string; query: Query; reply: unknown }[];
    expect(decode(list!.reply, list!.query).items).toHaveLength(1);
    const run = decode(detail!.reply, detail!.query).items[0] as Run;
    expect(run.status).toBe("waiting_approval");
    const waiting = run.node_runs!.find(n => n.status === "waiting_approval")!;
    expect(waiting.approval_request!.reason).toBe("보내기 전에 확인");
    // Each reference points at a value the same reply carries: the run's inputs or one of its steps.
    const values = Object.fromEntries(Object.entries(waiting.approval_request!.input_refs).map(([port, ref]) => {
      if (ref.step_index === undefined) return [port, run.inputs![ref.port]];
      const step = run.steps![ref.step_index]!;
      expect(step.node_id).toBe(ref.node_id);
      return [port, step.outputs[ref.port]];
    }));
    expect(values).toEqual({ in_a: "a 결과", in_input: "원본 자료" });
  });
  it("decodes the Rust reader's replies for runs with a rejection the Runtime wrote (KAN-72)", () => {
    // approval-rejected-records.json (packages/agent-runtime/tests/approval-reject.test.ts) → registered workspace_query
    // (src-tauri/tests/workspace_ipc.rs) → approval-rejected-reply.json → decode() here.
    const [list, ...details] = rejectedReplies as { name: string; query: Query; reply: unknown }[];
    const rows = decode(list!.reply, list!.query).items as Run[];
    expect(rows.map(r => [r.runId.slice(-2), r.status, r.approvalDecided, r.hasPartial]).sort()).toEqual([
      ["31", "waiting_approval", true, undefined], ["32", "completed", undefined, true],
      ["33", "waiting_approval", true, undefined], ["34", "cancelled", undefined, undefined]]);
    const [waiting, partial, , ended] = details.map(d => decode(d.reply, d.query).items[0] as Run);
    expect(waiting!.approvalDecided).toBe(true);
    expect(waiting!.node_runs!.find(n => n.status === "waiting_approval")!.approval_request!.reject_impact)
      .toEqual({ blocked: ["c"], partial: ["m"], final_review_blocked: false });
    expect([partial!.resume, partial!.partial, partial!.approvals!.map(a => a.decision)]).toEqual([{ kind: "approval", rejected: ["a"] }, { excluded: [], rejected: ["a"] }, ["rejected"]]);
    expect(partial!.node_runs!.map(n => [n.node_id, n.status, n.skip_reason, n.blocked_by])).toEqual([
      ["a", "skipped", "rejected", undefined], ["b", "completed", undefined, undefined], ["c", "blocked", undefined, ["a"]],
      ["m", "completed", undefined, undefined], ["review", "completed", undefined, undefined]]);
    expect([ended!.status, ended!.error, ended!.partial]).toEqual(["cancelled", "APPROVAL_REJECTED", undefined]);
    for (const bad of [{ approvalDecided: "yes" }, { resume: { kind: "approval", rejected: "a" } }, { partial: { excluded: [], rejected: "a" } },
      ...[{ blocked: "c", partial: [], final_review_blocked: false }, { blocked: [], partial: [] }].map(reject_impact =>
        ({ node_runs: [{ node_id: "a", status: "waiting_approval", attempts: [], approval_request: { requested_at: "t", reason: null, input_refs: {}, reject_impact } }] }))])
      expect(() => decode({ items: [{ ...partial, ...bad }], warnings: [] }, details[1]!.query), JSON.stringify(bad)).toThrow();
  });
  it("reads an agent_task reply that a rejection ended (KAN-72)", () => {
    const ended = { ...completed, status: "cancelled", error: "APPROVAL_REJECTED", markdown: "", draft: "초안", artifacts: [{ name: "draft.md", path: folder + "draft.md" }] };
    expect(validateRun(ended, taskId, "demo")).toMatchObject({ kind: "failed", runId, draft: "초안" });
    expect(validateRun(ended, taskId, "demo").message).not.toContain("형식");
  });
  it("decodes the Rust reader's own replies, including the malformed records it reads leniently", () => {
    // Written by src-tauri/tests/workspace_ipc.rs from records with sequence 0, a missing attempts list
    // and node_runs nested past the parser limit; every reply must decode, never INVALID_RESPONSE.
    const cases = replies as { name: string; query: Query; reply: unknown }[];
    expect(cases.map(c => c.name)).toEqual(["list", "resumed", "sequence 0", "no attempts", "deep nesting", "old record"]);
    for (const { name, query, reply } of cases) {
      const { items } = decode(reply, query);
      const row = items[0] as Run;
      if (name === "list") expect(items.map(i => [(i as Run).resumed, (i as Run).hasPartial])).toEqual([...Array(4).fill([true, true]), [undefined, undefined]]);
      else expect(row.node_runs !== undefined, name).toBe(name === "resumed");
      if (name !== "list" && name !== "old record") expect([row.resumed_from, row.partial], name).toEqual([replies[5].query.runId, { excluded: ["draft"] }]);
    }
  });
  it("compares mode and node type only as strings, and shows unreadable times as unknown", () => {
    expect(() => decode(page({ ...plan, mode: ["demo"] }), { action: "list_workflows" })).toThrow();
    const detail = { ...plan, goal: null, markdown: null, request: "x" };
    const arrayType = { ...graph, nodes: graph.nodes.map(node => ({ ...node, type: [node.type] })) };
    expect(() => decode(page({ ...detail, graph: arrayType }), { action: "get_workflow", taskId })).toThrow();
    // A bad time is still a string: the record is listed, and only its time is shown as unknown.
    expect(decode(page({ ...plan, time: "not a date" }), { action: "list_workflows" }).items).toHaveLength(1);
    expect(formatTime("not a date")).toBe("시각 미확인");
    expect(formatTime(plan.time)).toBe(new Date(plan.time).toLocaleString("ko-KR"));
  });
});

describe("error messages", () => {
  it("passes every Rust agent_task message through and explains a missing data folder", () => {
    for (const message of ["앱 데이터 폴더를 만들 수 없습니다.", "Runtime 작업 처리 실패", "요청 형식 오류", "입력 자료 크기 초과",
      "Runtime 입력 오류", "Runtime 입력 전달 실패", "Runtime 출력 오류", "Runtime 출력 읽기 실패", "이미 AI 작업이 실행 중입니다."])
      expect(bridgeFailure(message).message).toBe(message);
    expect(bridgeFailure("DATA_DIR_UNAVAILABLE").message).toContain("AGENT_WORKSPACE_DATA_DIR");
    expect(bridgeFailure("secret detail").message).toContain("Workflow 통신 오류");
    expect(runErrorMessage("STRUCTURED_OUTPUT_UNSUPPORTED")).toContain("구조화 출력");
  });
});

describe("app helpers", () => {
  it("round-trips routes and falls back to Home for unknown paths", () => {
    for (const route of [{ screen: "home" }, { screen: "workflow", taskId }, { screen: "run", taskId, runId }, { screen: "settings" }] as const)
      expect(routeOf(pathOf(route))).toEqual(route);
    expect(routeOf("/workflows/not-an-id")).toEqual({ screen: "home" });
    expect(routeOf("/runs/" + taskId)).toEqual({ screen: "home" });
  });
  it("limits the composed request, attachments included", async () => {
    expect(requestProblem("  ")).toContain("입력");
    expect(requestProblem("가".repeat(20000))).toBe("");
    const files = [new File(["회의 내용"], "notes.md"), new File(["x"], "image.png"), new File(["a\u0000b"], "binary.txt")];
    const { accepted, rejected } = await readTextFiles(files);
    expect(accepted.map(file => file.name)).toEqual(["notes.md"]);
    expect(rejected).toEqual(["image.png", "binary.txt"]);
    expect(composeRequest(" 정리해줘 ", accepted)).toBe("정리해줘\n\n[첨부 자료: notes.md]\n회의 내용");
    expect(requestProblem("가".repeat(19990), accepted)).toContain("첨부");
  });
  it("rejects a text file that can no longer be read", async () => {
    const gone = new File(["x"], "moved.md");
    gone.text = () => Promise.reject(new DOMException("gone", "NotFoundError"));
    const { accepted, rejected } = await readTextFiles([gone, new File(["남은 파일"], "kept.txt")]);
    expect(accepted.map(file => file.name)).toEqual(["kept.txt"]);
    expect(rejected).toEqual(["moved.md"]);
  });
  it("lays out the Runtime demo graph and derives node states from saved steps", () => {
    const positions = defaultPositions(graph);
    expect(Object.keys(positions)).toEqual(graph.nodes.map(node => node.id));
    expect(new Set(Object.values(positions).map(point => `${point.x},${point.y}`)).size).toBe(graph.nodes.length);
    expect(graph.nodes.map(node => stepLabel(graph, node))).toEqual(
      ["INPUT", "WORK STEP 01", "WORK STEP 02", "WORK STEP 03", "WORK STEP 04", "REVIEW 05", "OUTPUT"]);
    const steps = fixture.steps.slice(0, 2);
    const statuses = nodeStatuses(graph, { status: "failed" }, [...steps, { ...steps[1], attempt: 2, verdict: "needs_revision" }]);
    expect(statuses).toMatchObject({ input: "completed", summarize: "completed", compare: "needs_revision", write: "pending", output: "pending" });
    expect(nodeStatuses(graph, { status: "completed" }, fixture.steps).output).toBe("completed");
  });
  it("asks only for inputs other than the request itself", () => {
    expect(planInputs(graph)).toEqual([]);
    const withNotes = { ...graph, nodes: graph.nodes.map(node => node.type === "input"
      ? { ...node, output_ports: [...(node.output_ports ?? []), { name: "notes", description: "회의록", required: false, type: "text" }] } : node) };
    expect(planInputs(withNotes)).toEqual([{ name: "notes", description: "회의록", required: false, type: "text" }]);
  });
});

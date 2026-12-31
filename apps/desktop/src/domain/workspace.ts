import { useEffect, useState } from "react";
import { backend } from "../platform/backend";
import { object, taskIdPattern } from "./plan";

export type FileName = "answer.md" | "draft.md" | "review.md";
export type Query =
  | { action: "list_workflows" | "list_runs" | "list_artifacts" }
  | { action: "get_workflow"; taskId: string }
  | { action: "get_run"; taskId: string; runId: string }
  | { action: "get_artifact"; taskId: string; runId: string; name: FileName };
export type GraphPort = { name: string; description?: string; required?: boolean; type?: string };
export type GraphNode = {
  id: string; name: string; type: "input" | "work_step" | "output";
  input_ports?: GraphPort[]; output_ports?: GraphPort[];
  // hitl_policy and hitl_reason (KAN-64): the approval point of a step, present only when the plan has it.
  task?: { kind?: string; purpose?: string; instructions?: string; partial_input?: boolean; hitl_policy?: string; hitl_reason?: string } | null;
};
export type GraphEdge = { source_node: string; target_node: string; source_port: string; target_port: string };
export type Graph = { name: string; nodes: GraphNode[]; edges: GraphEdge[] };
export type Step = { node_id: string; attempt: number; outputs: Record<string, string>; issues: string[]; verdict: null | string };
type Summary = { taskId: string; title: string; time: string; status: string; mode: "live" | "demo" | "unknown" };
export type Workflow = Summary & { kind: "workflow"; request?: string; goal?: string | null; graph?: Graph | null; markdown?: string | null };
// Resume fields keep the execution.json names (contract 3.10). Every run row carries two flags, present only
// when true: resumed (the record has resumed_from) and hasPartial (it has partial); the rest is in get_run.
export type Attempt = { sequence: number; cause: string; status: string; step_index?: number };
export type NodeRun = {
  node_id: string; status: string; blocked_by?: string[]; skip_reason?: string;
  reused_from?: { run_id: string; step_index: number }; approval_request?: ApprovalRequest; attempts: Attempt[];
};
// KAN-64: a step waiting for approval (node_runs[].status waiting_approval) and the decisions of the run chain.
// input_refs: where each input port's value is in the same run (contract 3.10): an Input port (no step_index; the value is
// in the run's inputs) or a step output in steps[step_index]. Values are not copied into the request.
export type InputRef = { node_id: string; port: string; step_index?: number };
export type ApprovalRequest = { requested_at: string; reason: string | null; input_refs: Record<string, InputRef>; missing?: { port: string; source_node: string; reason: string }[]; reject_impact?: RejectImpact };
// KAN-72: what rejecting that step alone would do, computed by the Runtime. Absent on records made before it. The effects of
// rejecting several steps together are not the sum of these (contract 3.10).
export type RejectImpact = { blocked: string[]; partial: string[]; final_review_blocked: boolean };
export type Approval = { node_id: string; decision: string; decided_at: string; asked_in: string };
export type Resume = { kind: string; recovered_interrupted?: boolean; from?: string[]; excluded?: string[]; approved?: string[]; rejected?: string[] };
export type Run = Summary & {
  previewInterrupted?: boolean;
  kind: "run"; runId: string; hasWorkflow: boolean; files: FileName[]; steps?: Step[]; output?: Record<string, string>; graph?: Graph | null; error?: string | null;
  // approvalDecided (KAN-72): present only when true, on a waiting_approval run that already has its decision.
  resumed?: boolean; hasPartial?: boolean; approvalDecided?: boolean; resumed_from?: string; resume?: Resume; partial?: { excluded: string[]; rejected?: string[] }; node_runs?: NodeRun[];
  approvals?: Approval[]; inputs?: Record<string, string>;
};
export type Artifact = Summary & { kind: "artifact"; runId: string; name: FileName; markdown?: string };
export type Item = Workflow | Run | Artifact;
export type Warning = { code: string; taskId: string; runId: string | null; file: string };
export type Page = { items: Item[]; warnings: Warning[] };
const string = (v: unknown): v is string => typeof v === "string";
const id = (v: unknown): v is string => string(v) && taskIdPattern.test(v);
const filename = (v: unknown): v is FileName => v === "answer.md" || v === "draft.md" || v === "review.md";
const nullable = (v: unknown) => v === null || string(v);
const mapping = (v: unknown) => object(v) && !Array.isArray(v) && Object.values(v).every(string);
// Port and task details are optional so records from older query builds still decode.
function ports(v: unknown) {
  return v === undefined || (Array.isArray(v) && v.every(p => object(p) && string(p.name)
    && (p.description === undefined || string(p.description)) && (p.required === undefined || typeof p.required === "boolean")
    && (p.type === undefined || string(p.type))));
}
function task(v: unknown) {
  return v === undefined || v === null
    || (object(v) && ["kind", "purpose", "instructions"].every(k => v[k] === undefined || string(v[k]))
      && (v.partial_input === undefined || typeof v.partial_input === "boolean")
      && (v.hitl_policy === undefined || string(v.hitl_policy)) && (v.hitl_reason === undefined || string(v.hitl_reason)));
}
function graph(v: unknown) {
  if (object(v) && Array.isArray(v.nodes) && Array.isArray(v.edges)) {
    const ids = new Set(v.nodes.map(n => object(n) ? n.id : null));
    if (ids.size !== v.nodes.length || v.edges.some(e => !object(e) || !ids.has(e.source_node) || !ids.has(e.target_node))) return false;
  }
  return v === null || (object(v) && string(v.name) && Array.isArray(v.nodes) && v.nodes.every(n => object(n) && string(n.id) && string(n.name) && string(n.type) && ["input", "work_step", "output"].includes(n.type)
    && ports(n.input_ports) && ports(n.output_ports) && task(n.task))
    && Array.isArray(v.edges) && v.edges.every(e => object(e) && [e.source_node, e.target_node, e.source_port, e.target_port].every(string)));
}
function step(v: unknown) {
  return object(v) && string(v.node_id) && typeof v.attempt === "number" && Number.isInteger(v.attempt) && v.attempt > 0
    && mapping(v.outputs) && Array.isArray(v.issues) && v.issues.every(string) && (v.verdict === null || v.verdict === "pass" || v.verdict === "needs_revision");
}
const optional = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v);
const strings = (v: unknown) => Array.isArray(v) && v.every(string);
const index = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
// Older query builds and records without resume fields still decode (KAN-60).
function resumeFields(v: Record<string, unknown>) {
  return optional(v.resumed, b => typeof b === "boolean") && optional(v.hasPartial, b => typeof b === "boolean") && optional(v.approvalDecided, b => typeof b === "boolean") && optional(v.resumed_from, string)
    && optional(v.resume, r => object(r) && string(r.kind) && optional(r.recovered_interrupted, b => typeof b === "boolean")
      && optional(r.from, strings) && optional(r.excluded, strings) && optional(r.approved, strings) && optional(r.rejected, strings))
    && optional(v.previewInterrupted, b => typeof b === "boolean")
    && optional(v.partial, p => object(p) && strings(p.excluded) && optional(p.rejected, strings))
    && optional(v.node_runs, n => Array.isArray(n) && n.every(r => object(r) && string(r.node_id) && string(r.status)
      && optional(r.blocked_by, strings) && optional(r.skip_reason, string)
      && optional(r.reused_from, f => object(f) && string(f.run_id) && index(f.step_index))
      && optional(r.approval_request, a => object(a) && string(a.requested_at) && nullable(a.reason)
        && object(a.input_refs) && !Array.isArray(a.input_refs)
        && Object.values(a.input_refs).every(x => object(x) && string(x.node_id) && string(x.port) && optional(x.step_index, index))
        && optional(a.reject_impact, i => object(i) && strings(i.blocked) && strings(i.partial) && typeof i.final_review_blocked === "boolean")
        && optional(a.missing, m => Array.isArray(m) && m.every(x => object(x) && string(x.port) && string(x.source_node) && string(x.reason))))
      && Array.isArray(r.attempts) && r.attempts.every(a => object(a) && index(a.sequence) && a.sequence > 0 && string(a.cause) && string(a.status)
        && optional(a.step_index, index))))
    && optional(v.approvals, a => Array.isArray(a) && a.every(x => object(x) && string(x.node_id) && string(x.decision) && string(x.decided_at) && string(x.asked_in)))
    && optional(v.inputs, mapping);
}
function item(v: unknown, q: Query): v is Item {
  if (!object(v) || !id(v.taskId) || !string(v.title) || !string(v.time) || !string(v.status) || !string(v.mode) || !["demo", "live", "unknown"].includes(v.mode)) return false;
  if ("taskId" in q && v.taskId !== q.taskId) return false;
  if (v.kind === "workflow") return ["list_workflows", "get_workflow"].includes(q.action) && ["draft", "failed", "needs_clarification"].includes(v.status)
    && (q.action !== "get_workflow" || (string(v.request) && nullable(v.goal) && nullable(v.markdown) && graph(v.graph)));
  if (!id(v.runId) || ("runId" in q && v.runId !== q.runId) || !["checked", "completed", "running", "needs_review", "failed", "cancelled", "waiting_approval"].includes(v.status)) return false;
  if (v.kind === "artifact") return ["list_artifacts", "get_artifact"].includes(q.action) && filename(v.name)
    && (q.action !== "get_artifact" || (v.name === q.name && string(v.markdown)));
  return v.kind === "run" && typeof v.hasWorkflow === "boolean" && ["get_workflow", "list_runs", "get_run"].includes(q.action) && Array.isArray(v.files) && v.files.every(filename) && resumeFields(v)
    && (q.action !== "get_run" || (Array.isArray(v.steps) && v.steps.every(step) && graph(v.graph) && mapping(v.output) && nullable(v.error)));
}
export function decode(value: unknown, q: Query): Page {
  if (!object(value) || !Array.isArray(value.items) || !value.items.every(v => item(v, q)) || !Array.isArray(value.warnings)
    || !value.warnings.every(w => object(w) && id(w.taskId) && (w.runId === null || id(w.runId)) && string(w.file) && string(w.code))) throw Error("INVALID_RESPONSE");
  if (q.action === "get_workflow" ? value.items.filter(v => v.kind === "workflow").length !== 1 :
    "taskId" in q && value.items.length !== 1) throw Error("INVALID_RESPONSE");
  return { items: value.items, warnings: value.warnings };
}
type State = { key: string; queryKey?: string; page?: Page; error?: string };
export const knownQueryErrors = ["MISSING", "SIZE_LIMIT", "ENTRY_LIMIT", "RESPONSE_LIMIT", "INVALID_RECORD", "INVALID_RESPONSE", "UNSAFE_ENTRY", "UNREADABLE", "INVALID_TEXT", "INVALID_ID"];
export function queryErrorMessage(code: string) {
  if (code === "MISSING") return "요청한 저장 기록이 없습니다.";
  if (code === "INVALID_RECORD" || code === "INVALID_RESPONSE") return "저장 기록의 내용을 읽을 수 없습니다.";
  return "저장 기록을 조회하지 못했습니다.";
}
/** Saved times are shown as written by the Runtime; one unreadable time must not break a whole list. */
export function formatTime(time: string) {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? "시각 미확인" : date.toLocaleString("ko-KR");
}
export function useQuery(query: Query | null, revision: number) {
  const key = JSON.stringify(query);
  const token = revision + " " + key;
  const [state, setState] = useState<State>({ key: "" });
  useEffect(() => {
    if (key === "null") return;
    let active = true;
    const request = JSON.parse(key) as Query;
    const load = async () => {
      try {
        const page = decode(await backend.query(request), request);
        if (active) setState({ key: token, queryKey: key, page });
      } catch (error) {
        const code = typeof error === "string" ? error : error instanceof Error ? error.message : "";
        if (active) setState({ key: token, error: knownQueryErrors.includes(code) ? code : "QUERY_FAILED" });
      }
    };
    void load();
    return () => { active = false };
  }, [key, token]);
  if (state.key === token) return state;
  // Keep the same loaded view mounted while refreshing. A new query never displays its predecessor.
  return state.queryKey === key && state.page ? { key: token, page: state.page } : { key: token };
}

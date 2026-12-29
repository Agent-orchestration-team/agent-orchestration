import { runErrorMessage } from "./run";
import { allNames, decisionOn, firstName, isApprovalPoint, nodeRun, rejectedBehind, reusedCount, stepName } from "./stepStatus";
import { formatTime, type ApprovalRequest, type FileName, type Graph, type NodeRun, type Run } from "./workspace";

// The words and values of a run that stopped for approval, and of the runs its decision made (UI spec 5.6).

/** The run badge. approvalDecided says a decision was found; without it nothing is said about one (spec 5.6.1). */
export const runStatus = (run: Pick<Run, "status" | "approvalDecided">) =>
  run.status === "waiting_approval" && run.approvalDecided ? "waiting_approval_decided" : run.status;
export const decidedNotice = "이 기록의 승인 요청은 이미 결정했습니다. 결정한 뒤의 실행은 새 기록으로 남고, 이 기록은 바뀌지 않습니다.";
export const unreadableRequests = "승인을 기다리는 단계의 정보를 읽지 못했습니다.";
export const noReason = "계획에 적힌 확인 이유가 없습니다.";

export const waitingRuns = (run: Pick<Run, "node_runs">) => (run.node_runs ?? []).filter(item => item.status === "waiting_approval");
export const rejectedToEnd = (run: Pick<Run, "error">) => run.error === "APPROVAL_REJECTED";
/** The file the result screen shows first. */
export const primaryFile = (run: Pick<Run, "files">): FileName | undefined => (run.files.includes("answer.md") ? "answer.md" : run.files[0]);
export const shortRun = (id: string) => `Run ${id.slice(0, 8)}`;

/**
 * The sentence under the status line, only when it says more than the badge and the error box do (spec 2.6).
 * `message` is the reply of a run that just ended: a waiting run never uses it, so both views read the same.
 */
export function runHeading(run: Run, message?: string) {
  if (run.status === "waiting_approval") {
    const waiting = waitingRuns(run);
    if (!waiting.length) return undefined;
    return `${waiting.length > 1 ? `단계 ${waiting.length}개` : `‘${stepName(run.graph, waiting[0].node_id)}’ 단계`} 앞에서 승인을 기다리며 멈췄습니다.`;
  }
  if (rejectedToEnd(run)) return runErrorMessage(run.error!);
  return run.status === "completed" || (run.error && message === runErrorMessage(run.error)) ? undefined : message;
}

/** The steps this run went on without. Left-out (excluded) steps alone, with no approval involved, are KAN-53's display. */
function leftOut(run: Run) {
  const rejected = run.partial?.rejected ?? [];
  const shown = rejected.length > 0 || run.status === "waiting_approval" || rejectedToEnd(run);
  return { rejected, excluded: shown ? run.partial?.excluded ?? [] : [] };
}
/** A result made without some steps. partial alone is not enough: a run can end, or wait again, with no result (spec 5.5.4). */
export function isPartialResult(run: Run) {
  const { rejected, excluded } = leftOut(run);
  return rejected.length + excluded.length > 0 && !!primaryFile(run);
}
export function leftOutNotices(run: Run): string[] {
  const { rejected, excluded } = leftOut(run);
  const names = (ids: string[]) => allNames(ids.map(id => stepName(run.graph, id)));
  const line = (ids: string[], waiting: string, made: string, ended: string) => {
    if (!ids.length) return [];
    if (run.status === "waiting_approval") return [`${waiting} ${ids.length}개를 뺀 실행입니다: ${names(ids)}. 이어서 만드는 결과에도 이 단계의 내용은 들어가지 않습니다.`];
    if (primaryFile(run)) return [`${made} ${ids.length}개를 빼고 만든 결과입니다: ${names(ids)}. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.`];
    if (run.status === "failed" || run.status === "cancelled") return [`이 실행은 ${ended} ${ids.length}개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ${names(ids)}.`];
    return [];
  };
  return [...line(rejected, "거절한 단계", "거절한 단계", "거절한 단계"), ...line(excluded, "실패한 단계", "단계", "단계")];
}
/** Metrics after 완료 단계, in the order of spec 5.6.5. */
export function approvalMetrics(run: Run) {
  const { rejected, excluded } = leftOut(run);
  return ([["승인 대기", waitingRuns(run).length], ["거절한 단계", rejected.length], ["뺀 단계", excluded.length]] as const).filter(([, count]) => count > 0);
}
/** A run that ended because of a rejection: which steps were rejected and how many others did not run. */
export function rejectionEnd(run: Run) {
  const rejected = (run.node_runs ?? []).filter(item => item.skip_reason === "rejected");
  const notRun = (run.node_runs ?? []).filter(item => item.status === "blocked" || (item.status === "skipped" && item.skip_reason === undefined)).length;
  return { rejected: rejected.length ? `거절한 단계: ${allNames(rejected.map(item => stepName(run.graph, item.node_id)))}` : "", notRun };
}

/** A run continued by a decision (spec 5.6.6). Other kinds of continued runs are KAN-53's display. */
export function decisionRun(run: Run) {
  if (run.resume?.kind !== "approval" || !run.resumed_from) return undefined;
  const names = (ids?: string[]) => (ids?.length ? firstName(ids.map(id => stepName(run.graph, id))) : "");
  const approved = names(run.resume.approved), rejected = names(run.resume.rejected);
  const decision = approved && rejected ? `${approved}을(를) 승인하고 ${rejected}을(를) 거절해 이어 실행했습니다`
    : approved ? `${approved}을(를) 승인해 이어 실행했습니다`
      : rejected ? `${rejected}을(를) 거절하고 이어 실행했습니다` : "";
  const reused = reusedCount(run);
  return {
    label: "승인 결정 후 이어한 실행",
    summary: decision && `${shortRun(run.resumed_from)}에서 ${decision}${reused ? ` · 결과를 다시 쓴 단계 ${reused}개` : ""}`,
    from: `${shortRun(run.resumed_from)}에서 이어함`,
  };
}

/** The line under the badge of a decided step, or of a step a rejection kept from running (spec 5.6.4). */
export function decisionLine(run: Run, id: string) {
  const saved = nodeRun(run, id);
  if (saved?.status === "waiting_approval") return "";
  const behind = rejectedBehind(run, id);
  if (behind.length) return `${firstName(behind.map(step => stepName(run.graph, step)))}을(를) 거절한 실행이라 이 단계에 필요한 입력이 없었습니다.`;
  const decision = decisionOn(run, id);
  const word = decision?.decision === "approved" ? "승인했습니다" : decision?.decision === "rejected" && saved?.skip_reason === "rejected" ? "거절했습니다" : "";
  return decision && word ? `${formatTime(decision.decided_at)}에 ${word} · ${shortRun(decision.asked_in)}에서 물음` : "";
}

export type RequestInput = { port: string; source: string; value?: string };
/** The values the waiting step would receive, found only through input_refs: never through the plan's connections (contract 3.10). */
export function requestInputs(run: Run, id: string, request: ApprovalRequest): RequestInput[] {
  const order = run.graph?.nodes.find(node => node.id === id)?.input_ports?.map(port => port.name) ?? [];
  const place = (port: string) => (order.includes(port) ? order.indexOf(port) : order.length);
  const read = (values: Record<string, string> | undefined, port: string) =>
    values && Object.prototype.hasOwnProperty.call(values, port) ? values[port] : undefined;
  return Object.entries(request.input_refs)
    .sort(([a], [b]) => place(a) - place(b))
    .map(([port, ref]) => ({
      port,
      source: `${stepName(run.graph, ref.node_id)}의 ${ref.port}`,
      value: ref.step_index === undefined ? read(run.inputs, ref.port) : read(run.steps?.[ref.step_index]?.outputs, ref.port),
    }));
}

export type ImpactLine = { text: string; tone?: "strong" | "subtle" };
/** What rejecting this step alone would do. Read from the record, never computed from the plan (spec 5.6.2, D21). */
export function rejectImpactLines(run: Run, request: ApprovalRequest): ImpactLine[] {
  const impact = request.reject_impact;
  if (!impact) return [{ text: "이 단계의 결과를 받는 단계도 실행하지 않을 수 있습니다." }];
  const names = (ids: string[]) => allNames(ids.map(id => stepName(run.graph, id)));
  const together = waitingRuns(run).length > 1;
  if (impact.final_review_blocked) {
    // The run ends at once, so every step that has not started stays unrun: `blocked` can miss some of them in a parallel plan.
    const unstarted = (run.node_runs ?? []).filter(item => ["pending", "queued"].includes(item.status)).map(item => item.node_id);
    return [
      { text: "최종 검토를 할 수 없어, 최종 결과 없이 실행이 끝납니다.", tone: "strong" },
      ...(unstarted.length ? [{ text: `함께 실행하지 않는 단계 ${unstarted.length}개: ${names(unstarted)}` }] : []),
      ...(together ? [{ text: "함께 기다리는 단계를 같이 승인해도 실행하지 않습니다.", tone: "subtle" as const }] : []),
    ];
  }
  return [
    ...(impact.blocked.length ? [{ text: `함께 실행하지 않는 단계 ${impact.blocked.length}개: ${names(impact.blocked)}` }] : []),
    ...(impact.partial.length ? [{ text: `빠진 자료가 있는 채로 실행하는 단계 ${impact.partial.length}개: ${names(impact.partial)}` }] : []),
    { text: "나머지 단계는 계속 실행하고, 결과에는 이 단계의 내용이 빠집니다." },
    ...(together ? [{ text: "이 단계만 거절했을 때의 영향입니다. 함께 기다리는 단계도 거절하면 실행하지 않는 단계가 늘 수 있습니다.", tone: "subtle" as const }] : []),
  ];
}
/** Why this record cannot take a decision, or "" when it can as far as the record says. */
export function closedRequest(run: Pick<Run, "status" | "approvalDecided">) {
  if (run.status !== "waiting_approval") return "이 기록에서는 승인할 수 없습니다. 이어서 실행해 이 단계에 다시 오면 다시 묻습니다.";
  return run.approvalDecided ? "이 기록에서는 이미 결정해서 다시 결정할 수 없습니다." : "";
}
/** The waiting steps with their requests, or undefined when the record cannot say (spec 5.6.2, the other cases). */
export function waitingRequests(run: Pick<Run, "node_runs">) {
  const waiting = waitingRuns(run).filter((item): item is NodeRun & { approval_request: ApprovalRequest } => !!item.approval_request);
  return waiting.length && waiting.length === waitingRuns(run).length ? waiting : undefined;
}

export type Choices = ReadonlyMap<string, "approve" | "reject">;
export type ApprovalPayload = { taskId: string; runId: string; approve?: string[]; reject?: string[] };

export function actionableRequests(run: Run) {
  if (closedRequest(run) || run.mode === "unknown" || !run.hasWorkflow) return;
  const waiting = waitingRequests(run);
  if (!waiting || !waiting.every(({ node_id }) =>
    /^[a-z][a-z0-9_-]{0,63}$/.test(node_id)
    && run.node_runs?.filter(step => step.node_id === node_id).length === 1
    && run.graph?.nodes.filter(node => node.id === node_id && node.type === "work_step").length === 1
  )) return;
  return waiting;
}

/** Only the current record's waiting steps may be sent. Empty arrays are invalid (contract 3.12). */
export function approvalPayload(run: Run, choices: Choices): ApprovalPayload | undefined {
  const waiting = actionableRequests(run);
  if (!waiting || !choices.size) return;
  const approve: string[] = [], reject: string[] = [];
  for (const { node_id } of waiting) {
    if (choices.get(node_id) === "approve") approve.push(node_id);
    if (choices.get(node_id) === "reject") reject.push(node_id);
  }
  if (approve.length + reject.length !== choices.size || approve.length > 200 || reject.length > 200) return;
  return { taskId: run.taskId, runId: run.runId, ...(approve.length && { approve }), ...(reject.length && { reject }) };
}
/** Names of the steps where a plan stops for approval, in plan order. */
export const approvalPoints = (graph: Graph | null | undefined) =>
  (graph?.nodes ?? []).filter(isApprovalPoint).map(node => node.name);
export const approvalPointIssue = (names: string[]) => `${firstName(names)} 단계 앞에서 실행이 멈추고 승인을 기다립니다.`;

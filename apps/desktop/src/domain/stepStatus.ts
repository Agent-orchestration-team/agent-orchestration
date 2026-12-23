import type { Graph, GraphNode, NodeRun, Run, Step } from "./workspace";

// What a finished record says about each step (UI spec 5.1, 5.6.4). Pure functions: the screens only draw the result.

/** The step badges, keyed by node_runs[].status. Labels and icons for these values are in components/ui.tsx. */
const recorded: Record<string, string> = {
  pending: "not_started", queued: "not_started",
  running: "running", completed: "completed", attention: "attention", waiting_approval: "waiting_approval",
  failed: "step_failed", cancelled: "step_cancelled", skipped: "skipped", blocked: "skipped",
};
type Recorded = Pick<Run, "status" | "node_runs">;

export const nodeRun = (run: Pick<Run, "node_runs">, id: string) => run.node_runs?.find(item => item.node_id === id);
export const stepName = (graph: Graph | null | undefined, id: string) => graph?.nodes.find(node => node.id === id)?.name ?? id;
/** Every name, in the order given. */
export const allNames = (names: string[]) => names.map(name => `‘${name}’`).join(", ");
/** The first name and how many more there are. */
export const firstName = (names: string[]) => `‘${names[0]}’${names.length > 1 ? ` 외 ${names.length - 1}개` : ""}`;

/** Step states from node_runs. A record without them (or without that step) keeps the older rule: only finished steps are known. */
export function nodeStatuses(graph: Graph, run: Recorded, steps: Step[]) {
  const statuses: Record<string, string> = {};
  for (const node of graph.nodes) {
    const saved = nodeRun(run, node.id);
    const attempts = steps.filter(step => step.node_id === node.id);
    const last = attempts[attempts.length - 1];
    if (node.type === "input") statuses[node.id] = "completed";
    else if (node.type === "output") statuses[node.id] = run.status === "completed" ? "completed" : run.node_runs ? "not_started" : "pending";
    else if (saved) statuses[node.id] = recorded[saved.status] ?? saved.status;
    else if (!last) statuses[node.id] = "pending";
    else if (last.verdict === "needs_revision") statuses[node.id] = "needs_revision";
    else statuses[node.id] = last.issues.length ? "needs_review" : "completed";
  }
  return statuses;
}

type SkipCause = { kind: "failed" | "excluded" | "rejected"; ids: string[] } | { kind: "left_out" | "refused" | "stopped" | "unknown" };
/** Why a skipped or blocked step did not run (spec 5.1, the table for finished records). */
function skipCause(run: Recorded, step: NodeRun): SkipCause {
  if (step.status === "blocked") {
    const by = (step.blocked_by ?? []).map(id => ({ id, run: nodeRun(run, id) }));
    const failed = by.filter(item => item.run?.status === "failed");
    if (failed.length) return { kind: "failed", ids: failed.map(item => item.id) };
    const because = (reason: string) => by.filter(item => item.run?.skip_reason === reason).map(item => item.id);
    const rejected = because("rejected"), excluded = because("excluded");
    // Both kinds behind one step: the cause of the first one in blocked_by.
    if (rejected.length && (!excluded.length || by.findIndex(item => item.id === rejected[0]) < by.findIndex(item => item.id === excluded[0])))
      return { kind: "rejected", ids: rejected };
    if (excluded.length && excluded.length + rejected.length === by.length) return { kind: "excluded", ids: excluded };
    return { kind: "unknown" };
  }
  if (step.skip_reason === "excluded") return { kind: "left_out" };
  if (step.skip_reason === "rejected") return { kind: "refused" };
  // Every step that had not started ends as skipped, whatever ended the run, so only a cancelled run says it was stopped.
  return { kind: step.skip_reason === undefined && run.status === "cancelled" ? "stopped" : "unknown" };
}
function skipSummary(graph: Graph, cause: SkipCause) {
  const names = "ids" in cause ? firstName(cause.ids.map(id => stepName(graph, id))) : "";
  switch (cause.kind) {
    case "failed": return `앞 단계 ${names}이(가) 실패해서 실행하지 않았습니다.`;
    case "excluded": return `뺀 단계 ${names}의 결과가 없어 실행하지 않았습니다.`;
    case "rejected": return `거절한 단계 ${names}의 결과가 없어 실행하지 않았습니다.`;
    case "left_out": return "앞선 실행에서 실패해, 이 실행에서는 빼고 계속한 단계입니다.";
    case "refused": return "승인을 거절해서 실행하지 않은 단계입니다.";
    case "stopped": return "실행이 멈춰서 실행하지 않았습니다.";
    case "unknown": return "앞 단계가 끝나지 않아 실행하지 않았습니다.";
  }
}

export const isApprovalPoint = (node: GraphNode) => node.task?.hitl_policy === "before_run";
/** The last decision on a step in this run chain, taken over ones included. */
export const decisionOn = (run: Pick<Run, "approvals">, id: string) => run.approvals?.filter(item => item.node_id === id).pop();

/** What a card or a Steps row shows besides the badge: a line in place of the purpose, and a pill next to the badge. */
export type StepNote = { summary?: string; pill?: string };
export const planNote = (node: GraphNode): StepNote => (isApprovalPoint(node) ? { pill: "승인 후 실행" } : {});
export function stepNotes(graph: Graph, run: Recorded & Pick<Run, "approvals">) {
  const notes: Record<string, StepNote> = {};
  for (const node of graph.nodes) {
    const saved = nodeRun(run, node.id);
    // The badge and the line of a waiting or rejected step already say it: no pill.
    if (saved?.status === "waiting_approval")
      notes[node.id] = { summary: saved.approval_request?.reason?.trim() ? saved.approval_request.reason : "이 단계를 실행하기 전에 승인을 기다립니다." };
    else {
      const summary = saved && ["skipped", "blocked"].includes(saved.status) ? skipSummary(graph, skipCause(run, saved)) : undefined;
      const pill = saved?.skip_reason === "rejected" ? undefined
        : decisionOn(run, node.id)?.decision === "approved" ? "승인함" : planNote(node).pill;
      notes[node.id] = { summary, pill };
    }
  }
  return notes;
}

/** True when a rejected step is why this step did not run. */
export function rejectedBehind(run: Recorded, id: string): string[] {
  const saved = nodeRun(run, id);
  const cause = saved?.status === "blocked" ? skipCause(run, saved) : undefined;
  return cause?.kind === "rejected" ? cause.ids : [];
}

/** Finished steps whose last attempt took the saved result of an earlier run (spec 5.5.1). */
export const reusedCount = (run: Pick<Run, "node_runs">) =>
  (run.node_runs ?? []).filter(item => {
    const last = item.attempts[item.attempts.length - 1];
    return item.status === "completed" && last?.cause === "reused" && last.status === "completed";
  }).length;

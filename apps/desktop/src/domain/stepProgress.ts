import { object } from "./plan";
import { firstName } from "./stepStatus";
import type { Graph } from "./workspace";

const eventStates = ["Running", "Completed", "Attention", "Failed", "Skipped", "Cancelled"] as const;
type EventState = (typeof eventStates)[number];
export type ActiveStep = {
  id: string;
  name: string;
  review: boolean;
  status: "Pending" | "Paused" | EventState;
  reused?: boolean;
  skipReason?: string;
  missing?: Graph["edges"];
  summary?: string;
  revision?: string;
  requested?: boolean;
};
export type StepProgress = {
  requestId: string;
  runId?: string;
  sequence: number;
  steps: ActiveStep[];
  revisions: number;
  failedName?: string;
  edges: Graph["edges"];
  initialSkips: boolean;
};

export function startProgress(graph: Graph, requestId: string): StepProgress {
  return {
    requestId, edges: graph.edges, initialSkips: true, sequence: 0, revisions: 0,
    steps: graph.nodes.filter(node => node.type === "work_step").map(node => ({
      id: node.id, name: node.name, review: node.task?.kind === "final_review", status: "Pending",
    })),
  };
}

function skipSummary(reason: unknown, failedName?: string) {
  if (reason === "excluded") return "앞선 실행에서 실패해, 이 실행에서는 빼고 계속한 단계입니다.";
  if (reason === "rejected") return "승인을 거절해서 실행하지 않은 단계입니다.";
  if (reason === "cancelled") return "실행이 멈춰서 실행하지 않았습니다.";
  if (reason === "upstream_failed" && failedName) return `앞 단계 ‘${failedName}’이(가) 실패해서 실행하지 않았습니다.`;
  return "앞 단계가 끝나지 않아 실행하지 않았습니다.";
}

// Resolve the opening group in plan order. A step that ran with partial input breaks the chain.
function blockedSummary(state: StepProgress, id: string) {
  const skipped = new Map(state.steps.filter(step => step.status === "Skipped").map(step => [step.id, step.skipReason]));
  const ancestors = new Set([id]);
  for (const target of ancestors) {
    // An explicitly omitted step is itself the cause, even if its own inputs were missing.
    if (skipped.get(target) !== "upstream_failed") continue;
    for (const edge of state.edges) {
      if (edge.target_node === target && skipped.has(edge.source_node)) ancestors.add(edge.source_node);
    }
  }
  const causes = state.steps.filter(item => ancestors.has(item.id) && (item.skipReason === "excluded" || item.skipReason === "rejected"));
  if (!causes.length) return skipSummary("upstream_failed");
  const reason = causes[0].skipReason;
  const names = firstName(causes.filter(item => item.skipReason === reason).map(item => item.name));
  return `${reason === "rejected" ? "거절한" : "뺀"} 단계 ${names}의 결과가 없어 실행하지 않았습니다.`;
}

export function advanceProgress(state: StepProgress, message: unknown): StepProgress {
  if (!object(message) || message.protocolVersion !== 1 || message.type !== "event" || message.event !== "step.status"
    || message.requestId !== state.requestId || message.sequence !== state.sequence + 1
    || typeof message.runId !== "string" || !message.runId.trim()
    || (state.runId !== undefined && message.runId !== state.runId)) return state;
  const status = eventStates.find(value => value === message.status);
  const step = state.steps.find(item => item.id === message.stepId);
  if (!step || !status) return state;

  const review = state.steps.find(item => item.review);
  // A replayed revision has no Running event. Its repeated completion starts the same review cycle.
  const replay = status === "Completed" && message.reused === true;
  const revising = (status === "Running" || replay) && !step.review && step.status === "Completed" && review?.status === "Completed";
  // One review request can restart several work steps before the next review.
  const revisions = state.revisions + (revising && !review.requested ? 1 : 0);
  const initialSkips = state.initialSkips && status === "Skipped"
    && (message.reason === "excluded" || message.reason === "rejected" || message.reason === "upstream_failed");
  const finished = status === "Completed" || (status === "Attention" && step.review && message.reason === undefined);
  const missing = new Set(state.steps.filter(item => item.skipReason === "excluded" || item.skipReason === "rejected" || item.skipReason === "upstream_failed").map(item => item.id));
  const steps = state.steps.map(item => {
    if (state.initialSkips && !initialSkips && item !== step && item.skipReason === "upstream_failed") {
      return { ...item, summary: blockedSummary(state, item.id) };
    }
    if (revising && item === review) return { ...item, requested: true };
    if (item !== step) return item;
    return {
      ...step, status, requested: false,
      reused: replay,
      skipReason: status === "Skipped" && typeof message.reason === "string" ? message.reason : undefined,
      missing: finished ? state.edges.filter(edge => edge.target_node === item.id && missing.has(edge.source_node)) : undefined,
      revision: status === "Running" && (revising || (step.review && revisions > 0)) ? `${revisions}/2` : undefined,
      summary: status === "Skipped" ? skipSummary(message.reason, state.failedName) : undefined,
    };
  });
  const failedName = status === "Failed" ? step.name : status === "Skipped" ? state.failedName : undefined;
  return { ...state, runId: message.runId, sequence: state.sequence + 1, steps, revisions, failedName, initialSkips };
}

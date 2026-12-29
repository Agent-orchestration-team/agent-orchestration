import { object } from "./plan";
import type { Graph } from "./workspace";

const eventStates = ["Running", "Completed", "Attention", "Failed", "Skipped", "Cancelled"] as const;
type EventState = (typeof eventStates)[number];
export type ActiveStep = {
  id: string;
  name: string;
  review: boolean;
  status: "Pending" | EventState;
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
};

export function startProgress(graph: Graph, requestId: string): StepProgress {
  return {
    requestId, sequence: 0, revisions: 0,
    steps: graph.nodes.filter(node => node.type === "work_step").map(node => ({
      id: node.id, name: node.name, review: node.task?.kind === "final_review", status: "Pending",
    })),
  };
}

function skipSummary(reason: unknown, failedName?: string) {
  if (reason === "cancelled") return "실행이 멈춰서 실행하지 않았습니다.";
  if (reason === "upstream_failed" && failedName) return `앞 단계 ‘${failedName}’이(가) 실패해서 실행하지 않았습니다.`;
  return "앞 단계가 끝나지 않아 실행하지 않았습니다.";
}

// Only task.run events. A failed step explains the immediately following group of skips.
export function advanceProgress(state: StepProgress, message: unknown): StepProgress {
  if (!object(message) || message.protocolVersion !== 1 || message.type !== "event" || message.event !== "step.status"
    || message.requestId !== state.requestId || message.sequence !== state.sequence + 1
    || typeof message.runId !== "string" || !message.runId.trim()
    || (state.runId !== undefined && message.runId !== state.runId)) return state;
  const status = eventStates.find(value => value === message.status);
  const step = state.steps.find(item => item.id === message.stepId);
  if (!step || !status) return state;

  const review = state.steps.find(item => item.review);
  const revising = status === "Running" && !step.review && step.status === "Completed" && review?.status === "Completed";
  // One review request can restart several work steps before the next review.
  const revisions = state.revisions + (revising && !review.requested ? 1 : 0);
  const steps = state.steps.map(item => {
    if (revising && item === review) return { ...item, requested: true };
    if (item !== step) return item;
    return {
      ...step, status, requested: false,
      revision: revising || (step.review && status === "Running" && revisions > 0) ? `${revisions}/2` : undefined,
      summary: status === "Skipped" ? skipSummary(message.reason, state.failedName) : undefined,
    };
  });
  const failedName = status === "Failed" ? step.name : status === "Skipped" ? state.failedName : undefined;
  return { ...state, runId: message.runId, sequence: state.sequence + 1, steps, revisions, failedName };
}

import { advanceProgress, startProgress, type StepProgress } from "../domain/stepProgress";
import type { Graph } from "../domain/workspace";

// One awaited delay at a time. No global listener or background timer survives the preview run.
export async function previewProgress(graph: Graph, runId: string, publish: (value: StepProgress) => void) {
  const requestId = crypto.randomUUID();
  let state = startProgress(graph, requestId, runId);
  publish(state);
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const send = (stepId: string, status: "Running" | "Completed") => {
    state = advanceProgress(state, {
      protocolVersion: 1, type: "event", event: "step.status", requestId, runId, sequence: state.sequence + 1, stepId, status,
    });
    publish(state);
  };
  for (const step of state.steps) {
    send(step.id, "Running");
    await wait(900);
    send(step.id, "Completed");
  }
  await wait(300);
}

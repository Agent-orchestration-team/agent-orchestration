import type { Graph } from "../domain/workspace";

// The preview sends raw task.run events. Only one delay is pending at a time.
export async function previewProgress(graph: Graph, requestId: string, runId: string, publish: (message: unknown) => void) {
  let sequence = 0;
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const send = (stepId: string, status: "Running" | "Completed") => {
    publish({
      protocolVersion: 1, type: "event", event: "step.status", requestId, runId, sequence: ++sequence, stepId, status,
    });
  };
  for (const step of graph.nodes) {
    if (step.type !== "work_step") continue;
    send(step.id, "Running");
    await wait(900);
    send(step.id, "Completed");
  }
  await wait(300);
}

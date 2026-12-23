import { decode, type Graph, type Workflow } from "../domain/workspace";
import { connectionProblem } from "../domain/graphEdit";
import type { Positions } from "./store";

export type GraphDraft = { graph: Graph; positions: Positions; selected?: string };
export type SaveState =
  | { status: "idle" | "pending" | "unreadable" | "deleteFailed" }
  | { status: "saved"; time: string }
  | { status: "failed"; quota: boolean };

const key = (taskId: string) => `agent-workspace:draft:${taskId}`;

// Validate the graph against the same shape as the original, then check the
// editor-only layout. Never pass saved data to the execution path.
export function loadDraft(workflow: Workflow): { draft?: GraphDraft; state: SaveState } {
  const { taskId } = workflow;
  try {
    const raw = localStorage.getItem(key(taskId));
    if (raw === null) return { state: { status: "idle" } };
    const { version, taskId: owner, time, graph, positions } = JSON.parse(raw);
    if (version !== 1 || owner !== taskId || !graph || graph.name !== workflow.graph?.name ||
        typeof time !== "string" || new Date(time).toISOString() !== time ||
        !positions || typeof positions !== "object" || Array.isArray(positions)) throw Error("Invalid draft");
    const [item] = decode({ items: [{ ...workflow, graph }], warnings: [] }, { action: "get_workflow", taskId }).items;
    if (item.kind !== "workflow" || !item.graph || Object.keys(positions).length !== item.graph.nodes.length ||
        item.graph.nodes.some(({ id }) => !id || id in Object.prototype || id.startsWith("edge:") ||
          !Number.isFinite(positions[id]?.x) || !Number.isFinite(positions[id]?.y))) throw Error("Invalid layout");
    const plan = item.graph;
    if (plan.edges.some((edge, index) => connectionProblem(plan, edge, index))) throw Error("Invalid connection");
    return { draft: { graph: plan, positions }, state: { status: "saved", time } };
  } catch {
    return { state: { status: "unreadable" } };
  }
}

export function saveDraft(taskId: string, { graph, positions }: GraphDraft): SaveState {
  try {
    const time = new Date().toISOString();
    localStorage.setItem(key(taskId), JSON.stringify({ version: 1, taskId, time, graph, positions }));
    return { status: "saved", time };
  } catch (error) {
    return { status: "failed", quota: error instanceof DOMException && error.name === "QuotaExceededError" };
  }
}

export function deleteDraft(taskId: string) {
  localStorage.removeItem(key(taskId));
}

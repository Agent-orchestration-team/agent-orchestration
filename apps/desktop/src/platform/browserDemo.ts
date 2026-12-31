import type { PlanMode } from "../domain/plan";
import type { FileName, Graph, Query, Run, Step } from "../domain/workspace";
import type { UserInputRequest } from "../domain/userInputRequest";
import fixture from "./browserDemo.fixture.json";
import { previewProgress } from "./previewProgress";

// Browser preview only. The fixture is copied from the agent-runtime desktop demo output,
// so the screens show the same plan shape the desktop app receives. Nothing is written to disk.
type Task = { taskId: string; request: string; time: string; runs: RunRecord[] };
type RunRecord = { runId: string; time: string; inputs: Record<string, string> };

const key = "agent-workspace:browser-preview";
const root = "browser-preview";
const graph = fixture.graph as Graph;
const steps = fixture.steps as Step[];
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Query-only example. Never put this run into a saved task or the artifact collection.
const interrupted: Run = {
  kind: "run", title: "중단된 실행 예시", mode: "demo", status: "running", previewInterrupted: true,
  taskId: "00000053-0000-4000-8000-000000000001", runId: "00000053-0000-4000-8000-000000000002",
  time: "2026-12-01T00:00:00Z", hasWorkflow: false, files: [],
};

function interruptedRecord(): Run {
  return {
    ...interrupted, graph, output: {}, error: null, steps: steps.slice(0, 1),
    node_runs: graph.nodes.filter(node => node.type === "work_step").map(({ id }) => ({
      node_id: id,
      status: id === steps[0].node_id ? "completed" : id === steps[1].node_id ? "running" : "pending",
      attempts: id === steps[0].node_id ? [{ sequence: 1, cause: "initial", status: "completed", step_index: 0 }]
        : id === steps[1].node_id ? [{ sequence: 1, cause: "initial", status: "running" }] : [],
    })),
  };
}

function load(): Task[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}
function save(tasks: Task[]) {
  try {
    sessionStorage.setItem(key, JSON.stringify(tasks));
  } catch {
    // The preview keeps working for this page even when session storage is unavailable.
  }
}
function escapeMarkdown(text: string) {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, match => "\\" + match);
}
function planMarkdown(task: Task) {
  return fixture.planMarkdown.replace("{{request}}", escapeMarkdown(task.request));
}
function summary(task: Task) {
  return { taskId: task.taskId, title: graph.name, mode: "demo" as const };
}
function runRow(task: Task, run: RunRecord) {
  return { ...summary(task), runId: run.runId, hasWorkflow: true, status: "completed", time: run.time };
}
function find(taskId: string) {
  const task = load().find(item => item.taskId === taskId);
  if (!task) throw "MISSING";
  return task;
}

export const browserDemo = {
  async plan(request: string, mode: PlanMode) {
    await delay(650);
    if (mode === "live") return { status: "failed", error: "CONFIG_UNSUPPORTED" };
    const task: Task = { taskId: crypto.randomUUID(), request, time: new Date().toISOString(), runs: [] };
    save([...load(), task]);
    return {
      taskId: task.taskId, mode, status: "draft", markdown: planMarkdown(task), inputs: [], blockers: [],
      error: null, recordPath: `${root}/${task.taskId}/record.json`,
    };
  },
  async run(taskId: string, inputs: Record<string, string>, requestId: string, publish: (message: unknown) => void) {
    if (!load().some(task => task.taskId === taskId)) return { status: "failed", error: "RUNTIME_ERROR" };
    const runId = crypto.randomUUID();
    await previewProgress(graph, requestId, runId, publish);
    const tasks = load();
    const task = tasks.find(item => item.taskId === taskId);
    if (!task) return { status: "failed", error: "RUNTIME_ERROR" };
    const run: RunRecord = { runId, time: new Date().toISOString(), inputs };
    task.runs.push(run);
    save(tasks);
    const folder = `${root}/${taskId}/runs/${run.runId}/`;
    return {
      taskId, runId: run.runId, mode: "demo", status: "completed", markdown: fixture.answerMarkdown,
      draft: null, review: null, error: null, issues: [],
      artifacts: [{ name: "answer.md", path: folder + "answer.md" }], recordPath: folder + "execution.json",
    };
  },
  async query(request: Query) {
    await delay(120);
    const tasks = load();
    const items: unknown[] = [];
    const runs = (task: Task) => task.runs.map(run => ({ ...runRow(task, run), kind: "run", files: ["answer.md"] as FileName[] }));
    switch (request.action) {
      case "list_workflows":
        for (const task of tasks) items.push({ ...summary(task), kind: "workflow", status: "draft", time: task.time });
        break;
      case "get_workflow": {
        const task = find(request.taskId);
        items.push({ ...summary(task), kind: "workflow", status: "draft", time: task.time, request: task.request,
          goal: fixture.goal, graph, markdown: planMarkdown(task) }, ...runs(task));
        break;
      }
      case "list_runs":
        items.push(interrupted);
        for (const task of tasks) items.push(...runs(task));
        break;
      case "get_run": {
        if (request.taskId === interrupted.taskId && request.runId === interrupted.runId) {
          items.push(interruptedRecord());
          break;
        }
        const task = find(request.taskId);
        const run = task.runs.find(item => item.runId === request.runId);
        if (!run) throw "MISSING";
        items.push({ ...runs(task).find(item => item.runId === run.runId), steps, graph, output: fixture.output, error: null });
        break;
      }
      case "list_artifacts":
        for (const task of tasks) for (const run of task.runs) items.push({ ...runRow(task, run), kind: "artifact", name: "answer.md" });
        break;
      case "get_artifact": {
        const task = find(request.taskId);
        const run = task.runs.find(item => item.runId === request.runId);
        if (!run || request.name !== "answer.md") throw "MISSING";
        items.push({ ...runRow(task, run), kind: "artifact", name: "answer.md", markdown: fixture.answerMarkdown });
        break;
      }
    }
    items.sort((a, b) => String((b as { time: string }).time).localeCompare(String((a as { time: string }).time)));
    return { items, warnings: [] };
  },
  async receive(request: UserInputRequest) {
    await delay(200);
    return { requestId: request.requestId, status: "received", receivedText: request.rawText };
  },
};

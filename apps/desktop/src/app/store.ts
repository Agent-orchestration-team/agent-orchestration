import { create } from "zustand";
import { bridgeFailure, validatePlan, type GeneratedPlan, type PlanMode } from "../domain/plan";
import { validateRun, type RunResult } from "../domain/run";
import { composeRequest, type Attachment } from "../domain/attachments";
import { backend } from "../platform/backend";
import { advanceProgress, startProgress, type StepProgress } from "../domain/stepProgress";
import type { Graph, Run } from "../domain/workspace";
import { approvalPayload, type Choices } from "../domain/approval";
import { pushLocation, replaceLocation } from "../platform/navigation";
import { pathOf, routeOf, type Route } from "./routes";

export const requestLimit = 20000;
/** `choices` are the decisions being sent: a run screen opened again while waiting still shows them. */
export type Job = { kind: "plan" | "run" | "approve"; title: string; taskId?: string; runId?: string; choices?: Choices; startedAt: number };
export type HomeNotice =
  | { kind: "needs_clarification"; taskId: string; markdown: string }
  | { kind: "failed"; message: string };
export type Positions = Record<string, { x: number; y: number }>;

type Workspace = {
  route: Route;
  mode: PlanMode;
  draft: string;
  attachments: Attachment[];
  job?: Job;
  progress?: StepProgress;
  notice?: HomeNotice;
  error: string;
  revision: number;
  /** Plans generated in this app session carry readiness blockers the saved record does not. */
  plans: Record<string, GeneratedPlan & { mode: PlanMode }>;
  inputs: Record<string, Record<string, string>>;
  runResults: Record<string, RunResult>;
  runErrors: Record<string, RunResult>;
  selected?: string;
  navigate(route: Route, replace?: boolean): void;
  restorePath(path: string): void;
  setMode(mode: PlanMode): void;
  setDraft(draft: string): void;
  /** Clears the request and attachments, unless a job is running: its request stays as typed. */
  startNewTask(): void;
  addAttachments(files: Attachment[]): void;
  removeAttachment(id: string): void;
  setInput(taskId: string, name: string, value: string): void;
  select(id?: string): void;
  notify(message: string): void;
  refresh(): void;
  generatePlan(): Promise<void>;
  submitApproval(run: Run, choices: Choices): Promise<void>;
  approvalFailure?: { taskId: string; runId: string; message: string };
  runPlan(taskId: string, mode: PlanMode, title: string, graph: Graph): Promise<void>;
};

export function requestProblem(draft: string, attachments: Attachment[] = []) {
  if (!draft.trim()) return "업무 요청을 입력해 주세요.";
  if (composeRequest(draft, attachments).length > requestLimit)
    return attachments.length
      ? "요청과 첨부 자료를 합쳐 20,000자 이내로 줄여 주세요."
      : "업무 요청은 20,000자 이내로 입력해 주세요.";
  return "";
}

export const useWorkspace = create<Workspace>((set, get) => ({
  route: routeOf(location.pathname),
  mode: "demo",
  draft: "",
  attachments: [],
  error: "",
  revision: 0,
  plans: {},
  inputs: {},
  runResults: {},
  runErrors: {},
  navigate(route, replace = false) {
    set({ route, selected: undefined });
    (replace ? replaceLocation : pushLocation)(pathOf(route));
  },
  restorePath(path) {
    set({ route: routeOf(path), selected: undefined });
  },
  setMode(mode) {
    set({ mode });
  },
  setDraft(draft) {
    // Keep clarification questions visible while the person rewrites the request.
    set(state => ({ draft, notice: state.notice?.kind === "failed" ? undefined : state.notice }));
  },
  startNewTask() {
    if (get().job) return;
    get().setDraft("");
    set({ attachments: [] });
  },
  addAttachments(files) {
    set(state => ({ attachments: [...state.attachments, ...files], notice: undefined }));
  },
  removeAttachment(id) {
    set(state => ({ attachments: state.attachments.filter(file => file.id !== id) }));
  },
  setInput(taskId, name, value) {
    set(state => ({ inputs: { ...state.inputs, [taskId]: { ...state.inputs[taskId], [name]: value } } }));
  },
  select(selected) {
    set({ selected });
  },
  notify(error) {
    set({ error });
  },
  refresh() {
    set(state => ({ revision: state.revision + 1 }));
  },
  async generatePlan() {
    const { draft, attachments, mode, job } = get();
    if (job || requestProblem(draft, attachments)) return;
    const request = composeRequest(draft, attachments);
    set({ job: { kind: "plan", title: draft.trim(), startedAt: Date.now() }, notice: undefined });
    let reply;
    try {
      reply = validatePlan(await backend.plan(request, mode), mode);
    } catch (reason) {
      reply = bridgeFailure(reason);
    }
    set({ job: undefined });
    get().refresh();
    if (reply.kind === "generated") {
      set(state => ({ plans: { ...state.plans, [reply.taskId]: { ...reply, mode } }, draft: "", attachments: [] }));
      // Only follow the plan if the person is still waiting on Home.
      if (get().route.screen === "home") get().navigate({ screen: "workflow", taskId: reply.taskId });
      else get().notify("계획이 준비되었습니다. Workflows에서 확인하세요.");
    } else if (reply.kind === "needs_clarification") {
      set({ notice: { kind: "needs_clarification", taskId: reply.taskId, markdown: reply.markdown } });
      // Home already shows the notice; elsewhere the person would not see it.
      if (get().route.screen !== "home") get().notify("계획 전에 확인할 내용이 있습니다. Home에서 확인하세요.");
    } else if (reply.kind === "failed") {
      set({ notice: { kind: "failed", message: reply.message } });
      if (get().route.screen !== "home") get().notify(reply.message);
    }
  },
  async submitApproval(run, choices) {
    const { taskId, runId, mode, title } = run;
    const payload = approvalPayload(run, choices);
    if (!payload || get().job || mode === "unknown") return;
    const job: Job = { kind: "approve", title, taskId, runId, choices, startedAt: Date.now() };
    set({ job, approvalFailure: undefined });
    let result: RunResult | undefined;
    try {
      result = validateRun(await backend.approve(payload), taskId, mode);
    } catch {
      // The one-shot bridge does not reliably distinguish conflicting decisions from other failures.
    }
    if (get().job !== job) return;
    const route = get().route;
    const here = route.screen === "run" && route.taskId === taskId && route.runId === runId;
    if (result?.runId && result.runId !== runId) {
      const next = result.runId;
      const saved = result;
      set(state => ({ job: undefined, runResults: { ...state.runResults, [next]: saved } }));
      if (here) get().navigate({ screen: "run", taskId, runId: next });
      else get().notify(result.kind === "waiting_approval" ? result.message : `실행이 끝났습니다 · ${result.message}`);
    } else {
      const message = result?.saveFailed
        ? `${result.message} 디스크 공간과 쓰기 권한을 확인한 뒤 실행 기록을 다시 조회하세요.`
        : "결정 처리 결과를 확인하지 못했습니다. 이미 결정했거나 처리 중일 수 있습니다. 잠시 뒤 실행 기록을 다시 조회하세요.";
      set({ job: undefined, approvalFailure: { taskId, runId, message } });
      if (!here) get().notify(message);
    }
    get().refresh();
  },
  async runPlan(taskId, mode, title, graph) {
    if (get().job) return;
    const entered = get().inputs[taskId] ?? {};
    const inputs = Object.fromEntries(Object.entries(entered).filter(([, value]) => value.trim()));
    const job: Job = { kind: "run", title, taskId, startedAt: Date.now() };
    set(state => ({
      job,
      progress: undefined,
      runErrors: Object.fromEntries(Object.entries(state.runErrors).filter(([id]) => id !== taskId)),
    }));
    let result: RunResult;
    try {
      const requestId = crypto.randomUUID();
      let progress = startProgress(graph, requestId);
      result = validateRun(await backend.run(taskId, inputs, requestId, message => {
        if (get().job !== job) return;
        const next = advanceProgress(progress, message);
        if (next === progress) return;
        progress = next;
        set({ progress });
      }), taskId, mode);
    } catch (reason) {
      result = { kind: "failed", message: bridgeFailure(reason).message };
    }
    if (get().job !== job) return;
    set({ job: undefined, progress: undefined });
    get().refresh();
    if (result.runId) {
      const runId = result.runId;
      set(state => ({ runResults: { ...state.runResults, [runId]: result } }));
      const route = get().route;
      if (route.screen === "workflow" && route.taskId === taskId) get().navigate({ screen: "run", taskId, runId });
      else get().notify(result.kind === "waiting_approval" ? result.message : `실행이 끝났습니다 · ${result.message}`);
    } else {
      set(state => ({ runErrors: { ...state.runErrors, [taskId]: result } }));
      get().notify(result.message);
    }
  },
}));

export function initialRoute() {
  return routeOf(location.pathname);
}

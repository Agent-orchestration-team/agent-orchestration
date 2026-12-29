import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useWorkspace } from "../src/app/store";
import { StepBadge } from "../src/components/ui";
import { advanceProgress, startProgress, type StepProgress } from "../src/domain/stepProgress";
import type { Graph } from "../src/domain/workspace";
import { WorkflowPage } from "../src/features/Workflow";
import fixture from "../src/platform/browserDemo.fixture.json";
import { backend } from "../src/platform/backend";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn(() => false) }));
const graph = fixture.graph as Graph;
const initial = startProgress(graph, "request");
const message = {
  protocolVersion: 1, type: "event", event: "step.status", requestId: "request", runId: "run",
  sequence: 1, stepId: "summarize", status: "Running",
};
function send(state: StepProgress, stepId: string, status: string, reason?: string) {
  return advanceProgress(state, { ...message, stepId, status, reason, sequence: state.sequence + 1 });
}

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(isTauri).mockReturnValue(false);
  useWorkspace.setState(useWorkspace.getInitialState(), true);
  sessionStorage.clear();
});

it("counts work steps only and ignores foreign, malformed and out-of-order events", () => {
  expect(initial.steps).toHaveLength(5);
  expect(initial.steps.every(step => step.status === "Pending")).toBe(true);
  for (const change of [
    { requestId: "old" }, { runId: " " }, { runId: undefined }, { runId: 123 }, { event: "other" }, { type: "response" }, { protocolVersion: 2 },
    { stepId: "input" }, { stepId: "output" }, { sequence: 3 }, { status: "Pending" }, { status: "unknown" },
  ]) expect(advanceProgress(initial, { ...message, ...change })).toBe(initial);
  expect(initial.runId).toBeUndefined();
  const running = advanceProgress(initial, message);
  expect(running.runId).toBe(message.runId);
  expect(advanceProgress(running, { ...message, runId: "other", sequence: 2, status: "Completed" })).toBe(running);
  expect(running.steps[0].status).toBe("Running");
  expect(advanceProgress(running, message)).toBe(running);
});

it("uses failure evidence only for consecutive skips and distinguishes cancellation", () => {
  let state = send(initial, "summarize", "Failed");
  state = send(state, "compare", "Skipped", "upstream_failed");
  state = send(state, "recommend", "Skipped", "upstream_failed");
  expect(state.steps[1].summary).toBe("앞 단계 ‘기획안 정리’이(가) 실패해서 실행하지 않았습니다.");
  expect(state.steps[2].summary).toBe(state.steps[1].summary);
  state = send(state, "write", "Cancelled");
  expect(send(state, "review", "Skipped", "cancelled").steps[4].summary).toBe("실행이 멈춰서 실행하지 않았습니다.");
  expect(send(state, "review", "Skipped", "upstream_failed").steps[4].summary).toBe("앞 단계가 끝나지 않아 실행하지 않았습니다.");
});

it("counts one revision per review request when two work steps restart", () => {
  let state = initial.steps.reduce((progress, step) => send(progress, step.id, "Completed"), initial);
  for (const round of [1, 2]) {
    for (const id of ["recommend", "write"]) {
      state = send(state, id, "Running");
      expect(state.revisions).toBe(round);
      const step = state.steps.find(item => item.id === id)!;
      const view = render(<StepBadge step={step} />);
      expect(screen.getByText(`수정 ${round}/2`)).toBeVisible();
      view.unmount();
      state = send(state, id, "Completed");
    }
    state = send(state, "review", "Running");
    state = send(state, "review", "Completed");
  }
});

it("shows revision requests, re-review and the final attention badge", () => {
  let state = initial;
  for (const attempt of [1, 2]) {
    state = send(send(state, "write", "Completed"), "review", "Completed");
    state = send(state, "write", "Running");
    const view = render(<><StepBadge step={state.steps[3]} /><StepBadge step={state.steps[4]} /></>);
    expect(screen.getByText(`수정 ${attempt}/2`)).toBeVisible();
    expect(screen.getByText("검토 완료 · 수정 요청")).toBeVisible();
    state = send(send(state, "write", "Completed"), "review", "Running");
    view.rerender(<StepBadge step={state.steps[4]} />);
    expect(screen.getByText("실행 중 · 재검토")).toBeVisible();
    view.unmount();
  }
  render(<StepBadge step={send(state, "review", "Attention").steps[4]} />);
  expect(screen.getByText("확인 필요")).toBeVisible();
});

it.each([
  ["Pending", "대기"], ["Running", "실행 중"], ["Completed", "완료"], ["Attention", "확인 필요"],
  ["Failed", "실패"], ["Skipped", "건너뜀"], ["Cancelled", "취소됨"],
] as const)("pairs %s with a visible Korean label and decorative icon", (status, label) => {
  render(<StepBadge step={{ ...initial.steps[0], status }} />);
  expect(screen.getByText(label).querySelector("svg")).toHaveAttribute("aria-hidden", "true");
});

it("keeps the before_run pill beside the event badge on the same Canvas card and Steps row", async () => {
  const taskId = crypto.randomUUID();
  const plan = structuredClone(graph);
  const node = plan.nodes.find(item => item.id === message.stepId)!;
  node.task = { ...node.task, hitl_policy: "before_run" };
  const progress = advanceProgress(startProgress(plan, message.requestId), message);
  useWorkspace.setState({ job: { kind: "run", taskId, title: plan.name, startedAt: Date.now() }, progress });
  const query = vi.spyOn(backend, "query").mockResolvedValueOnce({
    items: [{
      kind: "workflow", taskId, mode: "demo", title: plan.name, status: "draft", graph: plan, time: new Date().toISOString(),
      request: "기획안 비교", goal: fixture.goal, markdown: fixture.planMarkdown,
    }],
    warnings: [],
  });
  try {
    render(<WorkflowPage taskId={taskId} />);
    const card = (await screen.findByText(node.name, { selector: ".graph-step strong" })).closest(".graph-step")!;
    expect(card.querySelector(".status")).toHaveTextContent("실행 중");
    expect(card.querySelector(".pill")).toHaveTextContent("승인 후 실행");
    fireEvent.click(screen.getByRole("button", { name: "Steps" }));
    const row = screen.getByText(node.name, { selector: ".list-step strong" }).closest(".list-step")!;
    expect(row.querySelector(".status")).toHaveTextContent("실행 중");
    expect(row.querySelector(".pill")).toHaveTextContent("승인 후 실행");
  } finally {
    query.mockRestore();
  }
});

it("shows Output as pending during revision and re-review without counting it as a work step", async () => {
  vi.useFakeTimers();
  const taskId = saveTask();
  const reviewed = initial.steps.reduce((state, step) => send(state, step.id, "Completed"), initial);
  const progress = send(reviewed, "write", "Running");
  useWorkspace.setState({ job: { kind: "run", taskId, title: graph.name, startedAt: Date.now() }, progress });
  const { container } = render(<WorkflowPage taskId={taskId} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  expect(container.querySelector(".graph-step.input .status")).toHaveTextContent("완료");
  expect(container.querySelector(".graph-step.output .status")).toHaveTextContent("대기");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "5");
  fireEvent.click(screen.getByRole("button", { name: "Steps" }));
  expect(screen.getByRole("button", { name: /기획안과 조건 입력/ })).toHaveTextContent("완료");
  const output = screen.getByRole("button", { name: /검토된 산출물 전달/ });
  expect(output).toHaveTextContent("대기");
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  const rewritten = send(progress, "write", "Completed");
  act(() => useWorkspace.setState({ progress: rewritten }));
  const bar = screen.getByRole("progressbar", { name: "5단계 중 4단계 완료 · 자동 수정 1/2" });
  expect(bar).toHaveAttribute("aria-valuenow", "4");
  expect(bar.firstElementChild).toHaveStyle({ width: "80%" });
  const rechecking = send(rewritten, "review", "Running");
  act(() => useWorkspace.setState({ progress: rechecking }));
  expect(output).toHaveTextContent("대기");
  act(() => useWorkspace.setState({ progress: send(rechecking, "review", "Completed") }));
  expect(bar).toHaveAttribute("aria-valuenow", "5");
  expect(output).toHaveTextContent("대기");
});

it("animates the WorkflowPage canvas during a run without step events", async () => {
  const taskId = crypto.randomUUID();
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockResolvedValueOnce({
    items: [{
      kind: "workflow", taskId, mode: "demo", title: graph.name, status: "draft", graph, time: new Date().toISOString(),
      request: "기획안 비교", goal: fixture.goal, markdown: fixture.planMarkdown,
    }],
    warnings: [],
  });
  // Give React Flow real node measurements in jsdom so the edge elements mount.
  const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(188);
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: (entries: { target: Element }[]) => void) {}
    observe(target: Element) {
      if (target.classList.contains("react-flow__node")) queueMicrotask(() => {
        if (target.isConnected) this.notify([{ target }]);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  try {
    const { container } = render(<WorkflowPage taskId={taskId} />);
    const animated = () => container.querySelectorAll(".graph-container .react-flow__edge.animated");
    await waitFor(() => expect(container.querySelectorAll(".react-flow__edge")).toHaveLength(graph.edges.length));
    expect(animated()).toHaveLength(0);
    act(() => useWorkspace.setState({ job: { kind: "run", taskId, title: graph.name, startedAt: Date.now() } }));
    expect(screen.getByRole("progressbar", { name: "Workflow 실행 중" })).not.toHaveAttribute("aria-valuenow");
    await waitFor(() => expect(animated()).toHaveLength(graph.edges.length));
    act(() => useWorkspace.setState({ job: undefined }));
    await waitFor(() => expect(animated()).toHaveLength(0));
  } finally {
    width.mockRestore();
    height.mockRestore();
    vi.unstubAllGlobals();
    vi.mocked(invoke).mockReset();
  }
});

it("keeps the Tauri payload unchanged and never publishes preview steps", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const publish = vi.fn();
  await backend.run("task", {}, "request", publish);
  expect(invoke).toHaveBeenCalledWith("agent_task", { payload: { action: "run", taskId: "task", inputs: {} } });
  expect(publish).not.toHaveBeenCalled();
});

it("returns a failed response without preview events when the browser task disappeared", async () => {
  const publish = vi.fn();
  await expect(backend.run("missing", {}, "request", publish)).resolves.toEqual({ status: "failed", error: "RUNTIME_ERROR" });
  expect(publish).not.toHaveBeenCalled();
});

function saveTask() {
  const taskId = crypto.randomUUID();
  sessionStorage.setItem("agent-workspace:browser-preview", JSON.stringify([
    { taskId, request: "기획안 비교", time: new Date().toISOString(), runs: [] },
  ]));
  return taskId;
}

it("passes raw preview events with the caller's request ID and the response run ID", async () => {
  vi.useFakeTimers();
  const publish = vi.fn();
  const response = backend.run(saveTask(), {}, message.requestId, publish);
  await vi.runAllTimersAsync();
  const first = publish.mock.calls[0][0];
  expect(first).toEqual({ ...message, runId: expect.any(String) });
  await expect(response).resolves.toMatchObject({ runId: first.runId });
  expect(publish).toHaveBeenCalledTimes(10);
});

function replaceRun() {
  vi.useFakeTimers();
  const taskId = saveTask();
  const pending = useWorkspace.getState().runPlan(taskId, "demo", graph.name, graph);
  expect(useWorkspace.getState().progress?.sequence).toBe(1);
  const replacement = { ...useWorkspace.getState().job! };
  const progress = startProgress(graph, "new-request");
  useWorkspace.setState({ job: replacement, progress });
  return { pending, replacement, progress };
}

it("ignores late step events after another job replaces the same task", async () => {
  const { pending, progress } = replaceRun();
  await vi.advanceTimersByTimeAsync(900);
  expect(useWorkspace.getState().progress).toBe(progress);
  await vi.runAllTimersAsync();
  await pending;
});

it("ignores the late response after another job replaces the same task", async () => {
  const { pending, replacement } = replaceRun();
  const revision = useWorkspace.getState().revision;
  await vi.runAllTimersAsync();
  await pending;
  expect(useWorkspace.getState().job).toBe(replacement);
  expect(useWorkspace.getState().revision).toBe(revision);
  expect(useWorkspace.getState().runResults).toEqual({});
});

it("keeps canvas, Steps and Preview synchronized while the browser run continues to its result", async () => {
  vi.useFakeTimers();
  const taskId = saveTask();
  useWorkspace.setState({ route: { screen: "workflow", taskId } });
  const { container } = render(<WorkflowPage taskId={taskId} />);
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(150);
  for (const name of ["편집", "단계 추가", "Work Step", "Preview", "Workflow 실행"]) {
    fireEvent.click(screen.getByRole(name === "Preview" ? "tab" : "button", { name }));
  }
  expect(screen.getByText(/편집본은 반영되지 않습니다/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "실행 승인" }));
  expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "5");
  expect(screen.getByRole("button", { name: "편집" })).toBeDisabled();
  expect(container.querySelector('.graph-step[data-status="Running"]')).toHaveTextContent("기획안 정리");
  expect(container.querySelectorAll('.graph-step.work_step[data-status="Pending"]')).toHaveLength(4);
  expect(container.querySelector(".graph-step.input .status")).toHaveTextContent("완료");
  expect(container.querySelector(".graph-step.output .status")).toHaveTextContent("대기");
  const runId = useWorkspace.getState().progress?.runId;
  expect(runId).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Steps" }));
  await tick(900);
  expect(screen.getByRole("progressbar", { name: "5단계 중 1단계 완료 · ‘기준별 비교’ 실행 중" })).toHaveAttribute("aria-valuenow", "1");
  expect(screen.getByText("실행 중 · ‘기준별 비교’(2/5)")).toBeVisible();
  expect(screen.getByRole("button", { name: /기준별 비교.*실행 중/ })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "패널 접기" }));
  await tick(4200);
  expect(useWorkspace.getState().progress).toBeUndefined();
  expect(useWorkspace.getState().job).toBeUndefined();
  expect(useWorkspace.getState().route).toEqual({ screen: "run", taskId, runId });
});

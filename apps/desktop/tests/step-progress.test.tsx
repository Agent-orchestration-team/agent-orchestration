import { act, fireEvent, render, screen } from "@testing-library/react";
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
const initial = startProgress(graph, "request", "run");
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
    { requestId: "old" }, { runId: "old" }, { event: "other" }, { type: "response" }, { protocolVersion: 2 },
    { stepId: "input" }, { stepId: "output" }, { sequence: 3 }, { status: "Pending" }, { status: "unknown" },
  ]) expect(advanceProgress(initial, { ...message, ...change })).toBe(initial);
  const running = advanceProgress(initial, message);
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

it("shows Output as pending during revision and re-review without counting it as a work step", async () => {
  vi.useFakeTimers();
  const taskId = crypto.randomUUID();
  sessionStorage.setItem("agent-workspace:browser-preview", JSON.stringify([
    { taskId, request: "기획안 비교", time: new Date().toISOString(), runs: [] },
  ]));
  const reviewed = send(send(initial, "write", "Completed"), "review", "Completed");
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
  const rechecking = send(send(progress, "write", "Completed"), "review", "Running");
  act(() => useWorkspace.setState({ progress: rechecking }));
  expect(output).toHaveTextContent("대기");
  act(() => useWorkspace.setState({ progress: send(rechecking, "review", "Completed") }));
  expect(output).toHaveTextContent("대기");
});

it("keeps the Tauri payload unchanged and never publishes preview steps", async () => {
  vi.mocked(isTauri).mockReturnValue(true);
  const publish = vi.fn();
  await backend.run("task", {}, publish);
  expect(invoke).toHaveBeenCalledWith("agent_task", { payload: { action: "run", taskId: "task", inputs: {} } });
  expect(publish).not.toHaveBeenCalled();
});

it("keeps canvas, Steps and Preview synchronized while the browser run continues to its result", async () => {
  vi.useFakeTimers();
  const taskId = crypto.randomUUID();
  sessionStorage.setItem("agent-workspace:browser-preview", JSON.stringify([
    { taskId, request: "기획안 비교", time: new Date().toISOString(), runs: [] },
  ]));
  useWorkspace.setState({ route: { screen: "workflow", taskId } });
  const { container } = render(<WorkflowPage taskId={taskId} />);
  const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(150);
  fireEvent.click(screen.getByRole("button", { name: "Workflow 실행" }));
  fireEvent.click(screen.getByRole("button", { name: "실행 승인" }));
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

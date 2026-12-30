import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { isTauri } from "@tauri-apps/api/core";
import { useWorkspace } from "../src/app/store";
import { Sidebar } from "../src/components/Sidebar";
import { StepBadge } from "../src/components/ui";
import { resumeDescription, runStatus } from "../src/domain/resumeDisplay";
import { stepNotes } from "../src/domain/stepStatus";
import { advanceProgress, startProgress } from "../src/domain/stepProgress";
import type { Graph, NodeRun, Run } from "../src/domain/workspace";
import { RunsPage } from "../src/features/Library";
import { RunPage } from "../src/features/Run";
import { WorkflowPage } from "../src/features/Workflow";
import { backend } from "../src/platform/backend";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }));
const taskId = crypto.randomUUID();
const runId = crypto.randomUUID();
const graph: Graph = {
  name: "보고서",
  nodes: ["분석", "조사", "정리", "작성"].map(id => ({ id, name: id, type: "work_step" })),
  edges: [["조사", "분석"], ["분석", "작성"], ["정리", "작성"]].map(([source_node, target_node]) =>
    ({ source_node, target_node, source_port: "summary", target_port: "자료" })),
};
const source = "12345678-0000-4000-8000-000000000001";
const nodes: NodeRun[] = [
  { node_id: "분석", status: "blocked", blocked_by: ["조사"], attempts: [] },
  { node_id: "조사", status: "skipped", skip_reason: "excluded", attempts: [] },
  { node_id: "정리", status: "completed", reused_from: { run_id: source, step_index: 2 },
    attempts: [{ sequence: 1, cause: "reused", status: "completed", step_index: 0 }] },
  { node_id: "작성", status: "completed", attempts: [{ sequence: 1, cause: "initial", status: "completed", step_index: 1 }] },
];
const run: Run = {
  taskId, runId, kind: "run", mode: "demo", graph, title: graph.name, status: "completed",
  time: "2026-12-01", hasWorkflow: true, files: ["answer.md"], hasPartial: true, partial: { excluded: ["조사"] },
  resumed: true, resumed_from: source, resume: { kind: "partial" }, node_runs: nodes, error: null, output: {},
  steps: ["정리", "작성"].map(node_id => ({ node_id, attempt: 1, issues: [], verdict: null, outputs: {} })),
};
function show(record: Run) {
  vi.spyOn(backend, "query").mockImplementation(async query => ({
    items: query.action === "get_artifact" ? [{ ...record, kind: "artifact", name: query.name, markdown: "자료" }] : [record],
    warnings: [],
  }));
  return render(<RunPage taskId={taskId} runId={runId} />);
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(isTauri).mockReturnValue(false);
  useWorkspace.setState(useWorkspace.getInitialState(), true);
});

it("resolves the opening skips only after the group, then clears reuse on rerun", () => {
  let progress = startProgress(graph, "request");
  function send(stepId: string, status: string, reason?: string, reused?: boolean) {
    progress = advanceProgress(progress, {
      protocolVersion: 1, type: "event", event: "step.status", requestId: "request", runId,
      sequence: progress.sequence + 1, stepId, status, reason, reused,
    });
  }
  send("분석", "Skipped", "upstream_failed");
  send("조사", "Skipped", "excluded");
  expect(progress.steps[0].summary).toContain("끝나지 않아");
  send("정리", "Completed", undefined, true);
  expect(progress.steps[0].summary).toContain("뺀 단계 ‘조사’");
  send("작성", "Completed", undefined, true);
  const view = render(<StepBadge step={progress.steps[3]} />);
  expect(screen.getByText("완료 · 재사용됨")).toHaveClass("completed");
  expect(screen.getByText("일부 입력")).toBeVisible();
  send("작성", "Running");
  view.rerender(<StepBadge step={progress.steps[3]} />);
  expect(screen.queryByText(/재사용됨/)).toBeNull();
  expect(screen.queryByText("일부 입력")).toBeNull();
});

it("renders partial output and exposes reuse, exclusion and actual missing ports in Steps", async () => {
  const view = show(run);
  expect(await screen.findByText("answer.md · 최종 답변 · 부분 결과")).toBeVisible();
  expect(screen.getByText("부분 결과")).toHaveClass("pill");
  expect(screen.getByText(/단계 1개를 빼고 만든 결과입니다/)).toHaveTextContent("‘조사’");
  expect(screen.getByText(/결과를 다시 쓴 단계 1개/)).toHaveTextContent("Run 12345678에서 실패한 단계를 빼고 계속했습니다");
  fireEvent.click(screen.getByText("실행 흐름 보기"));
  expect(view.container.querySelector(".graph-step[data-status='Skipped']")).toHaveTextContent("건너뜀");
  expect(screen.getByRole("button", { name: /시도 1 · 재사용/ })).toBeVisible();
  fireEvent.click(screen.getByText("Steps"));
  fireEvent.click(screen.getByRole("button", { name: /정리.*완료 · 재사용됨/ }));
  expect(screen.getByText(/이 실행에서는 모델을/)).toHaveTextContent("Run 12345678");
  expect(screen.getByText("Run 12345678의 결과")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /분석.*뺀 단계/ }));
  expect(screen.getByText(/필요한 입력이 없었습니다/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /조사.*앞선 실행/ }));
  expect(screen.getByText(/출력이 없습니다/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /작성.*일부 입력/ }));
  expect(screen.getByText(/일부 입력으로 실행했습니다/)).toBeVisible();
  expect(screen.getByText("분석의 summary · 빠짐")).toBeVisible();
  expect(screen.getByText("정리의 summary")).toBeVisible();
  expect(screen.getByText("실행 당시 계획입니다.")).toBeVisible();
  expect(screen.getByRole("button", { name: /작성.*일부 입력/ }).querySelector(".status")).toHaveTextContent(/^완료$/);
});

it("keeps reuse in history only after failed revision and counts failed blockers separately", async () => {
  const failed = { ...nodes[2], status: "failed", attempts: [...nodes[2].attempts, { sequence: 2, cause: "revision", status: "failed" }] };
  const record = { ...run, status: "failed", files: [], node_runs: [
    { ...nodes[0], blocked_by: ["조사", "정리", "작성"] }, nodes[1], failed, { ...nodes[3], status: "failed" },
  ] };
  expect(stepNotes(graph, record)["분석"].summary).toContain("앞 단계 ‘정리’ 외 1개");
  show(record);
  fireEvent.click(await screen.findByText("실행 흐름 보기"));
  fireEvent.click(screen.getByRole("button", { name: /시도 1 · 재사용/ }));
  expect(screen.queryByText(/모델을 부르지/)).toBeNull();
  expect(screen.queryByText(/재사용됨/)).toBeNull();
  expect(screen.getByText("Run 12345678의 결과")).toBeVisible();
});

it.each(["failed", "cancelled"])("never calls %s without files a partial result", async status => {
  show({ ...run, status, files: [] });
  expect(await screen.findByText(/결과를 만들기 전에 끝났습니다/)).toBeVisible();
  expect(screen.queryByText(/부분 결과/)).toBeNull();
});

it("only pauses explicit browser fixtures and leaves pending steps waiting", async () => {
  const paused = { ...run, status: "running", previewInterrupted: true, files: [], node_runs: [
    { ...nodes[0], status: "running" }, { ...nodes[1], status: "queued" }, nodes[2],
  ] };
  expect(runStatus({ ...paused, previewInterrupted: undefined })).toBe("running");
  vi.mocked(isTauri).mockReturnValue(true);
  expect(runStatus(paused)).toBe("running");
  vi.mocked(isTauri).mockReturnValue(false);
  show(paused);
  expect(await screen.findByText("중단됨")).toHaveClass("paused");
  expect(screen.getByText(/앱이 종료되어/)).toBeVisible();
  fireEvent.click(screen.getByText("실행 흐름 보기"));
  fireEvent.click(screen.getByText("Steps"));
  expect(screen.getByRole("button", { name: /분석.*중단됨/ })).toBeVisible();
  expect(screen.getByRole("button", { name: /조사.*대기/ })).toBeVisible();
});

it("uses summary flags in Runs and never shows the source ID there", async () => {
  vi.spyOn(backend, "query").mockResolvedValue({ items: [
    { ...run, partial: undefined, resumed_from: undefined },
    { ...run, runId: crypto.randomUUID(), files: [], status: "failed" },
  ], warnings: [] });
  const { container } = render(<RunsPage />);
  expect(await screen.findAllByRole("button", { name: /이어한 실행/ })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /부분 결과/ })).toHaveLength(1);
  expect(container).not.toHaveTextContent("12345678");
});

it("asks for a run that an app closing cut off once its record can be told apart", async () => {
  const cut: Run = { ...run, taskId: crypto.randomUUID(), status: "running", files: [], hasPartial: false, resumed: false };
  const show = (...items: Run[]) => vi.spyOn(backend, "query").mockResolvedValue({ items, warnings: [] });
  // The browser example is the only signal so far. KAN-52 will give one to the app, through runStatus as here.
  show({ ...cut, title: "구분되는 실행", previewInterrupted: true }, { ...cut, taskId: crypto.randomUUID(), title: "구분할 값이 없는 실행" });
  const { unmount } = render(<RunsPage />);
  const waiting = within(await screen.findByRole("region", { name: "확인할 실행 1" }));
  expect(waiting.getByRole("button")).toHaveTextContent(/중단됨.*구분되는 실행.*중간에 멈췄습니다.*원인 보기/);
  expect(within(screen.getByRole("region", { name: "지난 실행 1" })).getByRole("button")).toHaveTextContent(/실행 중으로 기록됨.*구분할 값이 없는 실행/);
  unmount();
  // Today's limit: in the app both records read the same, and neither asks for anything.
  vi.mocked(isTauri).mockReturnValue(true);
  try {
    render(<RunsPage />);
    expect(within(await screen.findByRole("region", { name: "지난 실행 2" })).getAllByText("실행 중으로 기록됨")).toHaveLength(2);
    expect(screen.queryByText("확인할 실행")).toBeNull();
  } finally {
    vi.mocked(isTauri).mockReturnValue(false);
  }
});

it("names a run in the sidebar's recent runs as the Runs list does", async () => {
  const cut: Run = { ...run, status: "running", files: [], hasPartial: false, resumed: false };
  const own = (more: Partial<Run>): Run => ({ ...cut, taskId: crypto.randomUUID(), runId: crypto.randomUUID(), ...more });
  vi.spyOn(backend, "query").mockResolvedValue({ warnings: [], items: [
    own({ title: "멈춘 실행", previewInterrupted: true }), own({ title: "알 수 없는 실행" }),
    own({ title: "이어한 실행의 완료", status: "completed", resumed: true }), own({ title: "이어한 실행의 승인", status: "waiting_approval", resumed: true }),
  ] });
  useWorkspace.setState({ route: { screen: "runs" } });
  const { container } = render(<><Sidebar expanded /><RunsPage /></>);
  const recent = within(await screen.findByRole("region", { name: "최근 실행" }));
  await recent.findByText("멈춘 실행");
  const states = recent.getAllByRole("button").map(row => [row.querySelector("span")!.textContent, row.querySelector("small")!.textContent]);
  expect(states.map(([, state]) => state)).toEqual(["중단됨", "실행 중으로 기록됨", "완료", "승인 대기"]);
  const listed = Array.from(container.querySelectorAll(".record-row"), row => [row.querySelector("strong")!.textContent, row.querySelector(".status")!.textContent]);
  expect(listed).toHaveLength(4);
  expect(listed).toEqual(expect.arrayContaining(states));
});

it("names a plan's runs as the Runs list does, with the time to the minute", async () => {
  const own = (more: Partial<Run>): Run => ({ ...run, files: [], hasPartial: false, resumed: false, runId: crypto.randomUUID(), ...more });
  const runs = [
    own({ status: "running", previewInterrupted: true, time: new Date(2026, 11, 4, 9, 5, 7).toISOString() }),
    own({ status: "waiting_approval", approvalDecided: true, time: new Date(2026, 11, 3, 9, 5, 7).toISOString() }),
    own({ status: "completed", resumed: true, time: new Date(2026, 11, 2, 9, 5, 7).toISOString() }),
  ];
  const plan = { kind: "workflow", taskId, title: graph.name, mode: "demo", status: "draft", time: "2026-12-01T00:00:00Z", request: "정리해줘", goal: "정리", graph, markdown: "# 계획" };
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 15) });
  try {
    vi.spyOn(backend, "query").mockImplementation(async query => ({ items: query.action === "get_workflow" ? [plan, ...runs] : runs, warnings: [] }));
    const { container, unmount } = render(<WorkflowPage taskId={taskId} />);
    await screen.findByRole("heading", { name: "이 계획의 실행 · 3" });
    const states = (row: string) => Array.from(container.querySelectorAll(`${row} .status`), status => status.textContent);
    expect(states(".artifact-row")).toEqual(["중단됨", "승인 대기 · 결정함", "완료"]);
    expect(Array.from(container.querySelectorAll(".artifact-row strong"), time => time.textContent))
      .toEqual(["12월 4일 오전 9:05", "12월 3일 오전 9:05", "12월 2일 오전 9:05"]);
    unmount();
    const list = render(<RunsPage />).container;
    await screen.findByRole("heading", { name: /지난 실행/ });
    expect(Array.from(list.querySelectorAll(".record-row .status"), status => status.textContent)).toEqual(["중단됨", "승인 대기 · 결정함", "완료"]);
  } finally {
    vi.useRealTimers();
  }
});

it("distinguishes legacy, recovered and multi-step restarts", () => {
  const name = (id: string) => id;
  expect(resumeDescription({ ...run, resumed_from: undefined }, name)).toBeUndefined();
  expect(resumeDescription({ ...run, resume: undefined }, name)?.summary).toBe("Run 12345678에서 이어 실행했습니다");
  expect(resumeDescription({ ...run, resume: { kind: "from_step", from: ["조사", "작성"], recovered_interrupted: true } }, name)?.summary)
    .toBe("중단된 Run 12345678에서 ‘조사’ 외 1개 단계부터 다시 실행했습니다 · 결과를 다시 쓴 단계 1개");
});

it("uses only skipped paths for mixed blockers and closes the group on cancellation", () => {
  const eventGraph: Graph = {
    ...graph,
    nodes: [...graph.nodes, { id: "마침", name: "마침", type: "work_step" }],
  };
  let progress = startProgress(eventGraph, "request");
  function skip(stepId: string, reason: string) {
    progress = advanceProgress(progress, {
      protocolVersion: 1, type: "event", event: "step.status", requestId: "request", runId,
      sequence: progress.sequence + 1, stepId, status: "Skipped", reason,
    });
  }
  skip("조사", "excluded");
  skip("정리", "rejected");
  skip("작성", "upstream_failed");
  skip("마침", "cancelled");
  // 분석 did not skip, so 조사 is not a cause of 작성.
  expect(progress.steps[3].summary).toBe("거절한 단계 ‘정리’의 결과가 없어 실행하지 않았습니다.");
  expect(progress.steps[4].summary).toBe("실행이 멈춰서 실행하지 않았습니다.");
});

it("keeps approval decisions and a single partial badge when exclusions and rejections coexist", async () => {
  show({
    ...run, resume: { kind: "approval", rejected: ["분석"] },
    partial: { excluded: ["조사"], rejected: ["분석"] },
    node_runs: [{ node_id: "분석", status: "skipped", skip_reason: "rejected", attempts: [] }, ...nodes.slice(1)],
  });
  expect(await screen.findByText("RESULT · DEMO · 승인 결정 후 이어한 실행")).toBeVisible();
  expect(screen.getAllByText("부분 결과")).toHaveLength(1);
  expect(screen.getAllByText(/^단계 1개를 빼고 만든/)).toHaveLength(1);
  expect(screen.getAllByText(/^거절한 단계 1개를 빼고 만든/)).toHaveLength(1);
  fireEvent.click(screen.getByText("실행 흐름 보기"));
  fireEvent.click(screen.getByText("Steps"));
  fireEvent.click(screen.getByRole("button", { name: /작성.*일부 입력/ }));
  expect(screen.getByText("분석의 summary · 빠짐")).toBeVisible();
  expect(screen.getByText("정리의 summary")).toBeVisible();
});


it("opens the fixed interrupted preview without adding a task or artifact to browser storage", async () => {
  const key = "agent-workspace:browser-preview";
  const time = "2026-12-17T00:00:00Z";
  const saved = JSON.stringify([{ taskId, time, request: "예시", runs: [{ runId, time, inputs: {} }] }]);
  sessionStorage.setItem(key, saved);
  try {
    const view = render(<RunsPage />);
    const open = await screen.findByRole("button", { name: /중단된 실행 예시/ });
    expect(screen.getAllByText("중단됨")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "확인할 실행 1" })).getByRole("button")).toBe(open);
    expect(open).toHaveTextContent("중간에 멈췄습니다");
    expect(screen.getByText("완료", { selector: ".status" })).toHaveClass("completed");
    fireEvent.click(open);
    const route = useWorkspace.getState().route;
    if (route.screen !== "run") throw Error("Expected the example run");
    view.rerender(<RunPage taskId={route.taskId} runId={route.runId} />);
    expect(await screen.findByText("앱이 종료되어 실행이 끝나지 못했습니다.")).toBeVisible();
    expect(screen.getByText("끝난 단계 1개의 결과는 이 기록에 남아 있습니다.")).toBeVisible();
    expect(screen.getByText("저장된 결과 문서가 없습니다. 끝난 단계의 결과는 실행 흐름에서 볼 수 있습니다.")).toBeVisible();
    fireEvent.click(screen.getByText("실행 흐름 보기"));
    fireEvent.click(screen.getByText("Steps"));
    expect(screen.getByRole("button", { name: /기획안 정리.*완료/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /기준별 비교.*중단됨/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /추천안 도출.*대기/ })).toBeVisible();
    expect(await backend.query({ action: "list_artifacts" })).toMatchObject({
      items: [{ runId, taskId, name: "answer.md" }],
    });
    expect(await backend.query({ action: "get_run", taskId, runId })).toMatchObject({
      items: [{ status: "completed", files: ["answer.md"] }],
    });
    expect(sessionStorage.getItem(key)).toBe(saved);
  } finally {
    sessionStorage.removeItem(key);
  }
});

const reviewGraph: Graph = {
  ...graph, nodes: graph.nodes.map(node => node.id === "작성"
    ? { ...node, task: { kind: "final_review", partial_input: true } } : node),
};

function events(plan: Graph) {
  let progress = startProgress(plan, "request");
  return (stepId: string, status: string, extra: { reason?: string; reused?: boolean } = {}) => {
    progress = advanceProgress(progress, {
      protocolVersion: 1, type: "event", event: "step.status", requestId: "request", runId,
      sequence: progress.sequence + 1, stepId, status, ...extra,
    });
    return progress;
  };
}

it("counts a replayed round once before retrying revision two", () => {
  const send = events(reviewGraph);
  for (const id of ["분석", "정리", "작성", "분석", "정리", "작성"]) send(id, "Completed", { reused: true });
  const second = send("분석", "Running");
  expect(second.steps[0].revision).toBe("2/2");
  expect(second.steps[3].requested).toBe(true);
  expect(send("정리", "Running").revisions).toBe(2);
});

it("stops at a nearer exclusion even when that step could previously use partial inputs", () => {
  const send = events({
    ...reviewGraph,
    nodes: [...reviewGraph.nodes, { id: "후속", name: "후속", type: "work_step" }],
    edges: [...reviewGraph.edges, { source_node: "작성", target_node: "후속", source_port: "summary", target_port: "자료" }],
  });
  send("분석", "Skipped", { reason: "excluded" });
  send("작성", "Skipped", { reason: "excluded" });
  send("후속", "Skipped", { reason: "upstream_failed" });
  const state = send("정리", "Completed", { reused: true });
  expect(state.steps[4].summary).toBe("뺀 단계 ‘작성’의 결과가 없어 실행하지 않았습니다.");
});

it("marks attention after a partial final review but not an approval request", async () => {
  for (const approval of [true, false]) {
    const send = events(reviewGraph);
    send("분석", "Skipped", { reason: "excluded" });
    send("정리", "Completed", { reused: true });
    if (!approval) send("작성", "Running");
    const state = send("작성", "Attention", approval ? { reason: "approval" } : {});
    expect(state.steps[3].missing).toEqual(approval ? undefined : [reviewGraph.edges[1]]);
    const view = show({
      ...run, graph: reviewGraph, status: approval ? "waiting_approval" : "needs_review",
      node_runs: [...nodes.slice(0, 3), { ...nodes[3], status: approval ? "waiting_approval" : "attention" }],
    });
    fireEvent.click(await screen.findByText("실행 흐름 보기"));
    fireEvent.click(screen.getByText("Steps"));
    if (approval) {
      expect(screen.getByRole("button", { name: /작성.*승인 대기/ })).toBeVisible();
      expect(screen.queryByText("일부 입력")).toBeNull();
    } else {
      fireEvent.click(screen.getByRole("button", { name: /작성.*확인 필요.*일부 입력/ }));
      expect(screen.getByText(/일부 입력으로 실행했습니다/)).toBeVisible();
      expect(screen.getByText("분석의 summary · 빠짐")).toBeVisible();
      expect(screen.getByText("정리의 summary")).toBeVisible();
    }
    view.unmount();
  }
});

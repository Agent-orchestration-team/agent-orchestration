import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { isTauri } from "@tauri-apps/api/core";
import { useWorkspace } from "../src/app/store";
import { StepBadge } from "../src/components/ui";
import { resumeDescription, runStatus } from "../src/domain/resumeDisplay";
import { stepNotes } from "../src/domain/stepStatus";
import { advanceProgress, startProgress } from "../src/domain/stepProgress";
import type { Graph, NodeRun, Run } from "../src/domain/workspace";
import { RunsPage } from "../src/features/Library";
import { RunPage } from "../src/features/Run";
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
  expect(screen.getByText("시도 1 · 재사용")).toBeVisible();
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
  fireEvent.click(screen.getByText("시도 1 · 재사용"));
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
  render(<RunsPage />);
  expect(await screen.findAllByText(/이어한 실행/)).toHaveLength(2);
  expect(screen.getAllByText("부분 결과")).toHaveLength(1);
  expect(screen.queryByText(/12345678/)).toBeNull();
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

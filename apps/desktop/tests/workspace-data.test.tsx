import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import StoredWorkspace from "../src/pages/StoredWorkspace";
import { decode, type Query } from "../src/features/workspace/query";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const taskId = "11111111-aaaa-4aaa-8aaa-111111111111", runId = "22222222-aaaa-4aaa-8aaa-222222222222";
const plan = { kind: "workflow", taskId, title: "계획 이름", mode: "demo", status: "draft", time: "2026-11-30T01:00:00Z" };
const run = { ...plan, kind: "run", hasWorkflow: true, runId, status: "completed", files: ["answer.md"] };
const artifact = { ...run, kind: "artifact", name: "answer.md" };
const page = (...items: unknown[]) => ({ items, warnings: [] });
afterEach(() => { vi.unstubAllGlobals(); ipc.mockReset() });

it("rejects mismatched identities, malformed details and bad graph references", () => {
  const q = { action: "get_artifact", taskId, runId, name: "answer.md" } as const;
  for (const payload of [null, page(), page({ ...artifact, markdown: 1 }), page({ ...artifact, markdown: "ok", taskId: runId }), page({ ...artifact, markdown: "ok", name: "draft.md" }), { items: [], warnings: [null] }])
    expect(() => decode(payload, q)).toThrow();
  expect(() => decode(page({ ...plan, goal: null, markdown: null, request: "x", graph: { name: "x", nodes: [], edges: [{ source_node: "x" }] } }), { action: "get_workflow", taskId })).toThrow();
});
it("discards a late response after navigation and distinguishes empty, warning and failure", async () => {
  let finish!: (v: unknown) => void;
  ipc.mockReturnValueOnce(new Promise(resolve => finish = resolve)).mockResolvedValueOnce({ items: [], warnings: [{ taskId, runId: null, file: "record.json", code: "INVALID_RECORD" }] });
  const props = { navigate: vi.fn(), revision: 0 };
  const view = render(<StoredWorkspace {...props} query={{ action: "list_runs" }} />);
  expect(screen.getByRole("status")).toHaveTextContent("불러오는 중");
  view.rerender(<StoredWorkspace {...props} query={{ action: "list_artifacts" }} />);
  expect(await screen.findByText("표시할 저장 결과물이 없습니다.")).toBeVisible();
  expect(screen.getByText(/INVALID_RECORD/)).toBeVisible();
  await act(async () => finish(page(run)));
  expect(screen.queryByText(run.title)).toBeNull();
  ipc.mockRejectedValueOnce("private path");
  view.rerender(<StoredWorkspace {...props} revision={1} query={{ action: "list_artifacts" }} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("QUERY_FAILED");
  expect(screen.queryByText(/private path/)).toBeNull();
});
it("refreshes the desktop workspace after Home plan and approved run, follows related IDs and reopens stored artifacts", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  let plans = 0, runs = 0, lists = 0;
  const folder = "/tasks/" + taskId + "/runs/" + runId + "/";
  ipc.mockImplementation(async (cmd, args) => {
    const opts = args as { request: Query; payload: { action: string } };
    if (cmd === "agent_task") {
      if (opts.payload.action === "plan") { plans++; return { status: "draft", taskId, mode: "demo", inputs: [], markdown: "# 채팅 계획" } }
      runs++; return { status: "completed", taskId, runId, mode: "demo", error: null, issues: [], markdown: "# 채팅 결과", recordPath: folder + "execution.json", artifacts: [{ name: "answer.md", path: folder + "answer.md" }] };
    }
    expect(cmd).toBe("workspace_query");
    const q = opts.request;
    if ("taskId" in q) expect(q.taskId).toBe(taskId);
    if ("runId" in q) expect(q.runId).toBe(runId);
    switch (q.action) {
      case "list_workflows": lists++; return plans ? page(plan) : page();
      case "get_workflow": return page({ ...plan, request: "요청", goal: "목표", markdown: "# 저장된 본문", graph: null }, ...(runs ? [run] : []));
      case "get_run": return page({ ...run, output: { answer: "결과" }, graph: null, error: null, steps: [{ node_id: "review", attempt: 1, outputs: {}, verdict: "pass", issues: [] }] });
      case "get_artifact": return page({ ...artifact, markdown: "# 저장된 파일 내용" });
      case "list_runs": return page(run);
      case "list_artifacts": return page(artifact);
    }
  });
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const app = render(<App />);
  await waitFor(() => expect(lists).toBe(1));
  fireEvent.change(screen.getByRole("textbox", { name: "업무 요청" }), { target: { value: "테스트 계획" } });
  click("전송"); await screen.findByRole("heading", { name: "채팅 계획" });
  await waitFor(() => expect(lists).toBe(2));
  click("저장된 계획 보기"); await screen.findByRole("heading", { name: "저장된 본문" });
  click("홈"); click("Workflow 실행"); click("실행 승인"); await screen.findByRole("button", { name: "저장된 실행 보기" });
  await waitFor(() => expect(lists).toBe(3));
  click("저장된 실행 보기"); await screen.findByText("검토 판정 · 통과"); click("answer.md");
  await screen.findByRole("heading", { name: "저장된 파일 내용" }); click("실행 상세");
  await screen.findByRole("button", { name: "관련 계획" }); click("관련 계획");
  await screen.findByText(runId + " · 완료");
  app.unmount(); render(<App />);
  fireEvent.click(within(screen.getByRole("navigation", { name: "주 탐색" })).getByRole("button", { name: "결과물" }));
  await screen.findByRole("button", { name: "미리보기" }); click("미리보기");
  await screen.findByRole("heading", { name: "저장된 파일 내용" });
  expect(plans).toBe(1); expect(runs).toBe(1);
});

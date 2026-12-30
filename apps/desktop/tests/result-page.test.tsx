import { invoke, isTauri } from "@tauri-apps/api/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import type { Run } from "../src/domain/workspace";
import waitingReplies from "./fixtures/approval-waiting-reply.json";
import rejectedReplies from "./fixtures/approval-rejected-reply.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
const initial = useWorkspace.getState();
const item = (replies: unknown, at: number) => structuredClone((replies as { reply: { items: Run[] } }[])[at].reply.items[0]);
const waiting = () => item(waitingReplies, 1);
const partial = () => item(rejectedReplies, 2);
const source = "**「요약」**입니다 \\*그대로\\*";

async function open(run: Run, message?: string) {
  cleanup();
  useWorkspace.setState({ ...initial, runResults: message ? { [run.runId]: { kind: "failed", message, runId: run.runId } } : {} }, true);
  history.replaceState(null, "", `/runs/${run.taskId}/${run.runId}`);
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { action, name } = (args as { request: { action: string; name?: string } }).request;
    if (action === "get_artifact") return { items: [{ ...run, kind: "artifact", name, markdown: source }], warnings: [] };
    return { items: action === "get_run" ? [run] : [], warnings: [] };
  });
  render(<App />);
  await screen.findByRole("heading", { name: run.title, level: 1 });
}
const page = () => document.querySelector<HTMLElement>(".result-page")!;
const primary = () => Array.from(document.querySelectorAll("main .button.primary"), button => button.textContent!.trim());

beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(true);
  localStorage.clear();
});

describe("the primary button (spec 2.6)", () => {
  it("opens the first waiting request while a decision can be made", async () => {
    await open(waiting());
    expect(primary()).toEqual(["승인 요청 보기"]);
    expect(screen.getByRole("button", { name: "실행 흐름 보기" }).className).toBe("button secondary");
    fireEvent.click(screen.getByRole("button", { name: "승인 요청 보기" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: /‘review’ 단계를 실행하기/ })).toHaveFocus());
    // The summary in the run flow never has the button.
    act(() => useWorkspace.getState().select(undefined));
    expect(screen.getByText("승인을 기다리는 단계 1개")).toBeVisible();
    expect(screen.queryByRole("button", { name: "승인 요청 보기" })).toBeNull();
  });
  it.each<[string, (run: Run) => void]>([
    ["can be made", () => {}],
    ["was already made", run => { run.approvalDecided = true; }],
    ["has an unknown mode", run => { run.mode = "unknown"; }],
    ["has no saved plan", run => { run.hasWorkflow = false; }],
    ["has no readable request", run => { delete run.node_runs!.find(step => step.node_id === "review")!.approval_request; }],
    ["is asked outside the desktop app", () => { vi.mocked(isTauri).mockReturnValue(false); }],
    ["belongs to a failed run", run => { Object.assign(run, { status: "failed", error: "API_HTTP_500" }); }],
  ])("is there exactly when the decision fields are: a decision that %s", async (_name, change) => {
    const run = waiting();
    change(run);
    if (!vi.mocked(isTauri)()) {
      const { backend } = await import("../src/platform/backend");
      vi.spyOn(backend, "query").mockImplementation(async query => ({ items: query.action === "get_run" ? [run] : [], warnings: [] }));
    }
    await open(run);
    const offered = !!screen.queryByRole("button", { name: "승인 요청 보기" });
    expect(primary()).toEqual([offered ? "승인 요청 보기" : "실행 흐름 보기"]);
    fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
    act(() => useWorkspace.getState().select("review"));
    expect(screen.queryAllByRole("radio").length > 0).toBe(offered);
    vi.restoreAllMocks();
  });
});

it("has one way to the plan and one to the flow, and the files before the document", async () => {
  await open(partial());
  await screen.findByText("「요약」");
  const buttons = within(page()).getAllByRole("button").map(button => button.textContent!.trim());
  expect(buttons).toEqual(["관련 계획", "실행 흐름 보기", "최종 답변answer.md"]);
  expect(Array.from(page().querySelector(".result-columns")!.children, child => child.className.split(" ").pop()))
    .toEqual(["result-files", "result-document", "result-info"]);
  expect(within(page()).getAllByText(/고정 응답/, { ignore: "[aria-hidden]" })).toHaveLength(1);
});

it.each([
  ["waiting_approval", null, "아직 결과 문서가 없습니다."],
  ["failed", "API_HTTP_500", "저장된 결과 문서가 없습니다."],
  ["cancelled", "CANCELLED", "저장된 결과 문서가 없습니다."],
])("says in one line that a %s run has no document", async (status, error, first) => {
  await open({ ...waiting(), status, error, output: {} });
  expect(page().querySelector(".result-document")!.outerHTML)
    .toBe(`<p class="result-document">${first} 끝난 단계의 결과는 실행 흐름에서 볼 수 있습니다.</p>`);
  expect(page().querySelector(".result-files")).toBeNull();
});

it("says why a run failed once, and keeps a reply that says more", async () => {
  const run = { ...waiting(), status: "failed", error: "API_HTTP_500", output: {} };
  const why = "모델 요청에 실패했습니다. 계정 권한과 한도를 확인하세요. (API_HTTP_500)";
  await open(run, why);
  expect(within(page()).getAllByText(why)).toHaveLength(1);
  expect(within(page()).getByRole("alert")).toHaveTextContent("API_HTTP_500");
  await open({ ...run, error: "TOOLS_NOT_SUPPORTED" }, "이 계획에 필요한 도구를 실행할 수 없습니다.");
  expect(within(page()).getByRole("heading", { level: 2, name: "이 계획에 필요한 도구를 실행할 수 없습니다." })).toBeVisible();
});

it("shows bold text on the page and in the preview, and saves the document as it was written", async () => {
  await open(partial());
  expect((await within(page()).findByText("「요약」")).tagName).toBe("STRONG");
  fireEvent.click(screen.getByRole("button", { name: /최종 답변/ }));
  const dialog = await screen.findByRole("dialog");
  expect((await within(dialog).findByText("「요약」")).tagName).toBe("STRONG");
  let saved: Blob | undefined;
  URL.createObjectURL = vi.fn(blob => { saved = blob as Blob; return "blob:x"; });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  fireEvent.click(within(dialog).getByRole("button", { name: "파일 다운로드" }));
  const text = await new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsText(saved!); });
  expect(text).toBe(source);
  vi.restoreAllMocks();
});

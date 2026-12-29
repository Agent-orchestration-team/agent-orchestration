import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const ipc = vi.mocked(invoke);
const initial = useWorkspace.getState();
const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const runId = (n: number) => `33333333-aaaa-4aaa-8aaa-33333333333${n}`;
// Times are written in the computer's own zone, so the day titles do not depend on where the test runs.
const at = (...parts: [number, number, number, number, number, number]) => new Date(...parts).toISOString();
const artifact = (n: number, title: string, name: string, time: string) => ({ kind: "artifact", taskId, runId: runId(n), title, name, time, mode: "live", status: "completed" });
const today = artifact(1, "후보 5종 비교 보고서", "answer.md", at(2026, 11, 29, 14, 44, 31));
const yesterday = artifact(2, "고객 인터뷰 정리", "draft.md", at(2026, 11, 28, 21, 9, 12));
const review = artifact(2, "고객 인터뷰 정리", "review.md", at(2026, 11, 28, 21, 9, 12));
const older = artifact(3, "설문 분석", "answer.md", at(2026, 11, 27, 9, 0, 0));
const lastYear = artifact(4, "작년 보고서", "answer.md", at(2025, 11, 27, 9, 0, 0));
const all = [today, yesterday, review, older, lastYear];
type Item = ReturnType<typeof artifact>;
type Request = { action: string; runId: string; name: string };
let list: () => unknown;
let read: (request: Request) => unknown;
const page = (...items: unknown[]) => ({ items, warnings: [] });
const bodyOf = (item: Item) => `본문 ${item.title} ${item.name}`;
const saved = (request: Request) => all.find(item => item.runId === request.runId && item.name === request.name)!;
const document_ = (item: Item) => page({ ...item, markdown: bodyOf(item) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 15, 0) });
  history.replaceState(null, "", "/artifacts");
  useWorkspace.setState({ ...initial, route: { screen: "artifacts" } }, true);
  list = () => page(...all);
  read = request => document_(saved(request));
  ipc.mockReset();
  ipc.mockImplementation(async (_command, args) => {
    const { request } = args as { request: Request };
    if (request.action === "list_artifacts") return list();
    if (request.action === "get_artifact") return read(request);
    throw "MISSING";
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const option = (name: string | RegExp) => screen.getByRole("option", { name });
const reader = () => within(screen.getByRole("region", { name: "결과물 미리보기" }));
const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
async function open() {
  render(<App />);
  await screen.findByRole("listbox", { name: "결과물" });
}

it("lists results by day with the task title first and reads the first one", async () => {
  await open();
  expect(within(screen.getByRole("listbox")).getAllByRole("group").map(group => group.getAttribute("aria-label")))
    .toEqual(["오늘", "어제", "12월 27일", "2025년 12월 27일"]);
  expect(within(screen.getByRole("group", { name: "어제" })).getAllByRole("option")).toHaveLength(2);
  const row = option(/후보 5종/);
  expect(Array.from(row.children).map(child => child.textContent)).toEqual([today.title, "최종 답변 · 오후 2:44"]);
  expect(row).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Artifacts 5");
  expect(await reader().findByText(bodyOf(today))).toBeVisible();
  expect(reader().getByRole("heading", { name: today.title })).toBeVisible();
  expect(reader().getByText("최종 답변 · 12월 29일 오후 2:44 · Live")).toBeVisible();
});

it("never lets an earlier document replace the one picked last", async () => {
  const waiting: { request: Request; finish(): void }[] = [];
  read = request => new Promise(resolve => waiting.push({ request, finish: () => resolve(document_(saved(request))) }));
  await open();
  fireEvent.click(option(/미완료 초안/));
  fireEvent.click(option(/설문 분석/));
  await waitFor(() => expect(waiting).toHaveLength(3));
  const finish = (item: Item) => act(async () => waiting.find(({ request }) => saved(request) === item)!.finish());
  // The last pick arrives first; the two earlier reads arrive after it.
  await finish(older);
  expect(reader().getByText(bodyOf(older))).toBeVisible();
  await finish(yesterday);
  await finish(today);
  expect(reader().getByText(bodyOf(older))).toBeVisible();
  expect(reader().getByRole("heading", { name: older.title })).toBeVisible();
  expect(screen.queryByText(bodyOf(yesterday))).not.toBeInTheDocument();
  expect(screen.queryByText(bodyOf(today))).not.toBeInTheDocument();
});

it("shows no earlier document while the picked one is still loading", async () => {
  await open();
  expect(await reader().findByText(bodyOf(today))).toBeVisible();
  read = () => new Promise(() => {});
  fireEvent.click(option(/설문 분석/));
  expect(await reader().findByText("결과물을 불러오고 있습니다…")).toBeVisible();
  expect(screen.queryByText(bodyOf(today))).not.toBeInTheDocument();
  expect(reader().getByRole("button", { name: "저장" })).toBeDisabled();
});

it("finds results by task title and by file name", async () => {
  await open();
  const search = screen.getByRole("textbox", { name: "결과물 검색" });
  fireEvent.change(search, { target: { value: "인터뷰" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.change(search, { target: { value: " REVIEW.md " } });
  expect(screen.getAllByRole("option")).toEqual([option(/검토 의견/)]);
  // The search narrows the list only; the open document stays, and Tab still reaches the list.
  expect(reader().getByRole("heading", { name: today.title })).toBeVisible();
  expect(option(/검토 의견/)).toHaveAttribute("tabindex", "0");
  fireEvent.change(search, { target: { value: "없는 말" } });
  expect(screen.queryByRole("option")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "검색 결과가 없습니다" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "검색 지우기" }));
  expect(screen.getAllByRole("option")).toHaveLength(5);
});

it("moves through the list with the keyboard", async () => {
  await open();
  const rows = screen.getAllByRole("option");
  expect(rows.map(row => row.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  act(() => rows[0].focus());
  // Crosses from one day to the next.
  key("ArrowDown");
  expect(rows[1]).toHaveFocus();
  expect(rows[1]).toHaveAttribute("aria-selected", "true");
  expect(rows.map(row => row.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
  expect(await reader().findByText(bodyOf(yesterday))).toBeVisible();
  key("End");
  expect(rows[4]).toHaveFocus();
  key("ArrowDown");
  expect(rows[4]).toHaveFocus();
  key("Home");
  key("ArrowUp");
  expect(rows[0]).toHaveFocus();
  expect(await reader().findByText(bodyOf(today))).toBeVisible();
});

it("keeps the open document when a new result is saved", async () => {
  list = () => page(older);
  await open();
  expect(await reader().findByText(bodyOf(older))).toBeVisible();
  list = () => page(...all);
  act(() => useWorkspace.getState().refresh());
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(5));
  expect(option(/설문 분석/)).toHaveAttribute("aria-selected", "true");
  expect(reader().getByText(bodyOf(older))).toBeVisible();
});

it("saves the picked document under its file name and opens its run", async () => {
  const blobs: Blob[] = [];
  const names: string[] = [];
  URL.createObjectURL = blob => (blobs.push(blob as Blob), "blob:test");
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  await open();
  fireEvent.click(option(/검토 의견/));
  expect(await reader().findByText(bodyOf(review))).toBeVisible();
  fireEvent.click(reader().getByRole("button", { name: "저장" }));
  expect(names).toEqual(["review.md"]);
  expect(blobs[0].size).toBe(new Blob([bodyOf(review)]).size);
  fireEvent.click(reader().getByRole("button", { name: "실행 보기" }));
  expect(location.pathname).toBe(`/runs/${taskId}/${runId(2)}`);
});

it("explains an empty list and leads to the plans", async () => {
  list = () => page();
  render(<App />);
  expect(await screen.findByRole("heading", { name: "아직 결과물이 없습니다" })).toBeVisible();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "결과물 미리보기" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "계획 고르러 가기" }));
  expect(location.pathname).toBe("/workflows");
});

it("explains a list or a document that cannot be read and reads it again", async () => {
  list = () => { throw "UNREADABLE"; };
  render(<App />);
  expect(await screen.findByRole("heading", { name: "저장 기록을 조회하지 못했습니다." })).toBeVisible();
  list = () => page(...all);
  read = request => { throw request.name === "answer.md" ? "MISSING" : "UNREADABLE"; };
  fireEvent.click(screen.getByRole("button", { name: "다시 조회" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("요청한 저장 기록이 없습니다. (MISSING)");
  expect(reader().getByRole("button", { name: "저장" })).toBeDisabled();
  // One unreadable document does not close the list.
  expect(screen.getAllByRole("option")).toHaveLength(5);
  read = request => document_(saved(request));
  fireEvent.click(reader().getByRole("button", { name: "다시 조회" }));
  expect(await reader().findByText(bodyOf(today))).toBeVisible();
});

it("groups results whose time cannot be read", async () => {
  list = () => page(today, { ...older, time: "not a date" }, { ...lastYear, time: "" });
  await open();
  expect(within(screen.getByRole("group", { name: "시각 미확인" })).getAllByRole("option")).toHaveLength(2);
  expect(document.body.textContent).not.toContain("Invalid Date");
});

import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import { dayTime, groupByDay } from "../src/domain/recordTime";
import { pastRuns, runTodo } from "../src/domain/runHistory";
import type { Run } from "../src/domain/workspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const initial = useWorkspace.getState();
const id = (n: number) => `${String(n).padStart(8, "0")}-aaaa-4aaa-8aaa-111111111111`;
// Times are written in the computer's own zone, so the days do not depend on where the test runs.
const at = (...parts: [number, number, number, number, number]) => new Date(...parts).toISOString();
const plan = (n: number, title: string, more = {}) =>
  ({ kind: "workflow", taskId: id(n), title, mode: "live", status: "draft", time: at(2026, 11, 29, 14, 42), ...more });
const run = (n: number, taskId: string, more = {}) =>
  ({ kind: "run", taskId, runId: id(100 + n), title: `실행 ${n}`, mode: "live", status: "completed", time: at(2026, 11, 29, 9, 5), hasWorkflow: true, files: [], ...more });
const warning = { code: "INVALID_RECORD", taskId: id(90), runId: null, file: "record.json" };
const page = (items: unknown[], warnings: unknown[] = []) => ({ items, warnings });

const plans = [
  plan(1, "비교 보고서"), plan(2, "회의록 정리본"), plan(3, "설문 분석", { status: "needs_clarification", time: at(2026, 11, 28, 22, 15) }),
  plan(4, "실적 메모", { status: "failed", mode: "demo", time: at(2025, 11, 27, 9, 0) }), plan(5, "차이 설명", { mode: "demo" }),
];
const runs = [
  run(1, id(1), { status: "waiting_approval", approvalDecided: true }), run(2, id(1)), run(3, id(1), { status: "failed" }), run(4, id(5), { mode: "demo" }),
];
let lists: Record<string, () => unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 15, 0) });
  useWorkspace.setState(initial, true);
  lists = { list_workflows: () => page(plans), list_runs: () => page(runs) };
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const list = lists[(args as { request: { action: string } }).request.action];
    if (!list) throw "MISSING";
    return list();
  });
});
afterEach(() => vi.useRealTimers());

function open(path: string) {
  history.replaceState(null, "", path);
  useWorkspace.getState().restorePath(path);
  render(<App />);
}
const main = () => within(screen.getByRole("main"));
/** The texts of a row, column by column. */
const row = (name: RegExp) => Array.from(main().getByRole("button", { name }).querySelectorAll("strong, small, .status"), part => part.textContent);

it("writes days without seconds and keeps unreadable times in one group", () => {
  const times = [at(2026, 11, 29, 0, 1), at(2026, 11, 28, 23, 59), at(2026, 11, 27, 9, 0), at(2025, 11, 27, 9, 0), "언제인지 모름", ""];
  expect(times.map(dayTime)).toEqual(["오늘 오전 12:01", "어제 오후 11:59", "12월 27일 오전 9:00", "2025년 12월 27일 오전 9:00", "시각 미확인", "시각 미확인"]);
  expect(groupByDay(times.map(time => ({ time }))).map(day => [day.label, day.items.length]))
    .toEqual([["오늘", 1], ["어제", 1], ["12월 27일", 1], ["2025년 12월 27일", 1], ["시각 미확인", 2]]);
});

it("tells each plan's runs, its last state and what stopped it", async () => {
  open("/workflows");
  await main().findByRole("button", { name: /실행 3번/ });
  expect(main().getByRole("heading", { level: 1 })).toHaveTextContent("Workflows 5");
  expect(row(/비교 보고서/)).toEqual(["비교 보고서", "실행 3번 · 마지막 실행 승인 대기 · 결정함", "오늘 오후 2:42"]);
  expect(row(/회의록 정리본/)).toEqual(["회의록 정리본", "아직 실행하지 않음", "오늘 오후 2:42"]);
  expect(row(/설문 분석/)).toEqual(["설문 분석", "요청에 설명을 더 적으면 계획을 만들 수 있습니다", "추가 설명 필요", "어제 오후 10:15"]);
  expect(row(/실적 메모/)).toEqual(["실적 메모", "계획을 만들지 못했습니다 · Demo", "실패", "2025년 12월 27일 오전 9:00"]);
  expect(row(/차이 설명/)).toEqual(["차이 설명", "실행 1번 · 마지막 실행 완료 · Demo", "오늘 오후 2:42"]);
  expect(main().queryByText("계획 준비")).toBeNull();
});

it("never says a plan was not run while the runs are unknown", async () => {
  let finish!: (value: unknown) => void;
  lists.list_runs = () => new Promise(resolve => (finish = resolve));
  open("/workflows");
  await main().findByText("회의록 정리본");
  expect(row(/회의록 정리본/)).toEqual(["회의록 정리본", "오늘 오후 2:42"]);
  // Some records were skipped: what was counted stays, the rest is left open.
  await act(async () => finish(page(runs, [warning])));
  expect(row(/비교 보고서/)[1]).toMatch(/^실행 3번/);
  expect(row(/회의록 정리본/)).toEqual(["회의록 정리본", "오늘 오후 2:42"]);
  expect(main().getByText("일부 저장 기록을 읽지 못했습니다 · 1건")).toBeVisible();
});

it("keeps the plans when the runs cannot be read, and reads them again", async () => {
  const good = lists.list_runs;
  lists.list_runs = () => Promise.reject("UNREADABLE");
  open("/workflows");
  expect(await main().findByText(/저장 기록을 조회하지 못했습니다/)).toBeVisible();
  expect(row(/비교 보고서/)).toEqual(["비교 보고서", "오늘 오후 2:42"]);
  expect(screen.getByRole("main")).not.toHaveTextContent("아직 실행하지 않음");
  lists.list_runs = good;
  fireEvent.click(main().getByRole("button", { name: "다시 조회" }));
  expect(await main().findByText("아직 실행하지 않음")).toBeVisible();
  expect(main().queryByText(/저장 기록을 조회하지 못했습니다/)).toBeNull();
});

it("counts a record once when both lists could not read it", async () => {
  lists = { list_workflows: () => page(plans, [warning]), list_runs: () => page(runs, [warning, { ...warning, runId: id(91) }]) };
  open("/workflows");
  expect(await main().findByText("일부 저장 기록을 읽지 못했습니다 · 2건")).toBeVisible();
});

it("searches the plans and opens one with a press anywhere on its row", async () => {
  open("/workflows");
  const search = await main().findByRole("textbox", { name: "계획 검색" });
  fireEvent.change(search, { target: { value: "없는 말" } });
  expect(main().getByRole("heading", { name: "검색 결과가 없습니다" })).toBeVisible();
  fireEvent.click(main().getByRole("button", { name: "검색 지우기" }));
  expect(document.querySelectorAll(".plan-row")).toHaveLength(5);
  fireEvent.change(search, { target: { value: "회의록" } });
  expect(document.querySelectorAll(".plan-row")).toHaveLength(1);
  fireEvent.click(main().getByText("오늘 오후 2:42"));
  expect(location.pathname).toBe(`/workflows/${id(2)}`);
});

it("offers one way to start when nothing is saved", async () => {
  lists = { list_workflows: () => page([]), list_runs: () => page([]) };
  open("/workflows");
  expect(await main().findByRole("heading", { name: "저장된 계획이 없습니다" })).toBeVisible();
  expect(main().queryByRole("textbox")).toBeNull();
  expect(main().getAllByRole("button").map(button => button.textContent)).toEqual(["새 업무 시작", "내 계획", "요청 예시"]);
});

it("fills the Home request from an example row, on Home and in Workflows", async () => {
  open("/");
  const request = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "업무 요청" });
  fireEvent.click(main().getByRole("button", { name: /회의록 정리/ }));
  expect(request().value).toMatch(/^첨부한 회의록에서/);
  await waitFor(() => expect(request()).toHaveFocus());
  act(() => useWorkspace.getState().navigate({ screen: "library" }));
  fireEvent.click(await main().findByRole("button", { name: "요청 예시" }));
  fireEvent.click(main().getByRole("button", { name: /기획안 비교/ }));
  expect(location.pathname).toBe("/");
  expect(request().value).toMatch(/^첨부한 기획안/);
});

it("tells on Home what the mode does and where the records are", async () => {
  open("/");
  expect(main().getByRole("contentinfo")).toHaveTextContent("Demo의 계획과 답변은 고정 예시이며 실제 AI 응답이 아닙니다 · 기록은 이 컴퓨터에 저장됩니다");
  act(() => useWorkspace.getState().setMode("live"));
  expect(main().getByRole("contentinfo")).toHaveTextContent("계획 생성과 실행이 각각 실제 AI를 호출합니다 · 기록은 이 컴퓨터에 저장됩니다");
});

it("names the storage place once, in Settings", async () => {
  open("/settings");
  expect(await main().findAllByText(/desktop-tasks/)).toHaveLength(1);
  expect(main().getAllByRole("heading", { level: 2 }).map(heading => heading.textContent)).toEqual(["실행", "연결 확인", "저장과 지원 범위"]);
  for (const screen of ["library", "runs"] as const) {
    act(() => useWorkspace.getState().navigate({ screen }));
    await main().findByRole("textbox");
    expect(main().queryByText(/저장 위치|desktop-tasks/)).toBeNull();
  }
});

it("groups the search by kind and tells how many were found and shown", async () => {
  lists.list_workflows = () => page(Array.from({ length: 7 }, (_, n) => plan(n + 1, `계획 ${n + 1}`)));
  open("/");
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Workspace 검색" }));
  expect(dialog.getByRole("textbox", { name: "계획 또는 실행" })).toHaveAttribute("placeholder", "검색어를 입력하세요");
  const group = (name: string) => within(dialog.getByRole("region", { name }));
  expect(await group("계획").findByText("7개 가운데 5개")).toBeVisible();
  expect(group("계획").getAllByRole("button")).toHaveLength(5);
  expect(group("실행").getByText("4개 가운데 4개")).toBeVisible();
  expect(group("실행").getAllByRole("button")[0]).toHaveTextContent("실행 1승인 대기 · 결정함 · 오늘 오전 9:05");
  fireEvent.change(dialog.getByRole("textbox"), { target: { value: "계획 6" } });
  expect(group("계획").getByText("1개 가운데 1개")).toBeVisible();
  expect(group("실행").getByText("검색 결과가 없습니다")).toBeVisible();
  fireEvent.click(group("계획").getByRole("button"));
  expect(location.pathname).toBe(`/workflows/${id(6)}`);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not call an unread kind of record empty in the search", async () => {
  lists = { list_workflows: () => page([], [warning]), list_runs: () => Promise.reject("UNREADABLE") };
  open("/");
  fireEvent.click(screen.getByRole("button", { name: "검색" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(await dialog.findByText("일부 저장 기록을 읽지 못했습니다 · 1건")).toBeVisible();
  expect(await dialog.findByText("저장 기록을 조회하지 못했습니다.")).toBeVisible();
  expect(dialog.queryByText(/없습니다/)).toBeNull();
});

// Runs. Newest first, as the query returns them.
const history_ = [
  run(1, id(1), { title: "비교 보고서", files: ["answer.md"], time: at(2026, 11, 29, 14, 42) }),
  run(2, id(2), { title: "인터뷰 정리", status: "waiting_approval", time: at(2026, 11, 29, 11, 7) }),
  run(3, id(1), { title: "비교 보고서", status: "failed", time: at(2026, 11, 29, 10, 18) }),
  run(4, id(3), { title: "할 일 정리", status: "needs_review", files: ["draft.md", "review.md"], hasPartial: true, resumed: true, mode: "demo", time: at(2026, 11, 28, 21, 9) }),
  run(5, id(4), { title: "초록 비교표", status: "failed", time: at(2026, 11, 28, 12, 22) }),
  run(6, id(5), { title: "멈춘 업무", status: "cancelled", time: at(2026, 11, 28, 9, 0) }),
  run(7, id(6), { title: "결정한 업무", status: "waiting_approval", approvalDecided: true, time: at(2026, 11, 27, 9, 0) }),
  run(8, id(1), { title: "비교 보고서", files: ["answer.md"], hasPartial: true, resumed: true, time: at(2026, 11, 27, 8, 0) }),
];
async function openRuns(items = history_, warnings: unknown[] = []) {
  lists.list_runs = () => page(items, warnings);
  open("/runs");
  await main().findByRole("textbox", { name: "실행 검색" });
}
/** The rows inside a named part, each as its texts. */
const rows = (part: HTMLElement) =>
  Array.from(part.querySelectorAll(".record-row"), item => Array.from(item.querySelectorAll(".status, strong, small, .run-action"), text => text.textContent).filter(Boolean));

it("puts the runs that ask for something first and says where each leads", async () => {
  await openRuns();
  expect(rows(main().getByRole("region", { name: "확인할 실행 3" }))).toEqual([
    ["승인 대기", "인터뷰 정리", "승인을 기다리고 있습니다", "승인하러 가기", "오늘 오전 11:07"],
    ["검토 필요", "할 일 정리", "결과를 사람이 한 번 확인해야 합니다 · 이어한 실행 · 부분 결과 · Demo", "결과 보기", "어제 오후 9:09"],
    ["실패", "초록 비교표", "끝까지 실행하지 못했습니다", "원인 보기", "어제 오후 12:22"],
  ]);
  const past = main().getByRole("region", { name: "지난 실행 5" });
  expect(within(past).getAllByRole("group").map(day => day.getAttribute("aria-label"))).toEqual(["오늘", "어제", "12월 27일"]);
  expect(rows(past)).toEqual([
    ["완료", "비교 보고서", "3번째 실행 · 결과물 1개", "오후 2:42"],
    ["실패", "비교 보고서", "2번째 실행 · 그 뒤 다시 실행함", "오전 10:18"],
    ["취소", "멈춘 업무", "1번째 실행", "오전 9:00"],
    ["승인 대기 · 결정함", "결정한 업무", "1번째 실행", "오전 9:00"],
    ["완료", "비교 보고서", "1번째 실행 · 결과물 1개 · 그 뒤 다시 실행함 · 이어한 실행 · 부분 결과", "오전 8:00"],
  ]);
  // The words on the right belong to the row; a press anywhere opens the run.
  expect(within(main().getByRole("region", { name: "확인할 실행 3" })).getAllByRole("button")).toHaveLength(3);
  fireEvent.click(main().getByText("승인하러 가기"));
  expect(location.pathname).toBe(`/runs/${id(2)}/${id(102)}`);
});

it("leaves out the first part when nothing asks for the person", async () => {
  await openRuns([history_[0]]);
  expect(main().getAllByRole("region").map(part => part.getAttribute("aria-labelledby"))).toEqual(["past-runs"]);
});

it("does not say a decided run was run again, though its task goes on in a next run", async () => {
  const decided = run(2, id(1), { status: "waiting_approval", approvalDecided: true, time: at(2026, 11, 29, 10, 0) });
  await openRuns([run(1, id(1), { files: ["answer.md"], time: at(2026, 11, 29, 11, 0) }), decided, run(3, id(1), { status: "failed", time: at(2026, 11, 29, 9, 0) })]);
  expect(rows(main().getByRole("region", { name: "지난 실행 3" })).map(texts => [texts[0], texts[2]])).toEqual([
    ["완료", "3번째 실행 · 결과물 1개"],
    ["승인 대기 · 결정함", "2번째 실행"],
    ["실패", "1번째 실행 · 그 뒤 다시 실행함"],
  ]);
});

it("numbers no run when some records were not read", async () => {
  await openRuns(history_, [warning]);
  expect(screen.getByRole("main")).toHaveTextContent("그 뒤 다시 실행함");
  expect(screen.getByRole("main")).not.toHaveTextContent("번째 실행");
});

it("finds runs by title, number and state, and keeps the place each has in its task", async () => {
  await openRuns();
  const word = main().getByRole("textbox", { name: "실행 검색" });
  fireEvent.change(word, { target: { value: id(103) } });
  expect(rows(screen.getByRole("main"))).toEqual([["실패", "비교 보고서", "2번째 실행 · 그 뒤 다시 실행함", "오전 10:18"]]);
  fireEvent.change(word, { target: { value: "실패" } });
  expect(main().getAllByRole("region").map(part => part.querySelector("h2")!.textContent)).toEqual(["확인할 실행 1", "지난 실행 1"]);
  fireEvent.change(word, { target: { value: "없는 말" } });
  expect(main().getByRole("heading", { name: "검색 결과가 없습니다" })).toBeVisible();
  fireEvent.click(main().getByRole("button", { name: "검색 지우기" }));
  expect(document.querySelectorAll(".record-row")).toHaveLength(8);
});

it("asks nothing for a run that is still recorded as running, and trusts no order without a time", () => {
  const items = pastRuns([run(1, id(1), { status: "running" }), run(2, id(1), { status: "failed", time: "언제인지 모름" })] as Run[], true);
  expect(items.map(item => [item.order, item.rerun, runTodo(item)?.action])).toEqual([[undefined, false, undefined], [undefined, false, "원인 보기"]]);
});

it("knows a run was run again although another run of its task has no readable time", async () => {
  // As the query sorts them: times are compared as text, so the unreadable one comes first.
  const lost = run(1, id(1), { title: "비교 보고서", status: "failed", time: "시각 미확인" });
  const done = run(2, id(1), { title: "비교 보고서", files: ["answer.md"], time: at(2026, 11, 29, 12, 0) });
  const failed = run(3, id(1), { title: "비교 보고서", status: "failed", time: at(2026, 11, 29, 10, 0) });
  await openRuns([lost, done, failed]);
  // Whether the run without a time was run again is unknown, so it still asks. No run is given a number.
  const waiting = within(main().getByRole("region", { name: "확인할 실행 1" }));
  expect(waiting.getByRole("button")).toHaveAttribute("title", `Run ${lost.runId}`);
  expect(rows(main().getByRole("region", { name: "지난 실행 2" }))).toEqual([
    ["완료", "비교 보고서", "결과물 1개", "오후 12:00"],
    ["실패", "비교 보고서", "그 뒤 다시 실행함", "오전 10:00"],
  ]);
  // The place in the reply does not matter.
  const judged = (items: unknown[]) => pastRuns(items as Run[], true).map(item => [item.runId, item.order, item.rerun]);
  const expected = [[lost.runId, undefined, false], [done.runId, undefined, false], [failed.runId, undefined, true]];
  expect(judged([lost, done, failed])).toEqual(expected);
  expect(judged([done, failed, lost])).toEqual([expected[1], expected[2], expected[0]]);
});

it("tells apart runs of two tasks that have the same number", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const same = (n: number, status: string) => run(n, id(n), { runId: id(200), status });
    await openRuns([same(1, "failed"), same(2, "failed"), same(3, "completed"), same(4, "completed")]);
    fireEvent.click(screen.getByRole("button", { name: "검색" }));
    expect(await within(await screen.findByRole("dialog")).findByText("4개 가운데 4개")).toBeVisible();
    expect(errors.mock.calls.filter(call => String(call[0]).includes("same key"))).toEqual([]);
  } finally {
    errors.mockRestore();
  }
});

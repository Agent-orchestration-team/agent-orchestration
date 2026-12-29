import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import { keepDots } from "../src/components/keepDots";
import { ApprovalRequestBox } from "../src/features/Run";
import { formatTime, type NodeRun, type Run } from "../src/domain/workspace";
import waitingReplies from "./fixtures/approval-waiting-reply.json";
import rejectedReplies from "./fixtures/approval-rejected-reply.json";

// The records come from the Runtime through the registered workspace_query (see domain.test.ts); variations change
// one field of them. Every reply passes decode() on its way to the screen.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const ipc = vi.mocked(invoke);
const initial = useWorkspace.getState();
const item = (replies: unknown, at: number) => structuredClone((replies as { reply: { items: Run[] } }[])[at].reply.items[0]);
const waiting = () => item(waitingReplies, 1);
const [parallel, partial, ended] = [1, 2, 4].map(at => () => item(rejectedReplies, at));
const rows = () => structuredClone((rejectedReplies as unknown as { reply: { items: Run[] } }[])[0].reply.items);
const workflowOf = (run: Run) => ({
  kind: "workflow", taskId: run.taskId, title: run.title, mode: "demo", status: "draft", time: run.time, request: "요청", goal: null, graph: run.graph, markdown: null,
});

let list: Run[] = [];
function open(run: Run, view: "result" | "flow" = "result", action?: () => unknown, next?: Run) {
  cleanup();
  useWorkspace.setState({ ...initial, runResults: useWorkspace.getState().runResults }, true);
  history.replaceState(null, "", `/runs/${run.taskId}/${run.runId}`);
  ipc.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "agent_task" && action) return action();
    const request = (args as { request?: { action: string; name?: string; runId?: string } }).request;
    if (command !== "workspace_query" || !request) throw "unexpected";
    if (request.action === "get_run") return { items: [next && request.runId === next.runId ? next : run], warnings: [] };
    if (request.action === "get_artifact")
      return { items: [{ kind: "artifact", taskId: run.taskId, runId: run.runId, title: run.title, time: run.time, status: run.status, mode: run.mode, name: request.name, markdown: "저장된 본문" }], warnings: [] };
    if (request.action === "get_workflow") return { items: [workflowOf(run), { ...run, steps: undefined }], warnings: [] };
    return { items: request.action === "list_runs" ? list : [], warnings: [] };
  });
  render(<App />);
  return screen.findByRole("heading", { name: run.title, level: 1 }).then(() => {
    if (view === "flow") fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
  });
}
const main = () => within(document.querySelector("main")!);
/** Matching elements as an array. */
const all = (selector: string, root: ParentNode = document) => Array.from(root.querySelectorAll<HTMLElement>(selector));
const last = <T,>(items: T[]) => items[items.length - 1];
const overview = () => document.querySelector<HTMLElement>(".result-overview")!;
const heading = () => within(overview()).queryByRole("heading", { level: 2 })?.textContent ?? "";
const badge = () => overview().querySelector(".status")!;
const metrics = () => all(".result-metrics > span", overview()).map(span => span.textContent!.replace(/\s+/g, " ").trim());
const inspector = () => document.querySelector<HTMLElement>(".inspector-content")!;
const boxes = (root: HTMLElement) => all(".intervention", root);
const card = (name: string) => all(".graph-step").find(step => step.querySelector("strong")!.textContent === name)!;
const cardText = (name: string) => [card(name).querySelector("p")!.textContent, ...all(".status, .pill", card(name)).map(mark => mark.textContent)];
const openTab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const select = (id: string) => act(() => useWorkspace.getState().select(id));
const update = (run: Run, id: string, change: Partial<NodeRun>) => Object.assign(run.node_runs!.find(step => step.node_id === id)!, change);

beforeEach(() => {
  useWorkspace.setState(initial, true);
  ipc.mockReset();
  // A plan's edited copy is saved here (KAN-23); the next test would open it.
  localStorage.clear();
  list = [];
});

describe("a run that waits for approval (spec 5.6.1, 5.6.2)", () => {
  it("shows the waiting step, its reason and the counts on the result screen", async () => {
    await open(waiting());
    expect(badge()).toHaveTextContent("승인 대기");
    expect(badge().className).toBe("status waiting_approval");
    expect(badge().querySelector("svg")!.getAttribute("class")).toContain("user-check");
    expect(heading()).toBe("‘review’ 단계 앞에서 승인을 기다리며 멈췄습니다.");
    expect(metrics()).toEqual(["1/2 완료 단계", "1 승인 대기", "0 결과물", "1 시도"]);
    const [box] = boxes(overview());
    expect(box).toHaveTextContent("승인을 기다리는 단계 1개");
    expect(within(box).getByText("review").tagName).toBe("STRONG");
    expect(within(box).getByText("보내기 전에 확인")).toBeVisible();
    expect(screen.getByText("아직 결과 문서가 없습니다. 끝난 단계의 결과는 실행 흐름에서 볼 수 있습니다.")).toBeVisible();
    expect(main().queryByText("부분 결과")).toBeNull();
    expect(document.body.textContent).not.toMatch(/아직 결정하지|waiting_approval/);
  });
  it("reads the same whether the run just ended or the record was opened again", async () => {
    const run = waiting();
    useWorkspace.setState({ runResults: { [run.runId]: { kind: "waiting_approval", message: "방금 끝난 실행의 응답", runId: run.runId } } });
    await open(run);
    expect(heading()).toBe("‘review’ 단계 앞에서 승인을 기다리며 멈췄습니다.");
  });
  it("shows the badges on the flow, the summary in Activity and only the request of the chosen step in Step", async () => {
    await open(waiting(), "flow");
    expect(cardText("review")).toEqual(["보내기 전에 확인", "승인 대기"]);
    expect(cardText("a")).toEqual(["목적", "완료"]);
    expect(cardText("출력")).toEqual(["검토된 결과물 전달", "대기"]);
    const [summary, ...others] = boxes(inspector());
    expect(summary).toHaveTextContent("승인을 기다리는 단계 1개");
    expect(others).toHaveLength(0);
    select("review");
    const [request, ...more] = boxes(inspector());
    expect(more).toHaveLength(0);
    const text = Array.from(request.children).map(child => child.textContent);
    expect(text).toEqual([
      "승인 요청", "‘review’ 단계를 실행하기 전에 승인이 필요합니다.", "목적: 목적", "확인 이유: 보내기 전에 확인",
      `${formatTime("2026-12-22T00:00:00.000Z")}에 요청`, "승인하면 받는 자료 2개",
      keepDots("IN · in_a · a의 result · 4자") + "a 결과", keepDots("IN · in_input · 입력의 source · 5자") + "원본 자료",
      // The waiting step is the final review itself: nothing else is left to stop.
      "거절하면", "최종 검토를 할 수 없어, 최종 결과 없이 실행이 끝납니다.",
    ]);
    // The request first, then the step's label, name, status badge and detail.
    const order = Array.from(inspector().children);
    expect(order[0]).toBe(request);
    expect(order.slice(1, 4).map(child => child.textContent)).toEqual([expect.stringMatching(/^REVIEW/), "review", "승인 대기"]);
    select("a");
    expect(boxes(inspector())).toHaveLength(0);
  });
  it("shows long values and Markdown as the exact characters, folded, in the plan's port order", async () => {
    const run = waiting();
    const long = "[보고서](https://example.com) <!-- 주석 -->\n" + "가".repeat(20000);
    run.steps![0].outputs.result = long;
    // The query sorts input_refs by port name; the plan declares in_input first here.
    run.graph!.nodes.find(node => node.id === "review")!.input_ports!.reverse();
    await open(run, "flow");
    select("review");
    const details = Array.from(boxes(inspector())[0].querySelectorAll("details"));
    expect(details.map(item => item.querySelector("summary")!.textContent)).toEqual([
      keepDots("IN · in_input · 입력의 source · 5자"), keepDots(`IN · in_a · a의 result · ${long.length.toLocaleString()}자`)]);
    expect(details.some(item => item.open)).toBe(false);
    expect(details[1].querySelector("pre")!.textContent).toBe(long);
  });
  it("starts each request folded when the step or the run changes, also for values of the same port", async () => {
    const run = parallel();
    delete run.approvalDecided;
    const ask = run.node_runs!.find(step => step.node_id === "a")!.approval_request!;
    update(run, "b", { status: "waiting_approval", attempts: [], approval_request: { ...ask, reason: "b의 확인 이유" } });
    await open(run, "flow");
    const request = () => last(boxes(inspector()));
    const folded = () => all("details", request()).map(item => !(item as HTMLDetailsElement).open);
    const unfold = () => all("details", request()).forEach(item => ((item as HTMLDetailsElement).open = true));
    select("a");
    const ports = all("summary", request()).map(item => item.textContent);
    expect(ports).toHaveLength(1);
    unfold();
    expect(folded()).toEqual([false]);
    select("b");
    expect(request()).toHaveTextContent("확인 이유: b의 확인 이유");
    expect(all("summary", request()).map(item => item.textContent)).toEqual(ports);
    expect(folded()).toEqual([true]);
    unfold();
    select("a");
    expect(folded()).toEqual([true]);
    // The box does this itself, so a caller needs no key.
    cleanup();
    const { container, rerender } = render(<ApprovalRequestBox run={run} nodeId="a" />);
    const box = () => container.querySelector("details")!;
    box().open = true;
    rerender(<ApprovalRequestBox run={structuredClone(run)} nodeId="a" />);
    expect(box().open).toBe(true);
    rerender(<ApprovalRequestBox run={{ ...run, runId: "00000000-0000-4000-8000-000000000099" }} nodeId="a" />);
    expect(box().open).toBe(false);
  });
  it("says a value could not be read instead of looking for it elsewhere", async () => {
    const run = waiting();
    run.steps = [];
    delete run.inputs;
    await open(run, "flow");
    select("review");
    const request = boxes(inspector())[0];
    expect(within(request).getByText("IN · in_a · 값을 읽지 못했습니다")).toBeVisible();
    expect(within(request).getByText("IN · in_input · 값을 읽지 못했습니다")).toBeVisible();
    expect(request.querySelector("details")).toBeNull();
  });
  it("lists every waiting step, without a reason when the plan has none", async () => {
    const run = parallel();
    delete run.approvalDecided;
    update(run, "b", { status: "waiting_approval", attempts: [], approval_request: { requested_at: run.time, reason: "외부로 보냄", input_refs: {} } });
    await open(run);
    expect(heading()).toBe("단계 2개 앞에서 승인을 기다리며 멈췄습니다.");
    const [box] = boxes(overview());
    expect(box).toHaveTextContent("승인을 기다리는 단계 2개a계획에 적힌 확인 이유가 없습니다.b외부로 보냄");
    expect(metrics()).toContain("2 승인 대기");
  });
  it("says so when the record's waiting steps cannot be read, and never that nothing was decided", async () => {
    const without = waiting();
    delete without.node_runs;
    const noRequest = waiting();
    delete noRequest.node_runs![1].approval_request;
    for (const run of [without, noRequest]) {
      await open(run);
      expect(badge()).toHaveTextContent(/^승인 대기$/);
      expect(boxes(overview())[0]).toHaveTextContent(/^승인을 기다리는 단계의 정보를 읽지 못했습니다\.$/);
      expect(document.body.textContent).not.toContain("결정하지 않");
    }
    // Decided: the notice of a decided record takes that place.
    await open({ ...without, approvalDecided: true });
    expect(boxes(overview())).toHaveLength(0);
    expect(within(overview()).getByText(/이미 결정했습니다/)).toBeVisible();
  });
});

describe("approval decisions from the run inspector", () => {
  const button = (name: string) => screen.getByRole("button", { name });
  const radio = (name: string) => screen.getByRole("radio", { name });
  const sent = () => ipc.mock.calls.filter(([command]) => command === "agent_task");
  const reply = ({ taskId, runId, mode }: Run) => ({
    taskId, runId, mode, status: "waiting_approval", markdown: "", issues: [], artifacts: [],
    recordPath: `desktop-tasks/${taskId}/runs/${runId}/execution.json`,
  });
  function twoRequests() {
    const run = parallel();
    delete run.approvalDecided;
    update(run, "b", { status: "waiting_approval", attempts: [], approval_request: {
      requested_at: run.time, input_refs: {}, reason: "확인 필요",
      reject_impact: { blocked: [], partial: [], final_review_blocked: true },
    } });
    return run;
  }
  it("focuses a request, submits only the chosen approval once and starts fresh on the new waiting run", async () => {
    const run = twoRequests();
    const next = structuredClone(run);
    next.runId = "00000000-0000-4000-8000-000000000089";
    update(next, "a", { status: "completed", approval_request: undefined });
    let finish!: (value: unknown) => void;
    await open(run, "result", () => new Promise(resolve => { finish = resolve; }), next);
    fireEvent.click(button("a 승인 요청 보기"));
    await waitFor(() => expect(screen.getByRole("heading", { name: /‘a’ 단계를 실행하기/ })).toHaveFocus());
    expect(screen.getByRole("group", { name: "a 단계 결정" })).toBeVisible();
    expect(button("승인 제출 · 0개")).toBeDisabled();
    fireEvent.click(radio("승인"));
    const send = button("승인 제출 · 1개");
    fireEvent.click(send);
    expect(send).toBeDisabled();
    expect(radio("거절")).toBeDisabled();
    fireEvent.click(send);
    expect(sent()).toEqual([["agent_task", { payload: { action: "approve", taskId: run.taskId, runId: run.runId, approve: ["a"] } }]]);
    await act(async () => finish(reply(next)));
    fireEvent.click(await screen.findByRole("button", { name: "b 승인 요청 보기" }));
    expect(location.pathname).toBe(`/runs/${run.taskId}/${next.runId}`);
    expect(radio("미선택")).toBeChecked();
    expect(button("승인 제출 · 0개")).toBeDisabled();
    expect(run.approvalDecided).toBeUndefined();
  });
  it("preserves mixed choices across steps and confirms the rejected step's impact before one submission", async () => {
    const run = twoRequests();
    await open(run, "flow", () => ({ status: "failed", error: "RUNTIME_ERROR", message: "private details" }));
    select("a");
    fireEvent.click(radio("승인"));
    openTab("Activity");
    fireEvent.click(button("b 승인 요청 보기"));
    fireEvent.click(radio("거절"));
    openTab("Activity");
    fireEvent.click(button("a 승인 요청 보기"));
    expect(radio("승인")).toBeChecked();
    fireEvent.click(button("거절 포함 결정 확인 · 2개"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("a · 승인");
    expect(dialog).toHaveTextContent("b · 거절");
    expect(dialog).toHaveTextContent("최종 검토를 할 수 없어");
    fireEvent.click(button("돌아가기"));
    expect(sent()).toHaveLength(0);
    fireEvent.click(button("거절 포함 결정 확인 · 2개"));
    fireEvent.click(button("거절 포함 제출"));
    expect(sent()).toEqual([["agent_task", { payload: { action: "approve", taskId: run.taskId, runId: run.runId, approve: ["a"], reject: ["b"] } }]]);
    expect(await screen.findByRole("alert")).toHaveTextContent("결정 처리 결과를 확인하지 못했습니다");
    expect(document.body.textContent).not.toMatch(/private details|RUNTIME_ERROR|OPERATION_FAILED/);
    expect(location.pathname).toBe(`/runs/${run.taskId}/${run.runId}`);
    expect(ipc.mock.calls.filter(([, args]) => (args as { request?: { action: string } }).request?.action === "get_run").length).toBeGreaterThan(1);
    run.approvalDecided = true;
    fireEvent.click(button("다시 조회"));
    expect(await screen.findByText(/이미 결정했습니다/)).toBeVisible();
    select("a");
    expect(screen.queryByRole("radio")).toBeNull();
  });
  it.each(["RUNTIME_ERROR", "SAVE_ERROR"])("keeps the old request locked after %s until a delayed retry returns a validated waiting record", async error => {
    const run = waiting();
    await open(run, "flow", () => ({ status: "failed", error, message: "private details" }));
    select("review");
    fireEvent.click(radio("승인"));
    fireEvent.click(button("승인 제출 · 1개"));
    const alert = await screen.findByRole("alert");
    if (error === "SAVE_ERROR") {
      expect(alert).toHaveTextContent("실행 기록을 저장할 수 없습니다. 디스크 공간과 쓰기 권한을 확인한 뒤 실행 기록을 다시 조회하세요.");
      expect(alert).not.toHaveTextContent(/이미 결정|처리 중|private details/);
    } else expect(alert).toHaveTextContent("결정 처리 결과를 확인하지 못했습니다");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(location.pathname).toBe(`/runs/${run.taskId}/${run.runId}`);
    let finish!: (value: unknown) => void;
    const pending = new Promise(resolve => { finish = resolve; });
    const original = ipc.getMockImplementation()!;
    ipc.mockImplementation((command, args, options) =>
      (args as { request?: { action: string } })?.request?.action === "get_run"
        ? pending : original(command, args, options));
    fireEvent.click(button("다시 조회"));
    fireEvent.click(button("review 승인 요청 보기"));
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: /승인 제출/ })).toBeNull();
    expect(button("조회 중…")).toBeDisabled();
    expect(sent()).toHaveLength(1);
    await act(async () => finish({ items: [structuredClone(run)], warnings: [] }));
    expect(await screen.findByRole("radio", { name: "미선택" })).toBeChecked();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent()).toHaveLength(1);
  });
  it("does not trust a save failure carrying a mismatched task identifier", async () => {
    await open(waiting(), "flow", () => ({ status: "failed", error: "SAVE_ERROR", taskId: "other" }));
    select("review");
    fireEvent.click(radio("승인"));
    fireEvent.click(button("승인 제출 · 1개"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("결정 처리 결과를 확인하지 못했습니다");
    expect(alert).not.toHaveTextContent("디스크 공간");
  });
  it.each([
    ["failed", "실행이 끝났습니다 · 단계 입력과 작업 지시가 전체 문맥 한도(40,000자)를 초과했습니다."],
    ["completed", "실행이 끝났습니다 · Workflow 실행 완료"],
    ["waiting_approval", "승인을 기다리며 멈췄습니다 · 실행 기록에서 기다리는 단계를 확인하세요."],
  ])("announces a new %s run without navigating away from the current screen", async (status, notice) => {
    const run = waiting();
    const next = reply({ ...run, runId: "00000000-0000-4000-8000-000000000089" });
    let finish!: (value: unknown) => void;
    await open(run, "flow", () => new Promise(resolve => { finish = resolve; }));
    select("review");
    fireEvent.click(radio("승인"));
    fireEvent.click(button("승인 제출 · 1개"));
    act(() => useWorkspace.getState().navigate({ screen: "runs" }));
    await act(async () => finish({
      ...next, status, error: status === "failed" ? "CONTEXT_LIMIT" : null,
      markdown: status === "completed" ? "완료" : "",
      artifacts: status === "completed" ? [{ name: "answer.md", path: next.recordPath.replace("execution.json", "answer.md") }] : [],
    }));
    expect(await screen.findByText(notice)).toBeVisible();
    expect(location.pathname).toBe("/runs");
    expect(useWorkspace.getState().runResults[next.runId].kind).toBe(status);
  });
  it("opens a new saved cancellation when rejection prevents final review", async () => {
    const run = waiting();
    const next = { ...run, runId: "00000000-0000-4000-8000-000000000088", status: "cancelled", error: "APPROVAL_REJECTED" };
    next.node_runs = structuredClone(run.node_runs);
    update(next, "review", { status: "skipped", skip_reason: "rejected", approval_request: undefined });
    await open(run, "flow", () => ({ ...reply(next), status: next.status, error: next.error }), next);
    select("review");
    fireEvent.click(radio("거절"));
    fireEvent.click(button("거절 포함 결정 확인 · 1개"));
    fireEvent.click(button("거절 포함 제출"));
    expect(await screen.findByText("APPROVAL_REJECTED")).toBeVisible();
    expect(location.pathname).toBe(`/runs/${run.taskId}/${next.runId}`);
    expect(screen.queryByRole("radio")).toBeNull();
  });
  it("omits the empty approval array and refuses a reply pointing back at the source record", async () => {
    const run = waiting();
    await open(run, "flow", () => reply(run));
    select("review");
    fireEvent.click(radio("거절"));
    fireEvent.click(button("거절 포함 결정 확인 · 1개"));
    fireEvent.click(button("거절 포함 제출"));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(sent()).toEqual([["agent_task", { payload: { action: "approve", taskId: run.taskId, runId: run.runId, reject: ["review"] } }]]);
    expect(useWorkspace.getState().runResults[run.runId]).toBeUndefined();
  });
  it("does not offer choices on closed records or when the plan or mode is unavailable", async () => {
    for (const fields of [{ approvalDecided: true }, { status: "failed" }, { hasWorkflow: false }, { mode: "unknown" as const }]) {
      await open({ ...waiting(), ...fields }, "flow");
      select("review");
      expect(screen.queryByRole("radio")).toBeNull();
    }
    expect(sent()).toHaveLength(0);
  });
});

describe("what rejecting would do (spec 5.6.2, D21)", () => {
  async function impact(change: (run: Run) => void, id = "a") {
    const run = parallel();
    delete run.approvalDecided;
    change(run);
    await open(run, "flow");
    select(id);
    const children = Array.from(boxes(inspector())[0].children);
    return children.slice(children.findIndex(child => child.textContent === "거절하면") + 1).map(child => child.textContent);
  }
  const partialRun = "나머지 단계는 계속 실행하고, 결과에는 이 단계의 내용이 빠집니다.";
  it("names the steps that stop and the ones that run without this input", async () => {
    expect(await impact(() => {})).toEqual(["함께 실행하지 않는 단계 1개: ‘c’", "빠진 자료가 있는 채로 실행하는 단계 1개: ‘m’", partialRun]);
  });
  it("adds that the effects are of this step alone when others wait too", async () => {
    const lines = await impact(run => update(run, "b", { status: "waiting_approval", attempts: [], approval_request: { requested_at: run.time, reason: null, input_refs: {} } }));
    expect(last(lines)).toBe("이 단계만 거절했을 때의 영향입니다. 함께 기다리는 단계도 거절하면 실행하지 않는 단계가 늘 수 있습니다.");
  });
  it("counts the steps not started yet when the final review is blocked: pending and queued, not blocked or waiting", async () => {
    const lines = await impact(run => {
      const request = run.node_runs!.find(step => step.node_id === "a")!.approval_request!;
      // `blocked` misses m, and `partial` still names it: the run would end before it.
      request.reject_impact = { blocked: ["review"], partial: ["m"], final_review_blocked: true };
      update(run, "b", { status: "waiting_approval", attempts: [], approval_request: { requested_at: run.time, reason: null, input_refs: {} } });
      update(run, "c", { status: "blocked", blocked_by: ["b"] });
      update(run, "m", { status: "queued" });
    });
    expect(lines).toEqual(["최종 검토를 할 수 없어, 최종 결과 없이 실행이 끝납니다.", "함께 실행하지 않는 단계 2개: ‘m’, ‘review’", "함께 기다리는 단계를 같이 승인해도 실행하지 않습니다."]);
    expect([last(cardText("m")), last(cardText("review")), last(cardText("c"))]).toEqual(["대기", "대기", "건너뜀"]);
  });
  it("does not work out the effects of a record that has none", async () => {
    expect(await impact(run => delete run.node_runs!.find(step => step.node_id === "a")!.approval_request!.reject_impact)).toEqual(["이 단계의 결과를 받는 단계도 실행하지 않을 수 있습니다."]);
  });
  it("shows the empty ports of a step that waits with partial input", async () => {
    const run = parallel();
    delete run.approvalDecided;
    update(run, "a", { status: "skipped", skip_reason: "excluded", approval_request: undefined });
    update(run, "c", { status: "blocked", blocked_by: ["a"] });
    update(run, "m", { status: "waiting_approval", approval_request: { requested_at: run.time, reason: null, input_refs: { in_b: { node_id: "b", port: "result", step_index: 0 } },
      missing: [{ port: "in_c", source_node: "c", reason: "blocked" }] } });
    run.partial = { excluded: ["a"] };
    run.hasPartial = true;
    await open(run, "flow");
    select("m");
    const request = boxes(inspector())[0];
    expect(within(request).getByRole("heading", { name: "승인하면 받는 자료 1개" })).toBeVisible();
    expect(request.querySelector(".port-field")).toHaveTextContent("IN · in_c‘c’의 결과 · 빠짐");
    expect(within(request).getByText("빠진 자료 없이 실행하는 단계입니다.").className).toBe("subtle");
  });
});

describe("a record that cannot take a decision", () => {
  it("shows a decided record as decided on every screen and stops asking (D22)", async () => {
    const run = parallel();
    await open(run);
    expect(badge()).toHaveTextContent("승인 대기 · 결정함");
    expect(badge().className).toBe("status ready");
    expect(heading()).toBe("‘a’ 단계 앞에서 승인을 기다리며 멈췄습니다.");
    expect(metrics()).toContain("1 승인 대기");
    expect(boxes(overview())).toHaveLength(0);
    const notice = "이 기록의 승인 요청은 이미 결정했습니다. 결정한 뒤의 실행은 새 기록으로 남고, 이 기록은 바뀌지 않습니다.";
    expect(within(overview()).getByText(notice).className).toBe("notice small");
    fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
    expect(within(inspector()).getByText(notice)).toBeVisible();
    expect(document.querySelector(".workflow-bar .status")).toHaveTextContent("승인 대기 · 결정함");
    expect(cardText("a")).toEqual(["이 단계를 실행하기 전에 승인을 기다립니다.", "승인 대기"]);
    select("a");
    const [request] = boxes(inspector());
    expect(request).toHaveTextContent("‘a’ 단계는 실행 전 승인을 기다리고 있었습니다.");
    expect(request.lastElementChild).toHaveTextContent("이 기록에서는 이미 결정해서 다시 결정할 수 없습니다.");
    expect(request).not.toHaveTextContent("거절하면");
    act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
    expect(await screen.findByRole("heading", { name: "이 계획의 실행 · 1" })).toBeVisible();
    expect(document.querySelector(".artifact-row .status")).toHaveTextContent("승인 대기 · 결정함");
  });
  it("keeps the step waiting in a run that failed or was cancelled, and says it cannot be approved there", async () => {
    for (const [status, error] of [["failed", "API_HTTP_500"], ["cancelled", "CANCELLED"]]) {
      const run = { ...waiting(), status, error };
      await open(run);
      expect(badge()).not.toHaveTextContent("승인 대기");
      expect(boxes(overview())).toHaveLength(0);
      expect(heading()).not.toContain("승인을 기다리며");
      fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
      expect(last(cardText("review"))).toBe("승인 대기");
      select("review");
      const request = last(boxes(inspector()))!;
      expect(request).toHaveTextContent("‘review’ 단계는 실행 전 승인을 기다리고 있었습니다.");
      expect(request.lastElementChild).toHaveTextContent("이 기록에서는 승인할 수 없습니다. 이어서 실행해 이 단계에 다시 오면 다시 묻습니다.");
      expect(request).not.toHaveTextContent("거절하면");
    }
  });
});

describe("the runs a rejection made (spec 5.6.4~5.6.6)", () => {
  it("shows a result made without the rejected step as a partial result (D18, D19)", async () => {
    await open(partial());
    expect(overview().querySelector(".step-marks")).toHaveTextContent(/^완료부분 결과/);
    // The badge already says it is completed.
    expect(heading()).toBe("");
    expect(within(overview()).getByText("거절한 단계 1개를 빼고 만든 결과입니다: ‘a’. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.")).toBeVisible();
    expect(metrics()).toEqual(["3/5 완료 단계", "1 거절한 단계", "1 결과물", "3 시도"]);
    expect(within(overview()).getByText("Run 00000000에서 ‘a’을(를) 거절하고 이어 실행했습니다 · 결과를 다시 쓴 단계 1개").className).toBe("subtle");
    expect(main().getByText("RESULT · DEMO · 승인 결정 후 이어한 실행")).toBeVisible();
    expect(main().getByText("answer.md · 최종 답변 · 부분 결과")).toBeVisible();
    expect(main().getByText(/^Run 00000000 · 계획 00000000 · Run 00000000에서 이어함 · 변경되지 않는 실행 기록$/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
    expect(main().getByText("WORKFLOW RUN · DEMO · 승인 결정 후 이어한 실행 · 읽기 전용 기록")).toBeVisible();
    expect(cardText("a")).toEqual(["승인을 거절해서 실행하지 않은 단계입니다.", "건너뜀"]);
    expect(card("a").className).toContain("skipped");
    expect(cardText("c")).toEqual(["거절한 단계 ‘a’의 결과가 없어 실행하지 않았습니다.", "건너뜀"]);
    expect(card("b").className).not.toContain("skipped");
    select("a");
    expect(within(inspector()).getByText(`${formatTime("2026-12-22T00:00:00.000Z")}에 거절했습니다 · Run 00000000에서 물음`)).toBeVisible();
    select("c");
    expect(within(inspector()).getByText("‘a’을(를) 거절한 실행이라 이 단계에 필요한 입력이 없었습니다.")).toBeVisible();
  });
  it("shows a run the rejection ended as the person's choice, not as an error (D17)", async () => {
    await open(ended());
    const title = "거절한 단계 없이는 결과를 만들 수 없어 실행을 끝냈습니다.";
    expect(badge()).toHaveTextContent("취소");
    expect(heading()).toBe(title);
    expect(document.querySelector(".error-notice")).toBeNull();
    const notice = main().getByText(/^거절한 단계: ‘b’ · 실행하지 않은 단계 1개/);
    expect(notice).toHaveTextContent("APPROVAL_REJECTED");
    // The draft is shown as before, and the rejection does not make it a partial result.
    expect(document.querySelector(".result-document > .eyebrow")).toHaveTextContent(/^draft\.md · 미완료 초안$/);
    expect(main().queryByText("부분 결과")).toBeNull();
    expect(metrics()).toEqual(["1/3 완료 단계", "1 결과물", "1 시도"]);
    fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
    const [box] = boxes(inspector());
    expect(box.className).toBe("intervention");
    expect(box).toHaveTextContent(`${title}거절한 단계: ‘b’완료된 단계의 결과는 보존됩니다.`);
  });
  it("counts only the left-out steps in a run a rejection ended, when an earlier run left some out", async () => {
    const run = ended();
    Object.assign(run, { partial: { excluded: ["a"] }, hasPartial: true });
    update(run, "a", { status: "skipped", skip_reason: "excluded", attempts: [], reused_from: undefined });
    await open(run);
    expect(within(overview()).getByText("단계 1개를 빼고 만든 결과입니다: ‘a’. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.")).toBeVisible();
    expect(main().getByText("draft.md · 미완료 초안 · 부분 결과")).toBeVisible();
    expect(main().getByText(/^거절한 단계: ‘b’ · 실행하지 않은 단계 1개/)).toBeVisible();
    expect(metrics()).toEqual(["0/3 완료 단계", "1 뺀 단계", "1 결과물", "1 시도"]);
  });
  it("shows approved steps whether or not they ran, and both decisions in the summary", async () => {
    const run = ended();
    run.resume = { kind: "approval", approved: ["a", "review"], rejected: ["b"] };
    run.approvals!.push({ ...run.approvals![0], node_id: "a", decision: "approved" }, { ...run.approvals![0], node_id: "review", decision: "approved" });
    update(run, "review", { status: "skipped", blocked_by: undefined });
    await open(run);
    expect(within(overview()).getByText("Run 00000000에서 ‘a’ 외 1개을(를) 승인하고 ‘b’을(를) 거절해 이어 실행했습니다 · 결과를 다시 쓴 단계 1개")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
    expect(cardText("a")).toEqual(["목적", "완료 · 재사용됨", "승인함"]);
    expect(cardText("review")).toEqual(["실행이 멈춰서 실행하지 않았습니다.", "건너뜀", "승인함"]);
    select("review");
    expect(within(inspector()).getByText(/에 승인했습니다 · Run 00000000에서 물음$/)).toBeVisible();
  });
  it("says what is already left out while other steps wait, together with a decision found for the record (D22, D23)", async () => {
    const run = parallel();
    Object.assign(run, { partial: { excluded: ["b"], rejected: ["a"] }, hasPartial: true, resumed: true, resumed_from: run.taskId, resume: { kind: "approval", rejected: ["a"] } });
    update(run, "a", { status: "skipped", skip_reason: "rejected", approval_request: undefined });
    update(run, "b", { status: "skipped", skip_reason: "excluded", attempts: [] });
    update(run, "review", { status: "waiting_approval", approval_request: { requested_at: run.time, reason: null, input_refs: {} } });
    const notices = () => all(".notice.small", overview()).map(notice => notice.textContent);
    const left = [
      "거절한 단계 1개를 뺀 실행입니다: ‘a’. 이어서 만드는 결과에도 이 단계의 내용은 들어가지 않습니다.",
      "실패한 단계 1개를 뺀 실행입니다: ‘b’. 이어서 만드는 결과에도 이 단계의 내용은 들어가지 않습니다."];
    await open(run);
    expect(badge()).toHaveTextContent("승인 대기 · 결정함");
    expect(notices()).toEqual([...left, expect.stringContaining("이미 결정했습니다")]);
    expect(metrics()).toEqual(["0/5 완료 단계", "1 승인 대기", "1 거절한 단계", "1 뺀 단계", "0 결과물", "1 시도"]);
    expect(main().queryByText("부분 결과")).toBeNull();
    delete run.approvalDecided;
    await open(run);
    expect(badge()).toHaveTextContent(/^승인 대기$/);
    expect(notices()).toEqual(left);
    expect(boxes(overview())[0]).toHaveTextContent("승인을 기다리는 단계 1개");
  });
  it("says a run without some steps ended before its result only when it failed or was cancelled", async () => {
    const run = { ...partial(), files: [], error: "API_HTTP_500" };
    for (const [status, shown] of [["failed", true], ["cancelled", true], ["running", false]] as const) {
      await open({ ...run, status });
      expect(!!within(overview()).queryByText("이 실행은 거절한 단계 1개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ‘a’.")).toBe(shown);
      expect(main().queryByText("부분 결과")).toBeNull();
      expect(main().getByText("RUN OUTPUT")).toBeVisible();
      expect(metrics()).toContain("1 거절한 단계");
    }
  });
});

it("tells waiting, decided and partial runs apart in the Runs list", async () => {
  list = [...rows(), { ...rows()[0], runId: "00000000-0000-4000-8000-000000000035", approvalDecided: undefined, hasPartial: true, resumed: true }];
  delete list[4].approvalDecided;
  // A task of its own for each, so that every one is the last run of its task.
  list.forEach((run, n) => (run.taskId = `00000000-0000-4000-8000-00000000004${n}`));
  history.replaceState(null, "", "/runs");
  ipc.mockImplementation(async () => ({ items: list, warnings: [] }));
  render(<App />);
  await screen.findByRole("heading", { name: "Runs" });
  const shown = (part: HTMLElement) => all(".record-row", part).map(row => [
    row.querySelector(".status")!.textContent, ...["이어한 실행", "부분 결과"].filter(mark => row.textContent!.includes(mark))]);
  // Only the undecided run asks for something; decided records and the cancelled run need nothing more.
  expect(shown(await screen.findByRole("region", { name: "확인할 실행 1" }))).toEqual([["승인 대기", "이어한 실행"]]);
  expect(shown(screen.getByRole("region", { name: "지난 실행 4" }))).toEqual(
    [["승인 대기 · 결정함"], ["완료", "이어한 실행", "부분 결과"], ["승인 대기 · 결정함"], ["취소", "이어한 실행"]]);
});

it("tells decided runs apart in the sidebar's recent runs", async () => {
  const run = rows()[0];
  list = [{ ...run, approvalDecided: true }, { ...run, runId: "00000000-0000-4000-8000-000000000036", approvalDecided: undefined }, rows()[1]];
  history.replaceState(null, "", "/runs");
  ipc.mockImplementation(async () => ({ items: list, warnings: [] }));
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: "사이드바 표시 또는 숨김" }));
  await within(screen.getByRole("region", { name: "최근 실행" })).findByText("승인 대기 · 결정함");
  expect(all(".sidebar-item > span + small").map(small => small.textContent)).toEqual(["승인 대기 · 결정함", "승인 대기", "완료"]);
});

it("tells where a plan will stop, before it runs (spec 4.1 D13, 6)", async () => {
  const run = waiting();
  list = [];
  await open(run);
  act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
  expect(await screen.findByText("승인 지점 1")).toBeVisible();
  expect(cardText("review")).toEqual(["목적", "승인 후 실행"]);
  expect(cardText("a")).toEqual(["목적"]);
  select("review");
  expect(within(inspector()).getByText("승인 후 실행 · 실행이 이 단계 앞에서 멈추고 승인을 기다립니다. 확인 이유: 보내기 전에 확인").className).toBe("subtle");
  fireEvent.click(screen.getByRole("button", { name: "Steps" }));
  expect(all(".list-step .pill").map(pill => pill.closest("button")!.querySelector("strong")!.textContent)).toEqual(["review"]);
  fireEvent.click(screen.getByRole("button", { name: "실행" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("‘review’ 단계 앞에서 실행이 멈추고 승인을 기다립니다.").previousElementSibling).toHaveTextContent("승인");
});

it("keeps the approval points of a plan while it is edited, and asks for the saved plan's points before it runs", async () => {
  const run = parallel();
  await open(run);
  act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  expect(cardText("a")).toEqual(["목적", "승인 후 실행"]);
  // A new step has no purpose and is not an approval point; both cards can be connected.
  click("단계 추가");
  click("Work Step");
  expect(cardText("새 작업 단계")).toEqual(["목적을 입력하세요"]);
  for (const name of ["a", "새 작업 단계"]) expect(card(name).querySelector(".react-flow__handle.connectable")).not.toBeNull();
  fireEvent.click(card("a"));
  expect(card("a").className).toContain("selected");
  expect(within(inspector()).getByText(/^승인 후 실행 · 실행이 이 단계 앞에서 멈추고/)).toBeVisible();
  click("Steps");
  expect(all(".list-step .pill").map(pill => pill.closest("button")!.querySelector("strong")!.textContent)).toEqual(["a"]);
  click("단계 삭제");
  expect(all(".list-step .pill")).toHaveLength(0);
  // The run uses the saved plan, which still stops before the step deleted from the copy.
  click("실행");
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/편집본은 반영되지 않습니다/)).toBeVisible();
  expect(dialog.getByText("‘a’ 단계 앞에서 실행이 멈추고 승인을 기다립니다.")).toBeVisible();
  fireEvent.click(dialog.getByRole("button", { name: "돌아가기" }));
  click("편집 마치기");
  expect(all(".list-step .pill")).toHaveLength(1);
});

it("counts the steps and approval points of the saved plan in Preview while the copy changes", async () => {
  const run = parallel();
  await open(run);
  act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const counts = () => {
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    return all(".mini-metrics span").slice(0, 2).map(item => item.textContent);
  };
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  const saved = counts();
  expect(saved).toEqual([expect.stringMatching(/^[1-9]\d* Work Steps$/), "승인 지점 1"]);
  click("단계 추가");
  click("Work Step");
  expect(cardText("새 작업 단계")).toEqual(["목적을 입력하세요"]);
  expect(counts()).toEqual(saved);
  fireEvent.click(card("a"));
  click("단계 삭제");
  expect(all(".graph-step .pill")).toHaveLength(0);
  expect(counts()).toEqual(saved);
  // Closing the editor keeps the copy; the counts still belong to the saved plan.
  click("편집 마치기");
  expect(counts()).toEqual(saved);
});

it("runs and counts the saved plan when the app opens again with an edited copy of it", async () => {
  const run = parallel();
  const plan = async () => {
    await open(run);
    act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
    return screen.findByRole("button", { name: "편집" });
  };
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  const counts = () => all(".mini-metrics span").slice(0, 2).map(item => item.textContent);
  await plan();
  const saved = counts();
  expect(saved[1]).toBe("승인 지점 1");
  // The copy loses the approval point and gets two more steps.
  click("편집");
  fireEvent.click(card("a"));
  click("단계 삭제");
  for (let i = 0; i < 2; i++) {
    click("단계 추가");
    click("Work Step");
  }
  // open() closes the screen, which saves the copy, and starts the app with a new store.
  await plan();
  expect(screen.getByText(/^이 계획에는 편집본이 있습니다/)).toBeVisible();
  const asksForSavedPlan = async () => {
    expect(counts()).toEqual(saved);
    click("실행");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/편집본은 반영되지 않습니다/)).toBeVisible();
    expect(dialog.getByText("‘a’ 단계 앞에서 실행이 멈추고 승인을 기다립니다.")).toBeVisible();
    fireEvent.click(dialog.getByRole("button", { name: "돌아가기" }));
  };
  // The saved plan is on screen until the copy is opened; the run is the same either way.
  expect(cardText("a")).toContain("승인 후 실행");
  await asksForSavedPlan();
  click("편집본 열기");
  expect(screen.getByText(/^편집본 저장됨/)).toBeVisible();
  expect(all(".graph-step strong").map(name => name.textContent)).not.toContain("a");
  await asksForSavedPlan();
});

it("brings the mark and reason of an approval point back with undo, and leaves the run's request box alone", async () => {
  const run = parallel();
  await open(run, "flow");
  select("a");
  const request = () => boxes(inspector()).map(box => box.textContent);
  const asked = request();
  expect(asked.join()).toContain("승인 요청");
  act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
  const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
  const marked = () => all(".graph-step .pill").map(pill => pill.closest(".graph-step")!.querySelector("strong")!.textContent);
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  fireEvent.click(card("a"));
  click("단계 삭제");
  expect(marked()).toEqual([]);
  click(/^되돌리기/);
  expect(marked()).toEqual(["a"]);
  fireEvent.click(card("a"));
  expect(within(inspector()).getByText(/^승인 후 실행 · 실행이 이 단계 앞에서 멈추고/)).toBeVisible();
  click(/^다시 하기/);
  expect(marked()).toEqual([]);
  // The run record keeps the plan it ran, whatever the copy looks like.
  act(() => useWorkspace.getState().navigate({ screen: "run", taskId: run.taskId, runId: run.runId }));
  fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
  select("a");
  expect(cardText("a")).toContain("승인 대기");
  expect(request()).toEqual(asked);
});

it("tells a run that stopped for approval apart from one that ended, when the person is elsewhere", async () => {
  const run = waiting();
  const folder = `/tasks/${run.taskId}/runs/${run.runId}/`;
  ipc.mockImplementation(async () => ({
    taskId: run.taskId, runId: run.runId, mode: "demo", status: "waiting_approval", markdown: "", draft: null, review: null, error: null, issues: [], artifacts: [], recordPath: folder + "execution.json",
  }));
  history.replaceState(null, "", "/");
  await act(() => useWorkspace.getState().runPlan(run.taskId, "demo", run.title, run.graph!));
  expect(useWorkspace.getState().error).toBe("승인을 기다리며 멈췄습니다 · 실행 기록에서 기다리는 단계를 확인하세요.");
});

import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import { keepDots } from "../src/components/keepDots";
import type { Run } from "../src/domain/workspace";
import waitingReplies from "./fixtures/approval-waiting-reply.json";
import rejectedReplies from "./fixtures/approval-rejected-reply.json";

// What the right panel shows first, and the decision box under it (spec 2.3, D37 and D38).
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const initial = useWorkspace.getState();
const item = (replies: unknown, at: number) => structuredClone((replies as { reply: { items: Run[] } }[])[at].reply.items[0]);
const waiting = () => item(waitingReplies, 1);
const finished = () => {
  const run = item(rejectedReplies, 2);
  const step = run.steps!.find(saved => saved.node_id === "review")!;
  run.steps!.push({ ...step, attempt: 1, verdict: "needs_revision", issues: ["출처가 빠졌습니다."], outputs: { result: "처음 결과" } },
    { ...step, attempt: 2, verdict: "pass", issues: [], outputs: { result: "고친 결과" } });
  run.steps!.splice(run.steps!.indexOf(step), 1);
  return run;
};
const all = (selector: string, root: ParentNode = document) => Array.from(root.querySelectorAll<HTMLElement>(selector));
const content = () => document.querySelector<HTMLElement>(".inspector-content")!;
const tab = (name: string) => screen.getByRole("tab", { name });
const active = () => screen.getAllByRole("tab").filter(item => item.getAttribute("aria-selected") === "true").map(item => item.textContent);
const headings = () => all(":scope > h2, :scope > .inspector-section > h3, :scope > .intervention > h3", content()).map(item => item.textContent);

function show(path: string, run: Run, workflow = {}, submit?: () => unknown) {
  history.replaceState(null, "", path);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "agent_task") return submit?.();
    const { action } = (args as { request: { action: string } }).request;
    const plan = { kind: "workflow", taskId: run.taskId, title: run.title, mode: "demo", status: "draft", time: run.time, request: "회의록을 정리해줘", goal: "결정 사항 정리", graph: run.graph, markdown: "본문", ...workflow };
    return { items: action === "get_run" ? [run] : action === "get_workflow" ? [plan, { ...run, steps: undefined }] : [], warnings: [] };
  });
  render(<App />);
}
async function openFlow(run: Run, submit?: () => unknown) {
  show(`/runs/${run.taskId}/${run.runId}`, run, {}, submit);
  fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
}
beforeEach(() => {
  vi.mocked(invoke).mockReset();
  localStorage.clear();
  useWorkspace.setState(initial, true);
});

describe("Preview", () => {
  const open = async (workflow = {}) => {
    const run = waiting();
    show(`/workflows/${run.taskId}`, run, workflow);
    await screen.findByRole("tab", { name: "Preview" });
    return run;
  };
  it("asks for the inputs first and leaves the title to the bar", async () => {
    const run = await open();
    act(() => useWorkspace.setState({ runErrors: { [run.taskId]: { message: "모델 연결을 확인하세요." } } } as never));
    expect(headings()).toEqual(["필요한 자료", "요청", "목적", "실행 방식", "이 계획의 실행 · 1"]);
    expect(content().firstElementChild).toHaveTextContent("실행하지 못했습니다.");
    expect(within(content()).queryByText(run.title)).toBeNull();
    expect(within(content()).queryByText("WORKFLOW PREVIEW")).toBeNull();
  });
  it("shows the progress before the inputs while the plan runs", async () => {
    const run = await open();
    act(() => useWorkspace.setState({ job: { kind: "run", title: run.title, taskId: run.taskId, startedAt: 0 } }));
    expect(content().firstElementChild).toHaveTextContent("실행 중입니다.");
    expect(content().children[1]).toHaveTextContent("필요한 자료");
  });
  it("never starts a line of a connection with a middle dot", async () => {
    const run = await open();
    const { source_node, source_port, target_node, target_port } = run.graph!.edges[0];
    const name = (id: string) => run.graph!.nodes.find(node => node.id === id)!.name;
    act(() => useWorkspace.getState().select("edge:0"));
    const line = screen.getByRole("heading", { name: "데이터와 의존성" }).nextElementSibling!;
    expect(line.textContent).toBe(keepDots(`${name(source_node)} · ${source_port}`) + keepDots(`${name(target_node)} · ${target_port}`));
  });
  it("folds a request longer than four lines, and only that one", async () => {
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get");
    height.mockImplementation(function (this: Element) { return this.classList.contains("folded") ? 200 : 0; });
    try {
      await open();
      const text = screen.getByText("회의록을 정리해줘");
      expect(text).toHaveClass("folded");
      const button = screen.getByRole("button", { name: "펼치기" });
      expect(button).toHaveAttribute("aria-expanded", "false");
      fireEvent.click(button);
      expect(text).not.toHaveClass("folded");
      fireEvent.click(screen.getByRole("button", { name: "접기" }));
      expect(text).toHaveClass("folded");
      height.mockReturnValue(0);
      await open({ request: "짧은 요청" });
      const short = screen.getByText("짧은 요청").parentElement!;
      expect(within(short).queryByRole("button")).toBeNull();
    } finally {
      height.mockRestore();
    }
  });
});

describe("the tabs", () => {
  it("shows Step as the active tab when a step is chosen, and goes back with the other tabs", async () => {
    const run = finished();
    await openFlow(run);
    expect(active()).toEqual(["Activity"]);
    act(() => useWorkspace.getState().select("review"));
    expect(active()).toEqual(["Step"]);
    expect(screen.getByRole("tabpanel", { name: "Step" })).toBe(content());
    fireEvent.click(tab(`Artifacts ${run.files.length}`));
    expect(active()).toEqual([`Artifacts ${run.files.length}`]);
    expect(useWorkspace.getState().selected).toBeUndefined();
  });
  it("opens the step that waits for a decision, otherwise the first work step", async () => {
    await openFlow(waiting());
    fireEvent.click(tab("Step"));
    expect(useWorkspace.getState().selected).toBe("review");
  });
  it("is one Tab stop and moves with the arrow keys, on both screens", async () => {
    const run = finished();
    await openFlow(run);
    const stops = () => screen.getAllByRole("tab").map(item => item.tabIndex);
    expect(stops()).toEqual([0, -1, -1]);
    tab("Activity").focus();
    fireEvent.keyDown(tab("Activity"), { key: "ArrowRight" });
    expect(tab("Step")).toHaveFocus();
    expect(active()).toEqual(["Step"]);
    expect(useWorkspace.getState().selected).toBe(run.graph!.nodes.find(node => node.type === "work_step")!.id);
    fireEvent.keyDown(tab("Step"), { key: "Home" });
    fireEvent.keyDown(tab("Activity"), { key: "ArrowLeft" });
    expect(document.activeElement).toHaveTextContent(/^Artifacts/);
    expect(stops()).toEqual([-1, -1, 0]);
    act(() => useWorkspace.getState().navigate({ screen: "workflow", taskId: run.taskId }));
    (await screen.findByRole("tab", { name: "Preview" })).focus();
    fireEvent.keyDown(tab("Preview"), { key: "End" });
    expect(tab("Plan")).toHaveFocus();
    expect(active()).toEqual(["Plan"]);
  });
});

describe("a step of a run", () => {
  it("starts at the top when another step or tab is opened", async () => {
    await openFlow(finished());
    for (const open of [() => act(() => useWorkspace.getState().select("b")), () => act(() => useWorkspace.getState().select("review")), () => fireEvent.click(tab("Activity"))]) {
      content().scrollTop = 120;
      open();
      expect(content().scrollTop).toBe(0);
    }
  });
  it("shows its result before its plan, the last attempt open and the earlier ones folded", async () => {
    await openFlow(finished());
    act(() => useWorkspace.getState().select("review"));
    expect(headings().slice(0, 3)).toEqual(["review", "이 단계의 결과", "목적"]);
    const attempts = all("details.attempt", content()) as HTMLDetailsElement[];
    expect(attempts.map(attempt => attempt.open)).toEqual([true, false]);
    expect(attempts[0].querySelector("summary")).toHaveTextContent(/^Attempt #2검토 통과$/);
    expect(within(attempts[0]).getByText("고친 결과")).toBeVisible();
    expect(attempts[1]).toHaveTextContent("출처가 빠졌습니다.");
  });
  it("says so when a work step has no record, and nothing about results for Input and a waiting step", async () => {
    const run = waiting();
    run.steps = [];
    await openFlow(run);
    const shown = (id: string) => {
      act(() => useWorkspace.getState().select(id));
      return within(content()).queryByText("이 단계의 실행 기록이 없습니다.") !== null;
    };
    expect(["a", "review", run.graph!.nodes.find(node => node.type === "input")!.id].map(shown)).toEqual([true, false, false]);
  });
  it("keeps why the run ended on top of every tab", async () => {
    const run = { ...finished(), status: "failed", error: "API_HTTP_500" };
    await openFlow(run);
    for (const name of ["Activity", "Step", `Artifacts ${run.files.length}`]) {
      fireEvent.click(tab(name));
      expect(content().firstElementChild).toHaveClass("intervention", "error");
    }
  });
});

describe("the decision box", () => {
  const box = () => document.querySelector<HTMLElement>(".approval-actions");
  it("stays under the scrolling content, and nothing is under the panel without a decision", async () => {
    await openFlow(waiting());
    const panel = document.querySelector(".inspector")!;
    expect(panel.lastElementChild).toBe(content());
    expect(screen.queryByRole("button", { name: /결과 문서 보기/ })).toBeNull();
    act(() => useWorkspace.getState().select("review"));
    expect(panel.lastElementChild).toBe(box());
    expect(content().contains(box())).toBe(false);
    act(() => useWorkspace.getState().select("a"));
    expect(box()).toBeNull();
  });
  it("goes on naming what is being sent, and brings the notices at the top into view", async () => {
    let fail!: () => void;
    await openFlow(waiting(), () => new Promise((_, reject) => { fail = () => reject("failed"); }));
    act(() => useWorkspace.getState().select("review"));
    fireEvent.click(screen.getByRole("radio", { name: "승인" }));
    content().scrollTop = 120;
    const submit = screen.getByRole("button", { name: "승인 제출 · 1개" });
    submit.focus();
    fireEvent.click(submit);
    // What was chosen stays in view, but cannot be changed or sent again.
    expect(submit).toHaveTextContent("승인 제출 · 1개");
    expect(submit).toBeDisabled();
    expect(submit).toHaveFocus();
    expect(screen.getByRole("radio", { name: "승인" })).toBeChecked();
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
    fireEvent.click(submit);
    expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "agent_task")).toHaveLength(1);
    expect(content().firstElementChild).toHaveTextContent("결정을 제출하고 새 실행을 기다리고 있습니다…");
    expect(content().scrollTop).toBe(0);
    content().scrollTop = 120;
    await act(async () => fail());
    await waitFor(() => expect(content().firstElementChild).toHaveAttribute("role", "alert"));
    expect(content().scrollTop).toBe(0);
    expect(box()).toBeNull();
    // The button went away with the box; scrolling moves the focus nowhere else.
    expect(document.body).toHaveFocus();
    // After looking again the choice starts over, from the list of waiting steps.
    fireEvent.click(screen.getByRole("button", { name: "다시 조회" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(active()).toEqual(["Activity"]);
    fireEvent.click(screen.getByRole("button", { name: "review 승인 요청 보기" }));
    expect(screen.getByRole("radio", { name: "미선택" })).toBeChecked();
    expect(screen.queryByText("승인 선택")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "거절" }));
    expect(screen.getByRole("button", { name: "거절 포함 결정 확인 · 1개" })).toBeEnabled();
  });
});

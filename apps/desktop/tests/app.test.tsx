import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import { defaultPositions, Graph, startViewport } from "../src/components/Graph";
import { edgeId } from "../src/domain/graphEdit";
import { startProgress } from "../src/domain/stepProgress";
import type { Graph as Plan } from "../src/domain/workspace";
import fixture from "../src/platform/browserDemo.fixture.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const ipc = vi.mocked(invoke);
const initial = useWorkspace.getState();
const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const runId = "33333333-aaaa-4aaa-8aaa-333333333333";
const folder = `/tasks/${taskId}/runs/${runId}/`;
const notes = { name: "notes", description: "회의록 원문", required: true, type: "text" };
const graph = {
  ...fixture.graph,
  nodes: fixture.graph.nodes.map(node => (node.type === "input" ? { ...node, output_ports: [...node.output_ports, notes] } : node)),
};
const plan = { taskId, mode: "demo", status: "draft", markdown: "# 계획\n\n1. 정리", inputs: [notes], blockers: [], error: null };
const workflow = {
  kind: "workflow", taskId, title: graph.name, mode: "demo", status: "draft", time: "2026-12-15T07:00:00Z",
  request: "회의록을 정리해줘", goal: "회의 결정 사항 정리", graph, markdown: "# 저장된 계획",
};
const runRow = { kind: "run", taskId, runId, title: graph.name, mode: "demo", status: "completed", time: "2026-12-15T07:05:00Z", hasWorkflow: true, files: ["answer.md"] };
const runReply = {
  taskId, runId, mode: "demo", status: "completed", markdown: "## 답변", draft: null, review: null, error: null, issues: [],
  artifacts: [{ name: "answer.md", path: folder + "answer.md" }], recordPath: folder + "execution.json",
};
type Call = { command: string; args: Record<string, any> };
let routes: (call: Call) => unknown;
function page(...items: unknown[]) {
  return { items, warnings: [] };
}
function backend(call: Call): unknown {
  const { command, args } = call;
  if (command === "workspace_query") {
    switch (args.request.action) {
      case "list_workflows": return page({ ...workflow, graph: undefined, request: undefined, goal: undefined, markdown: undefined });
      case "get_workflow": return page(workflow);
      case "list_runs": return page(runRow);
      case "get_run": return page({ ...runRow, steps: fixture.steps, graph, output: fixture.output, error: null });
      case "list_artifacts": return page({ ...runRow, kind: "artifact", name: "answer.md", files: undefined, hasWorkflow: undefined });
      case "get_artifact": return page({ ...runRow, kind: "artifact", name: "answer.md", markdown: "# 최종 답변 본문", files: undefined, hasWorkflow: undefined });
    }
  }
  if (command === "agent_task") return args.payload.action === "plan" ? plan : runReply;
  throw "unexpected";
}
beforeEach(() => {
  history.replaceState(null, "", "/");
  useWorkspace.setState(initial, true);
  routes = backend;
  ipc.mockReset();
  ipc.mockImplementation(async (command: string, args?: unknown) => routes({ command, args: args as Record<string, any> }));
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

const request = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "업무 요청" });
const calls = (command: string) => ipc.mock.calls.filter(([name]) => name === command).map(([, args]) => args as Record<string, any>);
function type(text: string) {
  fireEvent.change(request(), { target: { value: text } });
}

const clickButton = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("keeps the same canvas while adding and deleting and protects focused canvas fields", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  await act(async () => { await vi.dynamicImportSettled(); });
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  const canvas = document.querySelector<HTMLElement>(".canvas-side .react-flow")!;
  expect(canvas).toBeInTheDocument();
  clickButton("단계 추가");
  clickButton("Work Step");
  expect(canvas).toBeInTheDocument();
  // A dialog is outside the keyboard handler. Put a real field inside its event path.
  const input = document.createElement("input");
  canvas.append(input);
  input.focus();
  expect(input).toHaveFocus();
  expect(fireEvent.keyDown(input, { key: "Delete" })).toBe(true);
  expect(screen.getByText(/8단계 · 8개 연결/)).toBeVisible();
  input.remove();
  fireEvent.keyDown(canvas, { key: "Delete" });
  expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
  expect(canvas).toBeInTheDocument();
});

function measureGraphNodes() {
  // Give React Flow node dimensions so jsdom can mount its real edges and label portal.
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
  return () => {
    width.mockRestore();
    height.mockRestore();
    vi.unstubAllGlobals();
  };
}

it("animates only incoming edges of Running steps, falling back to all edges without events", async () => {
  const restore = measureGraphNodes();
  try {
    const plan = fixture.graph as Plan;
    const props = { graph: plan, positions: {}, onSelect: () => {} };
    const { container, rerender } = render(<Graph {...props} running />);
    const animated = () => Array.from(container.querySelectorAll(".react-flow__edge.animated"), edge => edge.getAttribute("data-id")).sort();
    const ids = plan.edges.map(edgeId);
    await waitFor(() => expect(animated()).toEqual([...ids].sort()));
    const { steps } = startProgress(plan, "request");
    const current = steps.map(step => step.id === "write" ? { ...step, status: "Running" as const } : step);
    rerender(<Graph {...props} running steps={current} />);
    await waitFor(() => expect(animated()).toEqual(ids.filter((_, i) => plan.edges[i].target_node === "write").sort()));
    rerender(<Graph {...props} running steps={steps} />);
    await waitFor(() => expect(animated()).toEqual([]));
    rerender(<Graph {...props} />);
    expect(animated()).toEqual([]);
  } finally {
    restore();
  }
});

it("keeps the start view readable when the plan is taller than the canvas", () => {
  const plan = { x: 30, y: 25, width: 658, height: 4000 };
  expect(startViewport(plan, 1200, 700)).toEqual({ x: (1200 - 658 * 0.88) / 2 - 30 * 0.88, y: 12 - 25 * 0.88, zoom: 0.88 });
  expect(startViewport(plan, 400, 500)).toEqual({ x: 12 - 30 * 0.75, y: 12 - 25 * 0.75, zoom: 0.75 });
  // A plan that fits is shown at full size in the centre.
  expect(startViewport({ ...plan, height: 200 }, 1200, 700)).toEqual({ x: (1200 - 658) / 2 - 30, y: (700 - 200) / 2 - 25, zoom: 1 });
});

it("starts a plan larger than the canvas at its first card in a readable size", async () => {
  const restore = measureGraphNodes();
  try {
    const plan = fixture.graph as Plan;
    const { container } = render(<Graph graph={plan} positions={defaultPositions(plan)} onSelect={() => {}} />);
    // The mocked canvas is as small as one card, so the first card sits at the margin.
    const view = () => container.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
    const { x, y } = defaultPositions(plan).input;
    await waitFor(() => expect(view()).toBe(`translate(${12 - x * 0.75}px, ${12 - y * 0.75}px) scale(0.75)`));
  } finally {
    restore();
  }
});

it("splits the selected connection at the canvas + and keeps both original endpoints", async () => {
  const restore = measureGraphNodes();
  try {
    history.replaceState(null, "", `/workflows/${taskId}`);
    render(<App />);
    await act(async () => { await vi.dynamicImportSettled(); });
    fireEvent.click(await screen.findByRole("button", { name: "편집" }));
    clickButton("Steps");
    fireEvent.click(screen.getByRole("button", { name: /기획안과 조건 입력 · user_request → 기획안 정리/ }));
    clickButton("Canvas");
    fireEvent.click(await screen.findByRole("button", { name: "연결 사이에 작업 단계 추가" }));
    expect(screen.getByText(/8단계 · 9개 연결/)).toBeVisible();
    clickButton("Steps");
    expect(screen.getByRole("button", { name: /기획안과 조건 입력 · user_request → 새 작업 단계 · input/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /새 작업 단계 · output → 기획안 정리 · data/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /기획안과 조건 입력 · user_request → 기획안 정리/ })).toBeNull();
  } finally {
    restore();
  }
});

it("keeps draft steps and positions in memory and runs only the saved plan", async () => {
  const saved = structuredClone(graph);
  const key = `agent-workspace:layout:${taskId}`;
  const layout = JSON.stringify({ input: { x: 40, y: 60 } });
  localStorage.setItem(key, layout);
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  clickButton("배치 초기화");
  clickButton("Steps");
  for (const name of ["Input", "Work Step", "Output"]) {
    clickButton("단계 추가");
    clickButton(name);
  }
  expect(screen.getByText(/10단계 · 8개 연결/)).toBeVisible();
  for (const name of [/새 출력/, /새 입력/, /06 최종 검토/, /01 기획안과 조건 입력/]) {
    const step = screen.getByRole("button", { name });
    fireEvent.click(step);
    expect(screen.getByRole("button", { name: "단계 삭제" })).toBeDisabled();
    expect(screen.getByText("Input·Output·최종 검토 단계는 지울 수 없습니다.")).toBeVisible();
    fireEvent.keyDown(step, { key: "Delete" });
    fireEvent.keyDown(step, { key: "Backspace" });
    expect(screen.getByText(/10단계 · 8개 연결/)).toBeVisible();
  }
  const work = screen.getByRole("button", { name: /새 작업 단계/ });
  fireEvent.click(work);
  expect(screen.getByText("목적을 입력하세요.")).toBeVisible();
  expect(screen.getByText("작업 지시를 입력하세요.")).toBeVisible();
  fireEvent.keyDown(work, { key: "Delete" });
  expect(screen.getByText(/9단계 · 8개 연결/)).toBeVisible();
  clickButton("편집 마치기");
  expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
  expect(localStorage.getItem(key)).toBe(layout);
  expect(graph).toEqual(saved);
  expect(calls("agent_task")).toHaveLength(0);
  clickButton("편집본 열기");
  expect(screen.getByText(/9단계 · 8개 연결/)).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
  fireEvent.change(screen.getByRole("textbox", { name: /회의록 원문/ }), { target: { value: "회의" } });
  clickButton("실행");
  expect(screen.getByText(/편집본은 반영되지 않습니다/)).toBeVisible();
  clickButton("실행 승인");
  expect(await screen.findByText("최종 답변 본문")).toBeVisible();
  expect(calls("agent_task")[0].payload).toEqual({ action: "run", taskId, inputs: { notes: "회의" } });
});

it("edits connections, protects form focus, cleans up incident edges and discards the draft", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  clickButton("Steps");
  clickButton("연결 추가");
  const dialog = within(screen.getByRole("dialog"));
  const submit = dialog.getByRole("button", { name: "연결 추가" });
  expect(within(dialog.getByLabelText("출발")).queryByRole("option", { name: /검토된 산출물 전달/ })).toBeNull();
  expect(within(dialog.getByLabelText("도착")).getByRole("option", { name: /검토된 산출물 전달/ })).toBeInTheDocument();
  fireEvent.click(submit);
  expect(dialog.getByRole("alert")).toHaveTextContent("이미 같은 연결");
  fireEvent.change(dialog.getByLabelText("도착"), { target: { value: "1" } });
  fireEvent.click(submit);
  expect(screen.getByText(/7단계 · 9개 연결/)).toBeVisible();
  clickButton("연결 변경");
  const change = within(screen.getByRole("dialog"));
  fireEvent.keyDown(change.getByLabelText("도착"), { key: "Delete" });
  fireEvent.change(change.getByLabelText("도착"), { target: { value: "2" } });
  fireEvent.click(change.getByRole("button", { name: "연결 변경" }));
  expect(screen.getByText(/7단계 · 9개 연결/)).toBeVisible();
  fireEvent.keyDown(screen.getByRole("button", { name: "연결 삭제" }), { key: "Backspace" });
  expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /01 기획안과 조건 입력/ }));
  expect(screen.getByRole("button", { name: "단계 삭제" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /02 기획안 정리/ }));
  clickButton("단계 삭제");
  expect(screen.getByText(/6단계 · 6개 연결/)).toBeVisible();
  clickButton("편집본 버리기");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "편집본 버리기" }));
  expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
  expect(screen.queryByText(/편집본 있음/)).toBeNull();
});

it.each(["Win32", "MacIntel"])("uses platform undo/redo outside inputs, IME and dialogs on %s", async platform => {
  const mac = platform === "MacIntel";
  const previous = Object.getOwnPropertyDescriptor(navigator, "platform");
  Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
  try {
    history.replaceState(null, "", `/workflows/${taskId}`);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "편집" }));
    const undo = screen.getByRole("button", { name: mac ? "되돌리기 (⌘Z)" : "되돌리기 (Ctrl+Z)" });
    const redo = screen.getByRole("button", { name: mac ? "다시 하기 (⇧⌘Z)" : "다시 하기 (Ctrl+Y)" });
    expect(undo).toBeDisabled();
    expect(redo).toBeDisabled();
    clickButton("단계 추가");
    clickButton("Work Step");
    const keys = { key: "z", ctrlKey: !mac, metaKey: mac };
    expect(fireEvent.keyDown(window, { ...keys, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(window, { ...keys, repeat: true })).toBe(true);
    clickButton("단계 추가");
    expect(fireEvent.keyDown(window, keys)).toBe(true);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "닫기" }));
    fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
    expect(fireEvent.keyDown(screen.getByRole("textbox"), keys)).toBe(true);
    expect(fireEvent.keyDown(window, keys)).toBe(false);
    expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
    expect(fireEvent.keyDown(window, { ...keys, shiftKey: true })).toBe(false);
    fireEvent.click(undo);
    expect(fireEvent.keyDown(window, { ...keys, key: "y" })).toBe(mac);
    if (mac) fireEvent.click(redo);
    expect(screen.getByText(/8단계 · 8개 연결/)).toBeVisible();
    clickButton("편집 마치기");
    expect(fireEvent.keyDown(window, keys)).toBe(true);
  } finally {
    if (previous) Object.defineProperty(navigator, "platform", previous);
    else Reflect.deleteProperty(navigator, "platform");
  }
});

it("keeps a draft through quota failure and retries even after finishing editing", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  try {
    clickButton("단계 추가");
    clickButton("Work Step");
    expect(await screen.findByText("저장 공간이 부족합니다.")).toBeVisible();
    expect(screen.getByText("저장하지 못했습니다")).toBeVisible();
    expect(screen.getByText(/8단계 · 8개 연결/)).toBeVisible();
    clickButton("편집 마치기");
  } finally {
    write.mockRestore();
  }
  clickButton("다시 저장");
  clickButton("편집본 열기");
  expect(document.querySelector(".workflow-title")).toHaveTextContent(/편집본 저장됨 ·/);
  expect(screen.getByText(/8단계 · 8개 연결/)).toBeVisible();
});

it("keeps a read-only workflow locked even if local draft data is present", async () => {
  const key = `agent-workspace:draft:${taskId}`;
  localStorage.setItem(key, "bad record");
  routes = call => call.args.request?.action === "get_workflow" ? page({ ...workflow, status: "failed" }) : backend(call);
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  expect(await screen.findByRole("button", { name: "편집" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /되돌리기/ })).toBeNull();
  expect(fireEvent.keyDown(window, { key: "z", ctrlKey: true })).toBe(true);
  expect(localStorage.getItem(key)).toBe("bad record");
});

async function editWorkStep() {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Steps" }));
  fireEvent.click(screen.getByRole("button", { name: /02 기획안 정리/ }));
  clickButton("편집");
}

it.each([
  ["none", "없음"],
  ["before_run", "승인 후 실행"],
  ["custom", "custom"],
])("keeps the plan's %s approval policy read-only in the inspector", async (policy, label) => {
  const nodes = graph.nodes.map(node => node.id === "summarize"
    ? { ...node, task: { ...node.task, hitl_policy: policy } }
    : node);
  routes = call => call.args.request?.action === "get_workflow"
    ? page({ ...workflow, graph: { ...graph, nodes } })
    : backend(call);
  await editWorkStep();
  fireEvent.click(screen.getByText("고급 설정"));
  expect(screen.getByLabelText("사람 확인")).toBeDisabled();
  expect(screen.getByLabelText("사람 확인")).toHaveDisplayValue(label);
  expect(screen.getByText("계획에 적힌 설정입니다. 여기서 바꾸는 기능은 아직 없습니다.")).toBeVisible();
  const missing = screen.queryByText("계획에 적힌 확인 이유가 없습니다.");
  if (policy === "before_run") expect(missing).toBeVisible();
  else expect(missing).toBeNull();
});

it("groups inspector edits by field and focus across IME, undo and redo", async () => {
  await editWorkStep();
  const name = screen.getByLabelText("이름");
  const purpose = screen.getByLabelText<HTMLTextAreaElement>("목적");
  const instructions = screen.getByLabelText<HTMLTextAreaElement>("작업 지시");
  const before = [purpose.value, instructions.value];
  const undo = screen.getByRole("button", { name: /되돌리기/ });
  const redo = screen.getByRole("button", { name: /다시 하기/ });
  fireEvent.compositionStart(name);
  fireEvent.change(name, { target: { value: "ㅎ" } });
  expect(fireEvent.keyDown(name, { key: "z", ctrlKey: true, isComposing: true })).toBe(true);
  fireEvent.change(name, { target: { value: "한" } });
  fireEvent.compositionEnd(name);
  fireEvent.change(name, { target: { value: "한글" } });
  expect(fireEvent.keyDown(name, { key: "z", ctrlKey: true })).toBe(true);
  expect(undo).toBeEnabled();
  fireEvent.change(purpose, { target: { value: "목적 변경" } });
  fireEvent.change(instructions, { target: { value: "지시 변경" } });
  fireEvent.click(undo);
  expect(instructions).toHaveValue(before[1]);
  expect(purpose).toHaveValue("목적 변경");
  fireEvent.click(undo);
  expect(purpose).toHaveValue(before[0]);
  expect(name).toHaveValue("한글");
  fireEvent.click(undo);
  expect(name).toHaveValue("기획안 정리");
  expect(undo).toBeDisabled();
  fireEvent.click(redo);
  expect(name).toHaveValue("한글");
  fireEvent.change(name, { target: { value: "첫 변경" } });
  expect(redo).toBeDisabled();
  fireEvent.blur(name);
  fireEvent.change(name, { target: { value: "다음 변경" } });
  fireEvent.click(undo);
  expect(name).toHaveValue("첫 변경");
  fireEvent.click(undo);
  expect(name).toHaveValue("한글");
});

it("drops cancelled inspector edits and cancels pending saves on discard", async () => {
  await editWorkStep();
  vi.useFakeTimers();
  const name = screen.getByLabelText("이름");
  fireEvent.compositionStart(name);
  fireEvent.change(name, { target: { value: "취소" } });
  fireEvent.change(name, { target: { value: "기획안 정리" } });
  fireEvent.compositionEnd(name);
  expect(screen.getByRole("button", { name: /되돌리기/ })).toBeDisabled();
  fireEvent.change(name, { target: { value: "버릴 변경" } });
  clickButton("편집본 버리기");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "편집본 버리기" }));
  act(() => vi.advanceTimersByTime(500));
  expect(localStorage.getItem(`agent-workspace:draft:${taskId}`)).toBeNull();
});

it("separates inspector edits across selection and source changes", async () => {
  await editWorkStep();
  const rename = (value: string) => fireEvent.change(screen.getByLabelText("이름"), { target: { value } });
  rename("첫 변경");
  fireEvent.click(screen.getByRole("button", { name: /05 보고서 작성/ }));
  rename("두 번째");
  const source = screen.getByLabelText("comparison 출처");
  const option = within(source).getByRole<HTMLOptionElement>("option", { name: /첫 변경/ });
  fireEvent.change(source, { target: { value: option.value } });
  rename("세 번째");
  const undo = screen.getByRole("button", { name: /되돌리기/ });
  fireEvent.click(undo);
  expect(screen.getByLabelText("이름")).toHaveValue("두 번째");
  expect(source).toHaveDisplayValue(/첫 변경/);
  fireEvent.click(undo);
  expect(source).toHaveDisplayValue(/기준별 비교/);
  fireEvent.click(undo);
  expect(screen.getByLabelText("이름")).toHaveValue("보고서 작성");
  fireEvent.click(undo);
  expect(screen.getByLabelText("이름")).toHaveValue("기획안 정리");
});

it("debounces inspector edits and flushes only the latest draft on exit", async () => {
  await editWorkStep();
  vi.useFakeTimers();
  const read = () => localStorage.getItem(`agent-workspace:draft:${taskId}`);
  const name = screen.getByLabelText("이름");
  fireEvent.change(name, { target: { value: "이전" } });
  act(() => vi.advanceTimersByTime(450));
  fireEvent.change(name, { target: { value: "최종" } });
  act(() => vi.advanceTimersByTime(499));
  expect(read()).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(read()).toContain("최종");
  fireEvent.change(name, { target: { value: "즉시 저장" } });
  clickButton("편집 마치기");
  expect(read()).toContain("즉시 저장");
  act(() => vi.advanceTimersByTime(500));
  expect(read()).toContain("즉시 저장");
});

it("edits only draft fields, validates trimmed text and keeps protected nodes", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Steps" }));
  fireEvent.click(screen.getByRole("button", { name: /02 기획안 정리/ }));
  expect(screen.getByText("저장된 계획은 읽기 전용입니다.")).toBeVisible();
  expect(screen.queryByLabelText("이름")).toBeNull();
  clickButton("편집");
  const name = screen.getByLabelText("이름");
  fireEvent.compositionStart(name);
  fireEvent.change(name, { target: { value: "  " } });
  expect(name).toHaveAttribute("aria-invalid", "false");
  fireEvent.compositionEnd(name);
  expect(name).toHaveAccessibleDescription(/이름을 입력하세요.*0 \/ 4000/);
  const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  change("이름", "수정된 단계");
  change("목적", "가".repeat(4001));
  expect(screen.getByLabelText("목적")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("4001 / 4000")).toBeVisible();
  change("목적", " " + "가".repeat(4000));
  expect(screen.getByLabelText("목적")).toHaveAttribute("aria-invalid", "false");
  change("목적", "수정된 목적");
  change("작업 지시", "수정된 지시");
  fireEvent.keyDown(name, { key: "Backspace" });
  for (const pattern of [/01 기획안과 조건 입력/, /07 검토된 산출물 전달/]) {
    const step = screen.getByRole("button", { name: pattern });
    fireEvent.click(step);
    expect(screen.getByRole("button", { name: "단계 삭제" })).toBeDisabled();
    fireEvent.keyDown(step, { key: "Delete" });
    expect(step).toBeVisible();
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.queryByRole("combobox")).toBeNull();
    change("이름", "변경한 이름");
    expect(step).toHaveTextContent("변경한 이름");
  }
  const review = screen.getByRole("button", { name: /06 최종 검토/ });
  fireEvent.click(review);
  expect(screen.getByRole("button", { name: "단계 삭제" })).toBeDisabled();
  fireEvent.keyDown(review, { key: "Backspace" });
  expect(review).toBeVisible();
  change("목적", "검토 목적");
  expect(screen.getByText("Model Auto · Tool 없음")).toBeVisible();
  const summary = screen.getByText("고급 설정");
  expect(summary.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(summary);
  expect(screen.getByLabelText("Model")).toBeDisabled();
  expect(screen.getByLabelText("Tool")).toHaveValue("Auto(도구 없음)");
  expect(screen.getByLabelText("Tool")).toBeDisabled();
  expect(screen.getByLabelText("사람 확인")).toBeDisabled();
  expect(screen.getByText(/Artifact로 저장/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /02 수정된 단계/ }));
  expect(screen.getByLabelText("목적")).toHaveValue("수정된 목적");
  expect(screen.getByLabelText("작업 지시")).toHaveValue("수정된 지시");
  clickButton("편집 마치기");
  expect(screen.getByRole("button", { name: /02 기획안 정리/ })).toBeVisible();
  expect(calls("agent_task")).toHaveLength(0);
});

it.each([false, true])("opens the selected original step in an existing draft (restored: %s)", async restored => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  const view = render(<App />);
  await act(async () => { await vi.dynamicImportSettled(); });
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  clickButton("Steps");
  fireEvent.click(screen.getByRole("button", { name: /05 보고서 작성/ }));
  fireEvent.change(screen.getByLabelText("이름"), { target: { value: "수정한 보고서" } });
  clickButton("편집 마치기");
  const key = `agent-workspace:draft:${taskId}`;
  const saved = localStorage.getItem(key);
  expect(saved).toContain("수정한 보고서");
  if (restored) {
    view.unmount();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Steps" }));
  }
  fireEvent.click(screen.getByRole("button", { name: /03 기준별 비교/ }));
  clickButton("편집");
  expect(screen.getByLabelText("이름")).toHaveValue("기준별 비교");
  expect(screen.getByRole("button", { name: /05 수정한 보고서/ })).toBeVisible();
  const undo = screen.getByRole("button", { name: /되돌리기/ });
  if (restored) expect(undo).toBeDisabled();
  else {
    fireEvent.click(undo);
    expect(screen.getByLabelText("이름")).toHaveValue("보고서 작성");
    expect(undo).toBeDisabled();
  }
  expect(localStorage.getItem(key)).toBe(saved);
});

it("keeps the draft selection when the original selection is absent or deleted", async () => {
  await editWorkStep();
  fireEvent.click(screen.getByRole("button", { name: /03 기준별 비교/ }));
  clickButton("단계 삭제");
  fireEvent.click(screen.getByRole("button", { name: /04 보고서 작성/ }));
  clickButton("편집 마치기");
  clickButton("편집본 열기");
  expect(screen.getByLabelText("이름")).toHaveValue("보고서 작성");
  clickButton("편집 마치기");
  fireEvent.click(screen.getByRole("button", { name: /03 기준별 비교/ }));
  clickButton("편집");
  expect(screen.getByLabelText("이름")).toHaveValue("보고서 작성");
  expect(screen.queryByRole("button", { name: /03 기준별 비교/ })).toBeNull();
});

it("clears stale source errors on draft edits, undo and redo without interrupting IME", async () => {
  await editWorkStep();
  fireEvent.click(screen.getByRole("button", { name: /05 보고서 작성/ }));
  const source = screen.getByLabelText("comparison 출처");
  const rejectCycle = () => {
    const option = within(source).getByRole<HTMLOptionElement>("option", { name: /최종 검토/ });
    fireEvent.change(source, { target: { value: option.value } });
    expect(screen.getByRole("alert")).toHaveTextContent("순환");
    expect(source).toHaveAccessibleDescription(/순환/);
    expect(source).toHaveAttribute("aria-invalid", "true");
  };
  const expectClear = () => {
    expect(screen.queryByRole("alert")).toBeNull();
    expect(source).not.toHaveAttribute("aria-invalid", "true");
    expect(source).not.toHaveAttribute("aria-describedby");
    expect(source).toHaveDisplayValue(/기준별 비교/);
  };
  rejectCycle();
  const name = screen.getByLabelText("이름");
  name.focus();
  fireEvent.compositionStart(name);
  fireEvent.change(name, { target: { value: "" } });
  expect(name).toHaveFocus();
  expect(name).toHaveAttribute("aria-invalid", "false");
  expectClear();
  fireEvent.change(name, { target: { value: "보고서 수정" } });
  fireEvent.compositionEnd(name);
  fireEvent.blur(name);
  rejectCycle();
  fireEvent.click(screen.getByRole("button", { name: /되돌리기/ }));
  expect(name).toHaveValue("보고서 작성");
  expectClear();
  rejectCycle();
  fireEvent.click(screen.getByRole("button", { name: /다시 하기/ }));
  expect(name).toHaveValue("보고서 수정");
  expectClear();
});

it("replaces the selected input source without losing the step or accepting cycles", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "편집" }));
  clickButton("Steps");
  fireEvent.click(screen.getByRole("button", { name: /05 보고서 작성/ }));
  const source = screen.getByLabelText<HTMLSelectElement>("comparison 출처");
  const choose = (name: RegExp) => {
    const option = within(source).getByRole<HTMLOptionElement>("option", { name });
    fireEvent.change(source, { target: { value: option.value } });
  };
  choose(/최종 검토/);
  expect(screen.getByRole("alert")).toHaveTextContent("순환");
  expect(source).toHaveDisplayValue(/기준별 비교/);
  choose(/기획안 정리/);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(source).toHaveDisplayValue(/기획안 정리/);
  expect(screen.getByLabelText("data 출처")).toHaveDisplayValue(/추천안 도출/);
  expect(screen.getByLabelText("이름")).toHaveValue("보고서 작성");
  expect(screen.getByText(/7단계 · 8개 연결/)).toBeVisible();
  clickButton("단계 추가");
  clickButton("Work Step");
  const empty = screen.getByLabelText("input 출처");
  fireEvent.change(empty, { target: { value: "0" } });
  expect(screen.getByText(/8단계 · 9개 연결/)).toBeVisible();
  expect(screen.getByLabelText("이름")).toHaveValue("새 작업 단계");
});

it("turns a request into a saved plan, collects inputs, asks for approval and opens the result", async () => {
  render(<App />);
  expect(screen.getByRole("heading", { name: "어떤 일을 함께 해볼까요?" })).toBeVisible();
  type("  회의록을 정리해줘  ");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByRole("heading", { name: graph.name, level: 1 })).toBeVisible();
  expect(location.pathname).toBe(`/workflows/${taskId}`);
  expect(calls("agent_task")[0]).toEqual({ payload: { action: "plan", request: "회의록을 정리해줘", mode: "demo" } });
  expect(screen.getByText("회의 결정 사항 정리")).toBeVisible();

  const run = screen.getByRole("button", { name: "실행" });
  fireEvent.click(run);
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("필수 자료를 입력하면 실행할 수 있습니다.")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "실행 승인" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("button", { name: "돌아가기" }));

  fireEvent.change(screen.getByRole("textbox", { name: /회의록 원문/ }), { target: { value: "결정: 금요일 배포" } });
  fireEvent.click(screen.getByRole("button", { name: "실행" }));
  const ready = await screen.findByRole("dialog");
  expect(within(ready).getByText("실행할 준비가 되었습니다")).toBeVisible();
  expect(within(ready).getByText(/회의록 원문 · 10자 전송/)).toBeVisible();
  fireEvent.click(within(ready).getByRole("button", { name: "실행 승인" }));

  expect(await screen.findByText("# 최종 답변 본문".slice(2))).toBeVisible();
  expect(location.pathname).toBe(`/runs/${taskId}/${runId}`);
  expect(calls("agent_task")[1]).toEqual({ payload: { action: "run", taskId, inputs: { notes: "결정: 금요일 배포" } } });
  expect(document.querySelector(".result-metrics .status")).toHaveTextContent("완료");

  fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
  expect(await screen.findByRole("tab", { name: "Activity" })).toBeVisible();
  expect(screen.getByText("5 attempts")).toBeVisible();
  clickButton("Steps");
  fireEvent.click(screen.getByRole("button", { name: /02 기획안 정리/ }));
  expect(screen.getByText("실행 당시 계획입니다.")).toBeVisible();
  expect(screen.queryByLabelText("이름")).toBeNull();
  expect(screen.queryByRole("button", { name: "단계 삭제" })).toBeNull();
});

it("locks a second request while a plan is generating and keeps Home usable afterwards", async () => {
  let resolve!: (value: unknown) => void;
  routes = call => (call.command === "agent_task" ? new Promise(ok => (resolve = ok)) : backend(call));
  render(<App />);
  type("첫 요청");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByText(/계획을 만들고 있습니다/)).toBeVisible();
  expect(screen.getByRole("button", { name: "계획 생성" })).toBeDisabled();
  fireEvent.keyDown(request(), { key: "Enter" });
  expect(calls("agent_task")).toHaveLength(1);
  await act(async () => resolve({ status: "failed", error: "NETWORK_ERROR", message: "secret detail" }));
  expect(await screen.findByText("계획을 만들지 못했습니다.")).toBeVisible();
  expect(document.body.textContent).not.toContain("secret detail");
  expect(request().value).toBe("첫 요청");
  expect(screen.getByRole("button", { name: "계획 생성" })).toBeEnabled();
});

it("keeps clarification questions visible while the request is rewritten", async () => {
  routes = call =>
    call.command === "agent_task" ? { taskId, mode: "demo", status: "needs_clarification", markdown: "## 질문\n\n- 대상 독자는?", inputs: [] } : backend(call);
  render(<App />);
  type("보고서 써줘");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByRole("heading", { name: "계획 전에 확인할 내용이 있습니다" })).toBeVisible();
  type("보고서 써줘. 대상 독자는 팀장");
  expect(screen.getByRole("heading", { name: "계획 전에 확인할 내용이 있습니다" })).toBeVisible();
  expect(location.pathname).toBe("/");
});

it("sends Live mode when chosen in the composer and reports bridge errors safely", async () => {
  routes = call => {
    if (call.command === "agent_task") throw "이미 AI 작업이 실행 중입니다.";
    return backend(call);
  };
  render(<App />);
  fireEvent.click(screen.getByRole("button", { name: /실행 모드 선택/ }));
  fireEvent.click(screen.getByRole("option", { name: /Live · 실제 AI/ }));
  type("요청");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByText("이미 AI 작업이 실행 중입니다.")).toBeVisible();
  expect(calls("agent_task")[0].payload.mode).toBe("live");
});

it("includes attached text files in the plan request", async () => {
  render(<App />);
  type("이 회의록을 요약해줘");
  const file = new File(["- 결정: 금요일 배포"], "notes.md", { type: "text/markdown" });
  fireEvent.change(screen.getByLabelText("첨부 파일"), { target: { files: [file] } });
  expect(await screen.findByText("notes.md")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  await waitFor(() => expect(calls("agent_task")).toHaveLength(1));
  expect(calls("agent_task")[0].payload.request).toBe("이 회의록을 요약해줘\n\n[첨부 자료: notes.md]\n- 결정: 금요일 배포");
});

it("reports plan failures and clarification requests with a toast only away from Home", async () => {
  let resolve!: (value: unknown) => void;
  routes = call => (call.command === "agent_task" ? new Promise(ok => (resolve = ok)) : backend(call));
  render(<App />);
  type("요청");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  act(() => useWorkspace.getState().navigate({ screen: "settings" }));
  await act(async () => resolve({ status: "failed", error: "NETWORK_ERROR" }));
  const notice = useWorkspace.getState().notice;
  expect(notice?.kind).toBe("failed");
  expect((await screen.findByText(notice?.kind === "failed" ? notice.message : "?")).closest(".toast")).not.toBeNull();

  act(() => useWorkspace.setState({ error: "" }));
  act(() => useWorkspace.getState().navigate({ screen: "home" }));
  routes = call =>
    call.command === "agent_task" ? new Promise(ok => (resolve = ok)) : backend(call);
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  act(() => useWorkspace.getState().navigate({ screen: "runs" }));
  await act(async () => resolve({ taskId, mode: "demo", status: "needs_clarification", markdown: "## 질문", inputs: [] }));
  expect((await screen.findByText(/계획 전에 확인할 내용이 있습니다/)).closest(".toast")).not.toBeNull();
});

it("shows loading and failures for the result document and only enables download once loaded", async () => {
  let resolve!: (value: unknown) => void;
  routes = call =>
    call.command === "workspace_query" && call.args.request.action === "get_artifact" ? new Promise(ok => (resolve = ok)) : backend(call);
  history.replaceState(null, "", `/runs/${taskId}/${runId}`);
  const view = render(<App />);
  expect(await screen.findByText("결과물을 불러오고 있습니다…")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /answer\.md/ }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("button", { name: /파일 다운로드/ })).toBeDisabled();
  await act(async () => resolve(page({ ...runRow, kind: "artifact", name: "answer.md", markdown: "", files: undefined, hasWorkflow: undefined })));
  // An empty document is a valid result and can be saved.
  await waitFor(() => expect(within(dialog).getByRole("button", { name: /파일 다운로드/ })).toBeEnabled());
  view.unmount();

  routes = call => {
    if (call.command === "workspace_query" && call.args.request.action === "get_artifact") throw "MISSING";
    if (call.command === "workspace_query" && call.args.request.action === "get_run")
      return page({ ...runRow, mode: "unknown", steps: fixture.steps, graph, output: fixture.output, error: null });
    return backend(call);
  };
  render(<App />);
  expect(await screen.findByText(/요청한 저장 기록이 없습니다\. \(MISSING\)/)).toBeVisible();
  expect(screen.queryByText("결과물을 불러오고 있습니다…")).not.toBeInTheDocument();
  expect(screen.getByText(/RESULT · MODE UNKNOWN/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "실행 흐름 보기" }));
  expect(await screen.findByText(/WORKFLOW RUN · MODE UNKNOWN/)).toBeVisible();
});

it("lists a record with an unreadable time instead of failing the whole list", async () => {
  routes = call =>
    call.command === "workspace_query" && call.args.request.action === "list_runs" ? page({ ...runRow, time: "not a date" }) : backend(call);
  history.replaceState(null, "", "/runs");
  render(<App />);
  expect(await screen.findByText("시각 미확인")).toBeVisible();
  expect(document.body.textContent).not.toContain("Invalid Date");
});

it("lists saved records, opens them, and restores deep links and history", async () => {
  history.replaceState(null, "", "/workflows");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: new RegExp(graph.name) }));
  expect(await screen.findByRole("heading", { name: graph.name, level: 1 })).toBeVisible();
  expect(screen.getByText("회의록을 정리해줘")).toBeVisible();
  fireEvent.click(within(screen.getByRole("navigation", { name: "주요 메뉴" })).getByRole("button", { name: "Runs" }));
  const row = await screen.findByRole("button", { name: new RegExp(`완료.*${graph.name}`) });
  fireEvent.click(row);
  expect(await screen.findByText("최종 답변 본문")).toBeVisible();
  act(() => history.back());
  await waitFor(() => expect(location.pathname).toBe("/runs"));
  fireEvent.click(within(screen.getByRole("navigation", { name: "주요 메뉴" })).getByRole("button", { name: "Artifacts" }));
  // The first result is read next to the list, without a dialog.
  expect(await within(await screen.findByRole("region", { name: "결과물 미리보기" })).findByText("최종 답변 본문")).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("shows the pressed menu's own recent list while the sidebar stays expanded", async () => {
  history.replaceState(null, "", `/runs/${taskId}/${runId}`);
  render(<App />);
  const menu = within(screen.getByRole("navigation", { name: "주요 메뉴" }));
  const savedRun = /완료$/;
  // Collapsed, there is no list, not even under the pointer or the focus; every menu still has its name.
  for (const name of ["새 업무 시작", "Home", "Workflows", "Runs", "Artifacts", "Settings"]) {
    const button = menu.getByRole("button", { name });
    fireEvent.mouseEnter(button);
    fireEvent.focus(button);
  }
  expect(menu.getAllByRole("button")).toHaveLength(6);
  expect(menu.queryByRole("region")).toBeNull();
  clickButton("사이드바 표시 또는 숨김");
  // A run belongs to Runs, so expanding there starts with the recent runs.
  expect(await within(menu.getByRole("region", { name: "최근 실행" })).findByRole("button", { name: savedRun })).toBeVisible();
  for (const [name, path, list, item] of [
    ["Home", "/", "최근 계획", graph.name],
    ["Workflows", "/workflows", "최근 계획", graph.name],
    ["Runs", "/runs", "최근 실행", savedRun],
    ["Artifacts", "/artifacts", "최근 결과물", new RegExp(`^${graph.name}.+`)],
    ["Settings", "/settings", "최근 계획", graph.name],
  ] as const) {
    fireEvent.click(menu.getByRole("button", { name }));
    expect(location.pathname).toBe(path);
    expect(menu.getByRole("button", { current: "page" })).toBe(menu.getByRole("button", { name }));
    expect(menu.getAllByRole("region")).toHaveLength(1);
    expect(await within(menu.getByRole("region", { name: list })).findByRole("button", { name: item })).toBeVisible();
    // The list sits between Artifacts and Settings, also for the Tab key.
    expect(menu.getAllByRole("button").map(button => button.getAttribute("aria-label")).filter(Boolean)).toEqual(
      ["새 업무 시작", "Home", "Workflows", "Runs", "Artifacts", "Settings"]);
    expect(menu.getAllByRole("button").pop()).toHaveAccessibleName("Settings");
  }
  // Opening a recent record follows its menu too, and collapsing removes the list.
  fireEvent.click(menu.getByRole("button", { name: "Runs" }));
  fireEvent.click(await menu.findByRole("button", { name: savedRun }));
  expect(location.pathname).toBe(`/runs/${taskId}/${runId}`);
  expect(menu.getByRole("button", { current: "page" })).toHaveAccessibleName("Runs");
  clickButton("사이드바 표시 또는 숨김");
  expect(menu.queryByRole("region")).toBeNull();
});

it("tells an empty recent list from one that could not be read", async () => {
  let reply = async (): Promise<unknown> => ({ items: [], warnings: [] });
  routes = call => (call.command === "workspace_query" ? reply() : backend(call));
  history.replaceState(null, "", "/settings");
  render(<App />);
  clickButton("사이드바 표시 또는 숨김");
  const menu = within(screen.getByRole("navigation", { name: "주요 메뉴" }));
  expect(await menu.findByText("생성한 계획이 여기에 표시됩니다.")).toBeVisible();
  for (const [name, empty] of [["Runs", "아직 실행 이력이 없습니다."], ["Artifacts", "저장된 결과물이 없습니다."]]) {
    fireEvent.click(menu.getByRole("button", { name }));
    expect(await menu.findByText(empty)).toBeVisible();
  }
  const unread = "저장 기록을 불러오지 못했습니다.";
  expect(menu.queryByText(unread)).toBeNull();
  // Every record was skipped: that is not an empty list.
  reply = async () => ({ items: [], warnings: [{ code: "INVALID_RECORD", taskId, runId: null, file: "record.json" }] });
  act(() => useWorkspace.getState().refresh());
  expect(await menu.findByText(unread)).toBeVisible();
  expect(menu.queryByText("저장된 결과물이 없습니다.")).toBeNull();
  reply = async () => { throw "UNREADABLE"; };
  fireEvent.click(menu.getByRole("button", { name: "Runs" }));
  expect(await menu.findByText(unread)).toBeVisible();
  expect(menu.queryByText("아직 실행 이력이 없습니다.")).toBeNull();
});

it("lists six recent results with a time for today and a day for older ones", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29, 15) });
  try {
    const times = [new Date(2026, 11, 29, 14, 44), new Date(2026, 11, 28, 23, 59), new Date(2026, 11, 27, 9), new Date(2025, 11, 27, 9), "?", new Date(2026, 0, 1), new Date(2026, 0, 1)];
    const items = times.map((time, i) => ({
      kind: "artifact", taskId, runId: `00000000-0000-4000-8000-00000000010${i}`, title: `결과 ${i}`, status: "completed", mode: "demo",
      name: "answer.md", time: typeof time === "string" ? time : time.toISOString(),
    }));
    routes = call => (call.command === "workspace_query" ? { items, warnings: [] } : backend(call));
    history.replaceState(null, "", "/artifacts");
    render(<App />);
    clickButton("사이드바 표시 또는 숨김");
    const list = within(screen.getByRole("region", { name: "최근 결과물" }));
    await list.findByText("결과 0");
    expect(list.getAllByRole("button").map(row => row.querySelector("small")!.textContent)).toEqual(
      ["오후 2:44", "어제", "12월 27일", "2025년 12월 27일", "시각 미확인", "1월 1일"]);
    // The list screen beside it says the same: the title of the day, and today the time in the row.
    const rows = await within(screen.getByRole("main")).findAllByRole("option");
    expect(rows.slice(0, 6).map(row => {
      const day = row.closest("[role=group]")!.getAttribute("aria-label");
      return day === "오늘" ? row.querySelector("small")!.textContent!.split(" · ").pop() : day;
    })).toEqual(list.getAllByRole("button").map(row => row.querySelector("small")!.textContent));
  } finally {
    vi.useRealTimers();
  }
});

it("tells a run's draft and review apart in the recent results", async () => {
  const time = new Date();
  time.setDate(time.getDate() - 1);
  const items = ["draft.md", "review.md", "answer.md"].map(name => ({
    kind: "artifact", taskId, runId, title: "비교 보고서", status: "needs_review", mode: "demo", name, time: time.toISOString(),
  }));
  routes = call => (call.command === "workspace_query" ? { items, warnings: [] } : backend(call));
  history.replaceState(null, "", "/artifacts");
  render(<App />);
  clickButton("사이드바 표시 또는 숨김");
  const list = within(screen.getByRole("region", { name: "최근 결과물" }));
  await list.findAllByText("비교 보고서");
  // The kind is part of the visible text and of the name a screen reader says. A final answer has only its time.
  expect(list.getAllByRole("button").map(row => row.querySelector("small")!.textContent)).toEqual(["초안 · 어제", "검토 의견 · 어제", "어제"]);
  expect(list.getByRole("button", { name: /초안 · 어제$/ })).toBeVisible();
  expect(list.getByRole("button", { name: /검토 의견 · 어제$/ })).toBeVisible();
});

it.each([
  ["runs", "최근 실행", { kind: "run", hasWorkflow: true, files: ["answer.md"] }],
  ["artifacts", "최근 결과물", { kind: "artifact", name: "answer.md" }],
])("drops removed records from the recent %s even when two plans share a run ID", async (path, title, kind) => {
  const row = (plan: number, run: number, name: string) => ({
    ...kind, taskId: `00000000-0000-4000-8000-00000000000${plan}`, runId: `00000000-0000-4000-8000-00000000010${run}`,
    title: name, status: "completed", mode: "demo", time: "2026-12-15T07:05:00Z",
  });
  const kept = [row(3, 1, "남은 기록 1"), row(4, 2, "남은 기록 2")];
  let items = [row(1, 0, "지운 기록 1"), row(2, 0, "지운 기록 2"), ...kept];
  routes = call => (call.command === "workspace_query" ? { items, warnings: [] } : backend(call));
  history.replaceState(null, "", `/${path}`);
  render(<App />);
  clickButton("사이드바 표시 또는 숨김");
  const list = within(screen.getByRole("region", { name: title }));
  const titles = () => list.getAllByRole("button").map(button => button.querySelector("span")!.textContent);
  await waitFor(() => expect(titles()).toEqual(["지운 기록 1", "지운 기록 2", "남은 기록 1", "남은 기록 2"]));
  items = kept;
  act(() => useWorkspace.getState().refresh());
  await waitFor(() => expect(titles()).not.toContain("지운 기록 2"));
  expect(titles()).toEqual(["남은 기록 1", "남은 기록 2"]);
});

it("shows a retryable error when the stored record cannot be read", async () => {
  let fail = true;
  routes = call => {
    if (call.command === "workspace_query" && fail) throw "INVALID_RECORD";
    return backend(call);
  };
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  expect(await screen.findByRole("heading", { name: "저장 기록의 내용을 읽을 수 없습니다." })).toBeVisible();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "다시 조회" }));
  expect(await screen.findByText("회의 결정 사항 정리")).toBeVisible();
});

it("checks the Rust reception bridge from Settings and flags mismatched replies", async () => {
  routes = call =>
    call.command === "receive_user_input"
      ? { status: "received", requestId: call.args.request.requestId, receivedText: call.args.request.rawText }
      : backend(call);
  history.replaceState(null, "", "/settings");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "수신 확인" }));
  expect(await screen.findByText(/Rust Core가 요청을 받았습니다/)).toBeVisible();
  routes = call => (call.command === "receive_user_input" ? { status: "received", requestId: "other", receivedText: "x" } : backend(call));
  fireEvent.click(screen.getByRole("button", { name: "수신 확인" }));
  expect(await screen.findByText("응답의 요청 ID가 보낸 요청과 다릅니다.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Live" }));
  expect(useWorkspace.getState().mode).toBe("live");
});

it("opens the search with the focus in its field, and other dialogs as before", async () => {
  // Browsers focus the first button of a dialog that opens; jsdom has no showModal.
  const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
    this.querySelector<HTMLElement>("button, input, select")?.focus();
  });
  try {
    history.replaceState(null, "", `/workflows/${taskId}`);
    render(<App />);
    const run = await screen.findByRole("button", { name: "실행" });
    const search = screen.getByRole("button", { name: "검색" });
    search.focus();
    fireEvent.click(search);
    const dialog = await screen.findByRole("dialog", { name: "Workspace 검색" });
    expect(within(dialog).getByRole("textbox", { name: "계획 또는 실행" })).toHaveFocus();
    // Closing still gives the focus back to the button that opened it.
    fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
    expect(search).toHaveFocus();
    fireEvent.click(run);
    expect(within(await screen.findByRole("dialog", { name: "실행 전 확인" })).getByRole("button", { name: "닫기" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    fireEvent.click(await screen.findByRole("button", { name: "편집" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 추가" }));
    expect(within(await screen.findByRole("dialog", { name: "연결 추가" })).getByRole("button", { name: "닫기" })).toHaveFocus();
  } finally {
    showModal.mockRestore();
  }
});

it("sends the focus to the heading of a record opened from the search, unless it was moved meanwhile", async () => {
  let loaded = () => {};
  routes = call => call.args.request?.action === "get_run"
    ? new Promise(resolve => { loaded = () => resolve(backend(call)); }) : backend(call);
  render(<App />);
  const button = screen.getByRole("button", { name: "검색" });
  // WebKit does not focus a button that the mouse presses, so the search may open with the focus nowhere.
  for (const [opener, moved] of [[button, "no"], [undefined, "no"], [button, "away"], [button, "back"]] as const) {
    clickButton("Home");
    (document.activeElement as HTMLElement).blur();
    opener?.focus();
    fireEvent.click(button);
    const group = within(within(await screen.findByRole("dialog", { name: "Workspace 검색" })).getByRole("region", { name: "실행" }));
    fireEvent.click(await group.findByRole("button", { name: /완료/ }));
    await screen.findByText("실행 기록을 불러오고 있습니다…");
    const elsewhere = screen.getByRole("button", { name: "Settings" });
    if (moved !== "no") elsewhere.focus();
    if (moved === "back") button.focus();
    await act(async () => loaded());
    const heading = await within(screen.getByRole("main")).findByRole("heading", { level: 1, name: graph.name });
    await waitFor(() => expect({ no: heading, away: elsewhere, back: button }[moved]).toHaveFocus());
  }
});

it("stops waiting for the heading once it has the focus or another screen is opened", async () => {
  let loaded = () => {};
  routes = call => call.args.request?.action === "get_run"
    ? new Promise(resolve => { loaded = () => resolve(backend(call)); }) : backend(call);
  render(<App />);
  const button = screen.getByRole("button", { name: "검색" });
  const main = screen.getByRole("main");
  const openRun = async () => {
    button.focus();
    fireEvent.click(button);
    const group = within(within(await screen.findByRole("dialog", { name: "Workspace 검색" })).getByRole("region", { name: "실행" }));
    fireEvent.click(await group.findByRole("button", { name: /완료/ }));
    await screen.findByText("실행 기록을 불러오고 있습니다…");
  };
  // The page changes after the wait: nobody takes the focus again.
  const change = () => act(async () => { main.append(document.createElement("i")); });
  await openRun();
  await act(async () => loaded());
  await waitFor(() => expect(within(main).getByRole("heading", { level: 1, name: graph.name })).toHaveFocus());
  button.focus();
  await change();
  expect(button).toHaveFocus();

  act(() => useWorkspace.getState().navigate({ screen: "home" }));
  await openRun();
  expect(button).toHaveFocus();
  act(() => useWorkspace.getState().navigate({ screen: "home" }));
  expect(within(main).getByRole("heading", { level: 1 })).toBeVisible();
  await change();
  expect(button).toHaveFocus();
});

it("keeps an open dialog open when its parent re-renders", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "실행" }));
  const dialog = await screen.findByRole("dialog", { name: "실행 전 확인" });
  const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
  const close = vi.spyOn(HTMLDialogElement.prototype, "close");
  // A background job finishing re-renders the screen with a fresh inline onClose.
  act(() => useWorkspace.getState().refresh());
  act(() => useWorkspace.getState().notify("실행이 끝났습니다"));
  expect(showModal).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(dialog).toHaveAttribute("open");
  // The latest handler still closes it on Escape (cancel).
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  showModal.mockRestore();
  close.mockRestore();
});

it("keeps the clarification notice when no attached file is accepted", async () => {
  routes = call =>
    call.command === "agent_task" ? { taskId, mode: "demo", status: "needs_clarification", markdown: "## 질문", inputs: [] } : backend(call);
  render(<App />);
  type("보고서 써줘");
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByRole("heading", { name: "계획 전에 확인할 내용이 있습니다" })).toBeVisible();
  const image = new File(["x"], "image.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("첨부 파일"), { target: { files: [image] } });
  expect(await screen.findByText(/image\.png/)).toBeVisible();
  expect(screen.getByRole("heading", { name: "계획 전에 확인할 내용이 있습니다" })).toBeVisible();
});

it("clears request and attachments on a new task, but not while a job runs", async () => {
  let resolve!: (value: unknown) => void;
  render(<App />);
  type("첨부와 함께 정리");
  const file = new File(["메모"], "notes.md", { type: "text/markdown" });
  fireEvent.change(screen.getByLabelText("첨부 파일"), { target: { files: [file] } });
  expect(await screen.findByText("notes.md")).toBeVisible();
  // 새 업무 시작 is in the sidebar on every screen, collapsed or not.
  const newTask = () =>
    fireEvent.click(within(screen.getByRole("navigation", { name: "주요 메뉴" })).getByRole("button", { name: "새 업무 시작" }));
  newTask();
  expect(request().value).toBe("");
  expect(screen.queryByText("notes.md")).not.toBeInTheDocument();
  expect(useWorkspace.getState().attachments).toEqual([]);

  routes = call => (call.command === "agent_task" ? new Promise(ok => (resolve = ok)) : backend(call));
  type("진행 중인 요청");
  fireEvent.change(screen.getByLabelText("첨부 파일"), { target: { files: [file] } });
  expect(await screen.findByText("notes.md")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "계획 생성" }));
  expect(await screen.findByText(/계획을 만들고 있습니다/)).toBeVisible();
  act(() => useWorkspace.getState().navigate({ screen: "library" }));
  fireEvent.click(await screen.findByRole("button", { name: "요청 예시" }));
  fireEvent.click(screen.getByRole("button", { name: /개념 설명/ }));
  expect(location.pathname).toBe("/");
  expect(request().value).toBe("진행 중인 요청");
  newTask();
  expect(location.pathname).toBe("/");
  expect(request().value).toBe("진행 중인 요청");
  expect(screen.getByText("notes.md")).toBeVisible();
  await act(async () => resolve({ status: "failed", error: "NETWORK_ERROR" }));
});

it("links the Settings problem to its input", async () => {
  history.replaceState(null, "", "/settings");
  render(<App />);
  const input = screen.getByRole("textbox", { name: "수신 확인 메시지" });
  expect(input).not.toHaveAttribute("aria-describedby");
  fireEvent.change(input, { target: { value: "!!!" } });
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(input).toHaveAccessibleDescription("이모지 밖의 글자나 숫자를 하나 이상 입력해 주세요.");
  expect(screen.getByRole("alert")).toHaveTextContent("이모지 밖의 글자나 숫자를 하나 이상 입력해 주세요.");
});

it("labels each required input by its description, separate from the file button", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  useWorkspace.setState({ plans: { [taskId]: { kind: "generated", ...plan, mode: "demo" } as never } });
  render(<App />);
  const field = await screen.findByRole("textbox", { name: /회의록 원문/ });
  expect(field.closest("label")).toBeNull();
  expect(screen.getByRole("button", { name: /텍스트 파일에서 불러오기/ }).closest("label")).toBeNull();
});

it("shows the partial-input note in the run inspector only for the marked step", async () => {
  const note = "일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.";
  const marked = { ...graph, nodes: graph.nodes.map(node => (node.id === "review" ? { ...node, task: { ...node.task, partial_input: true } } : node)) };
  routes = call =>
    call.command === "workspace_query" && call.args.request.action === "get_run"
      ? page({ ...runRow, steps: fixture.steps, graph: marked, output: fixture.output, error: null }) : backend(call);
  history.replaceState(null, "", `/runs/${taskId}/${runId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
  await screen.findByText(/WORKFLOW RUN/);
  expect(screen.queryByRole("button", { name: "편집" })).toBeNull();
  expect(screen.queryByRole("button", { name: "단계 추가" })).toBeNull();
  expect(document.querySelector(".react-flow__handle.connectable")).toBeNull();
  act(() => useWorkspace.getState().select("review"));
  expect(await screen.findByText(note)).toBeVisible();
  act(() => useWorkspace.getState().select("write"));
  await waitFor(() => expect(screen.queryByText(note)).not.toBeInTheDocument());
});

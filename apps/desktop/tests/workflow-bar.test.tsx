import { invoke } from "@tauri-apps/api/core";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import fixture from "../src/platform/browserDemo.fixture.json";
// The app loads its screens on demand. Loaded here, so the first test does not wait for that.
import "../src/features/Run";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const initial = useWorkspace.getState();
const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const runId = "22222222-aaaa-4aaa-8aaa-111111111111";
const row = { taskId, mode: "demo", title: fixture.graph.name, time: "2026-12-29T07:00:00Z" };
const notes = { name: "notes", description: "회의록 원문", required: true, type: "text" };
const needsNotes = {
  ...fixture.graph,
  nodes: fixture.graph.nodes.map(node => (node.type === "input" ? { ...node, output_ports: [...node.output_ports, notes] } : node)),
};
let workflow: Record<string, unknown>;

/** The size of the canvas and of a card at zoom 1. jsdom has no layout of its own. */
const canvas = { width: 800, height: 500 };
const card = { width: 216, height: 146 };

beforeEach(() => {
  useWorkspace.setState(initial, true);
  localStorage.clear();
  workflow = { ...row, kind: "workflow", status: "draft", request: "비교해줘", goal: null, graph: fixture.graph, markdown: null };
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { action } = (args as { request: { action: string } }).request;
    if (action === "get_workflow") return { items: [workflow], warnings: [] };
    if (action === "get_run")
      return { items: [{ ...row, kind: "run", runId, status: "completed", hasWorkflow: true, files: ["answer.md"],
        steps: fixture.steps, graph: fixture.graph, output: fixture.output, error: null }], warnings: [] };
    return { items: [], warnings: [] };
  });
  const size = (of: "width" | "height") => function (this: HTMLElement) {
    return (this.classList.contains("react-flow__node") ? card : canvas)[of];
  };
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(size("width"));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(size("height"));
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: (entries: { target: Element }[]) => void) {}
    observe(target: Element) {
      if (target.classList.contains("react-flow__node")) queueMicrotask(() => target.isConnected && this.notify([{ target }]));
    }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const find = <T extends Element>(selector: string) => document.querySelector<T & HTMLElement>(selector);
const names = (selector: string) => Array.from(document.querySelectorAll(`${selector} button`), item => item.getAttribute("aria-label") ?? item.textContent);
async function openPlan(editing = false) {
  history.replaceState(null, "", `/workflows/${taskId}`);
  render(<App />);
  await screen.findByRole("button", { name: "편집" });
  if (editing) click("편집");
}
async function openFlow() {
  history.replaceState(null, "", `/runs/${taskId}/${runId}`);
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
}
function view() {
  const [, x, y, zoom] = find(".react-flow__viewport")!.style.transform.match(/translate\((.+)px, (.+)px\) scale\((.+)\)/)!.map(Number);
  return { x, y, zoom };
}
/** Where a card is drawn on the canvas. */
function shown(step: Element) {
  const [, left, top] = step.closest<HTMLElement>(".react-flow__node")!.style.transform.match(/translate\((.+)px,\s?(.+)px\)/)!.map(Number);
  const { x, y, zoom } = view();
  return { left: x + left * zoom, top: y + top * zoom, right: x + (left + card.width) * zoom, bottom: y + (top + card.height) * zoom };
}

it("has one run button, in the bar, that stays when the panel is folded", async () => {
  workflow.graph = needsNotes;
  await openPlan();
  for (const step of [() => {}, () => click("편집"), () => click("패널 접기")]) {
    step();
    expect(screen.getAllByRole("button", { name: /실행$/ })).toEqual([button("실행")]);
    expect(button("실행").closest(".workflow-bar")).not.toBeNull();
  }
  // Pressing it asks first, as before.
  click("실행");
  expect(within(screen.getByRole("dialog", { name: "실행 전 확인" })).getByRole("button", { name: "실행 승인" })).toBeDisabled();
});

it("keeps under the panel only why the plan cannot run or be edited", async () => {
  await openPlan();
  // Nothing to say: no empty box.
  expect(find(".inspector-footer")).toBeNull();
  click("편집");
  const footer = () => Array.from(find(".inspector-footer")!.children, item => item.textContent);
  expect(footer()).toEqual(["실행은 저장된 원본 계획으로 진행합니다."]);
  cleanup();
  localStorage.clear();
  workflow.graph = needsNotes;
  await openPlan();
  expect(footer()).toEqual(["필수 자료를 입력하면 실행할 수 있습니다."]);
  cleanup();
  workflow.status = "failed";
  await openPlan();
  expect(footer()).toEqual(["실패 상태의 계획은 편집할 수 없습니다.", "실패 상태의 계획은 실행할 수 없습니다."]);
  expect(button("실행")).toBeDisabled();
});

it("orders the toolbar and keeps discarding away from the button that folds the panel", async () => {
  await openPlan();
  expect(names(".canvas-toolbar")).toEqual(["Canvas", "Steps", "배치 초기화"]);
  click("편집");
  const editing = ["Canvas", "Steps", expect.stringMatching(/^되돌리기/), expect.stringMatching(/^다시 하기/), "단계 추가", "연결 추가"];
  expect(names(".canvas-toolbar")).toEqual([...editing, "편집본 버리기", "배치 초기화"]);
  expect([button("단계 추가").textContent, button("연결 추가").textContent]).toEqual(["단계", "연결"]);
  for (const name of ["단계 추가", "연결 추가", "편집본 버리기", "배치 초기화"]) expect(button(name).title).toBe(name);
  click("패널 접기");
  expect(names(".canvas-toolbar")).toEqual([...editing, "편집본 버리기", "배치 초기화", "패널 펼치기"]);
  click("Steps");
  fireEvent.click(document.querySelectorAll(".list-step")[fixture.graph.nodes.length]);
  expect(names(".canvas-toolbar")).toEqual([...editing, "연결 변경", "연결 삭제", "편집본 버리기", "패널 펼치기"]);
});

// jsdom does not lay out: the widths themselves are measured in a browser (docs/validation/workflow-bar.md).
// Vitest leaves imported CSS empty, so the file is read.
const { readFileSync } = await vi.importActual<{ readFileSync(path: string, encoding: "utf8"): string }>("node:fs");
const styles = readFileSync("src/styles.css", "utf8");
/** The declarations of a rule that hold where the container is this wide. */
function rule(selector: string, width = Infinity) {
  // Leaves the content of a container block only if the block applies at this width.
  const open = /^@container \(max-width: (\d+)px\) \{\n([\s\S]*?)^\}\n/gm;
  const css = styles.replace(open, (_, limit, content) => (width <= Number(limit) ? content : ""));
  expect(css).not.toContain("@container");
  return Array.from(css.matchAll(/([^{}]*)\{([^{}]*)\}/g))
    .filter(([, selectors]) => selectors.replace(/\/\*[\s\S]*?\*\//g, "").split(/,\n/).some(item => item.trim() === selector))
    .flatMap(([, , declarations]) => declarations.trim().split(/;\s*/).filter(Boolean));
}

it("gives the toolbar the whole width when the panel floats, and starts the panel under it", async () => {
  // The smallest window with the sidebar open.
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(690);
  // Preview, run flow and edit are drawn by the same grid.
  for (const open of [openPlan, openFlow, () => openPlan(true)]) {
    cleanup();
    await open();
    const grid = find(".workspace-grid")!;
    expect(grid.className).toContain("inspector-over");
    expect(Array.from(grid.children, item => item.className)).toEqual([expect.stringContaining("canvas-side"), "inspector"]);
    expect(find(".canvas-side")!.firstElementChild!.className).toBe("canvas-toolbar");
  }
  expect(rule(".canvas-toolbar")).toContain("height: var(--toolbar-height)");
  expect(rule(".inspector-over > .inspector")).toContain("inset: var(--toolbar-height) 0 0 auto");
  // Only what is under the toolbar gives way to the panel.
  expect(rule(".inspector-over :is(.graph-container, .canvas-caption)")).toEqual(["margin-right: var(--inspector-width)"]);
  expect(styles).not.toMatch(/\.inspector-over \.canvas-(side|toolbar)/);
  // So there is room for the text of the button that discards, which turns into an icon below 640px.
  expect(button("편집본 버리기").textContent).toBe("편집본 버리기");
  for (const width of [640, 690, Infinity]) {
    expect(rule(".discard-draft > span", width)).toEqual([]);
    expect(rule(":is(.discard-draft, .edit-connection) > svg", width)).toEqual(["display: none"]);
  }
  expect(rule(".discard-draft > span", 639)).toEqual(["display: none"]);
  expect(rule(".discard-draft > svg", 639)).toEqual(["display: block"]);
  width.mockRestore();
});

it("can show the buttons of a chosen connection as icons without losing their names or the chosen view", async () => {
  await openPlan(true);
  click("Steps");
  const row = document.querySelectorAll(".list-step")[fixture.graph.nodes.length];
  fireEvent.click(row);
  const icon = (name: string) => button(name).querySelector("svg")!.getAttribute("class");
  for (const name of ["Canvas", "Steps", "연결 변경", "연결 삭제"]) {
    expect([button(name).title, button(name).querySelector("span")!.textContent]).toEqual([name, name]);
    expect(icon(name)).toMatch(/lucide/);
  }
  // Only the name goes out of sight, and only below 560px.
  for (const text of [".edit-connection > span", ".canvas-toolbar:has(.edit-connection) .view-tabs span"]) {
    expect(rule(text, 559)).toEqual(["display: none"]);
    for (const width of [560, 639, Infinity]) expect(rule(text, width)).toEqual([]);
  }
  expect(rule(".edit-connection > svg", 559)).toEqual(["display: block"]);
  for (const width of [560, 639, Infinity]) expect(rule(".edit-connection > svg", width)).toEqual([]);
  expect(button("연결 삭제").className).toContain("danger");
  expect(icon("연결 삭제")).not.toBe(icon("편집본 버리기"));
  expect(["Canvas", "Steps"].map(name => button(name).getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  expect(button("Steps").className).toBe("active");
  // The toolbar has a fixed height and never wraps, so choosing a connection does not move the canvas.
  expect(rule(".canvas-toolbar .actions")).toContain("flex-wrap: nowrap");
});

it("puts the zoom buttons under the canvas, on the plan and on the run flow", async () => {
  for (const open of [openPlan, openFlow]) {
    await open();
    await waitFor(() => expect(names(".canvas-caption")).toEqual(["확대", "축소", "모두 보기"]));
    // The buttons are not on the canvas, where they would cover a card.
    expect(find(".graph-container")!.contains(button("확대"))).toBe(false);
    expect(find(".react-flow__controls")).toBeNull();
    const before = await waitFor(() => { const { zoom } = view(); expect(zoom).not.toBe(1); return zoom; });
    click("확대");
    await waitFor(() => expect(view().zoom).toBeGreaterThan(before));
    click("Steps");
    expect(names(".canvas-caption")).toEqual([]);
    cleanup();
  }
});

it("draws the run flow like the plan: count in the toolbar, one line under the canvas", async () => {
  await openFlow();
  expect(find(".canvas-toolbar .subtle")!.textContent).toBe("5/5 완료");
  expect(names(".canvas-toolbar")).toEqual(["Canvas", "Steps"]);
  click("패널 접기");
  expect(names(".canvas-toolbar")).toEqual(["Canvas", "Steps", "패널 펼치기"]);
  expect(find(".canvas-caption p")!.textContent).toBe("7단계 · 8개 연결 · 실행 당시 계획 · 실행이 끝난 뒤 저장된 단계 결과를 표시합니다");
});

it("moves the canvas to a step just added, at the same zoom, and leaves it alone otherwise", async () => {
  await openPlan(true);
  await waitFor(() => expect(view().zoom).not.toBe(1));
  const start = view();
  const add = () => {
    click("단계 추가");
    click("Work Step");
  };
  // Free places near the start are taken first, so the last of these is out of sight.
  for (let i = 0; i < 8; i++) add();
  const { zoom, y } = view();
  expect(zoom).toBe(start.zoom);
  expect(y).toBeLessThan(start.y);
  expect(find(".graph-step.selected strong")!.textContent).toBe("새 작업 단계");
  const place = shown(find(".graph-step.selected")!);
  expect(place.left).toBeGreaterThanOrEqual(12);
  expect(place.top).toBeGreaterThanOrEqual(12);
  expect(place.right).toBeLessThanOrEqual(canvas.width - 12);
  expect(place.bottom).toBeLessThanOrEqual(canvas.height - 12);
  // Choosing a step that was there before does not move anything.
  const now = view();
  fireEvent.click(document.querySelector(".react-flow__node")!);
  expect(find(".graph-step.selected")!.textContent).toContain("INPUT");
  expect(view()).toEqual(now);
});

it("scrolls the Steps list to a step just added", async () => {
  const scrolled: (string | null | undefined)[] = [];
  Element.prototype.scrollIntoView = function () { scrolled.push(this.querySelector("strong")?.textContent); };
  try {
    await openPlan(true);
    click("Steps");
    click("단계 추가");
    click("Work Step");
    expect(scrolled).toEqual(["새 작업 단계"]);
    fireEvent.click(button(/01 /));
    expect(scrolled).toHaveLength(1);
  } finally {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

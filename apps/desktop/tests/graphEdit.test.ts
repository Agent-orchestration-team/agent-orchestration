import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadDraft, saveDraft } from "../src/app/graphDraftStorage";
import { act, renderHook } from "@testing-library/react";
import { useGraphEditor } from "../src/app/useGraphEditor";
import { useGraphLayout } from "../src/app/useGraphLayout";
import { cardHeight, defaultPositions } from "../src/components/Graph";
import fixture from "../src/platform/browserDemo.fixture.json";
import { connectionProblem, withoutStep } from "../src/domain/graphEdit";
import type { Graph, Workflow } from "../src/domain/workspace";

const edge = (source_node: string, target_node: string) => ({
  source_node, target_node, source_port: "out", target_port: "in",
});
const graph: Graph = {
  name: "test",
  nodes: ["a", "b", "c", "d"].map(id => ({ id, type: id === "d" ? "output" : "work_step", name: id })),
  edges: [edge("a", "b"), edge("b", "c")],
};

const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const key = `agent-workspace:draft:${taskId}`;
const workflow: Workflow = {
  taskId, graph, kind: "workflow", title: "test", mode: "demo", status: "draft",
  time: "", request: "", goal: null, markdown: null,
};
const layout = defaultPositions(graph);
const mount = () => renderHook(() => useGraphEditor(taskId, workflow, layout));

beforeEach(() => localStorage.clear());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("rejects deletion of input, output and final review at the domain boundary", () => {
  const demo = fixture.graph as Graph;
  for (const id of ["input", "output", "review"]) expect(withoutStep(demo, id)).toBe(demo);
  expect(withoutStep(demo, "summarize").nodes).toHaveLength(6);
});

it("reuses canvas props on unrelated renders and inserts into the latest draft", () => {
  const { result, rerender } = mount();
  act(() => result.current.open());
  const { canvas, move, select } = result.current;
  rerender();
  expect(result.current.canvas).toBe(canvas);
  expect(result.current.select).toBe(select);
  expect(result.current.move).toBe(move);
  const positions = { a: { x: 23, y: 42 } };
  act(() => move(positions));
  act(() => result.current.canvas.insert(1));
  expect(result.current.draft!.positions.a).toEqual(positions.a);
  expect(result.current.draft!.graph.edges).toEqual([
    graph.edges[0],
    { ...graph.edges[1], target_node: "draft-5", target_port: "input" },
    { ...graph.edges[1], source_node: "draft-5", source_port: "output" },
  ]);
});

it("keeps the folded review card clear of two disconnected additions after draft reset", () => {
  const demo = fixture.graph as Graph;
  const original = defaultPositions(demo);
  const { result } = renderHook(() => useGraphEditor(taskId, { ...workflow, graph: demo }, original));
  act(() => result.current.open());
  act(() => result.current.add("work_step"));
  act(() => result.current.add("work_step"));
  act(() => result.current.reset());
  const positions = result.current.draft!.positions;
  expect(positions).toMatchObject(original);
  const points = Object.values(positions);
  expect(points).toHaveLength(9);
  for (const [i, point] of points.entries()) {
    for (const other of points.slice(i + 1)) {
      expect(Math.abs(point.x - other.x) >= 216 || Math.abs(point.y - other.y) >= 146).toBe(true);
    }
  }
});

// Card sizes measured in the browser (docs/validation/workflow-bar.md): 216 wide, 146 tall with a one-line
// name, two lines of purpose and a row of badges, 212 with a three-line name and two rows of badges.
const longName = "세 가지 평가 기준별 점수와 근거를 한 표로 합친 비교 결과 작성";
const tall = (node: Graph["nodes"][number]) =>
  (node.name === longName ? 186 : 146) + (node.task?.hitl_policy === "before_run" ? 26 : 0);
function overlaps({ nodes }: Graph, positions: ReturnType<typeof defaultPositions>) {
  return nodes.flatMap((a, i) => nodes.slice(i + 1).filter(b => {
    const [p, q] = [positions[a.id], positions[b.id]];
    return Math.abs(p.x - q.x) < 216 && p.y < q.y + tall(b) && q.y < p.y + tall(a);
  }).map(b => `${a.id}-${b.id}`));
}
/** A plan of stages: every step of a stage takes the results of the whole stage before it. */
function staged(sizes: number[], name?: string): Graph {
  const stages = sizes.map((size, stage) => Array.from({ length: size }, (_, i) => `s${stage}_${i}`));
  return {
    name: "staged",
    nodes: stages.flat().map(id => ({
      id, name: name ?? id, type: "work_step",
      ...(name && { task: { kind: "work", hitl_policy: "before_run" } }),
    })),
    edges: stages.slice(1).flatMap((targets, i) => targets.flatMap(target => stages[i].map(source => edge(source, target)))),
  };
}

it.each([
  ["two parallel steps", [1, 1, 2, 1, 1]],
  ["three parallel steps", [1, 1, 3, 1, 1]],
  ["four parallel steps", [1, 4, 1, 1, 1]],
  ["six parallel steps", [1, 1, 6, 1, 1]],
  ["a long plan in several bands", [1, 4, 1, 2, 1, 3, 1, 5, 1, 1, 1, 1]],
])("keeps the cards of %s apart", (_, sizes) => {
  for (const plan of [staged(sizes), staged(sizes, longName)]) expect(overlaps(plan, defaultPositions(plan))).toEqual([]);
});

it("spaces cards by the tallest each can get, and bands by their tallest column", () => {
  const plan = staged([1, 1, 3, 1]);
  const step = (id: string, change: Partial<Graph["nodes"][number]>) =>
    ({ ...plan, nodes: plan.nodes.map(node => (node.id === id ? { ...node, ...change } : node)) });
  const at = (graph: Graph) => {
    const positions = defaultPositions(graph);
    return ["s1_0", "s2_0", "s2_1", "s2_2", "s3_0"].map(id => [positions[id].x, positions[id].y]);
  };
  // Columns are 254 apart. A 146 tall card and 20 make a row of 166, and the next band is 22 further down.
  expect(at(plan)).toEqual([[284, 25], [538, 25], [538, 191], [538, 357], [538, 545]]);
  // A second row of badges: next to an approval pill, or to the pill for partial input without an approval point.
  for (const task of [{ hitl_policy: "before_run" }, { partial_input: true }])
    expect(at(step("s2_0", { task }))).toEqual([[284, 25], [538, 25], [538, 217], [538, 383], [538, 571]]);
  // Names wrap between words: three words take three lines although their letters would fill only two.
  expect(at(step("s2_0", { name: "가나다라마바사아 자차카타파하가나 다라마바사아자차" }))[2]).toEqual([538, 231]);
});

// The most lines each name took in a browser, in nine font stacks of Chromium and WebKit (docs/validation/workflow-bar.md).
it.each([
  ["a wide letter", "m".repeat(270), 25],
  ["short words of wide letters", Array(20).fill("mmm").join(" "), 7],
  ["a word longer than its line after a short one", `회의록 ${"m".repeat(60)}`, 7],
  ["percent signs", "%".repeat(40), 5],
  ["emoji", "😀".repeat(40), 5],
  ["a long word that Chromium breaks early, after its hyphens", "가나다-라마바사아자차카타파하거너더러-머버서어저처커터퍼허", 4],
  ["line separators, which WebKit follows", "a\u2028b\u2028c", 3],
])("never counts a card lower than it is drawn: %s", (_, name, lines) => {
  expect(cardHeight({ id: "a", type: "work_step", name })).toBeGreaterThanOrEqual(126 + lines * 20);
  // The next card of the column stays clear of it.
  const plan = staged([2, 1], name);
  const { s0_0: first, s0_1: second } = defaultPositions(plan);
  expect(second.x).toBe(first.x);
  expect(second.y - first.y).toBeGreaterThanOrEqual(126 + lines * 20 + 20);
});

it.each([
  ["후보별 핵심 정보 추출", 1],
  ["회의록에서 결정 사항과 담당자, 기한 추출", 2],
  ["가나다라 마바사아 자차카타 파하가나 다라마바", 2],
  ["세 가지 평가 기준별 점수와 근거를 한 표로 합친 비교 결과 작성", 3],
])("does not make the card of an ordinary name taller than it needs: %s", (name, lines) => {
  expect(cardHeight({ id: "a", type: "work_step", name })).toBe(126 + lines * 20);
});

it("keeps a saved arrangement until it is reset", () => {
  const plan = staged([1, 1, 3, 1, 1]);
  const layoutKey = `agent-workspace:layout:${taskId}`;
  const saved = Object.fromEntries(plan.nodes.map((node, i) => [node.id, { x: i * 10, y: i * 20 }]));
  localStorage.setItem(layoutKey, JSON.stringify(saved));
  const { result } = renderHook(() => useGraphLayout(taskId, plan));
  expect(result.current.positions).toEqual(saved);
  act(() => result.current.reset());
  expect(overlaps(plan, result.current.positions)).toEqual([]);
  expect(localStorage.getItem(layoutKey)).toBeNull();
});

it("adds and resets steps clear of tall cards, leaving the connected cards in place", () => {
  const plan = staged([1, 3, 1, 1], longName);
  const before = defaultPositions(plan);
  const { result } = renderHook(() => useGraphEditor(taskId, { ...workflow, graph: plan }, before));
  act(() => result.current.open());
  for (let i = 0; i < 4; i++) act(() => result.current.add("work_step"));
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
  act(() => result.current.reset());
  expect(result.current.draft!.positions).toMatchObject(before);
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
});

it.each([1, 2, 5])("resets the demo plan with %i added steps without overlaps", count => {
  const demo = fixture.graph as Graph;
  const original = defaultPositions(demo);
  const { result } = renderHook(() => useGraphEditor(taskId, { ...workflow, graph: demo }, original));
  act(() => result.current.open());
  for (let i = 0; i < count; i++) act(() => result.current.add("work_step"));
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
  act(() => result.current.reset());
  expect(result.current.draft!.positions).toMatchObject(original);
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
  // The last added step is still selected; a long name makes its card taller.
  act(() => result.current.updateStep("name", longName, Symbol()));
  expect(result.current.draft!.graph.nodes.slice(-1)[0].name).toBe(longName);
  act(() => result.current.add("work_step"));
  act(() => result.current.reset());
  expect(result.current.draft!.positions).toMatchObject(original);
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
});

it("adds a step clear of a card that sits below the free place", () => {
  const demo = fixture.graph as Graph;
  const positions = { ...defaultPositions(demo), review: { x: 30, y: 250 } };
  const { result } = renderHook(() => useGraphEditor(taskId, { ...workflow, graph: demo }, positions));
  act(() => result.current.open());
  act(() => result.current.add("work_step"));
  expect(result.current.draft!.positions).toMatchObject(positions);
  expect(overlaps(result.current.draft!.graph, result.current.draft!.positions)).toEqual([]);
});

it("rejects self, duplicate, indirect cycle and outgoing Output with a reason", () => {
  expect(connectionProblem(graph, edge("a", "a"))).toMatch(/자기 자신/);
  expect(connectionProblem(graph, edge("a", "b"))).toMatch(/같은 연결/);
  expect(connectionProblem(graph, edge("c", "a"))).toMatch(/순환/);
  expect(connectionProblem(graph, edge("d", "a"))).toMatch(/Output/);
});

it("checks replacements without their old edge and keeps distinct port pairs", () => {
  expect(connectionProblem(graph, edge("c", "a"), 0)).toBeUndefined();
  expect(connectionProblem(graph, { ...edge("a", "b"), target_port: "other" })).toBeUndefined();
  expect(graph.edges).toEqual([edge("a", "b"), edge("b", "c")]);
});

it("commits a whole drag once, resets layout, caps history at 50 and forks after undo", () => {
  const { result } = mount();
  act(() => result.current.open());
  const moved = (x: number) => ({ ...layout, a: { x, y: 77 } });
  act(() => result.current.move(moved(2), true));
  act(() => result.current.move(moved(3), true));
  expect(result.current.canUndo).toBe(false);
  act(() => result.current.move(moved(3), false));
  act(() => result.current.undo());
  expect(result.current.draft?.positions).toEqual(layout);
  expect(result.current.canUndo).toBe(false);
  act(() => result.current.redo());
  act(() => result.current.reset());
  act(() => result.current.undo());
  expect(result.current.draft?.positions).toEqual(moved(3));
  for (let x = 4; x <= 54; x++) act(() => result.current.move(moved(x)));
  for (let i = 0; i < 50; i++) act(() => result.current.undo());
  expect(result.current.draft?.positions).toEqual(moved(4));
  expect(result.current.canUndo).toBe(false);
  act(() => result.current.add("input"));
  expect(result.current.canRedo).toBe(false);
});

it("restores edges, replacements, insertions and incident edges as single edits", () => {
  const { result } = mount();
  act(() => result.current.open());
  act(() => { result.current.connect(edge("c", "d")); });
  act(() => { result.current.connect(edge("b", "d"), 2); });
  act(() => result.current.remove());
  expect(result.current.draft?.graph).toEqual(graph);
  act(() => result.current.undo());
  expect(result.current.draft?.graph.edges[2]).toEqual(edge("b", "d"));
  act(() => result.current.undo());
  expect(result.current.draft?.graph.edges[2]).toEqual(edge("c", "d"));
  act(() => result.current.undo());
  act(() => result.current.add("work_step", 0));
  const inserted = result.current.draft;
  act(() => result.current.remove());
  act(() => result.current.undo());
  expect(result.current.draft).toEqual(inserted);
  act(() => result.current.undo());
  expect(result.current.draft?.graph).toEqual(graph);
  act(() => result.current.redo());
  expect(result.current.draft).toEqual(inserted);
});

it("debounces edits for 500ms, flushes on exit, restores without history and cancels on discard", () => {
  vi.useFakeTimers();
  const { result, unmount } = mount();
  act(() => result.current.open());
  act(() => result.current.add("input"));
  act(() => vi.advanceTimersByTime(350));
  act(() => result.current.add("output"));
  act(() => vi.advanceTimersByTime(499));
  expect(localStorage.getItem(key)).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(loadDraft(workflow).draft?.graph.nodes).toHaveLength(6);
  act(() => result.current.undo());
  act(() => { window.dispatchEvent(new Event("pagehide")); });
  expect(loadDraft(workflow).draft?.graph.nodes).toHaveLength(5);
  act(() => result.current.redo());
  unmount();
  const reopened = mount();
  expect(reopened.result.current.draft?.graph.nodes).toHaveLength(6);
  expect(reopened.result.current.canUndo).toBe(false);
  expect(reopened.result.current.editing).toBe(false);
  act(() => reopened.result.current.open());
  act(() => reopened.result.current.add("output"));
  act(() => reopened.result.current.discard());
  reopened.unmount();
  act(() => vi.advanceTimersByTime(600));
  expect(localStorage.getItem(key)).toBeNull();
});

it("retains the draft on blocked storage and reports failed removal until retry", () => {
  const { result } = mount();
  act(() => result.current.open());
  act(() => result.current.add("work_step"));
  const edited = result.current.draft;
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("blocked"); });
  act(() => result.current.finish());
  expect(result.current.state).toEqual({ status: "failed", quota: false });
  expect(result.current.draft).toEqual(edited);
  act(() => result.current.retry());
  expect(loadDraft(workflow).draft?.graph).toEqual(edited?.graph);
  vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => { throw new Error("blocked"); });
  act(() => result.current.discard());
  expect(result.current.state.status).toBe("deleteFailed");
  expect(result.current.draft).toEqual(edited);
  act(() => result.current.discard());
  expect(result.current.draft).toBeUndefined();
  expect(localStorage.getItem(key)).toBeNull();
});

it("rejects malformed, outdated, foreign and unsafe graph data without changing storage", () => {
  saveDraft(taskId, { graph, positions: layout });
  const saved = JSON.parse(localStorage.getItem(key)!);
  const invalid = [ { version: 0 }, { taskId: "other" }, { positions: {} }, { time: "bad" },
    { graph: { ...graph, nodes: [{}] } },
    ...[edge("a", "b"), edge("c", "a"), edge("d", "c"), edge("b", "b"), edge("a", "missing")]
      .map(extra => ({ graph: { ...graph, edges: [...graph.edges, extra] } })) ];
  for (const raw of ["{", ...invalid.map(change => JSON.stringify({ ...saved, ...change }))]) {
    localStorage.setItem(key, raw);
    expect(loadDraft(workflow)).toEqual({ state: { status: "unreadable" } });
    expect(localStorage.getItem(key)).toBe(raw);
  }
});

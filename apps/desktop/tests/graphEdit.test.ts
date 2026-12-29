import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadDraft, saveDraft } from "../src/app/graphDraftStorage";
import { act, renderHook } from "@testing-library/react";
import { useGraphEditor } from "../src/app/useGraphEditor";
import { defaultPositions } from "../src/components/Graph";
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
      expect(Math.abs(point.x - other.x) >= 188 || Math.abs(point.y - other.y) >= 155).toBe(true);
    }
  }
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

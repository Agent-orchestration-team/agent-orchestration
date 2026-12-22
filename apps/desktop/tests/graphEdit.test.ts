import { expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGraphEditor } from "../src/app/useGraphEditor";
import { defaultPositions } from "../src/components/Graph";
import fixture from "../src/platform/browserDemo.fixture.json";
import { connectionProblem, withoutStep } from "../src/domain/graphEdit";
import type { Graph } from "../src/domain/workspace";

const edge = (source_node: string, target_node: string) => ({
  source_node, target_node, source_port: "out", target_port: "in",
});
const graph: Graph = {
  name: "test",
  nodes: ["a", "b", "c", "d"].map(id => ({ id, type: id === "d" ? "output" : "work_step", name: id })),
  edges: [edge("a", "b"), edge("b", "c")],
};

it("rejects deletion of input, output and final review at the domain boundary", () => {
  const demo = fixture.graph as Graph;
  for (const id of ["input", "output", "review"]) expect(withoutStep(demo, id)).toBe(demo);
  expect(withoutStep(demo, "summarize").nodes).toHaveLength(6);
});

it("reuses canvas props on unrelated renders and inserts into the latest draft", () => {
  const { result, rerender } = renderHook(() => useGraphEditor(graph, defaultPositions(graph)));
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
  const { result } = renderHook(() => useGraphEditor(demo, original));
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

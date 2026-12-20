import { expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGraphEditor } from "../src/app/useGraphEditor";
import { defaultPositions } from "../src/components/Graph";
import fixture from "../src/platform/browserDemo.fixture.json";
import { connectionProblem } from "../src/domain/graphEdit";
import type { Graph } from "../src/domain/workspace";

const edge = (source_node: string, target_node: string) => ({
  source_node, target_node, source_port: "out", target_port: "in",
});
const graph: Graph = {
  name: "test",
  nodes: ["a", "b", "c", "d"].map(id => ({ id, type: id === "d" ? "output" : "work_step", name: id })),
  edges: [edge("a", "b"), edge("b", "c")],
};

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

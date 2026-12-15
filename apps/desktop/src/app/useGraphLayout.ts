import { useMemo, useState } from "react";
import { defaultPositions } from "../components/Graph";
import type { Graph } from "../domain/workspace";
import type { Positions } from "./store";

const key = (taskId: string) => `agent-workspace:layout:${taskId}`;

function load(taskId: string, graph: Graph): Positions {
  const positions = defaultPositions(graph);
  try {
    const saved = JSON.parse(localStorage.getItem(key(taskId)) ?? "{}");
    for (const node of graph.nodes) {
      const point = saved?.[node.id];
      if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) positions[node.id] = { x: point.x, y: point.y };
    }
  } catch {
    // Ignore unreadable layout data and keep the computed positions.
  }
  return positions;
}

/**
 * Card positions are a per-viewer convenience. They never change the saved plan,
 * so they live in local storage and fall back to the computed layout.
 */
export function useGraphLayout(taskId: string, graph: Graph | null | undefined) {
  // Query refreshes return new objects for the same graph; key the layout on its shape.
  const signature = graph ? JSON.stringify([graph.nodes.map(node => node.id), graph.edges]) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const base = useMemo(() => (graph ? load(taskId, graph) : {}), [taskId, signature]);
  const [moved, setMoved] = useState<{ signature: string; positions: Positions }>();
  const positions = moved?.signature === signature ? moved.positions : base;
  function move(next: Positions) {
    setMoved({ signature, positions: next });
    try {
      localStorage.setItem(key(taskId), JSON.stringify(next));
    } catch {
      // Layout persistence is optional.
    }
  }
  function reset() {
    if (!graph) return;
    try {
      localStorage.removeItem(key(taskId));
    } catch {
      // Layout persistence is optional.
    }
    setMoved({ signature, positions: defaultPositions(graph) });
  }
  return { positions, move, reset };
}

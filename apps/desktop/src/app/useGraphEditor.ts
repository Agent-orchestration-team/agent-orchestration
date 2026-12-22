import { useCallback, useMemo, useState } from "react";
import { defaultPositions } from "../components/Graph";
import { connectionProblem, edgeId, newStep, withoutStep } from "../domain/graphEdit";
import type { Graph, GraphEdge, GraphNode } from "../domain/workspace";
import type { Positions } from "./store";

type Draft = { graph: Graph; positions: Positions; selected?: string };

function freePosition(positions: Positions, preferred?: Positions[string]) {
  const points = Object.values(positions);
  const available = (x: number, y: number) =>
    !points.some(point => Math.abs(point.x - x) < 205 && Math.abs(point.y - y) < 155);
  if (preferred && available(preferred.x, preferred.y)) return preferred;
  for (let i = 0; ; i++) {
    const x = 30 + (i % 3) * 235;
    const y = 25 + Math.floor(i / 3) * 172;
    if (available(x, y)) return { x, y };
  }
}

// Disconnected additions can extend one folded band into the next.
function resetDraftPositions(graph: Graph) {
  const preferred = defaultPositions(graph);
  const positions: Positions = {};
  for (const { id } of graph.nodes) positions[id] = freePosition(positions, preferred[id]);
  return positions;
}

// WorkflowPage is keyed by taskId. The copy lives only until discard or unmount.
export function useGraphEditor(original: Graph | null | undefined, positions: Positions) {
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"add" | "connect" | "replace" | "discard">();
  const edgeIndex = draft?.graph.edges.findIndex((edge, i) => `edge:${edgeId(edge, i)}` === draft.selected) ?? -1;

  function open() {
    if (!original) return;
    setDraft(draft ?? structuredClone({ graph: original, positions }));
    setEditing(true);
  }

  const add = useCallback((type: GraphNode["type"], insertAt?: number) => {
    if (!draft) return;
    const { graph, positions } = draft;
    const node = newStep(graph, type);
    const edges = [...graph.edges];
    if (insertAt !== undefined) {
      const edge = edges[insertAt];
      edges.splice(insertAt, 1,
        { ...edge, target_node: node.id, target_port: "input" },
        { ...edge, source_node: node.id, source_port: "output" },
      );
    }
    setDraft({
      graph: { ...graph, nodes: [...graph.nodes, node], edges },
      positions: { ...positions, [node.id]: freePosition(positions) },
      selected: node.id,
    });
    setDialog(undefined);
  }, [draft]);

  const connect = useCallback((edge: GraphEdge, replacing?: number) => {
    if (!draft) return;
    const problem = connectionProblem(draft.graph, edge, replacing);
    if (problem) return problem;
    const edges = [...draft.graph.edges];
    const index = replacing ?? edges.length;
    edges[index] = edge;
    setDraft({ ...draft, graph: { ...draft.graph, edges }, selected: `edge:${edgeId(edge, index)}` });
    setDialog(undefined);
  }, [draft]);

  const canvas = useMemo(() => ({ connect, insert: (index: number) => add("work_step", index) }), [connect, add]);
  const select = useCallback((selected?: string) => setDraft(current => current && { ...current, selected }), []);
  const move = useCallback((positions: Positions) => setDraft(current => current && { ...current, positions }), []);

  function remove() {
    if (!draft?.selected) return;
    const { graph, selected } = draft;
    const updated = edgeIndex === -1 ? withoutStep(graph, selected) : { ...graph, edges: graph.edges.filter((_, i) => i !== edgeIndex) };
    if (updated === graph) return;
    const next = { ...draft.positions };
    if (edgeIndex === -1) delete next[selected];
    setDraft({
      graph: updated,
      positions: next,
    });
  }

  return {
    draft, editing, dialog, setDialog, edgeIndex, open, add, remove, connect,
    finish: () => setEditing(false),
    discard() {
      setDialog(undefined);
      setEditing(false);
      setDraft(undefined);
    },
    canvas, select, move,
    reset: () => setDraft(current => current && { ...current, positions: resetDraftPositions(current.graph) }),
  };
}

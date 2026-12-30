import { useCallback, useMemo, useState } from "react";
import { cardGap, cardHeight, cardWidth, columnWidth, defaultPositions } from "../components/Graph";
import { connectionProblem, edgeId, newStep, withoutStep } from "../domain/graphEdit";
import type { Graph, GraphEdge, GraphNode, Workflow } from "../domain/workspace";
import type { Positions } from "./store";
import { useGraphHistory } from "./useGraphHistory";

/** A place for `node` that keeps clear of the cards already placed, above and below it. */
function freePosition(node: GraphNode, graph: Graph, positions: Positions, preferred?: Positions[string]) {
  const room = cardHeight(node) + cardGap;
  const cards = graph.nodes.flatMap(other => positions[other.id] ? [{ ...positions[other.id], room: cardHeight(other) + cardGap }] : []);
  const available = (x: number, y: number) =>
    !cards.some(card => Math.abs(card.x - x) < cardWidth + cardGap && card.y - y < room && y - card.y < card.room);
  if (preferred && available(preferred.x, preferred.y)) return preferred;
  for (let i = 0; ; i++) {
    const x = 30 + (i % 3) * columnWidth;
    const y = 25 + Math.floor(i / 3) * room;
    if (available(x, y)) return { x, y };
  }
}

// Disconnected additions can extend one folded band into the next.
function resetDraftPositions(graph: Graph) {
  const positions: Positions = {};
  // Connected cards come first, so an addition never takes their place.
  for (const [id, preferred] of Object.entries(defaultPositions(graph)))
    positions[id] = freePosition(graph.nodes.find(node => node.id === id)!, graph, positions, preferred);
  return positions;
}

export function useGraphEditor(taskId: string, workflow: Workflow | undefined, positions: Positions) {
  const original = workflow?.graph;
  const history = useGraphHistory(taskId, workflow);
  const { draft, setDraft, commit } = history;
  const [preview, setPreview] = useState<Positions>();
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"add" | "connect" | "replace" | "discard">();
  const edgeIndex = draft?.graph.edges.findIndex((edge, i) => `edge:${edgeId(edge, i)}` === draft.selected) ?? -1;

  function open(selected?: string) {
    if (!original) return;
    if (!draft) setDraft(structuredClone({ graph: original, positions, selected }));
    else if (selected && draft.graph.nodes.some(node => node.id === selected)) {
      setDraft({ ...draft, selected });
    }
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
    commit({
      graph: { ...graph, nodes: [...graph.nodes, node], edges },
      positions: { ...positions, [node.id]: freePosition(node, graph, positions) },
      selected: node.id,
    });
    setDialog(undefined);
  }, [draft]);

  function updateStep(field: "name" | "purpose" | "instructions", value: string, group: symbol) {
    if (!draft) return;
    const step = draft.graph.nodes.find(node => node.id === draft.selected);
    if (!step || (field !== "name" && step.type !== "work_step")) return;
    const previous = field === "name" ? step.name : step.task?.[field] ?? "";
    if (value === previous) return;
    const updated: GraphNode = field === "name"
      ? { ...step, name: value }
      : { ...step, task: { kind: "work", ...step.task, [field]: value } };
    const nodes = draft.graph.nodes.map(node => node === step ? updated : node);
    commit({ ...draft, graph: { ...draft.graph, nodes } }, { id: group, previous, value });
  }

  const connect = useCallback((edge: GraphEdge, replacing?: number, keepStep = false) => {
    if (!draft) return;
    const problem = connectionProblem(draft.graph, edge, replacing);
    if (problem) return problem;
    const edges = [...draft.graph.edges];
    const index = replacing ?? edges.length;
    edges[index] = edge;
    if (replacing === undefined || edgeId(edges[index], index) !== edgeId(draft.graph.edges[index], index))
      commit({ ...draft, graph: { ...draft.graph, edges }, selected: keepStep ? draft.selected : `edge:${edgeId(edge, index)}` });
    setDialog(undefined);
  }, [draft]);

  const canvas = useMemo(() => ({ connect, insert: (index: number) => add("work_step", index) }), [connect, add]);
  const select = useCallback((selected?: string) => setDraft(current => current && { ...current, selected }), []);

  function remove() {
    if (!draft?.selected) return;
    const { graph, selected } = draft;
    const updated = edgeIndex === -1 ? withoutStep(graph, selected) : { ...graph, edges: graph.edges.filter((_, i) => i !== edgeIndex) };
    if (updated === graph) return;
    const next = { ...draft.positions };
    if (edgeIndex === -1) delete next[selected];
    commit({ graph: updated, positions: next });
  }

  const move = useCallback((changes: Positions, dragging = false) => {
    if (!draft) return;
    const next = { ...draft.positions, ...changes };
    // React Flow emits intermediate coordinates and a final dragging:false change.
    setPreview(dragging ? next : undefined);
    if (!dragging && draft.graph.nodes.some(({ id }) =>
      next[id].x !== draft.positions[id].x || next[id].y !== draft.positions[id].y))
      commit({ ...draft, positions: next });
  }, [draft]);

  return {
    draft: draft && preview ? { ...draft, positions: preview } : draft,
    editing, dialog, setDialog, edgeIndex, open, add, remove, connect, updateStep,
    changeSource: (edge: GraphEdge, index?: number) => connect(edge, index, true),
    state: history.state, retry: history.flush,
    undo: history.undo, redo: history.redo,
    canUndo: !preview && history.canUndo, canRedo: !preview && history.canRedo,
    finish() {
      setPreview(undefined);
      history.flush();
      setEditing(false);
    },
    discard() {
      setDialog(undefined);
      if (!history.discard()) return;
      setPreview(undefined);
      setEditing(false);
    },
    canvas, select, move,
    reset: () => draft && move(resetDraftPositions(draft.graph)),
  };
}

import { memo, useEffect, useMemo, useState } from "react";
import {
  ReactFlow,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  type EdgeProps,
  type Connection,
  Handle,
  Position,
  MarkerType,
  Controls,
  type Edge,
  type NodeProps,
  type Node,
  type NodeChange,
  applyNodeChanges,
  useUpdateNodeInternals,
  useConnection,
} from "@xyflow/react";
import { GripVertical, FileInput, Sparkles, FileOutput, ShieldCheck } from "lucide-react";
import { Status, StepBadge } from "./ui";
import type { ActiveStep } from "../domain/stepProgress";
import { planNote, type StepNote } from "../domain/stepStatus";
import type { Graph as Plan, GraphNode, GraphEdge } from "../domain/workspace";
import { connectionProblem, edgeId, portNames } from "../domain/graphEdit";
import { useWorkspace } from "../app/store";
import type { Positions } from "../app/store";

type PortPlacement = { id: string; position: Position };
type StepData = {
  editing?: Plan;
  replacing?: number;
  node: GraphNode;
  status?: string;
  step?: ActiveStep;
  note: StepNote;
  index: number;
  inputs: PortPlacement[];
  outputs: PortPlacement[];
};

/** Folded left-to-right layout in bands of three columns, as in the prototype canvas. */
export function defaultPositions(graph: Plan): Positions {
  const levels = new Map<string, number>();
  for (let pass = 0; pass < graph.nodes.length; pass++)
    for (const node of graph.nodes) {
      const previous = graph.edges.filter(edge => edge.target_node === node.id);
      if (!previous.length) levels.set(node.id, 0);
      else if (previous.every(edge => levels.has(edge.source_node)))
        levels.set(node.id, Math.min(graph.nodes.length, Math.max(...previous.map(edge => levels.get(edge.source_node)!)) + 1));
    }
  const positions: Positions = {};
  const counts = new Map<number, number>();
  for (const node of graph.nodes) {
    const level = levels.get(node.id) ?? 0;
    const row = counts.get(level) ?? 0;
    const band = Math.floor(level / 3);
    const column = band % 2 === 0 ? level % 3 : 2 - (level % 3);
    positions[node.id] = { x: column * 235 + 30, y: band * 345 + row * 160 + 25 };
    counts.set(level, row + 1);
  }
  return positions;
}

/** The badge and the pill of a step. A plan has no badge, only the pill of an approval point. */
function StepMarks({ step, status, pill }: { step?: ActiveStep; status?: string; pill?: string }) {
  if (!step && !status && !pill) return null;
  return (
    <span className="step-marks">
      {step ? <StepBadge step={step} /> : status && <Status value={status} />}
      {pill && <span className="pill">{pill}</span>}
    </span>
  );
}

/** Work Step numbers count work steps only; Input and Output keep their role names. */
export function stepLabel(graph: Plan, node: GraphNode) {
  if (node.type !== "work_step") return node.type.toUpperCase();
  const index = graph.nodes.filter(item => item.type === "work_step").indexOf(node) + 1;
  return `${node.task?.kind === "final_review" ? "REVIEW" : "WORK STEP"} ${String(index).padStart(2, "0")}`;
}

export function nodeSummary(node: GraphNode) {
  return node.task?.purpose ?? (node.type === "input" ? "업무 요청과 실행 자료" : node.type === "output" ? "검토된 결과물 전달" : "");
}

function Step({ id, data, selected }: NodeProps<Node<StepData>>) {
  const updateNodeInternals = useUpdateNodeInternals();
  const start = useConnection(connection => connection.fromHandle);
  const portLayout = [...data.inputs, ...data.outputs].map(port => `${port.id}:${port.position}`).join("|");
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, portLayout, updateNodeInternals]);
  const review = data.node.task?.kind === "final_review";
  const Icon = data.node.type === "input" ? FileInput : data.node.type === "output" ? FileOutput : review ? ShieldCheck : Sparkles;
  function handles(ports: PortPlacement[], type: "source" | "target") {
    return ports.map(port => {
      const sameSide = [...data.inputs, ...data.outputs].filter(other => other.position === port.position);
      const offset = `${((sameSide.indexOf(port) + 1) / (sameSide.length + 1)) * 100}%`;
      let hint = "";
      if (start && data.editing && start.type !== type) {
        const edge = type === "source"
          ? { source_node: id, source_port: port.id, target_node: start.nodeId, target_port: start.id ?? "input" }
          : { target_node: id, target_port: port.id, source_node: start.nodeId, source_port: start.id ?? "output" };
        hint = connectionProblem(data.editing, edge, data.replacing) ? "port-blocked" : "port-ready";
      }
      return <Handle key={`${type}:${port.id}`} id={port.id} type={type} isConnectable={!!data.editing} className={hint}
        position={port.position} style={{ top: offset }} />;
    });
  }
  return (
    <div className={`graph-step ${data.node.type} ${selected ? "selected" : ""} ${data.status === "skipped" ? "skipped" : ""}`} data-status={data.step?.status}>
      <div className="step-head">
        <Icon size={15} />
        <span>{data.index ? `${review ? "REVIEW" : "WORK STEP"} ${String(data.index).padStart(2, "0")}` : data.node.type.toUpperCase()}</span>
        <GripVertical size={13} />
      </div>
      <div className="step-body">
        <strong>{data.node.name}</strong>
        <p>{data.step?.summary ?? data.note.summary ?? (nodeSummary(data.node) || (data.editing && <span className="subtle">목적을 입력하세요</span>))}</p>
        <StepMarks step={data.step} status={data.status} pill={data.note.pill} />
      </div>
      {handles(data.inputs, "target")}
      {handles(data.outputs, "source")}
    </div>
  );
}
const nodeTypes = { step: Step };
const noStatuses: Record<string, string> = {};

function InsertEdge(props: EdgeProps<Edge<{ insert: () => void; folded: boolean }>>) {
  const [path, x, y] = props.data?.folded
    ? getSmoothStepPath({ ...props, borderRadius: 16, offset: 28 })
    : getBezierPath(props);
  return (
    <>
      <BaseEdge path={path} markerEnd={props.markerEnd} style={props.style} />
      <EdgeLabelRenderer>
        <button className="icon-button nodrag nopan insert-step" aria-label="연결 사이에 작업 단계 추가"
          style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }} onClick={props.data?.insert}>+</button>
      </EdgeLabelRenderer>
    </>
  );
}
const edgeTypes = { insert: InsertEdge };

type Editing = {
  connect(edge: GraphEdge, replacing?: number): string | undefined;
  insert(index: number): void;
};

/** Memoized: a parent re-render (for example typing in an input) does not redraw the canvas. */
export const Graph = memo(function Graph({
  graph,
  positions,
  statuses = noStatuses,
  steps,
  notes,
  running = false,
  selected,
  onSelect,
  onMove,
  list = false,
  editor,
}: {
  editor?: Editing;
  graph: Plan;
  positions: Positions;
  statuses?: Record<string, string>;
  steps?: ActiveStep[];
  /** What a run record says about each step. Without it the cards show the plan. */
  notes?: Record<string, StepNote>;
  running?: boolean;
  selected?: string;
  onSelect(id?: string): void;
  onMove?(positions: Positions, dragging?: boolean): void;
  list?: boolean;
}) {
  // Nodes are rebuilt from props, so keep React Flow's measured sizes here; a node
  // without `measured` counts as uninitialized and cannot be dragged (error 015).
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [replacing, setReplacing] = useState<number>();
  const nodes = useMemo(() => {
    // Input and Output receive no events and never count toward work-step progress.
    function displayStep(node: GraphNode): ActiveStep | undefined {
      if (!steps) return undefined;
      if (node.type === "work_step") return steps.find(step => step.id === node.id);
      if (statuses[node.id]) return undefined;
      return { id: node.id, name: node.name, review: false, status: node.type === "input" ? "Completed" : "Pending" };
    }
    let work = 0;
    return graph.nodes.map(node => {
      const position = positions[node.id] ?? { x: 100, y: 100 };
      // Face the connected column. Equal-column branches route along the right side,
      // leaving intermediate cards clear in the folded default layout.
      function ports(type: "input" | "output"): PortPlacement[] {
        const names = portNames(graph, node, type, !!editor);
        return names.map(port => {
          const neighbours = graph.edges
            .filter(edge =>
              type === "input"
                ? edge.target_node === node.id && edge.target_port === port
                : edge.source_node === node.id && edge.source_port === port,
            )
            .map(edge => positions[type === "input" ? edge.source_node : edge.target_node])
            .filter(point => !!point);
          if (!neighbours.length) return { id: port, position: type === "input" ? Position.Left : Position.Right };
          const dx = neighbours.reduce((sum, point) => sum + point.x - position.x, 0) / neighbours.length;
          return { id: port, position: dx <= -188 ? Position.Left : Position.Right };
        });
      }
      return {
        id: node.id,
        type: "step",
        position,
        measured: sizes[node.id],
        selected: selected === node.id,
        data: {
          editing: editor ? graph : undefined,
          replacing,
          node,
          index: node.type === "work_step" ? ++work : 0,
          status: statuses[node.id],
          step: displayStep(node),
          note: notes?.[node.id] ?? planNote(node),
          inputs: ports("input"),
          outputs: ports("output"),
        },
      };
    });
  }, [graph, positions, statuses, steps, notes, selected, sizes, editor, replacing]);
  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge, index) => {
        const id = edgeId(edge, index);
        const isSelected = selected === `edge:${id}`;
        const color = isSelected ? "#7350a6" : "#aaa39a";
        const sourceSide = nodes.find(node => node.id === edge.source_node)?.data.outputs.find(port => port.id === edge.source_port)?.position;
        const targetSide = nodes.find(node => node.id === edge.target_node)?.data.inputs.find(port => port.id === edge.target_port)?.position;
        // Same-side ports need an outside lane to clear other cards in that column.
        const sameSide = sourceSide !== undefined && sourceSide === targetSide;
        return {
          id,
          source: edge.source_node,
          sourceHandle: edge.source_port,
          target: edge.target_node,
          targetHandle: edge.target_port,
          type: editor && isSelected ? "insert" : sameSide ? "smoothstep" : "default",
          data: editor && isSelected ? { insert: () => editor.insert(index), folded: sameSide } : undefined,
          pathOptions: sameSide ? { borderRadius: 16, offset: 28 } : { curvature: 0.25 },
          animated: steps?.some(step => step.id === edge.target_node && step.status === "Running") ?? running,
          selected: isSelected,
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 22, height: 22, markerUnits: "userSpaceOnUse" },
          style: {
            stroke: color,
            strokeWidth: isSelected ? 2.25 : 1.75,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            vectorEffect: "non-scaling-stroke",
          },
        };
      }),
    [graph.edges, nodes, selected, steps, running, editor],
  );
  if (list)
    return (
      <div className="step-list">
        {graph.nodes.map((node, i) => {
          const { step, note, status } = nodes[i].data;
          return (
            <button key={node.id} className={`list-step ${selected === node.id ? "active" : ""}`} onClick={() => onSelect(node.id)}>
              <span className="step-index">{String(i + 1).padStart(2, "0")}</span>
              <div>
                <strong>{node.name}</strong>
                <p>{step?.summary ?? note.summary ?? (nodeSummary(node) || stepLabel(graph, node))}</p>
              </div>
              <StepMarks step={step} status={status} pill={note.pill} />
            </button>
          );
        })}
        {editor && graph.edges.map((edge, i) => {
          const id = `edge:${edgeId(edge, i)}`;
          const name = (id: string) => graph.nodes.find(node => node.id === id)?.name;
          return (
            <button key={id} className={`list-step ${selected === id ? "active" : ""}`} onClick={() => onSelect(id)}>
              {name(edge.source_node)} · {edge.source_port} → {name(edge.target_node)} · {edge.target_port}
            </button>
          );
        })}
      </div>
    );
  function connect(connection: Connection, replacing?: number) {
    const problem = editor?.connect({
      source_node: connection.source, source_port: connection.sourceHandle ?? "output",
      target_node: connection.target, target_port: connection.targetHandle ?? "input",
    }, replacing);
    if (problem) useWorkspace.getState().notify(problem);
  }
  const change = (changes: NodeChange[]) => {
    const selection = changes.find(item => item.type === "select" && item.selected);
    if (editor && selection?.type === "select") onSelect(selection.id);
    const measured = changes.flatMap(item => (item.type === "dimensions" && item.dimensions ? [[item.id, item.dimensions] as const] : []));
    if (measured.length)
      setSizes(current =>
        measured.some(([id, size]) => current[id]?.width !== size.width || current[id]?.height !== size.height)
          ? { ...current, ...Object.fromEntries(measured) }
          : current,
      );
    if (!onMove) return;
    const moved = applyNodeChanges(changes, nodes);
    const next = { ...positions };
    for (const node of moved) next[node.id] = node.position;
    if (changes.some(item => item.type === "position"))
      onMove(next, changes.some(item => item.type === "position" && item.dragging));
  };
  return (
    <ReactFlow
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      fitView
      fitViewOptions={{ padding: 0.15, maxZoom: 0.88 }}
      minZoom={0.2}
      maxZoom={1.6}
      nodesDraggable={Boolean(onMove)}
      nodesConnectable={!!editor}
      edgesReconnectable={!!editor}
      onConnect={editor ? connection => connect(connection) : undefined}
      onReconnectStart={editor ? (_, old) => setReplacing(edges.findIndex(edge => edge.id === old.id)) : undefined}
      onReconnectEnd={editor ? () => setReplacing(undefined) : undefined}
      onReconnect={editor ? (old, connection) => connect(connection, edges.findIndex(edge => edge.id === old.id)) : undefined}
      onEdgesChange={editor ? changes => {
        const selection = changes.find(item => item.type === "select" && item.selected);
        if (selection?.type === "select") onSelect(`edge:${selection.id}`);
      } : undefined}
      onNodesChange={change}
      onNodeClick={(_event, node) => onSelect(node.id)}
      onPaneClick={() => onSelect(undefined)}
      onEdgeClick={(_event, edge) => onSelect(`edge:${edge.id}`)}
      deleteKeyCode={null}
      proOptions={{ hideAttribution: true }}
    >
      <Controls showInteractive={false} />
    </ReactFlow>
  );
});

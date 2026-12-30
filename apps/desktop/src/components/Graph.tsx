import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  type Edge,
  type NodeProps,
  type Node,
  type NodeChange,
  applyNodeChanges,
  useUpdateNodeInternals,
  useConnection,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useStoreApi,
  type ReactFlowState,
} from "@xyflow/react";
import { GripVertical, FileInput, Sparkles, FileOutput, Maximize, Minus, Plus, ShieldCheck } from "lucide-react";
import { Status, StepBadge } from "./ui";
import type { ActiveStep } from "../domain/stepProgress";
import { isApprovalPoint, planNote, type StepNote } from "../domain/stepStatus";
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

/** The width of a card, as in .graph-step in styles.css. */
export const cardWidth = 216;

/** The room for a name in a card. */
const nameWidth = 190;
/** The widest space measured is 5.13px. The letters below are counted wide enough to cover the rest. */
const spaceWidth = 5;
/**
 * No letter is wider than this at 15px in any font measured (docs/validation/workflow-bar.md), so a
 * name is counted with a line too many rather than too few. The first match counts.
 */
const letterWidths: [RegExp, number][] = [
  [/[a-ln-vx-z0-9\u200b-\u200d\ufe0f]/, 11],
  [/[mwW@]/, 17.1],
  [/[ -$&-~·가-힣ㄱ-ㆎᄀ-ᇿ]/, 15],
  [/[‐-—‘-…\u3000-\u301f\uff01-\uffe6\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u, 17],
  [/[%\u00a0-\u052f\u1e00-\u2027\u202a-\u2bff\p{Script=Latin}\p{Extended_Pictographic}\p{Emoji}]/u, 28],
  [/\p{Script=Cuneiform}/u, 70],
  [/\ufdfd/, 98],
  // WebKit starts a new line after these.
  [/[\u2028\u2029]/, nameWidth],
];
const letterWidth = (letter: string) => letterWidths.find(([letters]) => letters.test(letter))?.[1] ?? 42;
/** Marks and joined emoji stay with their letter. */
const graphemes = new Intl.Segmenter("ko", { granularity: "grapheme" });

/** Letters that no engine separates inside a word. */
const joined = /^[\p{N}\p{M}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
/** Where a line may end inside a word. Chromium ends one after a hyphen or a middle dot, WebKit does not. */
const mayBreak = (left: string, right: string) =>
  /^[!-~]{2}$/.test(left + right) ? /[-?|/]/.test(left) || /[(<[{]/.test(right) : !joined.test(left + right);

/**
 * How many lines a name takes at most. Names wrap between words, and a word longer than the line is broken.
 * Chromium also breaks a shorter word after a hyphen. That fills the line before and never adds one, so it is not counted.
 */
function nameLines(name: string) {
  let lines = 1;
  let used = 0;
  // Other spaces, such as the no-break space, are letters of a word.
  for (const word of name.split(/[ \t\n\r\f]+/)) {
    const letters = Array.from(graphemes.segment(word), part => part.segment);
    const widths = letters.map(letter => [...letter].reduce((sum, part) => sum + letterWidth(part), 0));
    const width = widths.reduce((sum, letter) => sum + letter, 0);
    if (used && used + spaceWidth + width > nameWidth) {
      lines++;
      used = 0;
    }
    used += (used && spaceWidth) + width;
    if (used <= nameWidth) continue;
    // The word has a line of its own and does not fit. Which breaks an engine takes differs, so each line
    // ends as early as it can: at the first break the line before did not reach, or else when it is full.
    used = 0;
    let reached = 0;
    let next = 0;
    for (let i = 0; i < letters.length; i++) {
      if (!next && i > reached && mayBreak(letters[i - 1], letters[i])) next = i;
      if (used && used + widths[i] > nameWidth) {
        reached = i;
        lines++;
        used = 0;
        i = (next || i) - 1;
        next = 0;
      } else used += widths[i];
    }
  }
  return lines;
}

/**
 * The tallest a card gets on any screen, from the .graph-step sizes in styles.css: two lines of
 * purpose and a row of badges once it runs. The badges take a second row when an approval pill or
 * the one for partial input joins them.
 */
export function cardHeight(node: GraphNode) {
  const twoRows = isApprovalPoint(node) || node.task?.partial_input === true;
  return 126 + nameLines(node.name) * 20 + (twoRows ? 26 : 0);
}

/** The least room between two cards of a column. */
export const cardGap = 20;
/** From one column to the next. */
export const columnWidth = 254;
/** What a band adds below its last card and cardGap. */
const bandGap = 22;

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
  const linked = (node: GraphNode) => graph.edges.some(edge => edge.source_node === node.id || edge.target_node === node.id);
  const cards: { id: string; level: number; offset: number }[] = [];
  const stacks = new Map<number, number>();
  const bandHeights: number[] = [];
  // Steps not connected yet go below their column and leave the bands of the plan where they are.
  for (const node of [...graph.nodes.filter(linked), ...graph.nodes.filter(node => !linked(node))]) {
    const level = levels.get(node.id) ?? 0;
    const band = Math.floor(level / 3);
    const offset = stacks.get(level) ?? 0;
    const end = offset + cardHeight(node) + cardGap;
    cards.push({ id: node.id, level, offset });
    stacks.set(level, end);
    if (linked(node)) bandHeights[band] = Math.max(bandHeights[band] ?? 0, end + bandGap);
  }
  const positions: Positions = {};
  for (const { id, level, offset } of cards) {
    const band = Math.floor(level / 3);
    const column = band % 2 === 0 ? level % 3 : 2 - (level % 3);
    const top = bandHeights.slice(0, band).reduce((sum, height) => sum + height, 25);
    positions[id] = { x: column * columnWidth + 30, y: top + offset };
  }
  return positions;
}

/**
 * Where the canvas starts (UI spec 2.4): between 0.75 and 1, from the top-left card. A plan taller than
 * the window is not shrunk for its height below 0.88; it continues below, and the fit button shows all of it.
 */
export function startViewport(plan: { x: number; y: number; width: number; height: number }, width: number, height: number) {
  const across = width / 1.15 / plan.width;
  const whole = Math.min(across, height / 1.15 / plan.height);
  const zoom = Math.min(1, Math.max(0.75, Math.min(0.88, across), whole));
  const start = (space: number, from: number, length: number) => Math.max(12, (space - length * zoom) / 2) - from * zoom;
  return { x: start(width, plan.x, plan.width), y: start(height, plan.y, plan.height), zoom };
}

/** Sets the first view once, before the measured cards are painted. */
function StartView() {
  const ready = useNodesInitialized();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const { getNodes, getNodesBounds, setViewport } = useReactFlow();
  const done = useRef(false);
  useLayoutEffect(() => {
    if (done.current || !ready || !width || !height) return;
    done.current = true;
    void setViewport(startViewport(getNodesBounds(getNodes()), width, height));
  }, [ready, width, height, getNodes, getNodesBounds, setViewport]);
  return null;
}

/** Where the canvas has to be, at the zoom it has, for this card to be in view. It moves no further than needed. */
function viewWith(card: { x: number; y: number; width: number; height: number }, { width, height, transform: [x, y, zoom] }: ReactFlowState) {
  const into = (from: number, length: number, at: number, space: number) => {
    const start = at + from * zoom;
    return at + Math.max(12, Math.min(start, space - 12 - length * zoom)) - start;
  };
  return { x: into(card.x, card.width, x, width), y: into(card.y, card.height, y, height), zoom };
}

/** Calls `show` when the selected step was not in the plan before: it was just added. */
function useAddedStep(graph: Plan, selected: string | undefined, show: (added: GraphNode) => void) {
  const known = useRef(graph.nodes);
  useLayoutEffect(() => {
    const before = known.current;
    known.current = graph.nodes;
    const added = graph.nodes.find(node => node.id === selected);
    if (added && !before.some(node => node.id === added.id)) show(added);
  });
}

/** Moves the canvas, at the zoom it has, so that a step just added to the draft is in view. */
function ShowAdded({ graph, positions, selected }: { graph: Plan; positions: Positions; selected?: string }) {
  const store = useStoreApi();
  const { setViewport } = useReactFlow();
  useAddedStep(graph, selected, added => {
    void setViewport(viewWith({ ...positions[added.id], width: cardWidth, height: cardHeight(added) }, store.getState()));
  });
  return null;
}

/**
 * Brings the card that the keyboard reaches into view with its focus ring. React Flow does this only for
 * a card that is wholly outside (autoPanOnNodeFocus, off here), not for one cut off by the panel.
 */
function ShowFocused() {
  const store = useStoreApi();
  const { setViewport } = useReactFlow();
  const canvas = useStore(state => state.domNode);
  useEffect(() => {
    function show({ target }: FocusEvent) {
      // A card pressed with the mouse stays under the pointer.
      if (!(target instanceof HTMLElement) || !target.matches(".react-flow__node:focus-visible")) return;
      const state = store.getState();
      const card = state.nodeLookup.get(target.dataset.id ?? "");
      if (!card?.measured.width || !card.measured.height) return;
      void setViewport(viewWith({ ...card.internals.positionAbsolute, width: card.measured.width, height: card.measured.height }, state));
    }
    canvas?.addEventListener("focusin", show);
    return () => canvas?.removeEventListener("focusin", show);
  }, [canvas, store, setViewport]);
  return null;
}

function ZoomButtons() {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const largest = useStore(state => state.transform[2] >= state.maxZoom);
  const smallest = useStore(state => state.transform[2] <= state.minZoom);
  return (
    <>
      <button className="icon-button" aria-label="확대" title="확대" disabled={largest} onClick={() => void zoomIn()}>
        <Plus size={15} />
      </button>
      <button className="icon-button" aria-label="축소" title="축소" disabled={smallest} onClick={() => void zoomOut()}>
        <Minus size={15} />
      </button>
      <button className="icon-button" aria-label="모두 보기" title="모두 보기" onClick={() => void fitView()}>
        <Maximize size={14} />
      </button>
    </>
  );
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
        <button className="icon-button nodrag nopan insert-step" aria-label="연결 사이에 작업 단계 추가" title="연결 사이에 작업 단계 추가"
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
  tools,
}: {
  editor?: Editing;
  /** Where the zoom buttons go: a place outside the canvas, so that they never cover a card. */
  tools?: HTMLElement | null;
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
          return { id: port, position: dx <= -cardWidth ? Position.Left : Position.Right };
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
  const rows = useRef<HTMLDivElement>(null);
  useAddedStep(graph, list && editor ? selected : undefined, () => rows.current?.querySelector(".active")?.scrollIntoView?.({ block: "nearest" }));
  if (list)
    return (
      <div className="step-list" ref={rows}>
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
      autoPanOnNodeFocus={false}
      proOptions={{ hideAttribution: true }}
    >
      <StartView />
      <ShowFocused />
      {editor && <ShowAdded graph={graph} positions={positions} selected={selected} />}
      {tools && createPortal(<ZoomButtons />, tools)}
    </ReactFlow>
  );
});

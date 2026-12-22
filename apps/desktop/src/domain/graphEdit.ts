import type { Graph, GraphEdge, GraphNode } from "./workspace";

export function edgeId(edge: GraphEdge, index: number) {
  return `${edge.source_node}:${edge.source_port}>${edge.target_node}:${edge.target_port}:${index}`;
}

export function canRemoveStep(node: GraphNode) {
  return node.type === "work_step" && node.task?.kind !== "final_review";
}

function canSend(node: GraphNode) {
  return node.type !== "output";
}

// Use the same ports for canvas handles and keyboard connection choices.
export function portNames(graph: Graph, node: GraphNode, type: "input" | "output", editing: boolean) {
  if (editing && type === "output" && !canSend(node)) return [];
  const declared = (type === "input" ? node.input_ports : node.output_ports)?.map(port => port.name) ?? [];
  const linked = graph.edges
    .filter(edge => (type === "input" ? edge.target_node : edge.source_node) === node.id)
    .map(edge => (type === "input" ? edge.target_port : edge.source_port));
  const names = [...new Set([...declared, ...linked])];
  if (editing && !names.length && type !== node.type) names.push(type);
  return names;
}

export function connectionProblem(graph: Graph, edge: GraphEdge, replacing?: number) {
  const { source_node: source, target_node: target } = edge;
  const from = graph.nodes.find(node => node.id === source);
  if (!from || !graph.nodes.some(node => node.id === target)) return "연결할 단계를 선택하세요.";
  if (source === target) return "자기 자신에게 연결할 수 없습니다.";
  if (!canSend(from)) return "Output에서 나가는 연결을 만들 수 없습니다.";
  const edges = graph.edges.filter((_, i) => i !== replacing);
  if (edges.some(item => item.source_node === source && item.target_node === target &&
    item.source_port === edge.source_port && item.target_port === edge.target_port))
    return "이미 같은 연결이 있습니다.";

  const pending = [target];
  const seen = new Set<string>();
  while (pending.length) {
    const current = pending.pop()!;
    if (current === source) return "순환하는 연결을 만들 수 없습니다.";
    if (seen.has(current)) continue;
    seen.add(current);
    for (const item of edges) if (item.source_node === current) pending.push(item.target_node);
  }
}

export function newStep(graph: Graph, type: GraphNode["type"]): GraphNode {
  let number = graph.nodes.length + 1;
  while (graph.nodes.some(node => node.id === `draft-${number}`)) number++;
  return {
    id: `draft-${number}`,
    type,
    name: { input: "새 입력", work_step: "새 작업 단계", output: "새 출력" }[type],
    input_ports: type === "input" ? [] : [{ name: "input" }],
    output_ports: type === "output" ? [] : [{ name: "output" }],
  };
}

export function withoutStep(graph: Graph, id: string): Graph {
  const node = graph.nodes.find(item => item.id === id);
  if (!node || !canRemoveStep(node)) return graph;
  return {
    ...graph,
    nodes: graph.nodes.filter(node => node.id !== id),
    edges: graph.edges.filter(edge => edge.source_node !== id && edge.target_node !== id),
  };
}

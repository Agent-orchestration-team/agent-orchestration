// Deterministic repairs for slips seen in real model output, each with only one possible reading. Fixing them here saves a
// model call (and, for pattern requests, the time limit). Every fix is recorded, and the result is validated again; a
// fix is kept only when the whole draft then passes.
//
// 1. An edge points at an input port that the target node never declared, while the source port exists: the port is
//    added, copied from the source port (including whether it is required).
// 2. A node's type repeats its task kind ("final_review" or "work") instead of "work_step": the type is corrected.
// 3. A requirement_ref quotes an intent assumption, not a requirement: the ref is dropped. The intent is never changed,
//    so the user's conditions stay exactly as stated.
// 4. The model adds a top-level note of its own (for example "revision_notes" during a repair): the key is dropped.
type Port = { name: string; type: string; description?: string; required?: boolean; fields?: unknown[] };
type Node = { id: string; type: string; input_ports?: Port[]; output_ports?: Port[]; task?: { kind?: unknown; requirement_refs?: unknown } | null };
type Edge = { source_node: string; source_port: string; target_node: string; target_port: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const TOP_LEVEL = new Set(['schema_version', 'status', 'intent', 'questions', 'workflow']);

export function addMissingInputPorts(candidate: unknown): { value: unknown; added: string[] } {
  if (!isObject(candidate) || !isObject(candidate.workflow)) return { value: candidate, added: [] };
  const { nodes, edges } = candidate.workflow as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return { value: candidate, added: [] };
  const value = structuredClone(candidate) as { workflow: { nodes: Node[]; edges: Edge[] } };
  const byId = new Map(value.workflow.nodes.filter(isObject).map(n => [n.id, n]));
  const added: string[] = [];
  for (const e of value.workflow.edges) {
    if (!isObject(e)) continue;
    const source = byId.get(e.source_node), target = byId.get(e.target_node);
    if (!source || !target || target.type === 'input' || !Array.isArray(target.input_ports)) continue;
    const from = source.output_ports?.find(p => isObject(p) && p.name === e.source_port);
    if (!from || typeof e.target_port !== 'string' || target.input_ports.some(p => isObject(p) && p.name === e.target_port)) continue;
    // An optional source (supplementary context the user may leave out) stays optional at every step that receives it.
    target.input_ports.push({ ...structuredClone(from), name: e.target_port, required: from.required !== false });
    added.push(`${target.id}.input_ports.${e.target_port}`);
  }
  return { value: added.length ? value : candidate, added };
}

/** Applies every deterministic repair; `changes` is empty (and `value` the original) when nothing applied. */
export function localRepair(candidate: unknown): { value: unknown; changes: string[] } {
  if (!isObject(candidate)) return { value: candidate, changes: [] };
  const value = structuredClone(candidate) as Record<string, unknown>;
  const changes: string[] = [];
  for (const key of Object.keys(value)) if (!TOP_LEVEL.has(key)) { delete value[key]; changes.push(`removed.${key}`); }
  const intent = isObject(value.intent) ? value.intent : null;
  const requirements: unknown[] = Array.isArray(intent?.requirements) ? intent.requirements : [];
  const assumptions: unknown[] = Array.isArray(intent?.assumptions) ? intent.assumptions : [];
  const nodes = isObject(value.workflow) && Array.isArray(value.workflow.nodes) ? (value.workflow.nodes as unknown[]).filter(isObject) as unknown as Node[] : [];
  for (const n of nodes) {
    const task = isObject(n.task) ? n.task : null;
    if (task && (n.type === 'final_review' || n.type === 'work') && n.type === task.kind) { n.type = 'work_step'; changes.push(`${n.id}.type`); }
    if (task && Array.isArray(task.requirement_refs)) {
      const refs: unknown[] = task.requirement_refs;
      const kept = refs.filter(r => requirements.includes(r) || !assumptions.includes(r));
      if (kept.length < refs.length) { task.requirement_refs = kept; changes.push(`${n.id}.requirement_refs`); }
    }
  }
  const ports = addMissingInputPorts(value);
  changes.push(...ports.added);
  return changes.length ? { value: ports.value, changes } : { value: candidate, changes };
}

/**
 * Inputs are declared by edges (prompt 0.1.8+): a work step or Output may leave input_ports empty, and any port an edge
 * names but the node does not list is copied from the edge's source output port under the target_port name. This is
 * the format, not a repair: it runs before validation and is not counted as one. Ports the model did list are kept.
 */
export function fillInputPortsFromEdges(candidate: unknown): { value: unknown; filled: string[] } {
  const { value, added } = addMissingInputPorts(candidate);
  return { value, filled: added };
}

/** For a repair request: drop input ports that the edges will fill again, so the model is not shown them to copy. */
export function compactInputPorts(candidate: unknown): unknown {
  if (!isObject(candidate) || !isObject(candidate.workflow)) return candidate;
  const { nodes, edges } = candidate.workflow as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(nodes) || !Array.isArray(edges)) return candidate;
  const value = structuredClone(candidate) as { workflow: { nodes: Node[]; edges: Edge[] } };
  const byId = new Map(value.workflow.nodes.filter(isObject).map(n => [n.id, n]));
  for (const n of value.workflow.nodes) {
    if (!isObject(n) || n.type === 'input' || !Array.isArray(n.input_ports)) continue;
    n.input_ports = n.input_ports.filter(p => !value.workflow.edges.some(e => isObject(e) && e.target_node === n.id && e.target_port === p.name &&
      byId.get(e.source_node)?.output_ports?.some(o => isObject(o) && o.name === e.source_port && o.type === p.type && JSON.stringify(o.fields ?? []) === JSON.stringify(p.fields ?? []))));
  }
  return value;
}

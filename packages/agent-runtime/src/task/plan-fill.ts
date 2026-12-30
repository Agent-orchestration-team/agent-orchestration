import type { DraftResponse } from '../generator/schema.js';

// Fills the gaps of a plan being edited from the saved plan (contract 3.13 「고치던 계획의 빈 곳 채우기」). Saving an edit (KAN-98) and
// revising by words (KAN-101) share it. No model call, no check: what is still wrong afterwards is left for validateDraft.
type Intent = DraftResponse['intent'];
type Edge = NonNullable<DraftResponse['workflow']>['edges'][number];
type Fields = Record<string, unknown>;
type SentPort = Fields & { name: string };
type SentNode = Fields & { id: string; type: string; input_ports?: SentPort[]; output_ports?: SentPort[]; task?: Fields | null };
/** The plan as the screen holds it: fields it never received are absent, fields it does not know are kept. */
export interface SentPlan { workflow: { name?: string; nodes: SentNode[]; edges: Edge[] }; intent?: Partial<Intent>; droppedRequirements?: string[] }
/** The saved plan in use (readSavedPlan). */
export interface BasePlan { response: { intent: Intent; workflow: unknown }; droppedRequirements: string[] }
/** A field an added step or port came without. port: null for a field of the step or its task. */
export interface MissingField { node_id: string; port: { direction: 'input' | 'output'; name: string } | null; field: string }
export interface FilledPlan { workflow: { name: string; nodes: SentNode[]; edges: Edge[] }; intent: Intent; droppedRequirements: string[] }

const NODE_FIELDS = ['name', 'input_ports', 'output_ports', 'task'];
const PORT_FIELDS = ['type', 'description', 'required', 'fields'];
// hitl_policy and hitl_reason are left out: a step without them simply does not ask.
const TASK_FIELDS = ['kind', 'purpose', 'instructions', 'completion_criteria', 'rationale', 'prerequisites', 'required_tools', 'missing_capabilities', 'requirement_refs', 'partial_input'];
const SIDES = [['input', 'input_ports'], ['output', 'output_ports']] as const;

function fillTask(sent: Fields, saved: Fields): Fields {
  const task = { ...saved, ...sent };
  // The reason belongs to a step that asks: the saved one is not put back on a step whose approval was turned off.
  if (!Object.hasOwn(sent, 'hitl_reason') && task.hitl_policy !== 'before_run') delete task.hitl_reason;
  return task;
}

/**
 * Rules 1-4: takes the saved value of every field that was not sent. Steps pair by ID and type, ports by direction and name
 * within a paired step. What has no pair was added by hand: it stays as sent and `missing` lists what it lacks.
 */
export function fillBlanks(sent: SentPlan, base: BasePlan): { plan: FilledPlan; missing: MissingField[] } {
  const saved = base.response.workflow as FilledPlan['workflow'], missing: MissingField[] = [];
  const lacks = (value: Fields, fields: string[], node_id: string, port: MissingField['port'] = null) => {
    for (const field of fields) if (!Object.hasOwn(value, field)) missing.push({ node_id, port, field });
  };
  const nodes = sent.workflow.nodes.map(node => {
    const pair = saved.nodes.find(n => n.id === node.id && n.type === node.type);
    const filled: SentNode = { ...pair, ...node };
    if (pair?.task && node.task) filled.task = fillTask(node.task, pair.task);
    if (!pair) {
      lacks(node, NODE_FIELDS, node.id);
      if (node.task) lacks(node.task, TASK_FIELDS, node.id);
    }
    for (const [direction, key] of SIDES) {
      const ports = node[key];
      if (!ports) continue;
      filled[key] = ports.map(port => {
        const same = pair?.[key]?.find(p => p.name === port.name);
        if (!same) lacks(port, PORT_FIELDS, node.id, { direction, name: port.name });
        return { ...same, ...port };
      });
    }
    return filled;
  });
  return { missing, plan: { workflow: { ...saved, ...sent.workflow, nodes }, intent: { ...base.response.intent, ...sent.intent },
    droppedRequirements: sent.droppedRequirements ?? base.droppedRequirements } };
}

/**
 * Rules 5-7, which change the plan: a requirement no work step carries any more is dropped (from the final review too) and
 * kept in droppedRequirements; one that is a requirement again leaves that list; partial_input is turned off where fewer
 * than two work steps are left before the step.
 */
export function settlePlan(plan: FilledPlan): FilledPlan {
  const { nodes, edges } = plan.workflow;
  const refs = (node: SentNode) => Array.isArray(node.task?.requirement_refs) ? node.task.requirement_refs as string[] : [];
  const carried = new Set(nodes.filter(n => n.task?.kind === 'work').flatMap(refs));
  const dropped = plan.intent.requirements.filter(r => !carried.has(r));
  const requirements = plan.intent.requirements.filter(r => carried.has(r));
  const work = new Set(nodes.filter(n => n.type === 'work_step').map(n => n.id));
  const settled = nodes.map(node => {
    if (!node.task) return node;
    const before = new Set(edges.filter(e => e.target_node === node.id && work.has(e.source_node)).map(e => e.source_node));
    return { ...node, task: { ...node.task,
      ...(refs(node).some(r => dropped.includes(r)) ? { requirement_refs: refs(node).filter(r => !dropped.includes(r)) } : {}),
      ...(node.task.partial_input === true && before.size < 2 ? { partial_input: false } : {}) } };
  });
  return { workflow: { ...plan.workflow, nodes: settled }, intent: { ...plan.intent, requirements },
    droppedRequirements: [...new Set([...plan.droppedRequirements, ...dropped])].filter(r => !requirements.includes(r)) };
}

/** Rules 1-7 in order. */
export function completePlan(sent: SentPlan, base: BasePlan): { plan: FilledPlan; missing: MissingField[] } {
  const { plan, missing } = fillBlanks(sent, base);
  return { plan: settlePlan(plan), missing };
}

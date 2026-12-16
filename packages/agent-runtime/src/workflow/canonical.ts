// Canonical Workflow Schema draft (GitBook 16.1), proposed by Agent/AI for the joint review with Runtime Lead and
// Core/Platform. It holds the user-editable definition only: no run state and no LangGraph fields (GitBook 18.3).
// The generator keeps its own draft format (reasons, references, completion criteria); draftToCanonical maps it here.
import { z } from 'zod';
import { referenceOf } from 'agent-ai-execution';
import { DraftResponseSchema, GeneratorRequestSchema, type DraftResponse } from '../generator/schema.js';
import { AgentError } from '../types.js';

export const CANONICAL_SCHEMA_VERSION = 'canonical-0.1-draft';
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const text = z.string().trim().min(1).max(4000);
const Field = z.object({ name: id, type: z.enum(['text', 'number', 'boolean']), required: z.boolean() }).strict();
/** GitBook 12.3: Text, File, URL, Structured Data. Structured data says whether it is one object or a table of rows. */
export const CanonicalPort = z.object({
  name: id, type: z.enum(['text', 'file', 'url', 'structured_data']), description: z.string().max(4000), required: z.boolean(),
  shape: z.enum(['object', 'table']).optional(), fields: z.array(Field).max(30).optional(),
}).strict().superRefine((p, ctx) => {
  const structured = p.type === 'structured_data';
  if (structured !== (p.shape !== undefined) || structured !== !!p.fields?.length)
    ctx.addIssue({ code: 'custom', message: 'structured_data만 shape와 1개 이상의 fields를 가집니다.' });
});
const ports = z.array(CanonicalPort).max(30);
/** HITL is a step policy, not a node (GitBook 12.6, 17.4). before: approve the step before it runs; after: the user reviews its result. */
export const HitlPolicy = z.object({ before: z.enum(['none', 'approve']), after: z.enum(['none', 'review']) }).strict();
const InputNode = z.object({ id, type: z.literal('input'), name: text, output_ports: ports.min(1) }).strict();
const OutputNode = z.object({ id, type: z.literal('output'), name: text, input_ports: ports.min(1) }).strict();
const WorkStepNode = z.object({
  id, type: z.literal('work_step'), name: text,
  /** One prompt (GitBook 12.2). System context, tools and earlier outputs are assembled by the Runtime. */
  prompt: z.string().trim().min(1).max(8000),
  execution_mode: z.enum(['auto', 'model', 'agent']),
  model_config: z.object({ provider: z.string().min(1).max(32).optional(), model: z.string().min(1).max(100).optional() }).strict().nullable(),
  agent_config: z.object({
    role: z.enum(['planner', 'writer', 'reviewer']).optional(),
    max_model_calls: z.number().int().min(1).max(10).optional(), max_tool_calls: z.number().int().min(0).max(20).optional(),
  }).strict().nullable(),
  tools: z.array(id).max(20),
  hitl_policy: HitlPolicy,
  input_ports: ports.min(1), output_ports: ports.min(1),
  output_persistence: z.enum(['temporary', 'artifact']),
}).strict();
export const CanonicalNode = z.discriminatedUnion('type', [InputNode, WorkStepNode, OutputNode]);
/** Edge = data transfer + execution dependency (GitBook 12.3). optional: the target may run with partial input (GitBook 12.6). */
export const CanonicalEdge = z.object({ id, source_node: id, source_port: id, target_node: id, target_port: id, dependency: z.enum(['required', 'optional']) }).strict();

export const CanonicalWorkflowSchema = z.object({
  schema_version: z.literal(CANONICAL_SCHEMA_VERSION),
  id, name: text, description: z.string().max(4000),
  origin: z.enum(['guidance', 'generated', 'custom']), lifecycle: z.enum(['temporary', 'saved']),
  nodes: z.array(CanonicalNode).min(3).max(60), edges: z.array(CanonicalEdge).max(300),
  metadata: z.record(z.string(), z.unknown()),
}).strict().superRefine((w, ctx) => {
  const bad = (message: string, path: (string | number)[] = []) => ctx.addIssue({ code: 'custom', message, path });
  const byId = new Map(w.nodes.map(n => [n.id, n]));
  if (byId.size !== w.nodes.length) bad('Node ID가 중복되었습니다.', ['nodes']);
  if (new Set(w.edges.map(e => e.id)).size !== w.edges.length) bad('Edge ID가 중복되었습니다.', ['edges']);
  if (!w.nodes.some(n => n.type === 'input') || !w.nodes.some(n => n.type === 'output')) bad('Input과 Output Node가 각각 1개 이상 필요합니다.', ['nodes']);
  const outs = (n: z.infer<typeof CanonicalNode>) => n.type === 'output' ? [] : n.output_ports;
  const ins = (n: z.infer<typeof CanonicalNode>) => n.type === 'input' ? [] : n.input_ports;
  const sources = new Map<string, number>(), next = new Map(w.nodes.map(n => [n.id, [] as string[]]));
  for (const [i, e] of w.edges.entries()) {
    const s = byId.get(e.source_node), t = byId.get(e.target_node);
    const a = s && outs(s).find(p => p.name === e.source_port), b = t && ins(t).find(p => p.name === e.target_port);
    if (!a || !b) { bad('존재하지 않는 Node 또는 Port를 연결했습니다.', ['edges', i]); continue; }
    if (a.type !== b.type || a.shape !== b.shape) bad('Port 타입이 다릅니다.', ['edges', i]);
    if (e.dependency === 'required' && !b.required) bad('선택 입력에는 required 의존성을 쓸 수 없습니다.', ['edges', i]);
    const key = `${t!.id}.${b.name}`;
    sources.set(key, (sources.get(key) ?? 0) + 1);
    next.get(s!.id)!.push(t!.id);
  }
  for (const n of w.nodes) for (const p of ins(n)) {
    const count = sources.get(`${n.id}.${p.name}`) ?? 0;
    if (count > 1) bad(`입력 Port에는 출처를 하나만 연결합니다: ${n.id}.${p.name}`, ['edges']);
    if (p.required && !count) bad(`필수 입력이 연결되지 않았습니다: ${n.id}.${p.name}`, ['edges']);
  }
  // Initial workflows are DAGs (GitBook 12.3): no cycle, no self loop.
  const state = new Map<string, 1 | 2>();
  const visit = (node: string): boolean => {
    if (state.get(node) === 2) return false;
    if (state.get(node) === 1) return true;
    state.set(node, 1);
    const cyclic = next.get(node)!.some(visit);
    state.set(node, 2);
    return cyclic;
  };
  if (w.nodes.some(n => visit(n.id))) bad('순환 연결은 지원하지 않습니다.', ['edges']);
});
export type CanonicalWorkflow = z.infer<typeof CanonicalWorkflowSchema>;
type Node = NonNullable<DraftResponse['workflow']>['nodes'][number];
type DraftPort = Node['output_ports'][number];

function portOf(p: DraftPort): z.infer<typeof CanonicalPort> {
  const base = { name: p.name, description: p.description, required: p.required };
  if (p.type === 'object' || p.type === 'table') return { ...base, type: 'structured_data', shape: p.type, fields: p.fields };
  return { ...base, type: p.type === 'file_ref' ? 'file' : p.type };
}
function promptOf(task: NonNullable<Node['task']>): string {
  return `${task.purpose}\n\n${task.instructions}\n\n완료 기준:\n${task.completion_criteria.map(c => '- ' + c).join('\n')}`;
}

export interface CanonicalOptions { id?: string; provider?: string; model?: string; origin?: 'guidance' | 'generated' | 'custom' }

/**
 * Generator draft → Canonical Workflow. Explanations that the Canonical node has no field for (reasons, references,
 * requirement links, prerequisites) go to metadata.steps, so the preview can still show why each step exists.
 */
export function draftToCanonical(saved: unknown, options: CanonicalOptions = {}): CanonicalWorkflow {
  const record = saved !== null && typeof saved === 'object' && 'response' in saved;
  const parsed = DraftResponseSchema.safeParse(record ? (saved as { response: unknown }).response : saved);
  if (!parsed.success) throw new AgentError('Workflow 초안 형식이 아닙니다. 생성기 기록 또는 응답 JSON을 지정하세요.');
  const draft = parsed.data, wf = draft.workflow;
  if (draft.status !== 'draft' || !wf) throw new AgentError('질문 상태의 초안은 변환할 수 없습니다. 질문에 답한 뒤 다시 생성하세요.');
  const request = record ? GeneratorRequestSchema.safeParse((saved as { request?: unknown }).request) : null;
  const output = new Set(wf.nodes.filter(n => n.type === 'output').map(n => n.id));
  const nodes = wf.nodes.map((n): z.infer<typeof CanonicalNode> => {
    if (n.type === 'input') return { id: n.id, type: 'input', name: n.name, output_ports: n.output_ports.map(portOf) };
    if (n.type === 'output') return { id: n.id, type: 'output', name: n.name, input_ports: n.input_ports.map(portOf) };
    const task = n.task!, review = task.kind === 'final_review';
    return {
      id: n.id, type: 'work_step', name: n.name, prompt: promptOf(task),
      execution_mode: task.required_tools.length ? 'agent' : 'model',
      model_config: options.provider || options.model ? { ...(options.provider && { provider: options.provider }), ...(options.model && { model: options.model }) } : null,
      agent_config: review ? { role: 'reviewer' } : null,
      tools: task.required_tools,
      // The final review is an AI check; the user then reviews its result before it is delivered.
      hitl_policy: { before: 'none', after: review ? 'review' : 'none' },
      input_ports: n.input_ports.map(portOf), output_ports: n.output_ports.map(portOf),
      output_persistence: wf.edges.some(e => e.source_node === n.id && output.has(e.target_node)) ? 'artifact' : 'temporary',
    };
  });
  const required = (node: string, port: string) => wf.nodes.find(n => n.id === node)?.input_ports.find(p => p.name === port)?.required ?? true;
  const edges = wf.edges.map((e, i) => ({ id: `e${i + 1}`, ...e, dependency: required(e.target_node, e.target_port) ? 'required' as const : 'optional' as const }));
  const steps = Object.fromEntries(wf.nodes.filter(n => n.task).map(n => {
    const t = n.task!;
    return [n.id, { task_kind: t.kind, purpose: t.purpose, completion_criteria: t.completion_criteria, rationale: t.rationale,
      requirement_refs: t.requirement_refs, prerequisites: t.prerequisites, missing_capabilities: t.missing_capabilities }];
  }));
  const result = CanonicalWorkflowSchema.safeParse({
    schema_version: CANONICAL_SCHEMA_VERSION, id: options.id ?? 'generated', name: wf.name.slice(0, 4000),
    description: draft.intent.goal, origin: options.origin ?? 'generated', lifecycle: 'temporary', nodes, edges,
    metadata: {
      source: { format: 'workflow-generator-draft', schema_version: draft.schema_version,
        ...(request?.success && request.data.pattern && { pattern: referenceOf(request.data.pattern) }) },
      intent: draft.intent, steps,
    },
  });
  if (!result.success) throw new AgentError('변환한 Workflow가 Canonical Schema를 통과하지 못했습니다: ' +
    result.error.issues.slice(0, 3).map(i => i.path.join('.') + ' ' + i.message).join('; '));
  return result.data;
}

export function canonicalJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(CanonicalWorkflowSchema, { unrepresentable: 'any' }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

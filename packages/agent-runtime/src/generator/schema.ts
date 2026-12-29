import { z } from 'zod';
import { defineStructuredOutput, type StructuredOutput } from '../providers/structured.js';
const text = z.string().trim().min(1).max(4000);
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const strings = z.array(text).max(40);
const field = z.object({ name: id, type: z.enum(['text', 'number', 'boolean']), required: z.boolean() }).strict();
const port = z.object({
  name: id, type: z.enum(['text', 'table', 'object', 'file_ref']), description: text,
  required: z.boolean(), fields: z.array(field).max(30),
}).strict();
const rationale = z.object({
  kind: z.enum(['reference_applied', 'reference_adapted', 'model_proposal']),
  reference_id: text.nullable(), location: text.nullable(), reason: text,
}).strict();
const baseTask = z.object({
  kind: z.enum(['work', 'final_review']), purpose: text, instructions: text,
  completion_criteria: strings.min(1), rationale,
  prerequisites: z.array(z.object({
    kind: z.enum(['input', 'human', 'tool']),
    description: text,
    input_port: id.nullable(),
  }).strict()).max(40).default([]),
  required_tools: z.array(id).max(20), missing_capabilities: strings,
  requirement_refs: strings,
  // KAN-48: the step may run with only the branch results that were obtained (a fan-in step, after the user chooses).
  // Legacy records omit it and read as false. Only a mark: execution does not use it yet (KAN-49).
  partial_input: z.boolean().default(false),
}).strict();
// KAN-63, KAN-75 (approval design 4.1): the step asks the user before it runs, with one line on what the user checks.
// Surrounding whitespace is trimmed; a line break inside (UAX #14 mandatory breaks) is a schema error. A refinement, not a
// pattern: it is checked here only and adds no regular expression to the schema sent to the providers.
const hitlReason = z.string().trim().min(1).max(400)
  .refine(s => !/[\n\v\f\r\u0085\u2028\u2029]/.test(s), '확인 이유는 한 줄이어야 합니다.');
const policy = z.enum(['none', 'before_run']);
// The plan: no default, so plans that omit the mark parse unchanged; read it with hitlPolicy().
const task = baseTask.extend({ hitl_policy: policy.optional(), hitl_reason: hitlReason.optional() }).strict();
// The model reply: strict structured output requires every property, so "no reason" is null there and both fields are
// required in the sent schema (responseJsonSchema). The policy is required here too: prompt mode (providers/structured.ts)
// does not enforce the schema, and a missing mark read as "none" would drop a confirmation the user asked for.
const wirePolicy = z.enum(policy.options, { error: i => i.input === undefined
  ? 'hitl_policy가 빠졌습니다. 실행 전 확인 규칙에 따라 none 또는 before_run을 적으세요.' : undefined });
const wireTask = baseTask.extend({ hitl_policy: wirePolicy, hitl_reason: hitlReason.nullable().optional() }).strict();
// A plan has no null reason: a null in the reply becomes an absent field.
const generatedTask = wireTask.transform(({ hitl_reason, ...rest }) => typeof hitl_reason === 'string' ? { ...rest, hitl_reason } : rest);
const draft = <T extends z.ZodType>(task: T) => z.object({
  schema_version: z.literal('0.1'), status: z.enum(['needs_clarification', 'draft']),
  intent: z.object({ goal: z.string().max(4000), requirements: strings, assumptions: strings, deliverable: z.string().max(4000) }).strict(),
  questions: z.array(text).max(3),
  workflow: z.object({
    name: text,
    nodes: z.array(z.object({
      id, type: z.enum(['input', 'work_step', 'output']), name: text,
      input_ports: z.array(port).max(30), output_ports: z.array(port).max(30), task: task.nullable(),
    }).strict()).min(4).max(30),
    edges: z.array(z.object({ source_node: id, source_port: id, target_node: id, target_port: id }).strict()).max(200),
  }).strict().nullable(),
}).strict();
export const DraftResponseSchema = draft(task);
/** Reads a model reply as a plan (KAN-75). The matching schema sent to the model is responseJsonSchema(). */
export const GeneratedDraftSchema = draft(generatedTask);
const wireDraft = draft(wireTask);
export type DraftResponse = z.infer<typeof DraftResponseSchema>;
export type WorkflowNode = NonNullable<DraftResponse['workflow']>['nodes'][number];
/** A task without the mark (older plans and runs) does not ask. */
export const hitlPolicy = (task: { hitl_policy?: 'none' | 'before_run' | undefined } | null | undefined): 'none' | 'before_run' => task?.hitl_policy ?? 'none';
/** For comparing two plans: "none" and a missing mark mean the same, so "none" is left out. */
export function withoutNoneMarks(d: DraftResponse): DraftResponse {
  if (!d.workflow) return d;
  return { ...d, workflow: { ...d.workflow, nodes: d.workflow.nodes.map(n => {
    if (n.task?.hitl_policy !== 'none') return n;
    const { hitl_policy: _none, ...task } = n.task;
    return { ...n, task };
  }) } };
}
export const GeneratorRequestSchema = z.object({
  request: z.string().trim().min(1).max(20000),
  execution_input_mode: z.enum(['manual', 'request']).optional(),
  draft_revision: z.object({
    feedback: z.string().trim().min(1).max(2000),
    source_run_id: z.string().uuid().nullable(),
    previous_draft: DraftResponseSchema,
  }).strict().optional(),
  confirmed_requirements: strings.default([]),
  materials: z.array(z.object({ id, name: text, availability: z.enum(['provided', 'not_provided']), description: text }).strict()).max(30).default([]),
  tools: z.array(z.object({ id, description: text, capabilities: z.array(z.enum(['web_search', 'file_read', 'file_write', 'other'])).min(1) }).strict()).max(30).default([]),
  guidance: z.array(z.object({ id: text, location: text, content: text }).strict()).max(20).default([]),
  policies: z.object({ allow_external_search: z.boolean().default(true) }).strict().default({ allow_external_search: true }),
  clarifications: z.array(z.object({ questions: z.array(text).min(1).max(3), answer: text }).strict()).max(10).default([]),
}).strict().superRefine((r, ctx) => {
  for (const key of ['tools', 'materials'] as const) {
    if (new Set(r[key].map(x => x.id)).size !== r[key].length) ctx.addIssue({ code: 'custom', path: [key], message: 'ID가 중복되었습니다.' });
  }
  if (new Set(r.guidance.map(x => `${x.id}\0${x.location}`)).size !== r.guidance.length)
    ctx.addIssue({ code: 'custom', path: ['guidance'], message: 'Reference ID와 위치가 중복되었습니다.' });
});
export type GeneratorRequest = z.infer<typeof GeneratorRequestSchema>;
export function responseJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(wireDraft) as Record<string, unknown>;
  delete schema.$schema;
  // Defaults and optional fields (prerequisites, partial_input, hitl_reason) are for reading; wire responses must explicitly include them.
  function requireAll(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (!Array.isArray(value)) {
      const o = value as Record<string, unknown>;
      delete o.default;
      if (o.type === 'object' && o.properties) o.required = Object.keys(o.properties);
    }
    for (const child of Object.values(value)) requireAll(child);
  }
  requireAll(schema);
  return schema;
}
/** The plan generator's Structured Output. The validator is the schema normalize.ts reads a reply with, before graph rules. */
let draftOutput: StructuredOutput<DraftResponse> | undefined;
export function workflowDraftOutput(): StructuredOutput<DraftResponse> {
  return draftOutput ??= defineStructuredOutput('workflow_draft', GeneratedDraftSchema as unknown as z.ZodType<DraftResponse>, responseJsonSchema());
}

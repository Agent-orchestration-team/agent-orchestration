import { z } from 'zod';
import { WorkStepSchema, LongSourceStepSchema } from 'agent-ai-execution';

const field = WorkStepSchema.shape;
const port = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).refine(name => !Object.hasOwn(Object.prototype, name));
const binding = z.discriminatedUnion('from', [
  z.object({ port, from: z.literal('goal') }).strict(),
  z.object({ port, from: z.literal('step'), stepId: port, outputPort: port }).strict(),
]);

export const RuntimeWorkStep = z.object({
  execution:field.execution, guidance:field.guidance, stream:z.boolean().optional(),
  prompt: field.prompt, model: field.model, outputs: field.outputs,
  // Long sources are allowed: the AI executor excerpts them automatically when a request would not fit.
  inputs: LongSourceStepSchema.shape.inputs.default([]), bindings: z.array(binding).max(30).default([]),
  tools: field.tools.removeDefault().default([]),
  /** Require exact quotations from these input ports. Passed to the AI executor unchanged. */
  evidence: z.object({
    citeInputs: z.array(port).min(1).max(30),
    citationRequirements: z.array(z.object({ outputPort: port, requiredInputs: z.array(port).min(1).max(30) }).strict()).min(1).max(64).optional(),
    repairCitations: z.boolean().optional(),
  }).strict().optional(),
  /** Per-step ceiling across the answer, tool turns and citation repair. */
  maxModelCalls: z.number().int().min(1).max(10).optional(),
  /** Let the model ask the user up to three questions. The run stops at Attention until run.respond. */
  allowClarification: z.boolean().optional(),
}).strict().superRefine((step, ctx) => {
  const names = [...step.inputs, ...step.bindings].map(i => i.port);
  if (names.includes('user_clarification')) ctx.addIssue({code:'custom', path:['bindings'], message:'user_clarification 포트 이름은 사용자 답변용으로 예약되어 있습니다.'});
  if (step.allowClarification && step.evidence) ctx.addIssue({code:'custom', path:['allowClarification'], message:'질문 허용 단계에는 인용 설정을 함께 쓸 수 없습니다.'});
  if (names.length > 30 || new Set(names).size !== names.length)
    ctx.addIssue({code:'custom', path:['bindings'], message:'입력은 서로 다른 포트 최대 30개까지 연결하세요.'});
  for (const [i, cited] of (step.evidence?.citeInputs ?? []).entries())
    if (!names.includes(cited)) ctx.addIssue({code:'custom', path:['evidence','citeInputs',i], message:'인용할 입력 포트가 단계 입력에 없습니다.'});
});

export const PortValues = z.record(z.string(), z.union([
  z.string(), z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
]));
export type PortValues = z.infer<typeof PortValues>;

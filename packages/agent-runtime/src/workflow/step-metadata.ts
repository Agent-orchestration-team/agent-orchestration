import { z } from 'zod';
import { TOOL_NAMES } from 'agent-ai-execution';

// Runtime record of one Work Step execution: what a UsageRecord, ExecutionEvent or Source link needs.
// The shapes mirror agent-ai-execution's Metadata and Citation. They are validated again when a record is read.
const count = z.number().int().nonnegative();
const Usage = z.object({ input_tokens: count, output_tokens: count, total_tokens: count }).strict();
const node = z.string().min(1).max(64);

export const StepMetadataSchema = z.object({
  provider: z.enum(['openai', 'gemini', 'claude']).nullable(),
  model: z.string().max(160).nullable(),
  execution: z.enum(['Model', 'Agent']).nullable(),
  /** Logical model requests. A transport retry of the same request is not counted again. */
  modelCalls: count.max(100),
  toolCalls: z.array(z.object({ name: z.string().min(1).max(64), ok: z.boolean() }).strict()).max(50),
  /** null when any provider response omitted token counts. */
  usage: Usage.nullable(),
  providerRetries: z.array(z.object({
    attempt: z.number().int().positive(), status: z.number().int().min(100).max(599).nullable(),
    reason: z.enum(['rate_limit', 'unavailable', 'network']), delayMs: count,
  }).strict()).max(20).optional(),
  prompts: z.array(z.object({
    id: z.string().min(1).max(64), version: z.string().min(1).max(64), sha256: z.string().regex(/^[0-9a-f]{16}$/),
  }).strict()).max(10).optional(),
  context: z.object({
    window: count, outputReserve: count, systemTokens: count, definitionTokens: count, margin: count,
    inputTokens: count, budget: z.number().int(), trustBoundary: z.literal('inputs-are-data'),
    inputs: z.array(z.object({
      port: node, type: z.string().max(32), source: z.object({ node, port: node }).strict(),
      length: count, estimatedTokens: count, sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }).strict()).max(31),
  }).strict().optional(),
  citationRepair: z.object({
    trigger: z.string().min(1).max(64),
    status: z.enum(['repaired', 'failed', 'insufficient_evidence', 'cancelled', 'context_limit', 'budget_exhausted']),
    userMessageLength: count, modelCalls: count, usage: Usage.nullable(),
  }).strict().optional(),
  contextSelection: z.object({
    inputs: z.array(z.object({
      port: node, source: z.object({ node, port: node }).strict(), artifactId: z.string().max(160).optional(),
      sourceSha256: z.string().regex(/^[0-9a-f]{64}$/), sourceLength: count, selectedLength: count,
      ranges: z.array(z.object({ start: count, end: count }).strict()).max(64),
    }).strict()).max(30),
    userMessageLength: count,
    auto: z.object({ keywords: z.array(z.string().min(1).max(64)).max(16) }).strict().optional(),
  }).strict().optional(),
  /** SHA-256 of the step definition, resolved model, bound inputs and prompt versions. Equal keys mean an equal request. */
  inputKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  /** Set when this result was copied from an earlier run because its input key was unchanged. No model was called. */
  reusedFrom: z.object({ runId: z.string().min(1).max(64), stepId: node }).strict().optional(),
  /** Changes made because of saved `models --probe` results. */
  capabilityAdjustments: z.array(z.enum(['tools_off', 'streaming_off', 'relaxed_schema'])).max(3).optional(),
}).strict();
export type StepMetadata = z.infer<typeof StepMetadataSchema>;

export const CitationSchema = z.object({
  outputPort: node, inputPort: node, source: z.object({ node, port: node }).strict(),
  artifactId: z.string().max(160).optional(), quote: z.string().min(1).max(2000), start: count, end: count,
}).strict().refine(c => c.end > c.start);
export type StepCitation = z.infer<typeof CitationSchema>;

export const ProviderFailureSchema = z.object({
  code: z.enum(['PROVIDER_AUTH', 'PROVIDER_RATE_LIMIT', 'PROVIDER_BAD_REQUEST', 'PROVIDER_UNAVAILABLE',
    'PROVIDER_HTTP', 'PROVIDER_NETWORK', 'PROVIDER_TIMEOUT', 'PROVIDER_RESPONSE', 'PROVIDER_CANCELLED']),
  retryable: z.boolean(), status: z.number().int().min(100).max(599).optional(),
}).strict();
export type StepProviderFailure = z.infer<typeof ProviderFailureSchema>;

const tool = z.enum(TOOL_NAMES);
export const StepAttentionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('input'), questions: z.array(z.string().min(1).max(500)).min(1).max(3) }).strict(),
  z.object({ kind: z.literal('approval'), tool, args: z.json(),
    risk: z.enum(['LOW', 'MEDIUM', 'HIGH']), mutating: z.boolean() }).strict(),
]);
export type StepAttention = z.infer<typeof StepAttentionSchema>;
export const ToolApprovalSchema = z.object({ stepId: z.string().min(1).max(64), tool, approvedAt: z.iso.datetime() }).strict();
export type ToolApproval = z.infer<typeof ToolApprovalSchema>;
export const ClarificationSchema = z.object({
  stepId: z.string().min(1).max(64), questions: z.array(z.string().min(1).max(500)).min(1).max(3),
  answer: z.string().trim().min(1).max(4000), answeredAt: z.iso.datetime(),
}).strict();
export type Clarification = z.infer<typeof ClarificationSchema>;

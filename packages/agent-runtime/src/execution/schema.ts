import { z } from 'zod';
import { defineStructuredOutput, type StructuredOutput } from '../providers/structured.js';
type Port = { name: string; required: boolean };
/** Most characters one output port value may hold (request schema and local contract). */
export const PORT_OUTPUT_CHARS = 20_000;
/** API wire schema: all declared keys are required, including optional output ports.
 * Optional ports may return an empty string. Local semantic checks remain authoritative. */
export function stepResponseSchema(ports: Port[], review: boolean): Record<string, unknown> {
  return {
    type: 'object', additionalProperties: false,
    properties: {
      // Before the outputs: the place for the review's opinion, so it is not written as the result (KAN-105). Not stored.
      ...(review ? { review_notes: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 30 } } : {}),
      outputs: { type: 'object', additionalProperties: false,
        properties: Object.fromEntries(ports.map(p => [p.name, { type: 'string', ...(p.required ? { minLength: 1 } : {}), maxLength: PORT_OUTPUT_CHARS }])),
        required: ports.map(p => p.name) },
      verdict: review ? { type: 'string', enum: ['pass', 'needs_revision'] } : { type: 'null' },
      issues: { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 30 },
    },
    required: [...(review ? ['review_notes'] : []), 'outputs', 'verdict', 'issues'],
  };
}
export interface StepAnswer { outputs: Record<string, string>; verdict: 'pass' | 'needs_revision' | null; issues: string[] }
/** Local execution contract. A work step's verdict is not used, so any value becomes null; a final review's is strict. */
export function stepContract(ports: Port[], review: boolean): z.ZodType<StepAnswer> {
  const shape: Record<string, z.ZodType> = {};
  for (const p of ports) shape[p.name] = p.required ? z.string().trim().min(1).max(PORT_OUTPUT_CHARS) : z.string().max(PORT_OUTPUT_CHARS).optional();
  return z.object({ outputs: z.object(shape).strict(), verdict: review ? z.enum(['pass', 'needs_revision']) : z.preprocess(() => null, z.null()), issues: z.array(z.string().min(1)).max(30),
    // Never used: a saved answer (resume) has none, and a bad value must not fail a good review.
    ...(review ? { review_notes: z.unknown().optional() } : {}) }).strict() as unknown as z.ZodType<StepAnswer>;
}
/** One work step's Structured Output: requested with stepResponseSchema, validated with stepContract. */
export function stepOutput(ports: Port[], review: boolean): StructuredOutput<StepAnswer> {
  return defineStructuredOutput('workflow_step', stepContract(ports, review), stepResponseSchema(ports, review));
}

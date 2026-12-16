import { createHash } from 'node:crypto';
import { PROMPT_VERSION as GENERATOR_VERSION } from '../generator/prompt.js';

/**
 * Versions of the instructions this module sends to a model.
 * Bump a version when you change the wording of that prompt. tests/prompts.test.ts pins a fingerprint
 * of each template, so a wording change without a version bump fails the test suite.
 */
export const PROMPTS = {
  'work-step': '3',
  'work-step.citations': '1',
  'work-step.passages': '2',
  'work-step.clarification': '1',
  'draft-step': '2',
  'citation-repair': '1',
  'workflow-generator': GENERATOR_VERSION,
} as const;
export type PromptId = keyof typeof PROMPTS;

/** One instruction text sent in a step. `sha256` is the first 16 hex digits of the exact system text sent. */
export interface PromptRef { id: PromptId; version: string; sha256: string }

export function fingerprint(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}
export function promptRef(id: PromptId, sent: string): PromptRef {
  return { id, version: PROMPTS[id], sha256: fingerprint(sent) };
}

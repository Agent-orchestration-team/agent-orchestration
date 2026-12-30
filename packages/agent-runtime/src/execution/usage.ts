import { ProviderError, type Usage } from '../types.js';
import type { Attempt, NodeRun } from './node-runs.js';
/**
 * Tokens of the run's model calls, kept per attempt (KAN-106, contract 3.10). `Attempt.usage` is the only stored value:
 * the run's total is added up from the attempts when it is needed, so there is no second number to keep in step.
 */
/** A step's answer. A caller that has no usage to pass on (the Demo's fixed answers, a reused result) returns the text alone. */
export type StepAnswer = string | { text: string; usage: Usage | null };
/** Takes the tokens of one model call; null when the provider did not say. */
export type OnUsage = (usage: Usage | null) => void;
/** The text of one model call. Reports its usage whether the call answered or failed; null when the provider did not say. */
export async function answerText(call: () => Promise<StepAnswer>, onUsage?: OnUsage): Promise<string> {
  let answer: StepAnswer;
  try { answer = await call(); } catch (e) { onUsage?.(e instanceof ProviderError ? e.usage : null); throw e; }
  if (typeof answer === 'string') return answer;
  onUsage?.(answer.usage);
  return answer.text;
}
/**
 * What this run used, from its record alone, in the names of a plan record's `stats`. usage_complete false: some attempt's
 * tokens are not known, so the real total is at least `usage`. Reused attempts belong to the run that made the call.
 */
export function runUsage(record: { node_runs?: NodeRun[] }): { usage: Usage; usage_complete: boolean } {
  const usage: Usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  // A record without node_runs says nothing about its attempts.
  let usage_complete = record.node_runs !== undefined;
  for (const attempt of record.node_runs?.flatMap(r => r.attempts) ?? []) {
    if (attempt.usage) for (const k of ['input_tokens', 'output_tokens', 'total_tokens'] as const) usage[k] += attempt.usage[k];
    else if (attempt.usage === null || !withoutCall(attempt)) usage_complete = false;
  }
  return { usage, usage_complete };
}
/** An attempt that certainly made no model call: a reused result, or a failure before the call. */
const withoutCall = (a: Attempt) => a.cause === 'reused' || (a.status === 'failed' && a.error?.phase === 'input_routing');

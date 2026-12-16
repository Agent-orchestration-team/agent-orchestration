import { AgentError } from '../types.js';
import type { AgentOptions } from './agent.js';

/**
 * Converts the `agent_config` of a Work Step / Workflow, as the team may map it (docs/team-agreement.md; a proposal until
 * Runtime Lead and Canonical Schema Lead agree), into the options `runWorkflowAgent` takes. Pure and strict: unknown keys
 * and out-of-range values are errors, so a misspelled limit never silently runs without the limit.
 */
export interface ProposedAgentConfig {
  max_repairs?: number;
  model_review?: { enabled?: boolean; scope?: string; max_calls?: number };
  limits?: { model_calls?: number; tokens?: number; duration_ms?: number };
  run_policy?: { concurrency?: number };
}
export interface ConvertedAgentConfig { options: Pick<AgentOptions, 'concurrency' | 'maxRepairs' | 'maxModelCalls' | 'maxTokens' | 'maxDurationMs'>; llmReview?: { scope?: string; maxCalls?: number } }

const TOP = new Set(['max_repairs', 'model_review', 'limits', 'run_policy']);
const REVIEW = new Set(['enabled', 'scope', 'max_calls']);
const LIMITS = new Set(['model_calls', 'tokens', 'duration_ms']);
const RUN = new Set(['concurrency']);
const obj = (v: unknown, path: string): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new AgentError(`agent_config.${path}는 객체여야 합니다.`);
  return v as Record<string, unknown>;
};
const noExtra = (o: Record<string, unknown>, allowed: Set<string>, path: string) => {
  const extra = Object.keys(o).filter(k => !allowed.has(k));
  if (extra.length) throw new AgentError(`agent_config.${path ? `${path}.` : ''}${extra[0]}는 알 수 없는 항목입니다.`);
};
const int = (v: unknown, path: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new AgentError(`agent_config.${path}는 ${min}~${max} 사이 정수여야 합니다.`);
  return v;
};

export function convertAgentConfig(config: unknown): ConvertedAgentConfig {
  const c = obj(config, ''); noExtra(c, TOP, '');
  const options: ConvertedAgentConfig['options'] = {};
  let llmReview: ConvertedAgentConfig['llmReview'];
  if (c.max_repairs !== undefined) options.maxRepairs = int(c.max_repairs, 'max_repairs', 0, 3);
  if (c.run_policy !== undefined) { const r = obj(c.run_policy, 'run_policy'); noExtra(r, RUN, 'run_policy'); if (r.concurrency !== undefined) options.concurrency = int(r.concurrency, 'run_policy.concurrency', 1, 4); }
  if (c.limits !== undefined) {
    const l = obj(c.limits, 'limits'); noExtra(l, LIMITS, 'limits');
    if (l.model_calls !== undefined) options.maxModelCalls = int(l.model_calls, 'limits.model_calls', 1, 1000);
    if (l.tokens !== undefined) options.maxTokens = int(l.tokens, 'limits.tokens', 1, 100_000_000);
    if (l.duration_ms !== undefined) options.maxDurationMs = int(l.duration_ms, 'limits.duration_ms', 1000, 86_400_000);
  }
  if (c.model_review !== undefined) {
    const m = obj(c.model_review, 'model_review'); noExtra(m, REVIEW, 'model_review');
    if (m.enabled !== undefined && typeof m.enabled !== 'boolean') throw new AgentError('agent_config.model_review.enabled는 true/false여야 합니다.');
    if (m.scope !== undefined && (typeof m.scope !== 'string' || !m.scope.trim())) throw new AgentError('agent_config.model_review.scope는 비어 있지 않은 문자열이어야 합니다.');
    const maxCalls = m.max_calls === undefined ? undefined : int(m.max_calls, 'model_review.max_calls', 1, 100);
    if (m.enabled !== false) llmReview = { ...(m.scope !== undefined && { scope: m.scope as string }), ...(maxCalls !== undefined && { maxCalls }) };
    else if (m.scope !== undefined || maxCalls !== undefined) throw new AgentError('agent_config.model_review.enabled가 false이면 scope·max_calls를 쓸 수 없습니다.');
  }
  return { options, ...(llmReview && { llmReview }) };
}

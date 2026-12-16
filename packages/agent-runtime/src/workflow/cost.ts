import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { WorkflowRun } from './records.js';
import type { StepExecutor } from './schema.js';
import { AgentError } from '../types.js';

/**
 * Cost of a run in tokens, gateway credits and won. Tokens come from provider usage reports. Credits and won are estimates
 * from a rate table: the gateway does not report credits per request. Unknown rates stay unknown; they are never guessed.
 */
const PricingSchema = z.object({
  rules: z.array(z.object({
    /** Lower-case substring of the model ID, e.g. "haiku". The first matching rule wins. */
    match: z.string().trim().toLowerCase().min(1).max(64),
    creditsPer1kTokens: z.number().positive().max(1000),
    note: z.string().max(200).optional(),
  }).strict()).max(50),
  krwPerCredit: z.number().positive().max(1_000_000).nullable(),
}).strict();
export type Pricing = z.infer<typeof PricingSchema>;

/** Measured once on the school FactChat gateway (2026-11): about 3,000 tokens per credit for Claude Haiku. Other models need their own measurement. */
export const DEFAULT_PRICING: Pricing = { rules: [{ match: 'haiku', creditsPer1kTokens: 1 / 3, note: 'FactChat 실측(2026-11), 약 3,000토큰당 1크레딧' }], krwPerCredit: null };

/** AGENT_PRICING_FILE: JSON in PricingSchema form. AGENT_KRW_PER_CREDIT: won per credit, when known. */
export function loadPricing(env: NodeJS.ProcessEnv = process.env): Pricing {
  let pricing = DEFAULT_PRICING;
  const file = env.AGENT_PRICING_FILE?.trim();
  if (file) {
    const parsed = PricingSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (!parsed.success) throw new AgentError(`요금표 형식이 맞지 않습니다: ${file}`);
    pricing = parsed.data;
  }
  const krw = env.AGENT_KRW_PER_CREDIT?.trim();
  if (krw) {
    const value = Number(krw);
    if (!(value > 0)) throw new AgentError('AGENT_KRW_PER_CREDIT는 양수여야 합니다.');
    pricing = { ...pricing, krwPerCredit: value };
  }
  return pricing;
}

export interface CostLine { stepId: string; model: string | null; calls: number; tokens: number | null; credits: number | null; reused: boolean }
export interface RunCost {
  lines: CostLine[]; calls: number;
  /** Null when a step that called a model did not report usage. */
  tokens: number | null;
  /** Null when tokens are unknown or a model has no rate. */
  credits: number | null; krw: number | null;
  unpricedModels: string[];
}

export function runCost(run: WorkflowRun, pricing: Pricing = DEFAULT_PRICING): RunCost {
  const unpriced = new Set<string>();
  const lines = run.steps.filter(s => s.metadata).map(s => {
    const m = s.metadata!, reused = !!m.reusedFrom;
    const tokens = m.modelCalls === 0 ? 0 : m.usage?.total_tokens ?? null;
    const rule = m.model ? pricing.rules.find(r => m.model!.toLowerCase().includes(r.match)) : undefined;
    if (!rule && m.modelCalls > 0) unpriced.add(m.model ?? '알 수 없는 모델');
    const credits = tokens === null ? null : tokens === 0 ? 0 : rule ? tokens / 1000 * rule.creditsPer1kTokens : null;
    return { stepId: s.id, model: m.model, calls: m.modelCalls, tokens, credits, reused };
  });
  const tokens = lines.some(l => l.tokens === null) ? null : lines.reduce((sum, l) => sum + l.tokens!, 0);
  const credits = lines.some(l => l.credits === null) ? null : lines.reduce((sum, l) => sum + l.credits!, 0);
  return { lines, calls: lines.reduce((sum, l) => sum + l.calls, 0), tokens, credits,
    krw: credits !== null && pricing.krwPerCredit !== null ? credits * pricing.krwPerCredit : null, unpricedModels: [...unpriced] };
}

const n = (v: number | null, digits = 0) => v === null ? '알 수 없음' : v.toLocaleString('en-US', { maximumFractionDigits: digits });
export function costText(cost: RunCost): string {
  const rows = cost.lines.map(l => `- ${l.stepId}: ${l.reused ? '재사용(호출 없음)' : `호출 ${l.calls}회, 토큰 ${n(l.tokens)}, 추정 크레딧 ${n(l.credits, 1)}`}${l.model ? ` [${l.model}]` : ''}`);
  return [...rows,
    `합계: 호출 ${cost.calls}회, 토큰 ${n(cost.tokens)}, 추정 크레딧 ${n(cost.credits, 1)}${cost.krw !== null ? `, 약 ${n(cost.krw)}원` : ''}`,
    ...(cost.unpricedModels.length ? [`요금표에 없는 모델: ${cost.unpricedModels.join(', ')} (AGENT_PRICING_FILE로 추가하면 크레딧을 계산합니다)`] : []),
    '크레딧과 원화는 요금표로 계산한 추정치입니다. 실제 차감은 FactChat 잔액으로 확인하세요.'].join('\n');
}

/**
 * Stops a run before a step once the tokens spent by this process reach the limit. The step fails with RUN_TOKEN_LIMIT, so the
 * run can be resumed after raising AGENT_MAX_RUN_TOKENS. A step already in progress is not cut off, so a run can end above the limit by one step.
 */
export function budgetedExecutor(execute: StepExecutor, maxTokens: number): StepExecutor {
  let spent = 0;
  return async input => {
    if (spent >= maxTokens) return { ok: false, errorCode: 'RUN_TOKEN_LIMIT',
      error: `이번 실행에서 토큰 ${spent.toLocaleString('en-US')}개를 써서 한도 ${maxTokens.toLocaleString('en-US')}에 도달했습니다. AGENT_MAX_RUN_TOKENS를 올린 뒤 resume으로 이어서 실행하세요.` };
    const result = await execute(input);
    spent += result.metadata?.usage?.total_tokens ?? 0;
    return result;
  };
}
export function tokenLimit(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.AGENT_MAX_RUN_TOKENS?.trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) throw new AgentError('AGENT_MAX_RUN_TOKENS는 1 이상의 정수여야 합니다.');
  return value;
}

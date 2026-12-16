/**
 * First check with the providers' own keys (AI_BACKEND=direct), to settle in one run what is not yet checked:
 * the request paths themselves, the built-in search and the shape of its sources, how reasoning tokens are reported,
 * whether the tool request's output limit and the low reasoning setting are accepted.
 *
 * It goes through this runtime's own code (runModel, createToolSession), not hand-made bodies, so a pass means the
 * runtime works as it is. Three small requests per provider:
 *   basic   a one-word answer                               → key, model, usage reading
 *   low     the same with reasoning 'low'                   → the low reasoning setting (step/reasoning.ts) is accepted
 *   search  the search probe question with built-in search  → search runs, sources, output limit of tool requests
 * A provider whose basic request fails on its key is not asked again.
 */
import { runModel } from 'agent-ai-execution/run.js';
import { createToolSession } from 'agent-ai-execution/providers/tool-session.js';
import { toolOutputTokens } from 'agent-ai-execution/providers/http.js';
import { ProviderError } from 'agent-ai-execution/providers/http.js';
import type { TokenUsage } from 'agent-ai-execution/providers/usage.js';
import { PROBE_ANSWER, PROBE_QUESTION } from './search-probe.js';
import { priceOf } from './model-prices.js';

export type DirectProvider = 'openai' | 'gemini' | 'claude';
export type DirectCheck = 'basic' | 'low' | 'search';
export const DIRECT_PROVIDERS: readonly DirectProvider[] = ['openai', 'gemini', 'claude'];
export const DIRECT_CHECKS: readonly DirectCheck[] = ['basic', 'low', 'search'];

/** gemini-4-hydrogen: the Gemini model whose search finished through FactChat (live run 2026-12-15); neon and carbon timed out. */
export const DEFAULT_DIRECT_MODELS: Record<DirectProvider, string> = { openai: 'gpt-6.2-sol', gemini: 'gemini-4-hydrogen', claude: 'claude-haiku-5-5' };
const KEY: Record<DirectProvider, string> = { openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', claude: 'CLAUDE_API_KEY' };
const MODEL: Record<DirectProvider, string> = { openai: 'OPENAI_MODEL', gemini: 'GEMINI_MODEL', claude: 'CLAUDE_MODEL' };

export const BASIC_PROMPT = "'안녕하세요'를 영어 한 단어로 번역하세요. 단어 하나만 답하세요.";
const SEARCH_SYSTEM = '웹 검색으로 확인한 사실만 한국어로 짧게 답하세요.';
/** Claude searches per request in this probe (the runtime default is 5). */
export const PROBE_MAX_SEARCHES = 2;

export const directModel = (p: DirectProvider, env: NodeJS.ProcessEnv) => env[MODEL[p]]?.trim() || DEFAULT_DIRECT_MODELS[p];
export const hasKey = (p: DirectProvider, env: NodeJS.ProcessEnv) => !!env[KEY[p]]?.trim() || (p === 'claude' && !!env.ANTHROPIC_API_KEY?.trim());
/** The environment the probe runs with: direct keys whatever AI_BACKEND the .env names, and each provider's probe model. */
export const directEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  ({ ...env, AI_BACKEND: 'direct', ...Object.fromEntries(DIRECT_PROVIDERS.map(p => [MODEL[p], directModel(p, env)])) });

/** Output token limit each check sends: basic and low use runModel's 4,096; search is a tool request. */
export function outputLimit(p: DirectProvider, check: DirectCheck, env: NodeJS.ProcessEnv): number {
  if (check !== 'search') return 4096;
  return p === 'claude' ? 16_000 : toolOutputTokens(env);
}

/** Highest model cost of the planned calls: about 300 input tokens and the full output limit each, at the official list price. */
export function plannedCost(providers: readonly DirectProvider[], env: NodeJS.ProcessEnv): { usd: number; unpriced: string[]; calls: number } {
  let usd = 0, calls = 0; const unpriced: string[] = [];
  for (const p of providers) {
    const model = directModel(p, env), price = priceOf(model);
    if (!price) unpriced.push(model);
    for (const c of DIRECT_CHECKS) { calls++; if (price) usd += (300 * price.input + outputLimit(p, c, env) * price.output) / 1e6; }
  }
  return { usd, unpriced, calls };
}

export interface Captured { status: number; usage?: unknown; finish?: unknown; raw: string }
export interface DirectResult {
  provider: DirectProvider; model: string; check: DirectCheck; verdict: 'ok' | 'refused' | 'error' | 'skipped';
  latencyMs: number; outputLimit: number;
  /** Usage as this runtime recorded it (reasoning included as output). */
  usage?: TokenUsage | null;
  /** The usage block as the provider sent it, to compare with `usage`. */
  rawUsage?: unknown; finish?: unknown; status?: number;
  answer?: string; error?: string; providerCode?: string;
  hostedSearches?: number; sources?: string[]; correct?: boolean;
  raw?: string;
}

const pick = (data: Record<string, unknown>) => ({
  usage: data.usage ?? data.usageMetadata,
  // OpenAI status/incomplete_details, Gemini finishReason, Claude stop_reason.
  finish: data.status !== undefined ? { status: data.status, incomplete_details: data.incomplete_details }
    : Array.isArray(data.candidates) ? (data.candidates[0] as Record<string, unknown> | undefined)?.finishReason : data.stop_reason,
});

/** Keeps a copy of every reply (never the request: its headers hold the key). */
export function capturing(base: typeof fetch, sink: Captured[]): typeof fetch {
  return (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const res = await base(url, init);
    try {
      const raw = await res.clone().text();
      let data: Record<string, unknown> = {}; try { data = JSON.parse(raw); } catch { /* not JSON */ }
      sink.push({ status: res.status, ...pick(data), raw: raw.slice(0, 20_000) });
    } catch { sink.push({ status: res.status, raw: '' }); }
    return res;
  }) as typeof fetch;
}

async function runCheck(p: DirectProvider, check: DirectCheck, env: NodeJS.ProcessEnv, base: typeof fetch, now: () => number): Promise<DirectResult> {
  const model = directModel(p, env), captured: Captured[] = [], transport = capturing(base, captured);
  const usages: (TokenUsage | null)[] = [], started = now();
  const out: DirectResult = { provider: p, model, check, verdict: 'ok', latencyMs: 0, outputLimit: outputLimit(p, check, env) };
  try {
    if (check === 'search') {
      const turn = await createToolSession(p, PROBE_QUESTION, SEARCH_SYSTEM, env, transport, undefined, u => usages.push(u), ['web_search'],
        { nativeSearch: true, maxSearches: PROBE_MAX_SEARCHES }).next([]);
      Object.assign(out, { answer: turn.text.slice(0, 500), correct: PROBE_ANSWER.test(turn.text), hostedSearches: turn.hostedSearches ?? 0, sources: (turn.sources ?? []).slice(0, 5) });
    } else {
      const r = await runModel(p, BASIC_PROMPT, env, transport, { onUsage: u => usages.push(u), ...(check === 'low' && { reasoning: 'low' as const }) });
      out.answer = r.text.slice(0, 200);
    }
  } catch (e) {
    const code = e instanceof ProviderError ? e.code : undefined;
    Object.assign(out, { verdict: code === 'PROVIDER_BAD_REQUEST' ? 'refused' : 'error', error: e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300), ...(code && { providerCode: code }) });
  }
  out.latencyMs = now() - started;
  const last = captured.at(-1);
  if (last) Object.assign(out, { status: last.status, rawUsage: last.usage, finish: last.finish, raw: last.raw });
  if (usages.length) out.usage = usages.at(-1) ?? null;
  return out;
}

export async function runDirectProbe(providers: readonly DirectProvider[], env: NodeJS.ProcessEnv, base: typeof fetch = fetch, now: () => number = Date.now): Promise<DirectResult[]> {
  const e = directEnv(env), out: DirectResult[] = [];
  for (const p of providers) {
    for (const check of DIRECT_CHECKS) {
      // A key error or an empty account fails every later check of that provider the same way (credit: probe of 2026-12-15).
      const stop = out.find(r => r.provider === p && (r.providerCode === 'PROVIDER_AUTH' || r.providerCode === 'PROVIDER_CREDIT'));
      if (stop) { out.push({ provider: p, model: directModel(p, e), check, verdict: 'skipped', latencyMs: 0, outputLimit: outputLimit(p, check, e), error: stop.providerCode === 'PROVIDER_CREDIT' ? '크레딧 부족으로 건너뜀' : '키 오류로 건너뜀' }); continue; }
      out.push(await runCheck(p, check, e, base, now));
    }
  }
  return out;
}

/** Reasoning tokens as the provider reported them, from its own usage block. */
export function reportedReasoning(raw: unknown): number | undefined {
  const u = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const deep = (o: unknown, k: string) => o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined;
  const v = u.thoughtsTokenCount ?? deep(u.output_tokens_details, 'reasoning_tokens') ?? deep(u.completion_tokens_details, 'reasoning_tokens') ?? deep(u.output_tokens_details, 'thinking_tokens');
  return typeof v === 'number' ? v : undefined;
}

const VERDICT = { ok: '성공', refused: '거부', error: '오류', skipped: '건너뜀' } as const;
const CHECK = { basic: '기본 응답', low: "추론 수준 'low'", search: '내장 검색' } as const;
const host = (u: string) => { try { return new URL(u).host; } catch { return u.slice(0, 40); } };

export function formatDirectProbe(results: readonly DirectResult[]): string {
  const rows = results.map(r => {
    const reasoning = reportedReasoning(r.rawUsage);
    const search = r.check === 'search' && r.verdict === 'ok' ? `검색 ${r.hostedSearches}회 · 출처 ${r.sources?.length ?? 0}개${r.correct ? ' · 3.25% 맞음' : ''}` : '-';
    return `| ${r.provider} | ${r.model} | ${CHECK[r.check]} | ${VERDICT[r.verdict]}${r.status ? ` (HTTP ${r.status})` : ''} | ${r.usage ? `${r.usage.input_tokens}/${r.usage.output_tokens}` : '-'} | ${reasoning ?? '-'} | ${typeof r.finish === 'string' ? r.finish : r.finish ? JSON.stringify(r.finish).slice(0, 60) : '-'} | ${search} | ${(r.latencyMs / 1000).toFixed(1)}초 |`;
  });
  const lines = ['| 공급자 | 모델 | 점검 | 결과 | 기록 토큰(입력/출력) | 공급자 보고 추론 토큰 | 종료 | 검색 | 시간 |', '|---|---|---|---|---|---|---|---|---|', ...rows, '', '확인 목록:'];
  for (const p of DIRECT_PROVIDERS) {
    const of = (c: DirectCheck) => results.find(r => r.provider === p && r.check === c);
    const basic = of('basic'), low = of('low'), search = of('search');
    if (!basic) continue;
    lines.push(`- ${p}: 기본 호출 ${basic.verdict === 'ok' ? '됨' : `안 됨(${basic.error ?? basic.verdict})`}`);
    if (low) lines.push(`  - 추론 수준 'low': ${low.verdict === 'ok' ? `받음 (출력 토큰 기본 ${basic.usage?.output_tokens ?? '?'} → low ${low.usage?.output_tokens ?? '?'})` : low.verdict === 'refused' ? `거부 — ${low.error}` : `확인 못 함(${low.error ?? low.verdict})`}`);
    if (search) {
      lines.push(`  - 내장 검색: ${search.verdict !== 'ok' ? `${VERDICT[search.verdict]} — ${search.error ?? ''}` : search.hostedSearches || search.sources?.length ? `됨 (출처 사이트 ${[...new Set((search.sources ?? []).map(host))].join(', ') || '없음'})` : '요청은 됐지만 검색 흔적 없음'}`);
      lines.push(`  - 도구 요청 출력 한도 ${search.outputLimit.toLocaleString('en-US')}: ${search.verdict === 'refused' ? '거부됐을 수 있음(오류 문구 확인)' : search.verdict === 'ok' ? '받음' : '확인 못 함'}`);
    }
    const withReasoning = [basic, low, search].filter((r): r is DirectResult => !!r && reportedReasoning(r.rawUsage) !== undefined);
    lines.push(`  - 추론 토큰 보고: ${withReasoning.length ? withReasoning.map(r => `${CHECK[r.check]} ${reportedReasoning(r.rawUsage)}개(기록된 출력 ${r.usage?.output_tokens ?? '?'})`).join(', ') : '보고 없음'}`);
  }
  return lines.join('\n');
}

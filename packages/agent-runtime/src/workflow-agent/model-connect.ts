import { PREFIXES, PROVIDERS } from '../providers/config.js';
import type { ModelProfile } from './model-select.js';
import { referenceProfiles } from './model-profiles-reference.js';

/**
 * Which models a run may use, taken from the environment so that putting in the API key is the only step:
 *   MODEL_CANDIDATES  comma separated model ids, each "id" (known from the reference profiles) or "provider:id" (any other model)
 *   OPENAI_MODEL / GEMINI_MODEL / CLAUDE_MODEL  the models already in use; always candidates
 * A candidate that the reference profiles know gets their strengths. Any other candidate is kept with neutral numbers and no
 * strengths (unknown, never guessed) so that it can still be used, and its note says why it has no strengths.
 * Nothing here reaches the network: `models:check` compares the candidates with the gateway.
 */
export function candidateIds(env: NodeJS.ProcessEnv): { provider?: ModelProfile['provider']; model: string }[] {
  const out: { provider?: ModelProfile['provider']; model: string }[] = [];
  const add = (provider: ModelProfile['provider'] | undefined, model: string) => {
    const m = model.trim();
    if (m && !out.some(o => o.model.toLowerCase() === m.toLowerCase())) out.push({ ...(provider && { provider }), model: m });
  };
  for (const raw of (env.MODEL_CANDIDATES ?? '').split(',')) {
    const item = raw.trim();
    if (!item) continue;
    const colon = item.indexOf(':');
    const head = colon > 0 ? item.slice(0, colon).trim().toLowerCase() : '';
    if (colon > 0 && (PROVIDERS as readonly string[]).includes(head)) add(head as ModelProfile['provider'], item.slice(colon + 1));
    else add(undefined, item);
  }
  for (const p of PROVIDERS) { const m = env[`${PREFIXES[p]}_MODEL`]?.trim(); if (m) add(p, m); }
  return out;
}

export interface ConnectedProfiles { profiles: ModelProfile[]; unknownModels: string[]; unplaced: string[] }

/** Profiles for the candidate models, or undefined when the environment names no model at all. */
export function connectedProfiles(env: NodeJS.ProcessEnv = process.env): ConnectedProfiles | undefined {
  const ids = candidateIds(env);
  if (!ids.length) return undefined;
  const reference = new Map(referenceProfiles().map(p => [p.model.toLowerCase(), p]));
  const profiles: ModelProfile[] = [], unknownModels: string[] = [], unplaced: string[] = [];
  for (const { provider, model } of ids) {
    const known = reference.get(model.toLowerCase());
    if (known) { profiles.push(known); continue; }
    if (!provider) { unplaced.push(model); continue; }   // no provider: cannot be used, reported instead of guessed
    unknownModels.push(model);
    profiles.push({ provider, model, quality: 2, cost: 2, speed: 2, tools: true,
      note: '참고 프로필에 없는 모델이라 강점은 미확인이고 품질·비용·속도는 중간(2)으로 가정. 도구 지원도 가정' });
  }
  return { profiles, unknownModels, unplaced };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface CandidateCheck { model: string; provider: ModelProfile['provider'] | undefined; status: 'available' | 'missing'; similar: string[] }
/** Compares candidates with the model ids the gateway lists. A missing one gets the closest listed ids, so the fix is a copy and paste. */
export function checkCandidates(candidates: readonly { provider?: ModelProfile['provider']; model: string }[], gatewayIds: readonly string[]): CandidateCheck[] {
  const listed = new Set(gatewayIds.map(id => id.toLowerCase()));
  return candidates.map(c => {
    const provider = c.provider ?? referenceProfiles().find(p => p.model.toLowerCase() === c.model.toLowerCase())?.provider;
    if (listed.has(c.model.toLowerCase())) return { model: c.model, provider, status: 'available' as const, similar: [] };
    const n = norm(c.model);
    const similar = gatewayIds.filter(id => { const m = norm(id); return m === n || m.includes(n) || n.includes(m); }).slice(0, 3);
    return { model: c.model, provider, status: 'missing' as const, similar };
  });
}

export interface GatewayReport { checks: CandidateCheck[]; availableLine: string; lines: string[]; allAvailable: boolean }
/**
 * Report for `npm run models:check`: which candidate models the gateway really lists, the closest ids for those it does not,
 * and the MODEL_CANDIDATES line made of the ones that exist. `list` is the gateway call, passed in so tests need no network.
 */
export async function gatewayReport(env: NodeJS.ProcessEnv, list: () => Promise<{ id: string }[]>): Promise<GatewayReport> {
  const candidates = candidateIds(env);
  if (!candidates.length) return { checks: [], availableLine: '', allAvailable: false, lines: ['후보 모델이 없습니다. .env의 MODEL_CANDIDATES 또는 CLAUDE_MODEL/OPENAI_MODEL/GEMINI_MODEL을 채우세요.'] };
  const ids = (await list()).map(m => m.id);
  const checks = checkCandidates(candidates, ids);
  const lines = [`게이트웨이 모델 ${ids.length}개 중 후보 ${checks.length}개를 확인했습니다.`];
  for (const c of checks) lines.push(`  ${c.status === 'available' ? '있음' : '없음'}  ${c.model}${c.provider ? ` (${c.provider})` : ''}${c.similar.length ? ` → 비슷한 ID: ${c.similar.join(', ')}` : ''}`);
  const ok = checks.filter(c => c.status === 'available');
  const availableLine = ok.length ? `MODEL_CANDIDATES=${ok.map(c => c.model).join(',')}` : '';
  if (availableLine) lines.push('', '쓸 수 있는 모델만 남기려면 .env의 MODEL_CANDIDATES를 아래로 바꾸세요:', `  ${availableLine}`);
  if (checks.some(c => c.status === 'missing')) lines.push('없는 모델은 비슷한 ID가 있으면 그 ID로 바꾸거나, 없으면 MODEL_CANDIDATES에서 빼세요. 없는 모델을 두면 추천된 단계가 실행 때 실패합니다.');
  lines.push('이 확인은 모델 목록에 있는지만 봅니다. 도구 호출·JSON 출력 지원은 npm.cmd run models -- --probe --provider 공급자 --model 모델ID 로 확인하세요.');
  return { checks, availableLine, lines, allAvailable: checks.every(c => c.status === 'available') };
}

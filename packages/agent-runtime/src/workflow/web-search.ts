import { nativeSearchProviders } from '../providers/config.js';
import type { ProviderId } from '../types.js';

/**
 * Web search through the model providers' own search (v0.58.38): a step that may use web_search asks its model's provider
 * to search — OpenAI Responses `web_search` tool, Gemini Google Search grounding, Claude web search tool. No separate
 * search service or key.
 *   - Direct provider keys (AI_BACKEND=direct): all three providers search.
 *   - FactChat (v0.58.41, probe 2026-12-12): only Gemini searches. A step that needs web_search is given a Gemini model.
 *
 *   AGENT_WEB_SEARCH=off           turns search off.
 *   AGENT_WEB_SEARCH_MAX_USES      Claude: searches per request (max_uses), 1-10, default 5. OpenAI and Gemini decide themselves.
 * Searches are billed by the provider on top of tokens (direct: Claude $10 and Gemini 3 $14 per 1,000 searches, Gemini with
 * 5,000 free a month; OpenAI per call, see its pricing page). FactChat's search fee is not known. Queries leave the machine;
 * never put secrets in a request that may be searched.
 */
export interface SearchConfig { provider: 'native'; maxUses: number; providers: ProviderId[] }

export function searchConfig(env: NodeJS.ProcessEnv = process.env): SearchConfig | undefined {
  if (env.AGENT_WEB_SEARCH?.trim().toLowerCase() === 'off') return undefined;
  let providers: ProviderId[];
  try { providers = nativeSearchProviders(env); } catch { return undefined; }
  const n = Number(env.AGENT_WEB_SEARCH_MAX_USES ?? 5);
  return { provider: 'native', maxUses: Number.isInteger(n) && n >= 1 && n <= 10 ? n : 5, providers };
}

/** What the generator sees, so a plan that needs current facts asks for the tool by its registered ID. */
export const WEB_SEARCH_TOOL = {
  id: 'web_search',
  description: '웹 검색(단계를 맡은 모델의 공급자 내장 검색). 최신 가격·요금제·버전·공식 발표처럼 바뀌는 사실을 찾고, 출처 URL과 원문 인용을 남길 수 있다.',
  capabilities: ['web_search' as const],
};

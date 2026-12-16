import { backend, hubCredentials, hubEndpoint } from '../providers/config.js';
import type { Transport } from '../providers/http.js';

/**
 * Reranking for automatic excerpting (2026-12-16). Word overlap (BM25) misses a passage written in other words than the task:
 * on six made-up rulebook cases it kept 1 of 6 such answers. The Hub's Korean reranker kept 5, and the two rankings fused kept
 * all 6 and the same-words control (measured on the Hub, .local/excerpt-measure/). The reranker exists only on the Hub, so it is
 * on by default only when the steps already go to the Hub (AI_BACKEND=hub): no new recipient of the user's documents.
 * AGENT_EXCERPT_RERANK=hub turns it on for other backends (the chunks then go to the Hub too), =off turns it off.
 * Any failure falls back to word overlap; the step never fails because of the reranker.
 */
export interface ExcerptRanking {
  method: 'bm25' | 'bm25+rerank';
  rerank?: { model: string; status: 'used' | 'failed' | 'skipped'; reason?: string; tokens?: number };
}

export const DEFAULT_RERANK_MODEL = 'bge-reranker-v2-m3-ko';
/** Chunks per request, chunks per step (256 chunks of 700 characters is about 180,000 characters), seconds per request. */
const BATCH = 64, MAX_CHUNKS = 256, TIMEOUT_MS = 30_000;

/** 'hub' when chunks are reranked by the Hub, null when not, or the error for a bad setting. */
export function rerankMode(env: NodeJS.ProcessEnv): 'hub' | null | { error: string } {
  const value = env.AGENT_EXCERPT_RERANK?.trim().toLowerCase() ?? '';
  if (value === 'off') return null;
  if (value === 'hub') return 'hub';
  if (value === '') { try { return backend(env) === 'hub' ? 'hub' : null; } catch { return null; } }
  return { error: 'AGENT_EXCERPT_RERANK는 hub 또는 off여야 합니다.' };
}

/** Relevance of each chunk to the task, in chunk order, or null with the reason when the reranker could not be used. */
export async function rerankChunks(query: string, texts: readonly string[], env: NodeJS.ProcessEnv, transport: Transport,
  signal?: AbortSignal): Promise<{ scores: number[] | null; ranking: ExcerptRanking }> {
  const model = env.HUB_RERANK_MODEL?.trim() || DEFAULT_RERANK_MODEL;
  const fallback = (status: 'failed' | 'skipped', reason: string) => ({ scores: null, ranking: { method: 'bm25' as const, rerank: { model, status, reason } } });
  if (texts.length > MAX_CHUNKS) return fallback('skipped', `조각 ${texts.length}개가 한도 ${MAX_CHUNKS}개를 넘음`);
  let key: string, url: string;
  try { const hub = hubCredentials(env); key = hub.key; url = hubEndpoint(hub.baseUrl, 'rerank'); }
  catch { return fallback('skipped', 'HUB_API_KEY 또는 HUB_BASE_URL 설정 없음'); }
  const scores: number[] = new Array(texts.length).fill(Number.NaN);
  let tokens = 0;
  try {
    for (let at = 0; at < texts.length; at += BATCH) {
      const part = texts.slice(at, at + BATCH);
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const res = await transport(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, query, documents: part }), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return fallback('failed', `HTTP ${res.status}`); }
      const data = await res.json() as { results?: unknown; usage?: { total_tokens?: unknown } };
      for (const r of Array.isArray(data.results) ? data.results as { index?: unknown; relevance_score?: unknown }[] : []) {
        if (Number.isInteger(r?.index) && (r.index as number) >= 0 && (r.index as number) < part.length && Number.isFinite(r?.relevance_score))
          scores[at + (r.index as number)] = r.relevance_score as number;
      }
      if (typeof data.usage?.total_tokens === 'number' && Number.isFinite(data.usage.total_tokens)) tokens += data.usage.total_tokens;
    }
  } catch (error) {
    return fallback('failed', signal?.aborted ? '취소됨' : (error as Error)?.name === 'TimeoutError' ? '시간 초과' : '연결 또는 응답 형식 오류');
  }
  if (scores.some(s => Number.isNaN(s))) return fallback('failed', '응답에 점수가 빠진 조각이 있음');
  return { scores, ranking: { method: 'bm25+rerank', rerank: { model, status: 'used', ...(tokens > 0 && { tokens }) } } };
}

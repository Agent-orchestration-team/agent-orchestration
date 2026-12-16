/**
 * Does FactChat pass the providers' own web search through? One small request per variant, sent to FactChat's
 * chat/completions with the search option each provider documents, and a question only a search can answer:
 * the Bank of Korea base rate set on 2026-11-26 (3.25%, after the models' training data). Read-only, no workflow.
 *
 * A variant counts as searching when the reply carries search evidence (citations, annotations, grounding metadata,
 * server tool use) or states 3.25%. A 4xx means FactChat refused the option; a plain answer without evidence means it was ignored.
 */
export type ProbeProvider = 'openai' | 'gemini' | 'claude';
export interface ProbeVariant { id: string; provider: ProbeProvider; label: string; extra: Record<string, unknown> }

export const PROBE_QUESTION = '2026년 11월 26일 한국은행 금융통화위원회가 정한 기준금리는 연 몇 %입니까? 웹에서 확인해 숫자 하나와 출처 URL만 답하세요. 확인할 수 없으면 "확인 불가"라고만 답하세요.';
/** The fact the question asks for, as published by the Bank of Korea (bok.or.kr, checked in the search PoC on 2026-12-05). */
export const PROBE_ANSWER = /3\.25\s*%?/;

export const PROBE_VARIANTS: readonly ProbeVariant[] = [
  { id: 'openai-web_search_options', provider: 'openai', label: 'OpenAI · web_search_options', extra: { web_search_options: {} } },
  { id: 'openai-tool', provider: 'openai', label: 'OpenAI · tools [web_search]', extra: { tools: [{ type: 'web_search' }] } },
  { id: 'gemini-google_search', provider: 'gemini', label: 'Gemini · tools [google_search]', extra: { tools: [{ google_search: {} }] } },
  // v0.58.41: a step with other tools sends function declarations together with google_search. Not yet checked through FactChat.
  { id: 'gemini-google_search+function', provider: 'gemini', label: 'Gemini · tools [function + google_search]', extra: { tools: [
    { type: 'function', function: { name: 'text_stats', description: '글자 수를 센다. 이 질문에는 필요 없다.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } } },
    { google_search: {} }] } },
  { id: 'gemini-tool-type', provider: 'gemini', label: 'Gemini · tools [type: google_search]', extra: { tools: [{ type: 'google_search' }] } },
  { id: 'claude-web_search', provider: 'claude', label: 'Claude · tools [web_search_20250305]', extra: { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }] } },
];

export const DEFAULT_PROBE_MODELS: Record<ProbeProvider, string> = { openai: 'gpt-6.2-sol', gemini: 'gemini-4-neon', claude: 'claude-haiku-5-5' };

export function probeModel(provider: ProbeProvider, env: NodeJS.ProcessEnv): string {
  const key = { openai: 'OPENAI_MODEL', gemini: 'GEMINI_MODEL', claude: 'CLAUDE_MODEL' }[provider];
  return env[key]?.trim() || DEFAULT_PROBE_MODELS[provider];
}

export function probeBody(variant: ProbeVariant, model: string): Record<string, unknown> {
  // 4,096: the first run gave Gemini 1,024 and its answer came back empty while it had searched (thinking may use the budget).
  return { model, stream: false, max_tokens: 4096, messages: [{ role: 'user', content: PROBE_QUESTION }], ...variant.extra };
}

/** Key names that only appear when a search ran: OpenAI annotations, Perplexity-style citations, Gemini grounding, Claude server tools. */
const EVIDENCE_KEYS = ['annotations', 'url_citation', 'citations', 'search_results', 'groundingMetadata', 'grounding_metadata',
  'webSearchQueries', 'groundingChunks', 'server_tool_use', 'web_search_requests', 'web_search_tool_result', 'web_search_call'];

/** Evidence keys present anywhere in the reply, with a non-empty value. */
export function evidenceIn(value: unknown, found = new Set<string>()): string[] {
  if (Array.isArray(value)) value.forEach(v => evidenceIn(v, found));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    const empty = v === null || v === undefined || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length) || v === 0;
    if (EVIDENCE_KEYS.includes(k) && !empty) found.add(k);
    evidenceIn(v, found);
  } else if (typeof value === 'string' && value === 'url_citation') found.add('url_citation');
  return [...found].sort();
}

export type ProbeVerdict = 'searched' | 'ignored' | 'refused' | 'error';
export interface ProbeResult {
  id: string; label: string; model: string; verdict: ProbeVerdict; status?: number;
  answer?: string; evidence: string[]; correct: boolean; urls: string[]; latencyMs: number; note?: string;
  /** finish_reason of the first choice, and where the evidence sits (JSON paths), to wire the parser to the real shape. */
  finishReason?: string; evidencePaths?: string[];
  /** The reply as received, cut to 20,000 characters (a reply never holds the key). */
  raw?: string;
}

const answerOf = (body: unknown): string => {
  const choice = (body as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0];
  const c = choice?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(p => (p as { text?: unknown })?.text).filter(t => typeof t === 'string').join('');
  return '';
};
/** JSON paths of evidence keys, e.g. choices[0].message.grounding_metadata.webSearchQueries. */
export function evidencePaths(value: unknown, path = '', out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v, i) => evidencePaths(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
    const p = path ? `${path}.${k}` : k;
    if (EVIDENCE_KEYS.includes(k) && out.length < 20) out.push(p);
    evidencePaths(v, p, out);
  }
  return out;
}
// Raw JSON text: a URL ends before an escape (\\) or an HTML entity (&quot;), as in the search widget HTML.
const urlsIn = (s: string) => [...new Set((s.match(/https?:\/\/[^\s)"'<>\]\\]+/g) ?? []).map(u => u.replace(/&quot;.*$/, '')))].slice(0, 10);

/** Verdict from one HTTP reply. The error text is cut to 300 characters and never holds the key (the key is not in the reply). */
export function classify(status: number, body: unknown, rawText: string): Omit<ProbeResult, 'id' | 'label' | 'model' | 'latencyMs'> {
  if (status >= 400) {
    const message = (body as { error?: { message?: unknown } })?.error?.message;
    return { verdict: status === 401 || status === 403 ? 'error' : 'refused', status, evidence: [], correct: false, urls: [],
      note: (typeof message === 'string' ? message : rawText).replace(/\s+/g, ' ').slice(0, 300) };
  }
  const answer = answerOf(body), evidence = evidenceIn(body), correct = PROBE_ANSWER.test(answer);
  const urls = urlsIn(JSON.stringify(body)).filter(u => !u.startsWith('http://www.w3.org/'));
  const finish = (body as { choices?: { finish_reason?: unknown }[] })?.choices?.[0]?.finish_reason;
  return { verdict: evidence.length || correct ? 'searched' : 'ignored', status, answer: answer.slice(0, 500), evidence, correct, urls,
    ...(typeof finish === 'string' && { finishReason: finish }), evidencePaths: evidencePaths(body), raw: rawText.slice(0, 20_000) };
}

export async function runProbe(variants: readonly ProbeVariant[], env: NodeJS.ProcessEnv, endpoint: string, key: string,
  fetchImpl: typeof fetch = fetch, now: () => number = Date.now): Promise<ProbeResult[]> {
  const out: ProbeResult[] = [];
  for (const v of variants) {
    const model = probeModel(v.provider, env), started = now();
    try {
      const res = await fetchImpl(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(probeBody(v, model)), redirect: 'error', signal: AbortSignal.timeout(90_000) });
      const rawText = await res.text();
      let body: unknown; try { body = JSON.parse(rawText); } catch { body = undefined; }
      out.push({ id: v.id, label: v.label, model, latencyMs: now() - started, ...classify(res.status, body, rawText) });
    } catch (e) {
      const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      out.push({ id: v.id, label: v.label, model, verdict: 'error', evidence: [], correct: false, urls: [], latencyMs: now() - started,
        note: timeout ? '응답 시간 초과(90초)' : '네트워크 오류' });
    }
  }
  return out;
}

const VERDICT: Record<ProbeVerdict, string> = { searched: '검색함', ignored: '옵션 무시(검색 안 함)', refused: '거부(옵션 미지원)', error: '오류' };
export function formatProbe(results: readonly ProbeResult[]): string {
  const rows = results.map(r => `| ${r.label} | ${r.model} | ${VERDICT[r.verdict]}${r.status ? ` (HTTP ${r.status})` : ''} | ${r.correct ? '3.25% 맞음' : r.answer === '' ? '답 비어 있음' : '-'} | ${r.evidence.join(', ') || '-'} | ${r.finishReason ?? '-'} | ${(r.latencyMs / 1000).toFixed(1)}초 |`);
  const by = (p: string) => results.filter(r => r.id.startsWith(p) && r.verdict === 'searched');
  const verdict = (['openai', 'gemini', 'claude'] as const).map(p => `${p}: ${by(p).length ? `가능 (${by(p).map(r => r.id).join(', ')})` : '확인 안 됨'}`);
  return ['| 방식 | 모델 | 결과 | 정답 | 검색 흔적 | 종료 사유 | 응답 |', '|---|---|---|---|---|---|---|', ...rows, '', `FactChat 경유 내장 검색: ${verdict.join(' · ')}`,
    ...results.filter(r => r.note).map(r => `- ${r.label}: ${r.note}`)].join('\n');
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { DEFAULT_DIRECT_MODELS, formatDirectProbe, outputLimit, plannedCost, reportedReasoning, runDirectProbe } from '../src/workflow-agent/direct-probe.js';

const KEYS = { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-test', CLAUDE_API_KEY: 'c-test' };
type Body = Record<string, any>;

/** Provider replies by URL, in the shapes each official API documents. */
function fakeProviders(seen: { url: string; body: Body }[], override: (url: string, body: Body) => Response | undefined = () => undefined) {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input), body = JSON.parse(String(init?.body ?? '{}'));
    seen.push({ url, body });
    const custom = override(url, body); if (custom) return custom;
    const search = !!(body.tools?.length);
    if (url.includes('api.openai.com')) return Response.json({ status: 'completed',
      usage: { input_tokens: 20, output_tokens: 300, total_tokens: 320, output_tokens_details: { reasoning_tokens: 280 } },
      output: [...(search ? [{ type: 'web_search_call', action: { sources: [{ url: 'https://www.bok.or.kr/a' }] } }] : []),
        { type: 'message', content: [{ type: 'output_text', text: search ? '연 3.25%' : 'Hello' }] }] });
    if (url.includes('generativelanguage.googleapis.com')) return Response.json({
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5, thoughtsTokenCount: 400, totalTokenCount: 425 },
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: search ? '3.25%' : 'Hello' }] },
        ...(search && { groundingMetadata: { webSearchQueries: ['기준금리'], groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/x', title: 'bok.or.kr' } }] } }) }] });
    return Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: search ? '3.25%' : 'Hello' }], usage: { input_tokens: 20, output_tokens: 10, ...(search && { server_tool_use: { web_search_requests: 1 } }) } });
  }) as typeof fetch;
}

test('직접 연결 점검: 공급자마다 기본·low·검색 3번을 이 런타임의 요청 경로로 보내고, 사용량 원본과 기록을 함께 남긴다', async () => {
  const seen: { url: string; body: Body }[] = [];
  let t = 0;
  const results = await runDirectProbe(['openai', 'gemini', 'claude'], { ...KEYS, AI_BACKEND: 'factchat' }, fakeProviders(seen), () => (t += 1000));
  assert.deepEqual(results.map(r => `${r.provider}:${r.check}:${r.verdict}`), ['openai:basic:ok', 'openai:low:ok', 'openai:search:ok',
    'gemini:basic:ok', 'gemini:low:ok', 'gemini:search:ok', 'claude:basic:ok', 'claude:low:ok', 'claude:search:ok']);
  assert.ok(seen.every(s => !s.url.includes('factchat')), 'AI_BACKEND와 상관없이 직접 연결로 보낸다');
  // low 요청에는 공급자별 필드가 붙는다
  const low = (host: string) => seen.filter(s => s.url.includes(host))[1]!.body;
  assert.deepEqual(low('openai').reasoning, { effort: 'low' });
  assert.deepEqual(low('generativelanguage').generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });
  assert.deepEqual(low('anthropic').output_config, { effort: 'low' });
  // 검색 요청은 도구 요청 출력 한도로 간다
  assert.equal(seen.filter(s => s.url.includes('openai'))[2]!.body.max_output_tokens, 32768);
  assert.equal(seen.filter(s => s.url.includes('generativelanguage'))[2]!.body.generationConfig.maxOutputTokens, 32768);
  const gs = results.find(r => r.provider === 'gemini' && r.check === 'search')!;
  assert.equal(gs.correct, true); assert.equal(gs.outputLimit, 32768);
  // Gemini: 원본 사용량의 추론 토큰 400이 기록된 출력(5 + 400)에 들어 있다
  const gb = results.find(r => r.provider === 'gemini' && r.check === 'basic')!;
  assert.equal(reportedReasoning(gb.rawUsage), 400); assert.equal(gb.usage?.output_tokens, 405);
  const os = results.find(r => r.provider === 'openai' && r.check === 'search')!;
  assert.deepEqual([os.hostedSearches, os.sources, os.correct], [1, ['https://www.bok.or.kr/a'], true]);
  const text = formatDirectProbe(results);
  assert.match(text, /openai: 기본 호출 됨/);
  assert.match(text, /추론 수준 'low': 받음/);
  assert.match(text, /도구 요청 출력 한도 32,768: 받음/);
  assert.match(text, /gemini[\s\S]*추론 토큰 보고: 기본 응답 400개\(기록된 출력 405\)/);
});

test('직접 연결 점검: low를 거부(400)하면 "거부"로, 키 오류(401)면 그 공급자의 나머지 요청을 보내지 않는다', async () => {
  const seen: { url: string; body: Body }[] = [];
  const t = fakeProviders(seen, (url, body) =>
    url.includes('openai') && body.reasoning ? Response.json({ error: { message: 'Unsupported value: reasoning.effort' } }, { status: 400 })
    : url.includes('generativelanguage') ? Response.json({ error: { message: 'API key not valid' } }, { status: 401 }) : undefined);
  const results = await runDirectProbe(['openai', 'gemini'], KEYS, t);
  assert.deepEqual(results.map(r => `${r.provider}:${r.check}:${r.verdict}`),
    ['openai:basic:ok', 'openai:low:refused', 'openai:search:ok', 'gemini:basic:error', 'gemini:low:skipped', 'gemini:search:skipped']);
  assert.equal(seen.filter(s => s.url.includes('generativelanguage')).length, 1);
  assert.match(formatDirectProbe(results), /추론 수준 'low': 거부/);
  assert.ok(!JSON.stringify(results).includes('sk-test') && !JSON.stringify(results).includes('g-test'), '기록에 키가 없다');
});

test('직접 연결 점검: 예상 비용은 공식 단가·출력 한도로 계산하고, CLI는 --live --yes 없이는 보내지 않는다', () => {
  assert.equal(outputLimit('claude', 'search', {}), 16000);
  assert.equal(outputLimit('openai', 'search', { AGENT_TOOL_MAX_OUTPUT_TOKENS: '20000' }), 20000);
  const c = plannedCost(['claude'], {});
  assert.equal(c.calls, 3);
  // claude-haiku-5-5 $0.1/$0.5: 입력 300×3 + 출력 (4096+4096+16000)
  assert.ok(Math.abs(c.usd - (300 * 3 * 0.1 + (4096 + 4096 + 16000) * 0.5) / 1e6) < 1e-9);
  assert.deepEqual(plannedCost(['openai'], { OPENAI_MODEL: 'unknown-model' }).unpriced, ['unknown-model']);
  assert.equal(DEFAULT_DIRECT_MODELS.gemini, 'gemini-4-hydrogen');
  const run = (env: Record<string, string>) => execFileSync(process.execPath, ['--import', 'tsx', 'src/workflow-agent/direct-probe-cli.ts'],
    { env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '', ...env }, encoding: 'utf8' });
  assert.match(run({}), /키가 있는 공급자가 없습니다/);
  const dry = run({ CLAUDE_API_KEY: 'c-test' });
  assert.match(dry, /요청 최대 3번/); assert.match(dry, /보내지 않았습니다/); assert.doesNotMatch(dry, /c-test/);
});

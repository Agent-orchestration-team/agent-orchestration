import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { classify, evidenceIn, formatProbe, PROBE_VARIANTS, probeBody, probeModel, runProbe } from '../src/workflow-agent/search-probe.js';

test('방식 6개: 공급자별로 문서에 나온 검색 옵션을 chat/completions 요청에 붙인다', () => {
  assert.deepEqual(PROBE_VARIANTS.map(v => v.provider), ['openai', 'openai', 'gemini', 'gemini', 'gemini', 'claude']);
  // 함수 도구와 google_search를 함께 보내는 방식(단계에 다른 도구가 있을 때)
  assert.deepEqual((probeBody(PROBE_VARIANTS[3]!, 'm').tools as Record<string, unknown>[]).map(t => Object.keys(t)[0] === 'type' ? t.type : Object.keys(t)[0]), ['function', 'google_search']);
  const body = probeBody(PROBE_VARIANTS[5]!, 'claude-haiku-5-5');
  assert.deepEqual(body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }]);
  assert.equal(body.stream, false);
  assert.deepEqual(probeBody(PROBE_VARIANTS[0]!, 'm').web_search_options, {});
  assert.equal(probeModel('gemini', {}), 'gemini-4-neon');
  assert.equal(probeModel('gemini', { GEMINI_MODEL: 'gemini-4-carbon' }), 'gemini-4-carbon');
});

test('판정: 검색 흔적이나 정답(3.25%)이 있으면 검색함, 없으면 무시, 4xx는 거부, 401/403은 오류', () => {
  const ok = (content: string, extra: Record<string, unknown> = {}) => ({ choices: [{ message: { content, ...extra } }] });
  assert.equal(classify(200, ok('3.25%, https://www.bok.or.kr'), '').verdict, 'searched');
  const cited = classify(200, ok('확인 불가', { annotations: [{ type: 'url_citation', url: 'https://bok.or.kr' }] }), '');
  assert.deepEqual([cited.verdict, cited.correct, cited.evidence], ['searched', false, ['annotations', 'url_citation']]);
  assert.equal(classify(200, ok('2.50%입니다'), '').verdict, 'ignored');
  assert.deepEqual(classify(200, { ...ok('x'), citations: [] }, '').evidence, []);          // 빈 값은 흔적이 아니다
  const refused = classify(400, { error: { message: 'Unknown parameter: web_search_options' } }, '');
  assert.deepEqual([refused.verdict, refused.note], ['refused', 'Unknown parameter: web_search_options']);
  assert.equal(classify(401, {}, 'unauthorized').verdict, 'error');
  assert.deepEqual(evidenceIn({ candidates: [{ groundingMetadata: { webSearchQueries: ['q'] } }] }), ['groundingMetadata', 'webSearchQueries']);
  // 첫 실제 실행(Gemini): 검색은 했는데 답이 비어 있었다 → 종료 사유·흔적 위치·원문을 남긴다
  const g = classify(200, { choices: [{ finish_reason: 'length', message: { content: '', grounding_metadata: { webSearchQueries: ['q'] } } }] }, '{"raw":1}');
  assert.deepEqual([g.verdict, g.finishReason, g.raw], ['searched', 'length', '{"raw":1}']);
  // 원문 JSON의 이스케이프(\\)와 HTML 엔티티(&quot;)는 URL에 붙지 않는다(실제 응답 2026-12-12)
  const u = classify(200, { choices: [{ finish_reason: 'stop', message: { content: '', extra_content: { google: { grounding_metadata: { webSearchQueries: ['q'],
    searchEntryPoint: { renderedContent: '<a href="https://a.example/x">&quot;https://www.bok.or.kr/view.do&quot; x</a>' } } } } } }] }, '');
  assert.ok(u.urls.every(x => !x.includes('&quot;') && !x.endsWith('\\')), JSON.stringify(u.urls));
  assert.ok(u.urls.includes('https://www.bok.or.kr/view.do'));
  assert.deepEqual(g.evidencePaths, ['choices[0].message.grounding_metadata', 'choices[0].message.grounding_metadata.webSearchQueries']);
});

test('실행: 방식마다 한 번씩 보내고, 키는 헤더로만, 결과 표와 공급자별 결론을 낸다', async () => {
  const sent: { auth: string; body: Record<string, unknown> }[] = [];
  const fake = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)); sent.push({ auth: (init.headers as Record<string, string>).authorization ?? '', body });
    if (body.web_search_options) return new Response(JSON.stringify({ error: { message: 'unsupported' } }), { status: 400 });
    if (String(body.model).startsWith('gemini')) return Response.json({ choices: [{ message: { content: '확인 불가' } }] });
    return Response.json({ choices: [{ message: { content: '3.25% https://www.bok.or.kr/portal/main/main.do' } }] });
  }) as unknown as typeof fetch;
  const r = await runProbe(PROBE_VARIANTS, {}, 'https://example/v1/gateway/chat/completions/', 'fk-secret', fake);
  assert.equal(sent.length, 6);
  assert.ok(sent.every(s => s.auth === 'Bearer fk-secret' && !JSON.stringify(s.body).includes('fk-secret')));
  assert.deepEqual(r.map(x => x.verdict), ['refused', 'searched', 'ignored', 'ignored', 'ignored', 'searched']);
  const text = formatProbe(r);
  assert.match(text, /openai: 가능 \(openai-tool\) · gemini: 확인 안 됨 · claude: 가능 \(claude-web_search\)/);
  assert.match(text, /OpenAI · web_search_options: unsupported/);
  assert.ok(!text.includes('fk-secret'));
});

test('CLI: 인자 없이 실행하면 보내지 않고 요청 목록만 보여 준다', () => {
  const env = { ...process.env, FACTCHAT_API_KEY: 'fk-secret', AI_BACKEND: 'factchat' };
  const out = execFileSync(process.execPath, ['--import', 'tsx', 'src/workflow-agent/search-probe-cli.ts', '--only', 'claude'], { env, encoding: 'utf8' });
  assert.match(out, /Claude · tools \[web_search_20250305\]/);
  assert.match(out, /요청 1번/);
  assert.match(out, /보내지 않았습니다/);
  assert.ok(!out.includes('fk-secret'));
});

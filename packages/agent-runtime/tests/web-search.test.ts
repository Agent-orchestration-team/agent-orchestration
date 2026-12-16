import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createToolSession } from '../agent-ai/src/providers/tool-session.js';
import { toolOutputTokens } from '../agent-ai/src/providers/http.js';
import { createGenerationProvider } from '../agent-ai/src/generator/provider.js';
import { isCopyOnlyStep, copyStepReasoning } from '../agent-ai/src/step/reasoning.js';
import { executeWorkStep } from '../agent-ai/src/index.js';
import { runModel } from '../agent-ai/src/run.js';
import { readUsage, type TokenUsage } from '../agent-ai/src/providers/usage.js';
import Anthropic from '@anthropic-ai/sdk';
import { CLAUDE_WEB_SEARCH_TOOL } from '../agent-ai/src/providers/anthropic.js';
import { GeneratorRequestSchema } from '../src/generator/schema.js';
import { withEnvSearch, workflowExecutor } from '../src/workflow/executors.js';
import { proposalToWorkflow } from '../src/workflow/proposal.js';
import { searchConfig, WEB_SEARCH_TOOL } from '../src/workflow/web-search.js';
import { hostTools } from '../src/workflow/work-step-executor.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';
import { WorkflowSchema } from '../src/workflow/schema.js';
import { preflightWorkflow } from '../src/workflow-agent/preflight.js';
import { runWorkflow } from '../src/workflow/runner.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { parseRunRecord } from '../src/workflow/records.js';
import type { StepOutput } from '../src/workflow/schema.js';
import { recommendModels, selectModels } from '../src/workflow-agent/model-select.js';
import { referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';

const DIRECT = { AI_BACKEND: 'direct', OPENAI_API_KEY: 'sk-secret', OPENAI_MODEL: 'gpt-6.2-sol', GEMINI_API_KEY: 'g-secret', GEMINI_MODEL: 'gemini-4-neon', CLAUDE_API_KEY: 'c-secret', CLAUDE_MODEL: 'claude-sonnet-5-5' };
const FACTCHAT = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'fk-secret', OPENAI_MODEL: 'gpt-6.2-sol' };

test('검색 설정: direct는 세 공급자, FactChat은 Gemini만 검색하고, off로 끄고, Claude 검색 횟수는 1~10(기본 5)', () => {
  assert.deepEqual(searchConfig(DIRECT), { provider: 'native', maxUses: 5, providers: ['openai', 'gemini', 'claude'] });
  assert.equal(searchConfig({ OPENAI_API_KEY: 'k' })!.providers.length, 3);            // FactChat 키가 없으면 direct
  assert.deepEqual(searchConfig(FACTCHAT)!.providers, ['gemini']);                     // 점검(2026-12-12): FactChat은 Gemini 검색만 넘긴다
  assert.equal(searchConfig({ ...DIRECT, AGENT_WEB_SEARCH: 'off' }), undefined);
  assert.equal(searchConfig({ ...FACTCHAT, AGENT_WEB_SEARCH: 'off' }), undefined);
  assert.equal(searchConfig({ ...DIRECT, AGENT_WEB_SEARCH_MAX_USES: '3' })!.maxUses, 3);
  assert.equal(searchConfig({ ...DIRECT, AGENT_WEB_SEARCH_MAX_USES: '50' })!.maxUses, 5);
  assert.equal(searchConfig({ AI_BACKEND: 'nope' }), undefined);
});

test('검색이 켜져 있으면 web_search가 허용 도구에 들어가고 실행기에 내장 검색(정책 allow)이 켜진다. 호스트 게이트웨이가 있으면 그것을 쓴다', () => {
  assert.deepEqual(hostTools({ env: DIRECT }), ['web_search']);
  assert.deepEqual(hostTools({ env: FACTCHAT }), ['web_search']);
  assert.deepEqual(hostTools({ env: { ...FACTCHAT, AGENT_WEB_SEARCH: 'off' } }), []);
  const deps = withEnvSearch({ env: DIRECT });
  assert.deepEqual([deps.nativeSearch, deps.maxSearches, deps.toolPolicy?.web_search, deps.webSearch], [true, 5, 'ALLOW', undefined]);
  const host = async () => ({ ok: true as const, results: [] });
  assert.equal(withEnvSearch({ env: DIRECT, webSearch: host }).nativeSearch, undefined);
  assert.equal(withEnvSearch({ env: FACTCHAT }).nativeSearch, true);
  assert.equal(withEnvSearch({ env: { ...FACTCHAT, AGENT_WEB_SEARCH: 'off' } }).nativeSearch, undefined);
});

test('생성기에 등록하는 web_search 도구는 요청 형식에 맞고, 검색 능력으로 표시된다', () => {
  const req = GeneratorRequestSchema.parse({ request: '통신 3사 요금제 비교', execution_input_mode: 'request', tools: [WEB_SEARCH_TOOL] });
  assert.deepEqual(req.tools.map(t => [t.id, t.capabilities]), [['web_search', ['web_search']]]);
  assert.match(WEB_SEARCH_TOOL.description, /공급자 내장 검색/);
});

type Seen = { url: string; body: Record<string, unknown> }[];
const recorder = (reply: (body: Record<string, unknown>, n: number) => unknown, seen: Seen = []) =>
  (async (url: string, init?: RequestInit) => { const body = JSON.parse(String(init?.body)); seen.push({ url, body }); return Response.json(reply(body, seen.length)); }) as unknown as typeof fetch;
const usage = { input_tokens: 100, output_tokens: 50, total_tokens: 150 };

test('OpenAI: web_search 함수 대신 Responses의 web_search 도구를 쓰고, 검색 횟수와 출처 URL을 돌려준다', async () => {
  const seen: Seen = [];
  const t = recorder(() => ({ status: 'completed', usage, output: [
    { type: 'web_search_call', id: 'ws1', status: 'completed', action: { type: 'search', query: 'ChatGPT pricing', sources: [{ type: 'url', url: 'https://chatgpt.com/pricing' }] } },
    { type: 'web_search_call', id: 'ws2', status: 'completed', action: { type: 'open_page', url: 'https://help.openai.com/x' } },
    { type: 'message', content: [{ type: 'output_text', text: '{"a":"Plus $20"}', annotations: [{ type: 'url_citation', url: 'https://help.openai.com/x', title: 'Help', start_index: 0, end_index: 5 }] }] },
  ] }), seen);
  const s = createToolSession('openai', '요금 조사', 'sys', DIRECT, t, undefined, undefined, ['web_search'], { nativeSearch: true });
  const turn = await s.next([]);
  assert.equal(seen[0]!.url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(seen[0]!.body.tools, [{ type: 'web_search' }]);
  assert.ok((seen[0]!.body.include as string[]).includes('web_search_call.action.sources'));
  assert.deepEqual([turn.text, turn.calls, turn.hostedSearches], ['{"a":"Plus $20"}', [], 2]);
  assert.deepEqual(turn.sources, ['https://chatgpt.com/pricing', 'https://help.openai.com/x']);
  // 내장 검색을 끄면 이전처럼 함수 도구로 제공한다(호스트 게이트웨이용)
  const plain: Seen = [];
  await createToolSession('openai', 'x', 'sys', DIRECT, recorder(() => ({ status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }), plain), undefined, undefined, ['web_search']).next([]);
  assert.equal((plain[0]!.body.tools as { type: string; name?: string }[])[0]!.name, 'web_search');
});

test('Gemini: google_search 도구를 붙이고, groundingMetadata에서 검색어 수와 출처를 읽는다', async () => {
  const seen: Seen = [];
  const t = recorder(() => ({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 }, candidates: [{ finishReason: 'STOP',
    content: { role: 'model', parts: [{ text: '{"a":"₩29,000"}' }] },
    groundingMetadata: { webSearchQueries: ['Google AI Pro 가격', 'Gemini 요금제'], groundingChunks: [{ web: { uri: 'https://one.google.com/about/google-ai-plans/', title: 'google.com' } }] } }] }), seen);
  const turn = await createToolSession('gemini', '요금 조사', 'sys', DIRECT, t, undefined, undefined, ['web_search'], { nativeSearch: true }).next([]);
  assert.deepEqual(seen[0]!.body.tools, [{ google_search: {} }]);
  assert.deepEqual([turn.text, turn.hostedSearches, turn.sources], ['{"a":"₩29,000"}', 2, ['https://one.google.com/about/google-ai-plans/']]);
});

// The sandbox has no network, so @anthropic-ai/sdk may be a stub without the client. The Claude path runs only with the real SDK.
const realSdk = typeof (Anthropic as unknown as { APIError?: unknown }).APIError === 'function';
test('Claude: 서버 검색 도구(max_uses)를 붙이고, 일시 중지(pause_turn)는 이어서 보내며, 인용으로 나뉜 답은 그대로 이어 붙인다', { skip: realSdk ? false : '@anthropic-ai/sdk가 설치되지 않은 환경(스텁)' }, async () => {
  const seen: Seen = [];
  const msg = (content: unknown[], stop: string) => ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: stop, stop_sequence: null, content,
    usage: { input_tokens: 100, output_tokens: 50, server_tool_use: { web_search_requests: 1 } } });
  const t = recorder((_b, n) => n === 1
    ? msg([{ type: 'text', text: '검색하겠습니다.' }, { type: 'server_tool_use', id: 'srv1', name: 'web_search', input: { query: 'Claude pricing' } },
        { type: 'web_search_tool_result', tool_use_id: 'srv1', content: [{ type: 'web_search_result', url: 'https://claude.com/pricing', title: 'Pricing', encrypted_content: 'x', page_age: null }] }], 'pause_turn')
    : msg([{ type: 'text', text: '{"a":"Pro ', citations: null },
        { type: 'text', text: '$20', citations: [{ type: 'web_search_result_location', url: 'https://claude.com/pricing', title: 'Pricing', encrypted_index: 'e', cited_text: '$20 if billed monthly' }] },
        { type: 'text', text: '"}', citations: null }], 'end_turn'), seen);
  const turn = await createToolSession('claude', '요금 조사', 'sys', { ...DIRECT, AGENT_WEB_SEARCH_MAX_USES: '3' }, t, undefined, undefined, ['web_search'], { nativeSearch: true, maxSearches: 3 }).next([]);
  assert.match(seen[0]!.url, /api\.anthropic\.com\/v1\/messages/);
  assert.deepEqual(seen[0]!.body.tools, [{ type: CLAUDE_WEB_SEARCH_TOOL, name: 'web_search', max_uses: 3 }]);
  assert.equal(seen.length, 2);                                     // pause_turn → 이어서 한 번 더
  assert.equal((seen[1]!.body.messages as { role: string }[]).at(-1)!.role, 'assistant');
  assert.equal(turn.text, '{"a":"Pro $20"}');                       // 검색 전 문장은 빼고, 나뉜 인용 블록은 줄바꿈 없이
  assert.deepEqual([turn.calls, turn.hostedSearches, turn.sources], [[], 1, ['https://claude.com/pricing']]);
});

// The user's telecom plan (LG유플러스·KT·SKT) with web_search registered on the search step.
const PLAN = JSON.parse(readFileSync('tests/fixtures/desktop-telecom-plan.json', 'utf8'));

test('실행(direct): 조사 단계가 공급자 내장 검색으로 답하고, 검색 횟수·출처가 기록되며, 승인 경고 없이 키는 남지 않는다', async () => {
  const { workflow } = proposalToWorkflow(PLAN, { provider: 'openai' });
  assert.deepEqual(workflow.steps.find(s => s.id === 'search-plans')!.workStep!.tools, ['web_search']);
  const requests: { tools: unknown }[] = [];
  const transport = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ tools: body.tools });
    const user = JSON.parse(typeof body.input === 'string' ? body.input : body.input?.find?.((m: { role: string }) => m.role === 'user')?.content ?? '{}');
    const searching = Array.isArray(body.tools) && body.tools.some((t: { type: string }) => t.type === 'web_search');
    const src = 'https://m.product.kt.com/plan';
    const by: Record<string, string> = {
      plan_candidates: `| carrier | plan_name | monthly_fee | data_allowance | source_url | source_quote | checked_date |\n|---|---|---|---|---|---|---|\n| KT | 5G 초이스 베이직 | 90,000원 | 무제한 | ${src} | 월 90,000원 | 2026-12-05 |`,
      comparison_table: `| carrier | plan_name | monthly_fee | data_allowance | value_score | score_basis | source_quote |\n|---|---|---|---|---|---|---|\n| KT | 5G 초이스 베이직 | 90,000원 | 무제한 | 5 | 무제한 데이터(${src}) | 월 90,000원 |`,
      report_draft: `# 통신 3사 요금제 비교 보고서(초안)\n\nKT 5G 초이스 베이직은 월 90,000원에 데이터 무제한입니다. 출처: ${src}`,
      reviewed_report: `# 통신 3사 요금제 비교 보고서\n\nKT 5G 초이스 베이직: 월 90,000원, 데이터 무제한(출처 ${src}, 2026-12-05 확인).`,
    };
    const outputs = Object.fromEntries((user.outputs ?? []).map((o: { name: string }) => [o.name, by[o.name] ?? `결과 ${o.name}`]));
    return Response.json({ status: 'completed', usage, output: [
      ...(searching ? [{ type: 'web_search_call', id: 'ws', status: 'completed', action: { type: 'search', query: 'KT 5G 요금제', sources: [{ type: 'url', url: 'https://m.product.kt.com/plan' }] } }] : []),
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(outputs) }] }] });
  }) as unknown as typeof fetch;
  const report = await runWorkflowAgent(workflow, PLAN.intent.goal, workflowExecutor('live', { env: DIRECT, transport }), { preflight: { env: DIRECT } });
  const step = report.steps.find(s => s.id === 'search-plans')!;
  assert.equal(step.status, 'Completed', step.error);
  assert.equal(step.attemptLog[0]!.toolCalls, 1);
  assert.ok(requests.some(r => JSON.stringify(r.tools).includes('"web_search"')));
  assert.ok(!(report.preflight ?? []).some(i => i.code === 'APPROVAL_EXPECTED' || i.code === 'TOOL_NOT_ALLOWED'));
  assert.equal(report.outcome, 'completed', JSON.stringify(report.steps.map(x => [x.id, x.status, x.error])));
  assert.match(report.finalOutputs.map(o => o.output).join('\n'), /m\.product\.kt\.com/);
  const all = JSON.stringify(report);
  assert.ok(!all.includes('sk-secret'));
});

test('사전 점검(FactChat): 검색 단계를 Gemini가 아닌 모델이 맡으면 실행 전에 막고, Gemini면 통과한다. 검색을 끄면 허용되지 않은 도구', () => {
  const { workflow } = proposalToWorkflow(PLAN, { provider: 'openai' });
  const on = preflightWorkflow(workflow, { env: FACTCHAT }).filter(i => i.stepId === 'search-plans');
  assert.ok(on.some(i => i.code === 'SEARCH_PROVIDER' && i.severity === 'error' && /Gemini/.test(i.message)));
  const gem = structuredClone(workflow);
  gem.steps.find(s => s.id === 'search-plans')!.provider = 'gemini';
  assert.ok(!preflightWorkflow(gem, { env: { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' } }).some(i => i.stepId === 'search-plans' && i.severity === 'error'));
  const off = preflightWorkflow(workflow, { env: { ...FACTCHAT, AGENT_WEB_SEARCH: 'off' } }).filter(i => i.stepId === 'search-plans');
  assert.ok(off.some(i => i.code === 'TOOL_NOT_ALLOWED' && i.severity === 'error'));
});

// FactChat 실제 응답(점검 2026-12-12, gemini-4-hydrogen)의 형태. searchEntryPoint HTML은 줄였다.
test('사전 점검: 내장 검색이 꺼지고 호스트 검색 연결도 없는 CLI에서는 검색 단계를 실행 전에 막고, 연결이 있는 호스트에는 승인 요청을 알린다', () => {
  const { workflow } = proposalToWorkflow(PLAN, { provider: 'openai' });
  const env = { ...FACTCHAT, AGENT_WEB_SEARCH: 'off' };
  const host = preflightWorkflow(workflow, { env, allowedTools: ['web_search'] }).filter(i => i.stepId === 'search-plans');
  assert.deepEqual(host.map(i => [i.code, i.severity]), [['APPROVAL_EXPECTED', 'warning']]);
  const cli = preflightWorkflow(workflow, { env, allowedTools: ['web_search'], hostSearch: false }).filter(i => i.stepId === 'search-plans');
  assert.deepEqual(cli.map(i => [i.code, i.severity]), [['SEARCH_PROVIDER', 'error']]);
  assert.match(cli[0]!.message, /호스트 검색 연결도 없어/);
});

const FACTCHAT_GEMINI_REPLY = {
  id: 'chatcmpl-c1c6afbc', object: 'chat.completion', model: 'gemini-4-hydrogen',
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant',
    content: '3.25\nhttps://www.bok.or.kr/portal/bbs/P0000559/view.do?nttId=11067084',
    extra_content: { google: { grounding_metadata: {
      webSearchQueries: ['한국은행 기준금리 2026년 11월 26일', 'Bank of Korea base rate November 26 2026'],
      searchEntryPoint: { renderedContent: '<style>.container{}</style><div class="container">…</div>' },
      groundingChunks: [
        { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA', title: 'bok.or.kr', domain: 'bok.or.kr' } },
        { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB', title: 'youtube.com', domain: 'youtube.com' } }],
      groundingSupports: [{ segment: { endIndex: 4, text: '3.25' }, groundingChunkIndices: [0] }] } } } } }],
  usage: { prompt_tokens: 269, completion_tokens: 263, total_tokens: 532, completion_tokens_details: { reasoning_tokens: 2792 } },
};

test('FactChat Gemini: google_search 도구를 붙이고(web_search 함수는 빼고), extra_content.google.grounding_metadata에서 검색어 수·출처를 읽는다', async () => {
  const seen: Seen = [];
  const env = { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' };
  const turn = await createToolSession('gemini', '기준금리 조사', 'sys', env, recorder(() => FACTCHAT_GEMINI_REPLY, seen), undefined, undefined, ['web_search'], { nativeSearch: true }).next([]);
  assert.match(seen[0]!.url, /chat\/completions\/?$/);
  assert.deepEqual(seen[0]!.body.tools, [{ google_search: {} }]);
  assert.equal(seen[0]!.body.model, 'gemini-4-hydrogen');
  assert.deepEqual([turn.text.split('\n')[0], turn.hostedSearches, turn.calls], ['3.25', 2, []]);
  assert.deepEqual(turn.sources, ['https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA', 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB']);
});

test('FactChat Gemini: 다른 도구와 함께면 함수 도구 + google_search를 보내고, 다음 턴에는 검색 기록(HTML 포함)을 빼고 돌려보낸다', async () => {
  const seen: Seen = [];
  const env = { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' };
  const first = { ...FACTCHAT_GEMINI_REPLY, choices: [{ index: 0, finish_reason: 'tool_calls', message: { ...FACTCHAT_GEMINI_REPLY.choices[0]!.message, content: '',
    extra_content: { google: { ...FACTCHAT_GEMINI_REPLY.choices[0]!.message.extra_content.google, thought_signature: 'sig' } },
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'text_stats', arguments: '{"text":"abc"}' } }] } }] };
  const t = recorder((_b, n) => n === 1 ? first : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '끝' } }], usage: FACTCHAT_GEMINI_REPLY.usage }, seen);
  const s = createToolSession('gemini', '조사', 'sys', env, t, undefined, undefined, ['text_stats', 'web_search'], { nativeSearch: true });
  const a = await s.next([]);
  assert.deepEqual((seen[0]!.body.tools as { type?: string; function?: { name: string } }[]).map(x => x.function?.name ?? Object.keys(x)[0]), ['text_stats', 'google_search']);
  assert.equal(a.calls[0]!.name, 'text_stats');
  await s.next([{ id: 'c1', name: 'text_stats', ok: true, data: { characters: 3, words: 1, lines: 1 } }]);
  const sent = JSON.stringify(seen[1]!.body.messages);
  assert.ok(!sent.includes('grounding_metadata') && !sent.includes('renderedContent'));
  assert.ok(sent.includes('"thought_signature":"sig"'));   // 공급자 서명은 그대로 돌려보낸다
});

test('FactChat OpenAI·Claude: 내장 검색 옵션은 무시되고 google_search를 붙이지 않는다', async () => {
  const seen: Seen = [];
  const reply = { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: FACTCHAT_GEMINI_REPLY.usage };
  await createToolSession('openai', 'x', 'sys', FACTCHAT, recorder(() => reply, seen), undefined, undefined, ['text_stats'], { nativeSearch: true }).next([]);
  assert.ok(!JSON.stringify(seen[0]!.body.tools).includes('google_search'));
});

test('모델 선정(FactChat): web_search 단계는 Gemini 모델만, 다른 단계는 전체 후보에서 고른다. direct면 제한하지 않는다', () => {
  const { workflow } = proposalToWorkflow(PLAN, { provider: 'openai' });
  const profiles = referenceProfiles();
  const fc = selectModels(workflow, { profiles }, FACTCHAT);
  const search = fc.selections.find(s => s.stepId === 'search-plans')!;
  assert.equal(search.provider, 'gemini');
  assert.match(search.reason, /검색 가능한 공급자\(gemini\)/);
  assert.ok((fc.fallbacks['search-plans'] ?? []).every(f => f.provider === 'gemini'));
  assert.ok(fc.selections.filter(s => s.stepId !== 'search-plans').every(s => !/검색 가능한 공급자/.test(s.reason)));   // 검색 없는 단계는 제한하지 않는다
  assert.ok(!preflightWorkflow(fc.workflow, { env: { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen', CLAUDE_MODEL: 'c' } }).some(i => i.code === 'SEARCH_PROVIDER'));
  const direct = selectModels(workflow, { profiles }, DIRECT).selections.find(s => s.stepId === 'search-plans')!;
  assert.doesNotMatch(direct.reason, /검색 가능한 공급자/);
  // Gemini 후보가 없으면 바꾸지 않고 알린다(사전 점검이 실행 전에 막는다)
  const none = selectModels(workflow, { profiles: profiles.filter(p => p.provider !== 'gemini') }, FACTCHAT);
  assert.ok(none.warnings.some(w => w.code === 'NO_SEARCH_MODEL' && w.stepId === 'search-plans'));
  assert.equal(none.selections.find(s => s.stepId === 'search-plans')!.how, 'kept');
  const rec = recommendModels(workflow, { profiles }, FACTCHAT).recommendations.find(r => r.stepId === 'search-plans')!;
  assert.equal(rec.best!.provider, 'gemini');
});

test('실행(FactChat): 모델 선정으로 Gemini가 맡은 조사 단계가 google_search로 답하고, 검색 횟수·출처가 기록된다', async () => {
  const { workflow } = proposalToWorkflow(PLAN, { provider: 'openai' });
  const picked = selectModels(workflow, { profiles: referenceProfiles() }, FACTCHAT).workflow;
  const searched: string[] = [];
  const src = 'https://m.product.kt.com/plan';
  const by: Record<string, string> = {
    plan_candidates: `| carrier | plan_name | monthly_fee | data_allowance | source_url | source_quote | checked_date |\n|---|---|---|---|---|---|---|\n| KT | 5G 초이스 베이직 | 90,000원 | 무제한 | ${src} | 월 90,000원 | 2026-12-05 |`,
    comparison_table: `| carrier | plan_name | monthly_fee | data_allowance | value_score | score_basis | source_quote |\n|---|---|---|---|---|---|---|\n| KT | 5G 초이스 베이직 | 90,000원 | 무제한 | 5 | 무제한 데이터(${src}) | 월 90,000원 |`,
    report_draft: `# 통신 3사 요금제 비교 보고서(초안)\n\nKT 5G 초이스 베이직은 월 90,000원에 데이터 무제한입니다. 출처: ${src}`,
    reviewed_report: `# 통신 3사 요금제 비교 보고서\n\nKT 5G 초이스 베이직: 월 90,000원, 데이터 무제한(출처 ${src}, 2026-12-05 확인).`,
  };
  const transport = (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const user = JSON.parse(body.messages.find((m: { role: string }) => m.role === 'user')?.content ?? '{}');
    const outputs = Object.fromEntries((user.outputs ?? []).map((o: { name: string }) => [o.name, by[o.name] ?? `결과 ${o.name}`]));
    const searching = JSON.stringify(body.tools ?? []).includes('google_search');
    if (searching) searched.push(body.model);
    const message = { role: 'assistant', content: JSON.stringify(outputs),
      ...(searching && { extra_content: { google: { grounding_metadata: { webSearchQueries: ['KT 5G 요금제'], groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/KT', title: 'kt.com' } }] } } } }) };
    return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message }], usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } });
  }) as unknown as typeof fetch;
  const report = await runWorkflowAgent(picked, PLAN.intent.goal, workflowExecutor('live', { env: FACTCHAT, transport }), { preflight: { env: FACTCHAT } });
  const step = report.steps.find(s => s.id === 'search-plans')!;
  assert.equal(step.status, 'Completed', step.error);
  assert.equal(step.attemptLog[0]!.toolCalls, 1);
  assert.deepEqual(searched, ['gemini-4-neon']);
  assert.equal(report.outcome, 'completed', JSON.stringify(report.steps.map(x => [x.id, x.status, x.error])));
  assert.ok(!JSON.stringify(report).includes('fk-secret'));
});

test('실행 기록(runner·sqlite): 내장 검색 단계의 출처 주소는 단계 결과로만 넘기고 기록에는 넣지 않아 저장이 막히지 않는다', async t => {
  const env = { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' };
  const w = WorkflowSchema.parse({ schemaVersion: 1, id: 'search-record', name: 'r', steps: [{ id: 'search', provider: 'gemini',
    workStep: { prompt: '기준금리를 조사해 rate에 쓰세요.', execution: 'Agent', tools: ['web_search'], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'rate', type: 'text' }] } }] });
  const transport = (async () => Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ rate: '3.25%' }),
    extra_content: { google: { grounding_metadata: { webSearchQueries: ['기준금리'], groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/A', title: 'bok.or.kr' } }] } } } } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })) as unknown as typeof fetch;
  const live = workflowExecutor('live', { env, transport });
  const outputs: StepOutput[] = [];
  const store = new SqliteWorkflowStore(':memory:'); t.after(() => store.close());
  const run = await runWorkflow(w, '한국은행 기준금리', async input => { const o = await live(input); outputs.push(o); return o; }, undefined, { store, mode: 'live' });
  assert.equal(run.status, 'Completed');
  assert.deepEqual(outputs[0]!.searchSources, ['https://vertexaisearch.cloud.google.com/grounding-api-redirect/A']);
  assert.ok(!('searchSources' in (run.steps[0]!.metadata ?? {})));
  assert.equal(parseRunRecord(store.get(run.runId)).status, 'Completed');
});

test('실행(FactChat): 웹 검색이 지정된 단계를 OpenAI가 맡으면 호출 없이 이유를 알려 주며 멈춘다', async () => {
  const w = WorkflowSchema.parse({ schemaVersion: 1, id: 't', name: 't', steps: [{ id: 'r', provider: 'openai',
    workStep: { prompt: '조사', execution: 'Agent', tools: ['web_search'], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  let calls = 0;
  const transport = (async () => { calls++; return Response.json({}); }) as unknown as typeof fetch;
  const report = await runWorkflowAgent(w, '기준금리', workflowExecutor('live', { env: FACTCHAT, transport }));
  const step = report.steps[0]!;
  assert.notEqual(step.status, 'Completed');
  assert.match(step.error ?? '', /Gemini 모델만 검색/);
  assert.equal(calls, 0);
});

test('FactChat: 검색 단계에 다른 도구도 붙으면 사전 점검이 막고, 실행 중에도 호출 없이 이유를 알려 주며 멈춘다. direct와 검색만 쓰는 단계는 막지 않는다', async () => {
  const env = { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen', AGENT_RUNTIME_ALLOWED_TOOLS: 'text_stats' };
  const make = (tools: string[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 't', name: 't', steps: [{ id: 'r', provider: 'gemini',
    workStep: { prompt: '조사', execution: 'Agent', tools, bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  const both = make(['web_search', 'text_stats']);
  const hit = preflightWorkflow(both, { env }).filter(i => i.code === 'SEARCH_WITH_TOOLS');
  assert.equal(hit.length, 1);
  assert.equal(hit[0]!.severity, 'error');
  assert.match(hit[0]!.message, /text_stats/);
  assert.ok(!preflightWorkflow(make(['web_search']), { env }).some(i => i.code === 'SEARCH_WITH_TOOLS'));
  assert.ok(!preflightWorkflow(both, { env: { ...DIRECT, AGENT_RUNTIME_ALLOWED_TOOLS: 'text_stats' } }).some(i => i.code === 'SEARCH_WITH_TOOLS'));
  // 실행 중(사전 점검 없이): 공급자를 부르지 않고 멈춘다
  let calls = 0;
  const transport = (async () => { calls++; return Response.json({}); }) as unknown as typeof fetch;
  const report = await runWorkflowAgent(both, '기준금리', workflowExecutor('live', { env, transport }));
  const step = report.steps[0]!;
  assert.equal(step.status, 'Failed');
  assert.equal(step.errorCode, 'SEARCH_WITH_TOOLS');
  assert.match(step.error ?? '', /함께 보내지 못합니다/);
  assert.equal(step.failure?.category, 'TOOL');
  assert.equal(step.usd, undefined);   // 호출이 없었으니 비용도 없다
  assert.equal(calls, 0);
});

test('FactChat: 응답이 정상 완료되지 않으면 오류에 종료 사유와 추론 토큰을 남긴다(사용량 합계에 안 잡히는 추론 토큰)', async () => {
  const cut = { choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: '' } }],
    usage: { prompt_tokens: 1274, completion_tokens: 1327, total_tokens: 2601, completion_tokens_details: { reasoning_tokens: 15000 } } };
  const s = createToolSession('gemini', '조사', 'sys', { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-neon' }, recorder(() => cut), undefined, undefined, ['web_search'], { nativeSearch: true });
  await assert.rejects(s.next([]), /종료 사유 length, 추론 토큰 15000/);
  const none = { choices: [{ index: 0, message: { role: 'assistant', content: '' } }] };
  await assert.rejects(createToolSession('gemini', '조사', 'sys', { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-neon' }, recorder(() => none), undefined, undefined, ['web_search'], { nativeSearch: true }).next([]),
    /종료 사유 없음\)/);
});

test('FactChat Gemini: 합계에 빠진 추론 토큰을 출력·합계에 더하고, OpenAI 형식(추론이 출력에 포함)과 이미 포함된 합계는 그대로 둔다', async () => {
  const u = (total: number) => ({ usage: { prompt_tokens: 269, completion_tokens: 263, total_tokens: total, completion_tokens_details: { reasoning_tokens: 2792 } } });
  assert.deepEqual(readUsage(u(532), 'chat-gemini'), { input_tokens: 269, output_tokens: 3055, total_tokens: 3324 });   // 점검(2026-12-12) 실제 값
  assert.deepEqual(readUsage(u(532), 'chat'), { input_tokens: 269, output_tokens: 263, total_tokens: 532 });            // OpenAI: reasoning ⊂ completion
  assert.deepEqual(readUsage(u(3324), 'chat-gemini'), { input_tokens: 269, output_tokens: 263, total_tokens: 3324 });  // 합계에 이미 들어 있으면 두 번 세지 않는다
  assert.deepEqual(readUsage({ usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } }, 'chat-gemini'), { input_tokens: 1, output_tokens: 2, total_tokens: 3 });
  // 실제 요청 경로: Gemini 도구 세션은 추론 토큰을 더해 보고하고, OpenAI는 그대로
  const seen: (TokenUsage | null)[] = [];
  const reply = { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], ...u(532) };
  await createToolSession('gemini', 'x', 'sys', { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' }, recorder(() => reply), undefined, v => seen.push(v), ['web_search'], { nativeSearch: true }).next([]);
  await createToolSession('openai', 'x', 'sys', FACTCHAT, recorder(() => reply), undefined, v => seen.push(v), ['text_stats']).next([]);
  assert.deepEqual(seen.map(v => v?.output_tokens), [3055, 263]);
});

test('도구 요청 출력 한도: 직접 연결 OpenAI·Gemini 32768, FactChat 16384, AGENT_TOOL_MAX_OUTPUT_TOKENS로 바꾸고 범위 밖 값은 무시', async () => {
  assert.equal(toolOutputTokens({}), 32768);
  assert.equal(toolOutputTokens({}, 'factchat'), 16384);
  assert.equal(toolOutputTokens({ AGENT_TOOL_MAX_OUTPUT_TOKENS: '50000' }, 'factchat'), 50000);
  for (const bad of ['', ' ', '100', '200000', '20000.5', 'abc']) assert.equal(toolOutputTokens({ AGENT_TOOL_MAX_OUTPUT_TOKENS: bad }), 32768, bad);
  const seen: Seen = [];
  const openai = recorder(() => ({ status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }), seen);
  const gemini = recorder(() => ({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }), seen);
  const chat = recorder(() => ({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), seen);
  await createToolSession('openai', 'x', 'sys', DIRECT, openai).next([]);
  await createToolSession('gemini', 'x', 'sys', DIRECT, gemini).next([]);
  await createToolSession('gemini', 'x', 'sys', { ...DIRECT, AGENT_TOOL_MAX_OUTPUT_TOKENS: '20000' }, gemini).next([]);
  await createToolSession('openai', 'x', 'sys', FACTCHAT, chat).next([]);
  await createToolSession('openai', 'x', 'sys', { ...FACTCHAT, AGENT_TOOL_MAX_OUTPUT_TOKENS: '24000' }, chat).next([]);
  assert.deepEqual(seen.map(s => s.body.max_output_tokens ?? (s.body.generationConfig as { maxOutputTokens?: number } | undefined)?.maxOutputTokens ?? s.body.max_tokens),
    [32768, 32768, 20000, 16384, 24000]);
});

test('직접 연결 Gemini: thoughtsTokenCount(추론 토큰)를 출력에 더하고, 합계는 이미 들어 있으면 그대로 둔다', async () => {
  const m = (thoughts: number | undefined, total: number) => ({ usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: total, ...(thoughts !== undefined && { thoughtsTokenCount: thoughts }) } });
  assert.deepEqual(readUsage(m(400, 550), 'gemini'), { input_tokens: 100, output_tokens: 450, total_tokens: 550 });  // 문서: 합계 = 입력 + 추론 + 출력
  assert.deepEqual(readUsage(m(400, 150), 'gemini'), { input_tokens: 100, output_tokens: 450, total_tokens: 550 });  // 합계에 빠져 있으면 올림
  assert.deepEqual(readUsage(m(undefined, 150), 'gemini'), { input_tokens: 100, output_tokens: 50, total_tokens: 150 });
  assert.deepEqual(readUsage(m(0, 150), 'gemini'), { input_tokens: 100, output_tokens: 50, total_tokens: 150 });
  // 실제 요청 경로(직접 연결 도구 세션)도 추론 토큰을 더해 보고한다
  const seen: (TokenUsage | null)[] = [];
  const reply = { ...m(400, 550), candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] };
  await createToolSession('gemini', 'x', 'sys', DIRECT, recorder(() => reply), undefined, v => seen.push(v)).next([]);
  assert.deepEqual(seen, [{ input_tokens: 100, output_tokens: 450, total_tokens: 550 }]);
});

test('계획 생성기: FactChat Gemini의 추론 토큰을 출력에 더하고, FactChat OpenAI와 직접 연결 OpenAI는 그대로', async () => {
  const chatUsage = { prompt_tokens: 269, completion_tokens: 263, total_tokens: 532, completion_tokens_details: { reasoning_tokens: 2792 } };
  const chat = recorder(() => ({ id: 'r', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{}' } }], usage: chatUsage }));
  const gen = (env: Record<string, string>, t: typeof fetch) => createGenerationProvider(env, t).generate({ system: 's', context: 'c', maxOutputTokens: 1024, signal: new AbortController().signal });
  assert.deepEqual((await gen({ ...FACTCHAT, WORKFLOW_PROVIDER: 'gemini', GEMINI_MODEL: 'gemini-4-hydrogen' }, chat)).usage, { input_tokens: 269, output_tokens: 3055, total_tokens: 3324 });
  assert.deepEqual((await gen({ ...FACTCHAT, WORKFLOW_PROVIDER: 'openai' }, chat)).usage, { input_tokens: 269, output_tokens: 263, total_tokens: 532 });
  const responses = recorder(() => ({ id: 'r', status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }] }));
  assert.deepEqual((await gen({ ...DIRECT, WORKFLOW_PROVIDER: 'openai' }, responses)).usage, usage);
});

test('직접 연결: 응답이 끝나지 않으면 종료 사유와 추론 토큰을 오류에 남긴다(OpenAI·Gemini 도구 요청)', async () => {
  const openai = recorder(() => ({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage: { ...usage, output_tokens_details: { reasoning_tokens: 30000 } }, output: [] }));
  await assert.rejects(createToolSession('openai', 'x', 'sys', DIRECT, openai).next([]), /상태 incomplete, 사유 max_output_tokens, 추론 토큰 30000/);
  const gemini = recorder(() => ({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, thoughtsTokenCount: 31000, totalTokenCount: 31002 }, candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }));
  await assert.rejects(createToolSession('gemini', 'x', 'sys', DIRECT, gemini).next([]), /종료 사유 MAX_TOKENS, 추론 토큰 31000/);
  const empty = recorder(() => ({ candidates: [{}] }));
  await assert.rejects(createToolSession('gemini', 'x', 'sys', DIRECT, empty).next([]), /종료 사유 없음\)/);
});

// 첫 실제 실행(2026-12-15)의 계획에서 가져온 지시(앞부분)
const MERGE_TASK = "목적: 사별 조사표를 같은 기준의 하나의 비교표로 합친다.\n\n지시: LG유플러스, KT, SKT 세 개 표의 행을 하나의 비교표로 합치고 carrier 순서로 정렬한다. 각 셀의 값, source_url, source_quote를 바꾸거나 요약하지 않고 그대로 옮긴다. 점수, 순위, 추천, 합계 열을 추가하지 않는다.";
const REPORT_TASK = "목적: 합쳐진 비교표를 바탕으로 읽기 쉬운 Markdown 보고서를 작성한다.\n\n지시: 비교표만 근거로 보고서를 작성한다. '자료 부족' 표기는 그대로 둔다.";
const RESEARCH_TASK = "목적: KT의 현재 판매 중인 개인 휴대폰 요금제를 웹에서 찾아 같은 기준의 표로 정리한다.\n\n지시: 원문을 source_quote에 그대로 인용한다.";

test('옮기기 단계 판별: 앞 결과를 합쳐 값을 그대로 옮기는 단계만 해당하고, 보고서·조사·앞 결과 없는 단계는 아니다', () => {
  assert.equal(isCopyOnlyStep(MERGE_TASK, 3), true);
  assert.equal(isCopyOnlyStep(MERGE_TASK, 0), false);                  // 앞 결과를 받지 않음
  assert.equal(isCopyOnlyStep(REPORT_TASK, 1), false);                 // 목적이 작성
  assert.equal(isCopyOnlyStep(RESEARCH_TASK, 0), false);
  assert.equal(isCopyOnlyStep('목적: 두 표를 하나로 합쳐 점수를 매긴다.\n지시: 값을 그대로 옮기고 점수 열을 더한다.', 2), false);  // 합치며 판단도 함
  assert.equal(isCopyOnlyStep('목적: 두 표를 하나의 표로 합친다.\n지시: 표를 합친다.', 2), false);  // 그대로 옮기라는 말이 없음
  assert.equal(copyStepReasoning({}), undefined);                       // 기본은 꺼짐
  assert.equal(copyStepReasoning({ AGENT_COPY_STEP_REASONING: 'LOW' }), 'low');
  assert.equal(copyStepReasoning({ AGENT_COPY_STEP_REASONING: 'high' }), undefined);
});

test('낮은 추론 수준: 공급자마다 문서의 필드로 보낸다(OpenAI reasoning.effort, Gemini thinkingLevel, FactChat reasoning_effort, Claude output_config.effort)', async () => {
  const seen: Seen = [];
  const reply = (body: Record<string, unknown>) => body.contents
    ? { usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] }
    : body.messages && !('max_tokens' in body && body.system !== undefined)
      ? { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
      : body.input !== undefined ? { status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }
      : { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  const t = recorder(reply, seen);
  for (const p of ['openai', 'gemini', 'claude'] as const) await runModel(p, 'x', DIRECT, t, { reasoning: 'low' });
  await runModel('gemini', 'x', { ...FACTCHAT, GEMINI_MODEL: 'gemini-4-hydrogen' }, t, { reasoning: 'low' });
  const [openai, gemini, claude, factchat] = seen.map(s => s.body);
  assert.deepEqual(openai!.reasoning, { effort: 'low' });
  assert.deepEqual((gemini!.generationConfig as Record<string, unknown>).thinkingConfig, { thinkingLevel: 'LOW' });
  assert.deepEqual(claude!.output_config, { effort: 'low' });
  assert.equal(factchat!.reasoning_effort, 'low');
  // 지정하지 않으면 아무 필드도 보내지 않는다
  seen.length = 0;
  await runModel('openai', 'x', DIRECT, t);
  assert.equal(seen[0]!.body.reasoning, undefined);
});

test('단계 실행: AGENT_COPY_STEP_REASONING=low일 때 옮기기 단계만 낮은 추론 수준으로 보내고, 꺼져 있으면 보내지 않는다', async () => {
  const bodies: Record<string, unknown>[] = [];
  const transport = (async (_u: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ status: 'completed', usage, output: [{ type: 'message', content: [{ type: 'output_text', text: '{"table":"| a |"}' }] }] }); }) as unknown as typeof fetch;
  const step = (prompt: string) => ({ stepId: 'merge', prompt, provider: 'openai' as const, outputs: [{ name: 'table', type: 'text' as const }],
    inputs: [{ port: 'kt', type: 'text' as const, source: { node: 'research_kt', port: 'kt_plans' }, value: '| KT |' }] });
  const on = { ...DIRECT, AGENT_COPY_STEP_REASONING: 'low' };
  for (const [prompt, env] of [[MERGE_TASK, on], [REPORT_TASK, on], [MERGE_TASK, DIRECT]] as const) {
    const r = await executeWorkStep(step(prompt), { env, transport });
    assert.equal(r.status, 'completed', JSON.stringify(r));
  }
  assert.deepEqual(bodies.map(b => b.reasoning), [{ effort: 'low' }, undefined, undefined]);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { backend, resolveSettings, nativeSearchProviders } from '../agent-ai/src/providers/config.js';
import { runModel } from '../agent-ai/src/run.js';
import { createToolSession } from '../agent-ai/src/providers/tool-session.js';
import { createGenerationProvider } from '../agent-ai/src/generator/provider.js';
import { WorkflowSchema, type StepExecutor } from '../src/workflow/schema.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';
import { preflightWorkflow } from '../src/workflow-agent/preflight.js';

const HUB = { AI_BACKEND: 'hub', HUB_API_KEY: 'sk-dev-test', HUB_MODEL: 'gpt-oss-120b' };
type Sent = { url: string; auth: string; body: Record<string, any> };
/** Chat Completions replies in the shape the Hub returned in the check of 2026-12-16. */
function hub(sent: Sent[], reply: (body: Record<string, any>) => unknown) {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    sent.push({ url: String(input), auth: String(new Headers(init?.headers).get('authorization')), body });
    return Response.json(reply(body));
  }) as typeof fetch;
}
const answer = (content: string) => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  usage: { prompt_tokens: 85, completion_tokens: 151, total_tokens: 236, completion_tokens_details: { reasoning_tokens: 15 } } });

test('hub 연결: AI_BACKEND=hub, auto는 다른 키가 없을 때만, 모델은 HUB_MODEL 또는 지정한 모델', () => {
  assert.equal(backend(HUB), 'hub');
  assert.equal(backend({ HUB_API_KEY: 'k' }), 'hub');
  assert.equal(backend({ HUB_API_KEY: 'k', CLAUDE_API_KEY: 'c' }), 'direct');
  assert.equal(backend({ HUB_API_KEY: 'k', FACTCHAT_API_KEY: 'f' }), 'factchat');
  assert.throws(() => backend({ AI_BACKEND: 'other' }), /auto, factchat, direct, hub/);
  // 공급자 이름은 표시일 뿐: OPENAI_MODEL 같은 상용 모델 ID는 쓰지 않는다
  const s = resolveSettings('claude', { ...HUB, CLAUDE_MODEL: 'claude-haiku-5-5' });
  assert.deepEqual([s.backend, s.model, s.baseUrl], ['hub', 'gpt-oss-120b', 'https://open.hasa.re.kr/v1']);
  assert.equal(resolveSettings('openai', HUB, 'qwen3-next-80b').model, 'qwen3-next-80b');
  assert.throws(() => resolveSettings('openai', { AI_BACKEND: 'hub', HUB_API_KEY: 'k' }), /HUB_MODEL/);
  assert.throws(() => resolveSettings('openai', { AI_BACKEND: 'hub', HUB_MODEL: 'm' }), /HUB_API_KEY/);
  assert.throws(() => resolveSettings('openai', { ...HUB, HUB_BASE_URL: 'http://open.hasa.re.kr/v1' }), /HUB_BASE_URL/);
  assert.deepEqual(nativeSearchProviders(HUB), []);
});

test('hub 단계 호출: /v1/chat/completions로 보내고, Claude·Gemini 이름이어도 스키마 변환·Gemini 사용량 규칙을 쓰지 않는다', async () => {
  const sent: Sent[] = [];
  const usages: unknown[] = [];
  const schema = { type: 'object', properties: { city: { type: 'string', minLength: 1 } }, required: ['city'], additionalProperties: false };
  const r = await runModel('claude', '도시', HUB, hub(sent, () => answer('{"city":"부산"}')), { responseSchema: schema, onUsage: u => usages.push(u) });
  assert.equal(r.text, '{"city":"부산"}');
  assert.equal(sent[0]!.url, 'https://open.hasa.re.kr/v1/chat/completions');
  assert.equal(sent[0]!.auth, 'Bearer sk-dev-test');
  assert.equal(sent[0]!.body.model, 'gpt-oss-120b');
  assert.equal(sent[0]!.body.max_tokens, 16384);
  assert.deepEqual(sent[0]!.body.response_format.json_schema.schema, schema, 'Claude용 제약 제거를 하지 않는다');
  // 추론 토큰이 이미 completion_tokens에 들어 있어 다시 더하지 않는다
  await runModel('gemini', '도시', HUB, hub(sent, () => answer('부산')), { onUsage: u => usages.push(u) });
  assert.deepEqual(usages, [{ input_tokens: 85, output_tokens: 151, total_tokens: 236 }, { input_tokens: 85, output_tokens: 151, total_tokens: 236 }]);
});

test('hub 도구 단계: 함수 도구만 보내고 Gemini 검색은 붙이지 않는다', async () => {
  const sent: Sent[] = [];
  const session = createToolSession('gemini', '글자 수를 세어 줘', 'sys', HUB, hub(sent, () => ({ choices: [{ finish_reason: 'tool_calls',
    message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'text_stats', arguments: '{"text":"안녕 세상"}' } }] } }],
    usage: { prompt_tokens: 148, completion_tokens: 46, total_tokens: 194 } })), undefined, undefined, ['text_stats', 'web_search'], { nativeSearch: true });
  const turn = await session.next([]);
  assert.deepEqual(turn.calls, [{ id: 'c1', name: 'text_stats', args: { text: '안녕 세상' } }]);
  assert.equal(sent[0]!.url, 'https://open.hasa.re.kr/v1/chat/completions');
  assert.ok(!JSON.stringify(sent[0]!.body.tools).includes('google_search'));
  assert.equal(sent[0]!.body.max_tokens, 16384, '개발키 출력 한도 24,576 안');
});

test('hub 계획 생성: WORKFLOW_PROVIDER가 claude여도 HUB_MODEL로 strict json_schema를 보낸다', async () => {
  const sent: Sent[] = [];
  const provider = createGenerationProvider({ ...HUB, WORKFLOW_PROVIDER: 'claude' }, hub(sent, () => answer('{"x":1}')));
  assert.equal(provider.model, 'gpt-oss-120b');
  assert.equal(provider.outputMode, 'strict');
  await provider.generate({ system: 's', context: 'c', maxOutputTokens: 100, signal: new AbortController().signal });
  assert.equal(sent[0]!.url, 'https://open.hasa.re.kr/v1/chat/completions');
  assert.equal(sent[0]!.body.response_format.type, 'json_schema');
});

test('hub 실행: 검색 단계는 사전 점검이 막고, 동시 실행 기본값은 1', async () => {
  const wf = (steps: unknown[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps });
  const step = (id: string, tools: string[] = []) => ({ id, provider: 'openai',
    workStep: { prompt: `${id} 작업`, tools, outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'g', from: 'goal' }] } });
  const issues = preflightWorkflow(wf([step('a', ['web_search'])]), { env: HUB, allowedTools: ['web_search'] });
  const search = issues.find(i => i.code === 'SEARCH_PROVIDER');
  assert.ok(search && /Open AI Service Hub/.test(search.message));
  let running = 0, peak = 0;
  const exec: StepExecutor = async () => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 20)); running--; return { ok: true, text: '결과', outputs: { out: '결과' } }; };
  const r = await runWorkflowAgent(wf([step('a'), step('b')]), '목표', exec, { preflight: { env: HUB } });
  assert.equal(r.outcome, 'completed'); assert.equal(peak, 1);
  peak = 0;
  await runWorkflowAgent(wf([step('a'), step('b')]), '목표', exec, { preflight: { env: HUB }, concurrency: 2 });
  assert.equal(peak, 2, '--concurrency로 바꿀 수 있다');
});

test('hub 연결에서는 모델 선정을 쓰지 않는다(상용 모델 18종에서 고르므로)', () => {
  let message = '';
  try {
    execFileSync(process.execPath, ['--import', 'tsx', 'src/workflow/request-cli.ts', '--request', '요약해 줘', '--select-models'],
      { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...HUB }, encoding: 'utf8', stdio: 'pipe' });
  } catch (e) { message = String((e as { stderr?: string }).stderr ?? '') + String((e as { stdout?: string }).stdout ?? ''); }
  assert.match(message, /AI_BACKEND=hub에서는 모델 선정/);
});

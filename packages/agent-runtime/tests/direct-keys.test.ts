import assert from 'node:assert/strict';
import test from 'node:test';
import { backend } from '../agent-ai/src/providers/config.js';
import { createGenerationProvider, GenerationError } from '../agent-ai/src/generator/provider.js';
import { resolveSettings } from '../agent-ai/src/providers/config.js';

const MODELS = { OPENAI_MODEL: 'gpt-6.2-sol', GEMINI_MODEL: 'gemini-4-hydrogen', CLAUDE_MODEL: 'claude-haiku-5-5' };
const FACTCHAT = { FACTCHAT_API_KEY: 'fk', FACTCHAT_BASE_URL: 'https://factchat-cloud.mindlogic.ai/v1/gateway' };

test('AI_BACKEND=auto(또는 비어 있음): 공급자 키가 하나라도 있으면 직접 연결, 없으면 FactChat. factchat·direct를 적으면 그대로', () => {
  for (const mode of [undefined, '', 'auto', 'AUTO']) {
    const env = (extra: Record<string, string>) => ({ ...(mode !== undefined && { AI_BACKEND: mode }), ...FACTCHAT, ...extra });
    assert.equal(backend(env({})), 'factchat', `${mode}: 키 없음`);
    for (const k of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY', 'ANTHROPIC_API_KEY']) assert.equal(backend(env({ [k]: 'x' })), 'direct', `${mode}: ${k}`);
    assert.equal(backend(env({ OPENAI_API_KEY: '  ' })), 'factchat', '빈 값은 키가 아니다');
  }
  assert.equal(backend({}), 'direct');
  assert.equal(backend({ AI_BACKEND: 'factchat', ...FACTCHAT, OPENAI_API_KEY: 'x' }), 'factchat');
  assert.equal(backend({ AI_BACKEND: 'direct', ...FACTCHAT }), 'direct');
  assert.throws(() => backend({ AI_BACKEND: 'typo' }), /auto, factchat, direct/);
  // 키 세 개와 .env의 모델만으로 세 공급자 설정이 풀린다
  const keys = { AI_BACKEND: 'auto', ...FACTCHAT, ...MODELS, OPENAI_API_KEY: 'o', GEMINI_API_KEY: 'g', CLAUDE_API_KEY: 'c' };
  assert.deepEqual(['openai', 'gemini', 'claude'].map(p => { const s = resolveSettings(p, keys); return [s.backend, s.key]; }), [['direct', 'o'], ['direct', 'g'], ['direct', 'c']]);
});

const draft = { status: 'needs_clarification', questions: ['무엇을 비교할까요?'], workflow: null };
const gen = (env: Record<string, string>, transport: typeof fetch) =>
  createGenerationProvider({ ...MODELS, ...env }, transport).generate({ system: 'S', context: '요청', maxOutputTokens: 8192, signal: new AbortController().signal });

test('계획 생성기: Gemini 키로 직접 생성(스키마 강제), Claude 키로 직접 생성(프롬프트 지정 형식)', async () => {
  const bodies: Record<string, any>[] = [], urls: string[] = [];
  const transport = (async (u: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(u instanceof Request ? u.url : u); urls.push(url); const body = JSON.parse(String(init?.body)); bodies.push(body);
    if (url.includes('generativelanguage')) return Response.json({ usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20, thoughtsTokenCount: 100, totalTokenCount: 170 },
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(draft) }] } }] });
    return Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: '```json\n' + JSON.stringify(draft) + '\n```' }], usage: { input_tokens: 40, output_tokens: 30 } });
  }) as typeof fetch;
  const g = await gen({ WORKFLOW_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' }, transport);
  assert.deepEqual(g.value, draft);
  assert.deepEqual(g.usage, { input_tokens: 50, output_tokens: 120, total_tokens: 170 });   // 추론 토큰 포함
  assert.equal(bodies[0]!.generationConfig.maxOutputTokens, 8192);
  assert.equal(bodies[0]!.generationConfig.responseMimeType, 'application/json');
  assert.ok(bodies[0]!.generationConfig.responseJsonSchema, '스키마를 보낸다');
  const c = await gen({ WORKFLOW_PROVIDER: 'claude', CLAUDE_API_KEY: 'c' }, transport);
  assert.deepEqual(c.value, draft, '코드 블록에 싸인 JSON도 읽는다');
  assert.equal(bodies[1]!.max_tokens, 16000);   // Claude 어댑터는 출력 한도 16,000 고정(단계와 같음)
  assert.equal(bodies[1]!.output_config, undefined, 'Claude는 스키마를 지시문에 넣는다');
  assert.match(JSON.stringify(bodies[1]!.system), /출력 형식/);
  assert.ok(urls[0]!.includes('generativelanguage') && urls[1]!.includes('anthropic'));
  assert.equal(createGenerationProvider({ ...MODELS, WORKFLOW_PROVIDER: 'claude', CLAUDE_API_KEY: 'c' }).outputMode, 'prompt');
});

test('계획 생성기(직접 연결): 429는 다시 시도할 수 있는 오류, 키 오류는 다시 시도하지 않는 오류로 바꾼다', async () => {
  const status = (n: number) => (async () => Response.json({ error: { message: 'x' } }, { status: n })) as unknown as typeof fetch;
  await assert.rejects(gen({ WORKFLOW_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' }, status(429)), (e: unknown) => e instanceof GenerationError && e.code === 'HTTP_429' && e.retryable);
  await assert.rejects(gen({ WORKFLOW_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' }, status(401)), (e: unknown) => e instanceof GenerationError && e.code === 'HTTP_401' && !e.retryable);
  const cut = (async () => Response.json({ usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] })) as unknown as typeof fetch;
  await assert.rejects(gen({ WORKFLOW_PROVIDER: 'gemini', GEMINI_API_KEY: 'g' }, cut), (e: unknown) => e instanceof GenerationError && e.code === 'INCOMPLETE_RESPONSE' && /MAX_TOKENS/.test(e.message));
});

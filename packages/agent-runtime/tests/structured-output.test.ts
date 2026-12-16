import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  decodeStructured, defineStructuredOutput, structuredRequestFields, structuredRoute, StructuredOutputUnsupportedError, wireOf,
} from '../src/providers/structured.js';
import { stepOutput, stepResponseSchema } from '../src/execution/schema.js';
import { responseJsonSchema, workflowDraftOutput } from '../src/generator/schema.js';
import { createGenerationProvider } from '../src/generator/provider.js';
import { modelFailure } from '../src/execution/errors.js';
import { runModel } from '../src/run.js';
import { executeDraft } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';

const sample = defineStructuredOutput('sample_out', z.object({ answer: z.string().min(1) }).strict(),
  { type: 'object', additionalProperties: false, properties: { answer: { type: 'string' } }, required: ['answer'] });

test('정의 하나를 공급자별 요청 형식으로 바꾼다', () => {
  assert.deepEqual(structuredRequestFields('chat_completions', sample),
    { response_format: { type: 'json_schema', json_schema: { name: 'sample_out', strict: true, schema: sample.schema } } });
  assert.deepEqual(structuredRequestFields('openai_responses', sample),
    { text: { format: { type: 'json_schema', name: 'sample_out', strict: true, schema: sample.schema } } });
  assert.throws(() => structuredRequestFields('gemini_direct', sample), StructuredOutputUnsupportedError);
});

test('연결 설정에서 요청 경로를 고른다', () => {
  for (const provider of ['openai', 'gemini', 'claude']) assert.equal(structuredRoute({ backend: 'factchat', provider }), 'chat_completions');
  assert.equal(structuredRoute({ backend: 'direct', provider: 'openai' }), 'openai_responses');
  assert.equal(structuredRoute({ backend: 'direct', provider: 'gemini' }), 'gemini_direct');
});

test('공급자가 받지 않는 이름은 정의할 때 거부한다', () => {
  for (const name of ['', 'has space', '한글', 'x'.repeat(65)]) assert.throws(() => defineStructuredOutput(name, z.string(), {}));
  assert.equal(defineStructuredOutput('a-b_1', z.string(), {}).name, 'a-b_1');
});

test('응답 검증: JSON 구문 오류와 형식 위반을 다른 코드로 돌려주고 원문을 남기지 않는다', () => {
  assert.deepEqual(decodeStructured('{"answer":"네"}', sample), { ok: true, value: { answer: '네' } });
  assert.deepEqual(decodeStructured('```json\n{"answer":"네"}\n```', sample), { ok: true, value: { answer: '네' } });
  assert.deepEqual(decodeStructured('설명 secret-text {"answer":"네"}', sample), { ok: false, code: 'MODEL_INVALID_JSON', fields: [] });
  const wrong = decodeStructured('{"answer":"","extra":"secret-text"}', sample);
  assert.equal(wrong.ok, false);
  assert.ok(!wrong.ok);
  assert.equal(wrong.code, 'MODEL_OUTPUT_SCHEMA_INVALID');
  assert.deepEqual(wrong.fields.sort(), [': unrecognized_keys', 'answer: too_small']);
  assert.ok(!JSON.stringify(wrong).includes('secret-text'));
});

test('실행 단계 정의는 요청 스키마와 로컬 계약을 함께 담는다', () => {
  const ports = [{ name: 'report', required: true }, { name: 'note', required: false }];
  const work = stepOutput(ports, false), review = stepOutput(ports, true);
  assert.equal(work.name, 'workflow_step');
  assert.deepEqual(work.schema, stepResponseSchema(ports, false));
  assert.deepEqual(wireOf(review), { name: 'workflow_step', schema: stepResponseSchema(ports, true) });
  // The wire asks for every key; locally an empty optional port is accepted, an empty required one is not.
  assert.ok(decodeStructured(JSON.stringify({ outputs: { report: '본문', note: '' }, verdict: 'pass', issues: [] }), review).ok);
  const empty = decodeStructured(JSON.stringify({ outputs: { report: ' ', note: '' }, verdict: 'pass', issues: [] }), review);
  assert.ok(!empty.ok && empty.code === 'MODEL_OUTPUT_SCHEMA_INVALID' && empty.fields.includes('outputs.report: too_small'));
  // A work step's verdict is not used; a final review's must be pass or needs_revision.
  const normalized = decodeStructured(JSON.stringify({ outputs: { report: '본문' }, verdict: 'pass', issues: [] }), work);
  assert.ok(normalized.ok && normalized.value.verdict === null);
  assert.ok(!decodeStructured(JSON.stringify({ outputs: { report: '본문' }, verdict: null, issues: [] }), review).ok);
});

test('계획 생성 정의는 기존 응답 스키마와 같은 검증 스키마를 쓴다', () => {
  const draft = workflowDraftOutput();
  assert.equal(draft, workflowDraftOutput());
  assert.equal(draft.name, 'workflow_draft');
  assert.deepEqual(draft.schema, responseJsonSchema());
  assert.ok(decodeStructured(JSON.stringify(sampleDraft()), draft).ok);
  const broken = decodeStructured(JSON.stringify({ ...sampleDraft(), schema_version: '9' }), draft);
  assert.ok(!broken.ok && broken.code === 'MODEL_OUTPUT_SCHEMA_INVALID' && broken.fields[0] === 'schema_version: invalid_value');
});

for (const [name, env, url, format] of [
  ['학교 Gateway', { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'secret', WORKFLOW_MODEL: 'm' }, /gateway\/chat\/completions\/$/, (body: any) => ({ response_format: body.response_format })],
  ['OpenAI 본사', { AI_BACKEND: 'direct', OPENAI_API_KEY: 'secret', WORKFLOW_MODEL: 'm' }, /api\.openai\.com\/v1\/responses$/, (body: any) => ({ text: body.text })],
] as const) test(`계획 생성(${name})과 실행 단계가 같은 틀로 요청 형식을 만든다`, async () => {
  const route = name === '학교 Gateway' ? 'chat_completions' : 'openai_responses';
  const bodies: any[] = [];
  const reply = (text: string) => route === 'chat_completions'
    ? Response.json({ choices: [{ finish_reason: 'stop', message: { content: text } }] })
    : Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text }] }] });
  const transport = async (target: string | URL | Request, init?: RequestInit) => {
    assert.match(String(target), url); bodies.push(JSON.parse(String(init?.body))); return reply('{}');
  };
  await createGenerationProvider({ ...env, WORKFLOW_PROVIDER: 'openai' }, transport as typeof fetch)
    .generate({ system: 's', context: 'c', maxOutputTokens: 1000, signal: new AbortController().signal });
  const step = stepOutput([{ name: 'report', required: true }], true);
  await runModel('openai', '작업', { ...env, OPENAI_MODEL: 'm' }, transport as typeof fetch, { structured: wireOf(step) });
  assert.deepEqual(format(bodies[0]), structuredRequestFields(route, workflowDraftOutput()));
  assert.deepEqual(format(bodies[1]), structuredRequestFields(route, step));
});

test('본사 Gemini는 구조화 요청만 호출 전에 STRUCTURED_OUTPUT_UNSUPPORTED로 막고 일반 요청은 그대로 보낸다', async () => {
  const env = { AI_BACKEND: 'direct', GEMINI_API_KEY: 'secret', GEMINI_MODEL: 'm' };
  let calls = 0;
  const transport = (async () => { calls++; return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '답' }] } }] }); }) as typeof fetch;
  const error = await runModel('gemini', '작업', env, transport, { structured: wireOf(sample) }).catch(e => e);
  assert.ok(error instanceof StructuredOutputUnsupportedError);
  assert.equal(calls, 0);
  assert.equal(modelFailure(error).code, 'STRUCTURED_OUTPUT_UNSUPPORTED');
  assert.equal((await runModel('gemini', '작업', env, transport)).text, '답');
  assert.equal(calls, 1);
});

test('실행 기록에 미지원 공급자·JSON 구문 오류·형식 위반이 구분된 코드로 남는다', async () => {
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
  const inputs = { proposals: '원본', requirements: '조건' };
  const run = (call: Parameters<typeof executeDraft>[2]) => executeDraft(saved, inputs, call, new AbortController().signal);
  const unsupported = await run(async () => { throw new StructuredOutputUnsupportedError(); });
  assert.deepEqual([unsupported.error, unsupported.diagnostic?.phase], ['STRUCTURED_OUTPUT_UNSUPPORTED', 'model_call']);
  const invalidJson = await run(async () => 'not json');
  assert.deepEqual([invalidJson.error, invalidJson.diagnostic?.phase], ['MODEL_INVALID_JSON', 'json_parse']);
  const invalidShape = await run(async () => JSON.stringify({ outputs: { wrong: 'x' }, verdict: null, issues: [] }));
  assert.deepEqual([invalidShape.error, invalidShape.diagnostic?.phase], ['MODEL_OUTPUT_SCHEMA_INVALID', 'output_validation']);
  assert.ok(invalidShape.diagnostic?.fields.length);
});

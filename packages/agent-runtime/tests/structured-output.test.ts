import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  decodeStructured, defineStructuredOutput, parseLooseModelJson, relaxedSchema, stepRequest, structuredInstruction,
  structuredRequestFields, structuredSupport, StructuredOutputUnsupportedError, wireOf, type StructuredMode,
} from '../src/providers/structured.js';
import { stepOutput, stepResponseSchema } from '../src/execution/schema.js';
import { responseJsonSchema, workflowDraftOutput } from '../src/generator/schema.js';
import { createGenerationProvider } from '../src/generator/provider.js';
import { modelFailure } from '../src/execution/errors.js';
import { runModel } from '../src/run.js';
import { executeDraft } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';

const sample = defineStructuredOutput('sample_out', z.object({ answer: z.string().min(1) }).strict(),
  { type: 'object', additionalProperties: false, properties: { answer: { type: 'string', minLength: 1 } }, required: ['answer'] });
const as = (mode: StructuredMode) => ({ ...wireOf(sample), mode });

// Keywords Anthropic's structured outputs reject, and its explicit limits (docs, "Schema complexity limits").
const REJECTED = ['minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems'];
function audit(schema: unknown) {
  const found = new Set<string>(); let optional = 0, unions = 0, minItems = 0;
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    for (const key of REJECTED) if (key in n) found.add(key);
    if (typeof n.minItems === 'number') minItems = Math.max(minItems, n.minItems);
    if (n.properties && typeof n.properties === 'object') {
      const required = new Set(n.required as string[] ?? []);
      for (const [name, child] of Object.entries(n.properties as Record<string, Record<string, unknown>>)) {
        if (!required.has(name)) optional++;
        if (child.anyOf || Array.isArray(child.type)) unions++;
        walk(child);
      }
    }
    for (const [key, child] of Object.entries(n)) if (key !== 'properties') walk(child);
  };
  walk(schema);
  return { rejected: [...found].sort(), optional, unions, minItems };
}

test('정의 하나를 연결의 방식(strict·relaxed·prompt)에 맞는 요청 형식으로 바꾼다', () => {
  assert.deepEqual(structuredRequestFields('chat_completions', as('strict')),
    { response_format: { type: 'json_schema', json_schema: { name: 'sample_out', strict: true, schema: sample.schema } } });
  assert.deepEqual(structuredRequestFields('openai_responses', as('strict')),
    { text: { format: { type: 'json_schema', name: 'sample_out', strict: true, schema: sample.schema } } });
  const relaxed = structuredRequestFields('chat_completions', as('relaxed')) as any;
  assert.deepEqual(relaxed.response_format.json_schema.schema.properties.answer, { type: 'string' });
  // Prompt mode asks for nothing in the body: the full schema goes into the system instruction instead.
  assert.deepEqual(structuredRequestFields('chat_completions', as('prompt')), {});
  assert.equal(structuredInstruction(as('strict')), '');
  assert.ok(structuredInstruction(as('prompt')).endsWith(JSON.stringify(sample.schema)));
  assert.match(structuredInstruction(as('prompt')), /JSON 객체 하나만 출력/);
});

test('연결별 지원 표: Claude는 실행 relaxed·생성 prompt, 본사 Gemini는 미지원', () => {
  const gateway = (provider: string) => structuredSupport({ backend: 'factchat', provider });
  assert.deepEqual(gateway('openai'), { route: 'chat_completions', step: 'strict', generator: 'strict' });
  assert.deepEqual(gateway('gemini'), { route: 'chat_completions', step: 'strict', generator: 'strict' });
  assert.deepEqual(gateway('claude'), { route: 'chat_completions', step: 'relaxed', generator: 'prompt' });
  assert.deepEqual(structuredSupport({ backend: 'direct', provider: 'openai' }), { route: 'openai_responses', step: 'strict', generator: 'strict' });
  assert.deepEqual(structuredSupport({ backend: 'direct', provider: 'gemini' }), { route: null, step: null, generator: null });
  assert.deepEqual(stepRequest({ backend: 'factchat', provider: 'claude' }, sample), { ...wireOf(sample), mode: 'relaxed' });
  assert.throws(() => stepRequest({ backend: 'direct', provider: 'gemini' }, sample), StructuredOutputUnsupportedError);
});

test('relaxed 스키마는 거절 키워드만 빼고 모양·열거·필수 항목과 포트 이름은 그대로 둔다', () => {
  const schema = {
    type: 'object', additionalProperties: false, required: ['pattern', 'items'],
    properties: {
      // Port names that look like keywords are names, not keywords.
      pattern: { type: 'string', minLength: 1, maxLength: 20, pattern: '^a' },
      items: { type: 'array', minItems: 4, maxItems: 30, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 9, enum: [1, 2] } },
      maybe: { anyOf: [{ type: 'string', maxLength: 5 }, { type: 'null' }] },
      one: { type: 'array', minItems: 1, items: { const: 'x' } },
    },
  };
  const before = structuredClone(schema);
  assert.deepEqual(relaxedSchema(schema), {
    type: 'object', additionalProperties: false, required: ['pattern', 'items'],
    properties: {
      pattern: { type: 'string' },
      items: { type: 'array', minItems: 1, items: { type: 'integer', enum: [1, 2] } },
      maybe: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      one: { type: 'array', minItems: 1, items: { const: 'x' } },
    },
  });
  assert.deepEqual(schema, before); // never mutates the definition
});

test('relaxed로 보내는 실행·계획 스키마는 Anthropic 문서의 거절 키워드가 없고 명시 한도 안이다', () => {
  const ports = ['report', 'pattern', 'note'].map((name, i) => ({ name, required: i < 2 }));
  for (const schema of [stepResponseSchema(ports, false), stepResponseSchema(ports, true), responseJsonSchema()]) {
    assert.ok(audit(schema).rejected.length > 0); // the definitions keep their limits for the validator
    const sent = audit(relaxedSchema(schema));
    assert.deepEqual(sent.rejected, []);
    assert.ok(sent.minItems <= 1);
    assert.ok(sent.optional <= 24 && sent.unions <= 16, JSON.stringify(sent)); // explicit limits: 24 optional, 16 unions
  }
  assert.deepEqual(audit(relaxedSchema(responseJsonSchema())), { rejected: [], optional: 0, unions: 5, minItems: 1 });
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

test('prompt 방식 응답은 코드 블록·설명 문장·닫힌 뒤 반복된 키가 있어도 첫 완결 객체만 쓴다', () => {
  assert.deepEqual(parseLooseModelJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseLooseModelJson('결과입니다.\n```json\n{"a":"}"}\n```\n끝'), { a: '}' });
  assert.deepEqual(parseLooseModelJson('{"a":{"b":"{"}},"questions":[],"workflow":null}'), { a: { b: '{' } });
  // A code sample inside a string closes the fence early; the whole answer is searched instead.
  assert.deepEqual(parseLooseModelJson('계획입니다.\n```json\n{"task":"예시 ```bash\\nls\\n``` 실행"}\n```'), { task: '예시 ```bash\nls\n``` 실행' });
  assert.equal(parseLooseModelJson('형식은 {이렇게} 씁니다.\n```json\n{"a":\n```'), '형식은 {이렇게} 씁니다.\n```json\n{"a":\n```');
  assert.equal(parseLooseModelJson('JSON 없음'), 'JSON 없음'); // left to validation and the repair loop
  assert.equal(parseLooseModelJson('{"a":'), '{"a":');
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
  // Limits dropped from a relaxed request are still enforced here.
  const long = decodeStructured(JSON.stringify({ outputs: { report: '가'.repeat(20001) }, verdict: 'pass', issues: [] }), review);
  assert.ok(!long.ok && long.fields.includes('outputs.report: too_big'));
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

/** Sends one plan generation and one structured step call, and returns both request bodies. */
async function requestBodies(env: Record<string, string>, provider: string, answer = '{}') {
  const bodies: any[] = [], urls: string[] = [];
  const chat = !!env.FACTCHAT_API_KEY;
  const transport = (async (target: string | URL | Request, init?: RequestInit) => {
    urls.push(String(target)); bodies.push(JSON.parse(String(init?.body)));
    return chat ? Response.json({ choices: [{ finish_reason: 'stop', message: { content: answer } }] })
      : Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: answer }] }] });
  }) as typeof fetch;
  const generator = createGenerationProvider({ ...env, WORKFLOW_PROVIDER: provider, WORKFLOW_MODEL: 'm' }, transport);
  const reply = await generator.generate({ system: '계획 지시', context: 'c', maxOutputTokens: 1000, signal: new AbortController().signal });
  const step = stepOutput([{ name: 'report', required: true }], true);
  const prefix = provider.toUpperCase();
  await runModel(provider, '작업', { ...env, [`${prefix}_MODEL`]: 'm' }, transport, { structured: wireOf(step), system: '실행 지시' });
  return { generator, reply, step, plan: bodies[0], run: bodies[1], urls };
}
const GATEWAY = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'secret' };

for (const provider of ['openai', 'gemini']) test(`학교 Gateway ${provider}: 계획 생성과 실행 단계 모두 strict response_format`, async () => {
  const { generator, plan, run, step, urls } = await requestBodies(GATEWAY, provider);
  assert.ok(urls.every(url => /gateway\/chat\/completions\/$/.test(url)));
  assert.equal(generator.structuredMode, 'strict');
  assert.deepEqual(plan.response_format, structuredRequestFields('chat_completions', { ...wireOf(workflowDraftOutput()), mode: 'strict' }).response_format);
  assert.deepEqual(run.response_format.json_schema.schema, step.schema); // unchanged, limits included
  assert.equal(plan.messages[0].content, '계획 지시');
  assert.equal(run.messages[0].content, '실행 지시');
});

test('학교 Gateway Claude: 실행 단계는 relaxed response_format, 계획 생성은 prompt 방식', async () => {
  const fenced = `계획입니다.\n\`\`\`json\n${JSON.stringify(sampleDraft())}\n\`\`\``;
  const { generator, reply, plan, run, step } = await requestBodies(GATEWAY, 'claude', fenced);
  // Step: provider-enforced, without the keywords Claude rejects.
  assert.deepEqual(run.response_format.json_schema.schema, relaxedSchema(step.schema));
  assert.deepEqual(audit(run.response_format.json_schema.schema).rejected, []);
  assert.equal(run.messages[0].content, '실행 지시');
  // Plan: no response_format; the full schema rides in the system instruction; the reply is parsed loosely.
  assert.equal(generator.structuredMode, 'prompt');
  assert.equal(plan.response_format, undefined);
  assert.equal(plan.messages[0].content, '계획 지시' + structuredInstruction({ ...wireOf(workflowDraftOutput()), mode: 'prompt' }));
  assert.ok(plan.messages[0].content.includes(JSON.stringify(responseJsonSchema())));
  assert.deepEqual(reply.value, sampleDraft());
});

test('OpenAI 본사: 계획 생성과 실행 단계 모두 strict text.format', async () => {
  const { generator, plan, run, step, urls } = await requestBodies({ AI_BACKEND: 'direct', OPENAI_API_KEY: 'secret' }, 'openai');
  assert.ok(urls.every(url => /api\.openai\.com\/v1\/responses$/.test(url)));
  assert.equal(generator.structuredMode, 'strict');
  assert.deepEqual(plan.text, { format: { type: 'json_schema', name: 'workflow_draft', strict: true, schema: responseJsonSchema() } });
  assert.deepEqual(run.text, { format: { type: 'json_schema', name: 'workflow_step', strict: true, schema: step.schema } });
  assert.equal(plan.instructions, '계획 지시');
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
  assert.throws(() => createGenerationProvider({ ...env, WORKFLOW_PROVIDER: 'gemini' }), (e: any) => e.code === 'CONFIG_UNSUPPORTED');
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

test('실행 단계는 stepOutput 정의로 요청하고 같은 정의로 응답을 검증한다', async () => {
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
  const wires: unknown[] = [];
  const record = await executeDraft(saved, { proposals: '원본', requirements: '조건' }, async (prompt, _signal, structured) => {
    wires.push(structured);
    const task = JSON.parse(prompt);
    return JSON.stringify({ outputs: Object.fromEntries(task.output_ports.map((p: { name: string }) => [p.name, '결과'])), verdict: task.task.kind === 'final_review' ? 'pass' : null, issues: [] });
  }, new AbortController().signal);
  assert.equal(record.status, 'completed');
  const nodes = sampleDraft().workflow!.nodes.filter(n => n.task);
  assert.deepEqual(wires, nodes.map(n => wireOf(stepOutput(n.output_ports, n.task!.kind === 'final_review'))));
});

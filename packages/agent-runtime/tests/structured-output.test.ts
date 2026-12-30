import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  decodeStructured, defineStructuredOutput, geminiSchema, outputFields, parseLooseModelJson, relaxedSchema, structuredInstruction,
  structuredRequestFields, structuredModelBlocked, structuredSupport, wireOf, type StructuredMode,
} from '../src/providers/structured.js';
import { stepOutput, stepResponseSchema } from '../src/execution/schema.js';
import { DraftResponseSchema, responseJsonSchema, workflowDraftOutput } from '../src/generator/schema.js';
import { createGenerationProvider, createOpenAIProvider, GenerationError } from '../src/generator/provider.js';
import { generateWorkflow } from '../src/generator/generate.js';
import { ProviderError } from '../src/types.js';
import { MAX_RESPONSE_BYTES, type Transport } from '../src/providers/http.js';
import { modelFailure } from '../src/execution/errors.js';
import { runModel } from '../src/run.js';
import { executeDraft } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';

const sample = defineStructuredOutput('sample_out', z.object({ answer: z.string().min(1) }).strict(),
  { type: 'object', additionalProperties: false, properties: { answer: { type: 'string', minLength: 1 } }, required: ['answer'] });
const as = (mode: StructuredMode) => ({ ...wireOf(sample), mode });

// Keywords Anthropic's structured outputs reject, and its explicit limits (docs, "Schema complexity limits").
const REJECTED = ['minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems'];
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
  assert.deepEqual(relaxed.response_format.json_schema.schema.properties.answer, { type: 'string', description: '{minLength: 1}' });
  // Anthropic's own field has no name or strict.
  assert.deepEqual(structuredRequestFields('anthropic_messages', as('relaxed')),
    { output_config: { format: { type: 'json_schema', schema: relaxedSchema(sample.schema) } } });
  // Gemini's has neither as well, and the adapter puts it inside generationConfig.
  assert.deepEqual(structuredRequestFields('gemini_generate_content', as('relaxed')),
    { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: geminiSchema(sample.schema) } } });
  // Prompt mode asks for nothing in the body: the full schema goes into the system instruction instead.
  assert.deepEqual(structuredRequestFields('chat_completions', as('prompt')), {});
  assert.equal(structuredInstruction(as('strict')), '');
  assert.ok(structuredInstruction(as('prompt')).endsWith(JSON.stringify(sample.schema)));
  assert.match(structuredInstruction(as('prompt')), /JSON 객체 하나만 출력/);
});

test('연결별 지원 표: Gateway Claude는 실행 relaxed·생성 prompt, 본사 Claude·Gemini는 둘 다 relaxed', () => {
  const gateway = (provider: string) => structuredSupport({ backend: 'factchat', provider });
  assert.deepEqual(gateway('openai'), { route: 'chat_completions', step: 'strict', generator: 'strict' });
  assert.deepEqual(gateway('gemini'), { route: 'chat_completions', step: 'strict', generator: 'strict' });
  assert.deepEqual(gateway('claude'), { route: 'chat_completions', step: 'relaxed', generator: 'prompt' });
  assert.deepEqual(structuredSupport({ backend: 'direct', provider: 'openai' }), { route: 'openai_responses', step: 'strict', generator: 'strict' });
  assert.deepEqual(structuredSupport({ backend: 'direct', provider: 'gemini' }), { route: 'gemini_generate_content', step: 'relaxed', generator: 'relaxed' });
  assert.deepEqual(structuredSupport({ backend: 'direct', provider: 'claude' }), { route: 'anthropic_messages', step: 'relaxed', generator: 'relaxed' });
  assert.deepEqual(outputFields({ backend: 'factchat', provider: 'claude' }, sample), structuredRequestFields('chat_completions', as('relaxed')));
  assert.deepEqual(outputFields({ backend: 'direct', provider: 'gemini' }, sample), structuredRequestFields('gemini_generate_content', as('relaxed')));
});

test('relaxed 스키마는 제한만 설명으로 옮기고 모양·열거·필수 항목과 포트 이름은 그대로 둔다', () => {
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
      pattern: { type: 'string', pattern: '^a', description: '{minLength: 1, maxLength: 20}' },
      items: { type: 'array', description: '{minItems: 4, maxItems: 30, uniqueItems: true}', items: { type: 'integer', enum: [1, 2], description: '{minimum: 0, maximum: 9}' } },
      maybe: { anyOf: [{ type: 'string', description: '{maxLength: 5}' }, { type: 'null' }] },
      one: { type: 'array', minItems: 1, items: { const: 'x' } },
    },
  });
  assert.deepEqual(schema, before); // never mutates the definition
});

test('relaxed로 바꾼 실행·계획 스키마는 Anthropic 문서의 거절 키워드가 없고 명시 한도 안이다', () => {
  const ports = ['report', 'pattern', 'note'].map((name, i) => ({ name, required: i < 2 }));
  for (const schema of [stepResponseSchema(ports, false), stepResponseSchema(ports, true), responseJsonSchema()]) {
    assert.ok(audit(schema).rejected.length > 0); // the definitions keep their limits for the validator
    const sent = audit(relaxedSchema(schema));
    assert.deepEqual(sent.rejected, []);
    assert.ok(sent.minItems <= 1);
    assert.ok(sent.optional <= 24 && sent.unions <= 16, JSON.stringify(sent)); // explicit limits: 24 optional, 16 unions
  }
  assert.deepEqual(audit(relaxedSchema(responseJsonSchema())), { rejected: [], optional: 0, unions: 6, minItems: 1 });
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

test('계획 생성 정의: 이유 없음(null)인 정상 응답을 받아 저장 형식으로 읽고, hitl_policy가 빠진 응답은 거부한다', () => {
  // KAN-75: the sent schema requires both approval fields and "no reason" is null there; the plan has no null reason.
  const reply = sampleDraft() as any;
  for (const n of reply.workflow.nodes) if (n.task) Object.assign(n.task, { hitl_policy: 'none', hitl_reason: null });
  const read = decodeStructured(JSON.stringify(reply), workflowDraftOutput());
  assert.ok(read.ok, JSON.stringify(read));
  assert.ok(!JSON.stringify(read.value).includes('hitl_reason'));
  assert.deepEqual(DraftResponseSchema.parse(read.value), read.value);
  delete reply.workflow.nodes[4].task.hitl_policy;
  const missing = decodeStructured(JSON.stringify(reply), workflowDraftOutput());
  assert.ok(!missing.ok && missing.code === 'MODEL_OUTPUT_SCHEMA_INVALID');
  assert.deepEqual(missing.fields, ['workflow.nodes.4.task.hitl_policy: invalid_value']);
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
  await runModel(provider, '작업', { ...env, [`${prefix}_MODEL`]: 'm' }, transport, { output: wireOf(step), system: '실행 지시' });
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
  // Step: provider-enforced, limits moved to descriptions.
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

test('Claude 본사: 실행 단계는 relaxed output_config로 보낸다', async () => {
  const env = { AI_BACKEND: 'direct', CLAUDE_API_KEY: 'secret', CLAUDE_MODEL: 'm' };
  const step = stepOutput([{ name: 'report', required: true }], true);
  let body: any;
  await runModel('claude', '작업', env, async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] });
  }, { output: wireOf(step) });
  assert.deepEqual(body.output_config, { format: { type: 'json_schema', schema: relaxedSchema(step.schema) } });
});

test('본사 Gemini: 실행 단계는 responseFormat으로 보내고, 옮길 수 없는 스키마만 호출 전에 막고, 일반 요청은 그대로다', async () => {
  const env = { AI_BACKEND: 'direct', GEMINI_API_KEY: 'secret', GEMINI_MODEL: 'm' }, step = stepOutput([{ name: 'report', required: true }], false);
  const bodies: any[] = [];
  const transport: Transport = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '가' }, { text: '나' }] } }] });
  };
  assert.equal((await runModel('gemini', '작업', env, transport, { output: wireOf(step) })).text, '가나');
  assert.deepEqual(bodies[0].generationConfig.responseFormat, { text: { mimeType: 'APPLICATION_JSON', schema: geminiSchema(step.schema) } });
  assert.equal((await runModel('gemini', '작업', env, transport)).text, '가\n나');
  assert.deepEqual(bodies[1].generationConfig, { maxOutputTokens: 8192 });
  const error = await runModel('gemini', '작업', env, transport, { output: { name: 'x', schema: { oneOf: [] } } }).catch(e => e);
  assert.ok(error instanceof ProviderError && error.code === 'unsupported_output');
  assert.equal(modelFailure(error).code, 'STRUCTURED_OUTPUT_UNSUPPORTED');
  assert.equal(bodies.length, 2);
});

test('실행 기록에 미지원 공급자·JSON 구문 오류·형식 위반이 구분된 코드로 남는다', async () => {
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
  const inputs = { proposals: '원본', requirements: '조건' };
  const run = (call: Parameters<typeof executeDraft>[2]) => executeDraft(saved, inputs, call, new AbortController().signal);
  const unsupported = await run(async () => { throw new ProviderError('unsupported_output', '미지원'); });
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
  const record = await executeDraft(saved, { proposals: '원본', requirements: '조건' }, async (prompt, _signal, output) => {
    wires.push(output);
    const task = JSON.parse(prompt);
    return JSON.stringify({ outputs: Object.fromEntries(task.output_ports.map((p: { name: string }) => [p.name, '결과'])), verdict: task.task.kind === 'final_review' ? 'pass' : null, issues: [] });
  }, new AbortController().signal);
  assert.equal(record.status, 'completed');
  const nodes = sampleDraft().workflow!.nodes.filter(n => n.task);
  assert.deepEqual(wires, nodes.map(n => wireOf(stepOutput(n.output_ports, n.task!.kind === 'final_review'))));
});

// --- Plan generation on the common Provider contract (D1) ---
const plan = (transport: Transport, gateway = false) => gateway
  ? createGenerationProvider({ ...GATEWAY, WORKFLOW_PROVIDER: 'openai', WORKFLOW_MODEL: 'm' }, transport)
  : createOpenAIProvider({ key: 'secret', model: 'm' }, transport);
const planCall = (signal = new AbortController().signal) => ({ system: 's', context: 'c', maxOutputTokens: 1000, signal });
const planFailure = async (transport: Transport, gateway = false, signal?: AbortSignal): Promise<GenerationError> => {
  const error = await plan(transport, gateway).generate(planCall(signal)).then(() => null, e => e);
  assert.ok(error instanceof GenerationError, String(error));
  return error;
};

test('계획 생성: 공통 오류가 기존 계획 오류 코드·재시도 여부로 바뀌고 원문을 남기지 않는다', async () => {
  const cases: [string, Transport, string, boolean][] = [
    ...([[400, false], [401, false], [408, true], [429, true], [500, true], [503, true], [529, true]] as const)
      .map(([status, retryable]): [string, Transport, string, boolean] => [String(status), async () => new Response('SECRET', { status }), `HTTP_${status}`, retryable]),
    ['크기 초과', async () => new Response('{}', { headers: { 'content-length': String(MAX_RESPONSE_BYTES + 1) } }), 'RESPONSE_TOO_LARGE', false],
    ['깨진 본문', async () => new Response('SECRET not json'), 'API_RESPONSE_INVALID', false],
    ['연결 실패', async () => { throw new Error('SECRET'); }, 'NETWORK_ERROR', true],
  ];
  for (const gateway of [false, true]) for (const [name, transport, code, retryable] of cases) {
    const error = await planFailure(transport, gateway);
    assert.deepEqual([error.code, error.retryable], [code, retryable], name);
    assert.ok(!error.message.includes('SECRET'), name);
  }
});

test('계획 생성: 안전 차단은 MODEL_REFUSAL(D6), 예상 밖 도구 호출은 API_RESPONSE_INVALID, 실패에도 사용량을 남긴다', async () => {
  const usage = { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 };
  const chat = (choice: object): Transport => async () => Response.json({ choices: [choice], usage });
  for (const [choice, code] of [
    [{ finish_reason: 'content_filter', message: { content: '' } }, 'MODEL_REFUSAL'],
    [{ finish_reason: 'length', message: { content: '{}' } }, 'INCOMPLETE_RESPONSE'],
    [{ finish_reason: 'stop', message: { content: '{}', tool_calls: [{}] } }, 'API_RESPONSE_INVALID'],
    [{ finish_reason: 'stop', message: { content: ' ' } }, 'EMPTY_RESPONSE'],
  ] as const) {
    const error = await planFailure(chat(choice), true);
    assert.deepEqual([error.code, error.retryable, error.usage?.total_tokens], [code, false, 7]);
  }
  const blocked = await planFailure(async () => Response.json({ status: 'incomplete', incomplete_details: { reason: 'content_filter' }, output: [] }));
  assert.equal(blocked.code, 'MODEL_REFUSAL');
});

test('계획 생성: 이미 취소했으면 호출하지 않고 CANCELLED', async () => {
  const never: Transport = async () => { throw new Error('must not call'); };
  assert.equal((await planFailure(never, false, AbortSignal.abort())).code, 'CANCELLED');
});

test('계획 생성: 재시도 가능한 오류는 정해진 횟수만 다시 부른다', async () => {
  let calls = 0;
  const reply = { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(sampleDraft()) }] }] };
  const flaky = await generateWorkflow(DEMO_REQUEST, plan(async () => ++calls === 1 ? new Response('', { status: 503 }) : Response.json(reply)), { retryDelayMs: 0 });
  assert.deepEqual([flaky.outcome, flaky.stats.api_retries, calls], ['draft', 1, 2]);
  calls = 0;
  const denied = await generateWorkflow(DEMO_REQUEST, plan(async () => { calls++; return new Response('', { status: 401 }); }), { retryDelayMs: 0 });
  assert.deepEqual([denied.error?.code, calls], ['HTTP_401', 1]);
});

test('OpenAI 본사: 구조화 답이 여러 조각으로 와도 JSON이 깨지지 않게 잇는다', async () => {
  const json = JSON.stringify(sampleDraft()), cut = json.indexOf('"goal":"') + 10; // inside a string value
  const transport: Transport = async () => Response.json({ status: 'completed', output: [{ type: 'message', content: [json.slice(0, cut), json.slice(cut)].map(text => ({ type: 'output_text', text })) }] });
  assert.deepEqual((await plan(transport).generate(planCall())).value, sampleDraft());
});

// --- KAN-100: plan generation on the direct Claude and Gemini connections. Mock HTTP only; response shapes follow
// https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons and
// https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta (Candidate, PromptFeedback, UsageMetadata)
const never: Transport = async () => { throw new Error('must not call'); };
const planJson = JSON.stringify(sampleDraft());
const DIRECT = {
  claude: {
    env: { AI_BACKEND: 'direct', WORKFLOW_PROVIDER: 'claude', CLAUDE_API_KEY: 'claude-key', CLAUDE_MODEL: 'm', FACTCHAT_API_KEY: 'school-key' },
    url: 'https://api.anthropic.com/v1/messages', header: 'x-api-key', key: 'claude-key',
    reply: (...texts: string[]): object => ({ id: 'r1', stop_reason: 'end_turn', content: texts.map(text => ({ type: 'text', text })), usage: { input_tokens: 3, output_tokens: 4 } }),
    stopped: { refused: { stop_reason: 'refusal', content: [] }, cut: { stop_reason: 'max_tokens', content: [{ type: 'text', text: planJson.slice(0, 50) }] } },
    limit: (body: any) => body.max_tokens, system: (body: any) => body.system, prompt: (body: any) => body.messages[0].content,
    format: (body: any) => body.output_config, expected: () => ({ format: { type: 'json_schema', schema: relaxedSchema(responseJsonSchema()) } }),
  },
  gemini: {
    env: { AI_BACKEND: 'direct', WORKFLOW_PROVIDER: 'gemini', GEMINI_API_KEY: 'gemini-key', GEMINI_MODEL: 'm', FACTCHAT_API_KEY: 'school-key' },
    url: 'https://generativelanguage.googleapis.com/v1beta/models/m:generateContent', header: 'x-goog-api-key', key: 'gemini-key',
    reply: (...texts: string[]): object => ({ responseId: 'r1', candidates: [{ finishReason: 'STOP', content: { parts: texts.map(text => ({ text })) } }], usageMetadata: { promptTokenCount: 3, totalTokenCount: 7 } }),
    stopped: { refused: { candidates: [{ finishReason: 'SAFETY' }] }, cut: { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: planJson.slice(0, 50) }] } }] } },
    limit: (body: any) => body.generationConfig.maxOutputTokens, system: (body: any) => body.systemInstruction.parts[0].text, prompt: (body: any) => body.contents[0].parts[0].text,
    format: (body: any) => body.generationConfig.responseFormat, expected: () => ({ text: { mimeType: 'APPLICATION_JSON', schema: geminiSchema(responseJsonSchema()) } }),
  },
};

for (const [name, c] of Object.entries(DIRECT)) {
  test(`${name} 본사 계획 생성: 구조화 요청을 본사 키로 보내고 받은 계획이 검증을 통과한다`, async () => {
    const cut = planJson.indexOf('"goal":"') + 10; // inside a string value: parts are joined without a separator
    let calls = 0;
    const provider = createGenerationProvider(c.env, async (url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body)), headers = new Headers(init?.headers);
      assert.equal(String(url), c.url);
      assert.equal(headers.get(c.header), c.key);
      assert.ok(!JSON.stringify([...headers]).includes('school-key'));
      assert.deepEqual(c.format(body), c.expected());
      assert.equal(c.limit(body), 8192);
      // Not prompt mode: the schema is only in the request field.
      assert.ok(!c.system(body).includes('"additionalProperties"'));
      assert.ok(c.prompt(body).includes(DEMO_REQUEST.request));
      return Response.json(c.reply(planJson.slice(0, cut), planJson.slice(cut)));
    });
    assert.equal(provider.structuredMode, 'relaxed');
    const record = await generateWorkflow(DEMO_REQUEST, provider);
    assert.deepEqual([record.outcome, record.error, calls], ['draft', null, 1]);
    assert.deepEqual(record.response, sampleDraft());
    assert.deepEqual([record.stats.usage.total_tokens, record.attempts[0]?.response_id], [7, 'r1']);
  });

  test(`${name} 본사 계획 생성: 틀린 JSON과 스키마 위반은 기존 보정 흐름으로 고친다`, async () => {
    const tooLong = sampleDraft(); tooLong.intent.goal = '가'.repeat(4001); // a limit the relaxed request only describes
    for (const bad of ['{"schema_version":', '설명 ' + planJson, JSON.stringify({ ...sampleDraft(), schema_version: '9' }), JSON.stringify(tooLong)]) {
      let calls = 0;
      const repaired = await generateWorkflow(DEMO_REQUEST, createGenerationProvider(c.env, async () => Response.json(c.reply(++calls === 1 ? bad : planJson))));
      assert.deepEqual([repaired.outcome, repaired.stats.repairs, calls], ['draft', 1, 2], bad.slice(0, 30));
      assert.equal(repaired.attempts[0]?.validation.errors[0]?.code, 'SCHEMA_INVALID');
    }
    const failed = await generateWorkflow(DEMO_REQUEST, createGenerationProvider(c.env, async () => Response.json(c.reply('{}'))), { maxRepairs: 1 });
    assert.deepEqual([failed.error?.code, failed.stats.model_calls], ['VALIDATION_FAILED', 2]);
  });

  test(`${name} 본사 계획 생성: 거절·끊김·빈 답·HTTP 오류가 다른 연결과 같은 코드로 끝난다`, async () => {
    const cases: [() => Response, string, number][] = [
      [() => Response.json(c.stopped.refused), 'MODEL_REFUSAL', 1],
      [() => Response.json(c.stopped.cut), 'INCOMPLETE_RESPONSE', 2], // asked again once (KAN-104)
      [() => Response.json(c.reply(' ')), 'EMPTY_RESPONSE', 1],
      [() => new Response('SECRET not json'), 'API_RESPONSE_INVALID', 1],
      // A schema or model the provider rejects is not retried as plain text.
      [() => new Response('SECRET', { status: 400 }), 'HTTP_400', 1],
      [() => new Response('SECRET', { status: 401 }), 'HTTP_401', 1],
      [() => new Response('SECRET', { status: 429 }), 'HTTP_429', 2],
    ];
    for (const [response, code, expected] of cases) {
      let calls = 0;
      const record = await generateWorkflow(DEMO_REQUEST, createGenerationProvider(c.env, async () => { calls++; return response(); }), { retryDelayMs: 0 });
      assert.deepEqual([record.outcome, record.error?.code, calls, record.stats.repairs], ['failed', code, expected, 0]);
      assert.ok(!JSON.stringify(record).includes('SECRET'));
    }
    const cancelled = await createGenerationProvider(c.env, never).generate(planCall(AbortSignal.abort())).catch(e => e);
    assert.equal(cancelled.code, 'CANCELLED');
  });
}

test('본사 계획 생성: 구조화 출력을 지원하지 않는 모델과 빠진 설정은 호출 전에 이유와 함께 막는다', () => {
  const blocked = {
    claude: ['claude-2.1', 'claude-instant-1.2', 'claude-3-5-sonnet-20241022', 'claude-opus-4-20250514', 'claude-sonnet-4-0'],
    gemini: ['gemini-embedding-001', 'gemini-4-live', 'gemini-4-live-translate',
      'gemini-3.8-flash-tts', 'gemini-3-pro-image', 'gemini-2.5-flash-native-audio-preview-12-2025'],
  };
  for (const provider of ['claude', 'gemini'] as const) for (const model of blocked[provider]) {
    assert.throws(() => createGenerationProvider({ ...DIRECT[provider].env, WORKFLOW_MODEL: model }, never),
      (e: any) => e instanceof GenerationError && e.code === 'CONFIG_UNSUPPORTED' && /구조화 출력을 지원하지 않습니다/.test(e.message), model);
    assert.equal(structuredModelBlocked({ backend: 'factchat', provider }, model), false); // Gateway connections are unchanged
  }
  for (const model of ['claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-opus-4-5-20251101', 'claude-sonnet-4-6', 'claude-fable-5'])
    assert.equal(structuredModelBlocked({ backend: 'direct', provider: 'claude' }, model), false, model);
  for (const model of ['gemini-4-carbon', 'gemini-3.8-flash', 'gemini-helium'])
    assert.equal(structuredModelBlocked({ backend: 'direct', provider: 'gemini' }, model), false, model);
  assert.throws(() => createGenerationProvider({ ...DIRECT.claude.env, CLAUDE_API_KEY: '' }, never), { code: 'CONFIG_INVALID', message: '.env에 CLAUDE_API_KEY를 입력하세요.' });
  assert.throws(() => createGenerationProvider({ ...DIRECT.gemini.env, GEMINI_MODEL: '' }, never), { code: 'CONFIG_INVALID', message: /GEMINI_MODEL/ });
});

test('본사 계획 생성: 계획 스키마를 옮길 수 없으면 호출 없이 CONFIG_UNSUPPORTED로 막는다', () => {
  const { schema } = workflowDraftOutput(); // the one shared definition: restored below
  schema.not = {}; // a keyword neither provider's form can carry
  try {
    for (const { env } of Object.values(DIRECT)) {
      let calls = 0;
      assert.throws(() => createGenerationProvider(env, async () => { calls++; return Response.json({}); }),
        (e: any) => e instanceof GenerationError && e.code === 'CONFIG_UNSUPPORTED' && /옮길 수 없습니다/.test(e.message), env.WORKFLOW_PROVIDER);
      assert.equal(calls, 0);
    }
  } finally { delete schema.not; }
});

test('Gemini 스키마: const는 값 하나인 enum으로, 강제되지 않는 제한은 설명으로 옮기고 나머지 미지원 형식은 거부한다', () => {
  const before = structuredClone(responseJsonSchema()), sent = geminiSchema(before) as any;
  assert.deepEqual(before, responseJsonSchema()); // never mutates the definition
  assert.deepEqual(sent.properties.schema_version, { type: 'string', enum: ['0.1'] });
  assert.deepEqual(sent.properties.questions, { type: 'array', maxItems: 3, items: { type: 'string', description: '{minLength: 1, maxLength: 4000}' } });
  for (const schema of [{}, { type: 'date' }, { type: 'string', const: null }, { type: 'string', const: 'x', enum: ['x'] }, { type: 'string', enum: [null] },
    { $ref: '#/$defs/a' }, { type: 'string', oneOf: [] }, { type: 'string', anyOf: [{ type: 'null' }] }, { type: 'array', items: [] }])
    assert.throws(() => geminiSchema(schema), { code: 'unsupported_output' }, JSON.stringify(schema));
});

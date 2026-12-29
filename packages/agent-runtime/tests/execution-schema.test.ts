import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepResponseSchema } from '../src/execution/schema.js';
import { executeDraft } from '../src/execution/run.js';
import { sampleDraft, DEMO_REQUEST } from '../src/generator/demo.js';
import { runModel } from '../src/run.js';
import { relaxedSchema } from '../src/providers/structured.js';
const schema = stepResponseSchema([{ name: 'report', required: true }, { name: 'note', required: false }], true);
test('작업마다 포트 이름과 검토 상태를 API 스키마로 전달', async () => {
  let calls = 0;
  const result = await executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, { proposals: 'A/B/C 자료', requirements: '첨부만 사용' }, async (raw, signal, wire) => {
    calls++;
    const p = JSON.parse(raw), review = p.task.kind === 'final_review';
    assert.equal(wire?.name, 'workflow_step');
    assert.deepEqual(wire?.schema, stepResponseSchema(p.output_ports, review));
    const properties = (wire!.schema as any).properties;
    assert.deepEqual(properties.outputs.required, p.output_ports.map((x: any) => x.name));
    assert.equal(properties.outputs.additionalProperties, false);
    assert.deepEqual(properties.verdict, review ? { type: 'string', enum: ['pass','needs_revision'] } : { type: 'null' });
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '결과'])), verdict: review ? 'pass' : null, issues: [] });
  }, new AbortController().signal);
  assert.equal(result.status, 'completed'); assert.equal(calls, 5);
});
for (const provider of ['openai', 'gemini', 'claude']) test(`${provider} 학교 Gateway 요청에 strict JSON schema 포함(Claude는 제한을 설명으로 옮김)`, async () => {
  const result = await runModel(provider, '작업', { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'secret', [`${provider.toUpperCase()}_MODEL`]: 'test-model' }, async (url, init) => {
    assert.match(String(url), /gateway\/chat\/completions\/$/);
    const body = JSON.parse(String(init?.body));
    const sent = provider === 'claude' ? relaxedSchema(schema) : schema;
    assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'workflow_step', strict: true, schema: sent } });
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{}' } }] });
  }, { output: { name: 'workflow_step', schema } });
  assert.equal(result.text, '{}');
});
test('OpenAI 본사 Responses API 형식에 맞춰 schema 전달', async () => {
  await runModel('openai', '작업', { AI_BACKEND: 'direct', OPENAI_API_KEY: 'secret', OPENAI_MODEL: 'test' }, async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.text.format, { type: 'json_schema', name: 'workflow_step', strict: true, schema });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '{}' }] }] });
  }, { output: { name: 'workflow_step', schema } });
});
test('스키마 미지원 모델의 HTTP 400을 일반 출력으로 자동 재시도하지 않음', async () => {
  let calls = 0;
  await assert.rejects(runModel('openai', '작업', { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'secret', OPENAI_MODEL: 'test' }, async () => { calls++; return new Response('', { status: 400 }); }, { output: { name: 'workflow_step', schema } }), /HTTP 400/);
  assert.equal(calls, 1);
});
// The adapter only carries the schema; checking the answer stays in execution/step.ts, so the diagnostic phase is the same for every provider.
test('본사 Gemini 직접 연결로 구조화 실행: 완료, 형식 위반 단계, 차단 종류 기록', async () => {
  type Answer = { outputs: Record<string, string>; verdict: unknown; issues: string[] };
  const run = (reply: (answer: Answer, review: boolean) => unknown) => executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, { proposals: 'A/B/C 자료', requirements: '첨부만 사용' },
    async (prompt, signal, output) => (await runModel('gemini', prompt, { AI_BACKEND: 'direct', GEMINI_API_KEY: 'secret', GEMINI_MODEL: 'test' }, async (_url, init) => {
      const wire = JSON.parse(String(init?.body)).generationConfig.responseFormat.text.schema, review = wire.properties.verdict.type === 'string';
      return Response.json(reply({ outputs: Object.fromEntries(wire.properties.outputs.required.map((p: string) => [p, '결과'])), verdict: review ? 'pass' : null, issues: [] }, review));
    }, { signal, output: output! })).text, new AbortController().signal);
  const stop = (text: string) => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });
  const done = await run(answer => stop(JSON.stringify(answer)));
  assert.equal(done.status, 'completed', JSON.stringify(done.diagnostic));
  // A work step's verdict is read as null whatever the model sent.
  assert.equal((await run((answer, review) => stop(JSON.stringify(review ? answer : { ...answer, verdict: 'pass' })))).status, 'completed');
  const prose = await run(answer => stop('설명 ' + JSON.stringify(answer)));
  assert.deepEqual([prose.status, prose.error, prose.diagnostic?.phase], ['failed', 'MODEL_INVALID_JSON', 'json_parse']);
  const extra = await run(answer => stop(JSON.stringify({ ...answer, issues: 'x' })));
  assert.deepEqual([extra.status, extra.error, extra.diagnostic?.phase], ['failed', 'MODEL_OUTPUT_SCHEMA_INVALID', 'output_validation']);
  assert.match(JSON.stringify(extra.diagnostic), /issues: invalid_type/);
  const blocked = await run(() => ({ candidates: [{ finishReason: 'SAFETY' }] }));
  assert.deepEqual([blocked.status, blocked.error, blocked.diagnostic?.phase], ['failed', 'MODEL_REFUSAL', 'model_call']);
  assert.match(blocked.diagnostic!.message, /차단: SAFETY\)/);
});

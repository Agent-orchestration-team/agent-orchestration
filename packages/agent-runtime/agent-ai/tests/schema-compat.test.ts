import test from 'node:test';
import assert from 'node:assert/strict';
import { claudeCompatibleSchema } from '../src/providers/schema-compat.js';
import { createGenerationProvider, parseLooseJson, schemaModeOf } from '../src/generator/provider.js';
import { responseJsonSchema } from '../src/generator/schema.js';

const UNSUPPORTED = /"(minLength|maxLength|maxItems|pattern|minimum|maximum|multipleOf)":|"minItems":([2-9]|\d{2,})/;
const env = (provider: string) => ({ AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'school-secret-key', WORKFLOW_PROVIDER: provider, OPENAI_MODEL: 'gpt-x', CLAUDE_MODEL: 'claude-haiku-5-5' });

test('claude schema drops unsupported keywords but keeps structure and field names', () => {
  const s = claudeCompatibleSchema({ type: 'object', additionalProperties: false, required: ['pattern'],
    properties: { pattern: { type: 'string', minLength: 1, maxLength: 9 }, xs: { type: 'array', minItems: 4, maxItems: 9, items: { type: 'string', pattern: '^a' } }, one: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0 } } } });
  assert.deepEqual(s, { type: 'object', additionalProperties: false, required: ['pattern'],
    properties: { pattern: { type: 'string' }, xs: { type: 'array', items: { type: 'string' } }, one: { type: 'array', minItems: 1, items: { type: 'integer' } } } });
  assert.match(JSON.stringify(responseJsonSchema()), UNSUPPORTED);
  assert.doesNotMatch(JSON.stringify(claudeCompatibleSchema(responseJsonSchema())), UNSUPPORTED);
});

for (const [provider, relaxed] of [['claude', true], ['openai', false]] as const) {
  test(`gateway generator in strict mode sends ${relaxed ? 'relaxed' : 'full'} schema for ${provider}`, async () => {
    let body: any;
    const transport = async (_url: string | URL | Request, init?: RequestInit) => { body = JSON.parse(String(init!.body)); return new Response('{}', { status: 400 }); };
    const p = createGenerationProvider({ ...env(provider), WORKFLOW_SCHEMA_MODE: 'strict' }, transport as typeof fetch);
    assert.equal(p.outputMode, 'strict');
    await assert.rejects(p.generate({ system: 's', context: 'c', maxOutputTokens: 100, signal: new AbortController().signal }), /HTTP 400/);
    const schema = JSON.stringify(body.response_format.json_schema.schema);
    if (relaxed) assert.doesNotMatch(schema, UNSUPPORTED); else assert.match(schema, UNSUPPORTED);
  });
}

test('error reason is shown only with AGENT_DEBUG_ERRORS=1 and never contains the key', async () => {
  const reply = JSON.stringify({ error: { message: 'minItems 4 is not supported for key school-secret-key' } });
  const transport = (async () => new Response(reply, { status: 400 })) as typeof fetch;
  const run = () => createGenerationProvider(env('claude'), transport).generate({ system: 's', context: 'c', maxOutputTokens: 100, signal: new AbortController().signal });
  await assert.rejects(run(), (e: Error) => !e.message.includes('오류 사유') && !e.message.includes('school-secret-key'));
  process.env.AGENT_DEBUG_ERRORS = '1';
  try { await assert.rejects(run(), (e: Error) => e.message.includes('minItems 4 is not supported') && e.message.includes('[REDACTED]') && !e.message.includes('school-secret-key')); }
  finally { delete process.env.AGENT_DEBUG_ERRORS; }
});

test('schema mode: claude defaults to prompt, others to strict, invalid values are rejected', () => {
  assert.equal(schemaModeOf({}, 'claude'), 'prompt');
  assert.equal(schemaModeOf({}, 'openai'), 'strict');
  assert.equal(schemaModeOf({ WORKFLOW_SCHEMA_MODE: 'strict' }, 'claude'), 'strict');
  assert.equal(schemaModeOf({ WORKFLOW_SCHEMA_MODE: 'prompt' }, 'gemini'), 'prompt');
  assert.throws(() => schemaModeOf({ WORKFLOW_SCHEMA_MODE: 'loose' }, 'claude'), /strict 또는 prompt/);
});

test('prompt mode sends no response_format, puts the full schema in the system prompt and parses fenced JSON', async () => {
  let body: any;
  const reply = { id: 'r1', choices: [{ finish_reason: 'stop', message: { content: '설명입니다.\n```json\n{"status":"draft"}\n```' } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } };
  const transport = (async (_u: unknown, init?: RequestInit) => { body = JSON.parse(String(init!.body)); return Response.json(reply); }) as typeof fetch;
  const p = createGenerationProvider(env('claude'), transport);
  assert.equal(p.outputMode, 'prompt');
  const out = await p.generate({ system: 'SYS', context: 'c', maxOutputTokens: 100, signal: new AbortController().signal });
  assert.equal(body.response_format, undefined);
  assert.ok(body.messages[0].content.startsWith('SYS'));
  assert.ok(body.messages[0].content.includes(JSON.stringify(responseJsonSchema())));
  assert.deepEqual(out.value, { status: 'draft' });
});

test('loose JSON parsing keeps unparseable text for the repair loop', () => {
  assert.deepEqual(parseLooseJson('{"a":1}'), { a: 1 });
  assert.deepEqual(parseLooseJson('앞 {"a":{"b":2}} 뒤'), { a: { b: 2 } });
  assert.equal(parseLooseJson('JSON 아님'), 'JSON 아님');
  assert.equal(parseLooseJson('{"a":'), '{"a":');
  // Keys repeated after the object closed (Haiku, prompt 0.1.10): keep the first complete object.
  assert.deepEqual(parseLooseJson('{"a":{"b":2}},"q":[],"w":null}'), { a: { b: 2 } });
  assert.deepEqual(parseLooseJson('{"a":"}{\\"","n":1}},"w":null}'), { a: '}{"', n: 1 });
});

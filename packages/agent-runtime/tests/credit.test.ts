import assert from 'node:assert/strict';
import test from 'node:test';
import definition from '../workflows/work-step-chain.json' with { type: 'json' };
import { WorkflowSchema, type StepExecutor } from '../src/workflow/schema.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';
import { runWorkflow } from '../src/workflow/runner.js';
import { liveExecutor } from '../src/workflow/executors.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { parseRunRecord } from '../src/workflow/records.js';
import { runDirectProbe } from '../src/workflow-agent/direct-probe.js';

// Error bodies in the shapes the providers returned in the direct probe of 2026-12-15 (texts shortened).
const openaiCredit = () => Response.json({ error: { message: 'no credits remaining', type: 'insufficient_quota', code: 'credit_balance_exhausted' } }, { status: 429 });
const claudeCredit = () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API.' } }, { status: 400 });

const wf = (model: string) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps: [{ id: 'a', provider: 'openai',
  workStep: { prompt: 'a 작업', model, outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'g', from: 'goal' }] } }] });
const ok = (text: string) => ({ ok: true as const, text, outputs: { out: text } });
const credit: StepExecutor = async ({ step }) => step.workStep!.model === 'gpt-6.2-sol'
  ? { ok: false, error: 'API HTTP 429: 공급자 계정의 크레딧(잔액)이 부족합니다.', errorCode: 'MODEL_ERROR',
      providerError: { code: 'PROVIDER_HTTP', retryable: false, status: 429 }, creditExhausted: true } : ok('대체 결과입니다.');

test('크레딧 부족은 같은 공급자의 다른 모델로 대체하지 않고, 다른 공급자 후보로만 대체한다', async () => {
  const same = await runWorkflowAgent(wf('gpt-6.2-sol'), '목표', credit, { fallbacks: { a: [{ provider: 'openai', model: 'gpt-6.2-mini' }] } });
  assert.equal(same.outcome, 'failed'); assert.equal(same.steps[0]!.attempts, 1);
  assert.ok(same.steps[0]!.warnings?.some(x => /크레딧 부족은 같은 공급자의 다른 모델로 대체하지 않습니다/.test(x)));
  const failure = same.steps[0]!.failure!;
  assert.deepEqual([failure.code, failure.retryable], ['PROVIDER_CREDIT', false]);
  assert.match(failure.userMessage, /크레딧/);
  const other = await runWorkflowAgent(wf('gpt-6.2-sol'), '목표', credit,
    { fallbacks: { a: [{ provider: 'openai', model: 'gpt-6.2-mini' }, { provider: 'gemini', model: 'gemini-4-hydrogen' }] } });
  assert.equal(other.outcome, 'completed');
  assert.deepEqual(other.steps[0]!.fallbacks, [{ from: 'gpt-6.2-sol', to: 'gemini-4-hydrogen', reason: 'PROVIDER_CREDIT' }]);
});

test('크레딧 부족 429는 재시도하지 않고, 실행 기록에는 계약의 코드(PROVIDER_HTTP, 재시도 안 함)로 남긴다', async t => {
  const store = new SqliteWorkflowStore(':memory:'); t.after(() => store.close());
  let calls = 0;
  const run = await runWorkflow(definition, '12분', liveExecutor({ env: { AI_BACKEND: 'direct', OPENAI_API_KEY: 'fixture', OPENAI_MODEL: 'm' },
    providerRetry: { baseDelayMs: 0, maxDelayMs: 0 }, transport: async () => { calls++; return openaiCredit(); } }), undefined, { store });
  assert.equal(calls, 1, '재시도 없이 한 번');
  const step = run.steps[0]!;
  assert.deepEqual(step.providerError, { code: 'PROVIDER_HTTP', retryable: false, status: 429 });
  assert.match(step.error!, /크레딧/); assert.ok(!step.error!.includes('credit_balance_exhausted'), '응답 원문은 넣지 않는다');
  assert.ok(!('creditExhausted' in step), '기록 형식은 그대로');
  assert.doesNotThrow(() => parseRunRecord(store.get(run.runId)));
  // 크레딧과 상관없는 429는 그대로 재시도한다
  let plain = 0;
  await runWorkflow(definition, '12분', liveExecutor({ env: { AI_BACKEND: 'direct', OPENAI_API_KEY: 'fixture', OPENAI_MODEL: 'm' },
    providerRetry: { baseDelayMs: 0, maxDelayMs: 0 }, transport: async () => { plain++; return new Response('', { status: 429 }); } }), undefined, { store });
  assert.equal(plain, 3);
});

test('직접 연결 점검: 크레딧 부족이면 그 공급자의 나머지 요청을 보내지 않는다', async () => {
  const urls: string[] = [];
  const t = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input instanceof Request ? input.url : input); urls.push(url);
    return url.includes('openai') ? openaiCredit() : url.includes('anthropic') ? claudeCredit() : new Response('{}', { status: 402 });
  }) as typeof fetch;
  const results = await runDirectProbe(['openai', 'gemini', 'claude'], { OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-test', CLAUDE_API_KEY: 'c-test' }, t);
  assert.deepEqual(results.map(r => `${r.provider}:${r.check}:${r.verdict}`), ['openai:basic:error', 'openai:low:skipped', 'openai:search:skipped',
    'gemini:basic:error', 'gemini:low:skipped', 'gemini:search:skipped', 'claude:basic:error', 'claude:low:skipped', 'claude:search:skipped']);
  assert.deepEqual(results.filter(r => r.check === 'basic').map(r => r.providerCode), ['PROVIDER_CREDIT', 'PROVIDER_CREDIT', 'PROVIDER_CREDIT']);
  assert.equal(urls.length, 3, '공급자마다 한 번');
  assert.ok(results.every(r => r.check === 'basic' || r.error === '크레딧 부족으로 건너뜀'));
});

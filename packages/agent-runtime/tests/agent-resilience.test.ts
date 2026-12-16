import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { WorkflowSchema, type StepExecutor } from '../src/workflow/schema.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';
import { preflightWorkflow } from '../src/workflow-agent/preflight.js';
import { selectModels } from '../src/workflow-agent/model-select.js';
import { referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';
import { post, requestTimeoutMs, streamTimeoutMs, streamIdleMs } from '../agent-ai/src/providers/http.js';
import { streamingTransport } from '../agent-ai/src/providers/stream.js';
import { retryingTransport, resolveRetryPolicy } from '../agent-ai/src/providers/retry.js';
import { PROMPT_VERSION, SYSTEM_PROMPT } from '../agent-ai/src/generator/prompt.js';

const wf = (steps: unknown[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps });
const ws = (id: string, deps: string[], extra: Record<string, unknown> = {}, model?: string) => ({ id, provider: 'gemini', ...extra, workStep: { prompt: `${id} 작업`, ...(model && { model }),
  outputs: [{ name: 'out', type: 'text' }], bindings: deps.length ? deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' })) : [{ port: 'g', from: 'goal' }] } });
const ok = (text: string) => ({ ok: true as const, text, outputs: { out: text } });

test('A. 요청 제한 시간: 기본 120초(스트리밍 300초, 무응답 60초), 환경 변수로 바꿀 수 있고 범위를 벗어나면 기본값', () => {
  assert.equal(requestTimeoutMs({}), 120_000); assert.equal(streamTimeoutMs({}), 300_000); assert.equal(streamIdleMs({}), 60_000);
  assert.equal(requestTimeoutMs({ AGENT_REQUEST_TIMEOUT_MS: '180000' }), 180_000);
  assert.equal(requestTimeoutMs({ AGENT_REQUEST_TIMEOUT_MS: '5' }), 120_000);
  assert.equal(requestTimeoutMs({ AGENT_REQUEST_TIMEOUT_MS: 'abc' }), 120_000);
});

test('A. 스트리밍은 응답이 계속 오면 끊지 않고, 정해진 시간 동안 아무것도 오지 않으면 PROVIDER_TIMEOUT으로 멈춘다', async () => {
  const sse = (chunks: string[], gapMs: number, stallAfter?: number) => async () => new Response(new ReadableStream({
    async start(c) {
      for (const [i, s] of chunks.entries()) {
        if (stallAfter !== undefined && i === stallAfter) return;   // 멈춘 채로 닫지 않음
        await new Promise(r => setTimeout(r, gapMs)); c.enqueue(new TextEncoder().encode(s));
      }
      c.close();
    } }), { headers: { 'content-type': 'text/event-stream' } });
  const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  const frames = [frame({ choices: [{ delta: { reasoning_content: '생각' } }] }), frame({ choices: [{ delta: { content: '{"a":1}' }, finish_reason: 'stop' }] }), 'data: [DONE]\n\n'];
  const old = process.env.AGENT_STREAM_IDLE_MS; process.env.AGENT_STREAM_IDLE_MS = '10000';
  try {
    const t = streamingTransport(sse(frames, 5) as unknown as typeof fetch, () => {});
    assert.equal((t as unknown as { streaming?: boolean }).streaming, true);
    const kept = retryingTransport(t, resolveRetryPolicy(undefined) as never);
    assert.equal((kept as unknown as { streaming?: boolean }).streaming, true);   // 재시도 래퍼도 표시 유지
    const data = await post('https://x/v1/chat/completions', {}, { model: 'm', messages: [] }, t);
    assert.equal(((data.choices as any[])[0].message.content), '{"a":1}');
    // 무응답 감시: 시험을 위해 매우 짧게(10초 하한을 우회해 직접 확인)
    const { setTimeout: wait } = await import('node:timers/promises');
    let failed: unknown;
    const stalled = streamingTransport(sse(frames, 5, 1) as unknown as typeof fetch, () => {});
    const run = post('https://x/v1/chat/completions', {}, { model: 'm', messages: [] }, stalled).catch(e => { failed = e; });
    await Promise.race([run, wait(12_000)]);
    assert.equal((failed as { code?: string })?.code, 'PROVIDER_TIMEOUT');
    assert.match(String((failed as Error).message), /10초 동안 오지 않아/);
  } finally { if (old === undefined) delete process.env.AGENT_STREAM_IDLE_MS; else process.env.AGENT_STREAM_IDLE_MS = old; }
});

test('B. 공급자 오류(시간 초과)면 다음 후보 모델로 한 번 다시 실행하고 기록한다. 형식 오류는 대체하지 않고 같은 모델로 보완', async () => {
  const w = wf([ws('a', [], {}, 'gemini-4-carbon')]);
  const seen: string[] = [];
  const exec: StepExecutor = async ({ step }) => {
    seen.push(`${step.provider}/${step.workStep!.model}`);
    if (step.workStep!.model === 'gemini-4-carbon') return { ok: false, error: 'API 요청 제한 시간(120초)을 초과했습니다.', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_TIMEOUT', retryable: false } };
    return ok('대체 모델이 만든 결과입니다.');
  };
  const r = await runWorkflowAgent(w, '목표', exec, { fallbacks: { a: [{ provider: 'openai', model: 'gpt-6.2-sol' }] } });
  assert.equal(r.outcome, 'completed'); assert.deepEqual(seen, ['gemini/gemini-4-carbon', 'openai/gpt-6.2-sol']);
  const s = r.steps[0]!;
  assert.deepEqual(s.fallbacks, [{ from: 'gemini-4-carbon', to: 'gpt-6.2-sol', reason: 'PROVIDER_TIMEOUT' }]);
  assert.equal(s.attemptLog[1]!.model, 'gpt-6.2-sol'); assert.ok(r.trace.some(e => e.type === 'step.fallback'));
  // 대체 후보가 없으면 그대로 실패
  const none = await runWorkflowAgent(w, '목표', exec, {});
  assert.equal(none.outcome, 'failed');
  // 대체는 한 번뿐: 대체 모델도 실패하면 끝
  const both: StepExecutor = async () => ({ ok: false, error: '시간 초과', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_TIMEOUT', retryable: false } });
  const twice = await runWorkflowAgent(w, '목표', both, { fallbacks: { a: [{ provider: 'openai', model: 'gpt-6.2-sol' }, { provider: 'claude', model: 'claude-haiku-5-5' }] } });
  assert.equal(twice.outcome, 'failed'); assert.equal(twice.steps[0]!.attempts, 2);
  // 인증 오류는 대체하지 않음
  const auth: StepExecutor = async () => ({ ok: false, error: '인증', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_AUTH', retryable: false } });
  assert.equal((await runWorkflowAgent(w, '목표', auth, { fallbacks: { a: [{ provider: 'openai', model: 'gpt-6.2-sol' }] } })).steps[0]!.attempts, 1);
});

test('B. 모델 선택은 단계마다 다음 후보(최대 2개)를 함께 돌려준다', () => {
  const w = wf([ws('collect', []), ws('final_review', ['collect'], { agent: 'reviewer' })]);
  const r = selectModels(w, { profiles: referenceProfiles().slice(0, 12) });
  for (const s of r.selections) {
    const list = r.fallbacks[s.stepId]!;
    assert.ok(list.length >= 1 && list.length <= 2 && list.every(f => f.model !== s.model), s.stepId);
  }
});

test('형식 오류가 나면 모델이 보낸 원문 앞부분을 시도 기록에 남긴다(보고서용)', async () => {
  let n = 0;
  const exec: StepExecutor = async () => (++n === 1
    ? { ok: false, error: '응답 JSON이 요청한 출력 포트 또는 자료형과 일치하지 않습니다.', errorCode: 'INVALID_OUTPUT', rejectedText: '{"wrong_port": "검토 완료"}' }
    : ok('고쳐 쓴 결과입니다.'));
  const r = await runWorkflowAgent(wf([ws('a', [])]), '목표', exec, { keepRejectedText: true });
  assert.equal(r.outcome, 'completed'); assert.equal(r.steps[0]!.attemptLog[0]!.rejectedOutput, '{"wrong_port": "검토 완료"}');
  // 기본(keepRejectedText 없음)에서는 남기지 않음
  n = 0;
  assert.equal((await runWorkflowAgent(wf([ws('a', [])]), '목표', exec)).steps[0]!.attemptLog[0]!.rejectedOutput, undefined);
});

test('D. 동시 실행 기본값은 2: 독립 단계 둘이 함께 돈다(호출 수는 같다)', async () => {
  let running = 0, peak = 0;
  const exec: StepExecutor = async ({ step }) => { running++; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 30)); running--; return ok(`${step.id} 결과입니다.`); };
  const r = await runWorkflowAgent(wf([ws('a', []), ws('b', []), ws('c', ['a', 'b'])]), '목표', exec);
  assert.equal(r.outcome, 'completed'); assert.equal(peak, 2); assert.equal(r.usage.modelCalls, 3);
  peak = 0; await runWorkflowAgent(wf([ws('a', []), ws('b', [])]), '목표', exec, { concurrency: 1 });
  assert.equal(peak, 1);
});

test('E. "도구 없이 조사" 경고는 스스로 찾는 단계에만: 앞 단계 결과를 합치·검토하는 단계에는 붙지 않는다(사용자 실제 계획 2건)', () => {
  const chatgpt = WorkflowSchema.parse(JSON.parse(readFileSync('tests/fixtures/plan-chatgpt-claude.json', 'utf8')));
  assert.deepEqual(preflightWorkflow(chatgpt, { env: {} }).filter(i => i.code === 'TOOLS_MISSING').map(i => i.stepId), ['research_chatgpt', 'research_claude']);
  // 앞 단계를 읽어도 직접 "최신 … 찾아" / "웹에서"라고 하면 경고 유지
  const fresh = wf([ws('pick', []), { ...ws('price', ['pick']), workStep: { ...ws('price', ['pick']).workStep, prompt: '목적: 고른 후보 3개의 최신 가격을 웹에서 찾아 정리한다.' } }]);
  assert.ok(preflightWorkflow(fresh, { env: {} }).some(i => i.code === 'TOOLS_MISSING' && i.stepId === 'price'));
});

test('생성기 지시문 0.1.12: 값과 근거를 옮겨 합치기만 한 단계의 앞 산출물은 최종 검토에 다시 연결하지 않는다', () => {
  const text = SYSTEM_PROMPT;
  assert.match(text, /그대로 옮겨 합치거나 정리만 한다면/); assert.match(text, /새 결론\(점수·순위·추천·합계\)/);
});

test('생성기 지시문 0.1.13: 앞 작업의 표기 규칙(자료 부족·자료에 언급 없음·비교 불가)을 최종 검토 지시에도 넘기고, 통일하지 말라고 쓴다', () => {
  const rule = SYSTEM_PROMPT.split('\n').find(l => l.includes('final_review 지시에도 같은 규칙'));
  assert.ok(rule, '표기 규칙 전달 지시가 없음');
  for (const mark of ["'자료 부족'", "'자료에 언급 없음'", "'비교 불가'"]) assert.ok(rule.includes(mark), mark);
  assert.match(rule, /다른 말로 바꾸거나 하나로 통일하지 않고/);
});

test('B2. 시간 초과는 같은 공급자의 다음 후보로 대체하지 않고 다른 공급자 후보로만 대체한다. 다른 오류는 첫 후보로', async () => {
  const w = wf([ws('a', [], {}, 'gemini-4-neon')]);
  const timeout: StepExecutor = async ({ step }) => step.workStep!.model === 'gemini-4-neon'
    ? { ok: false, error: '시간 초과', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_TIMEOUT', retryable: false } } : ok('대체 결과입니다.');
  // 같은 공급자 후보뿐이면 대체하지 않고, 이유를 경고로 남긴다
  const same = await runWorkflowAgent(w, '목표', timeout, { fallbacks: { a: [{ provider: 'gemini', model: 'gemini-4-carbon' }] } });
  assert.equal(same.outcome, 'failed'); assert.equal(same.steps[0]!.attempts, 1);
  assert.ok(same.steps[0]!.warnings?.some(x => /같은 공급자의 다른 모델로 대체하지 않습니다/.test(x)));
  // 다른 공급자 후보가 뒤에 있으면 그쪽으로
  const other = await runWorkflowAgent(w, '목표', timeout, { fallbacks: { a: [{ provider: 'gemini', model: 'gemini-4-carbon' }, { provider: 'openai', model: 'gpt-6.2-sol' }] } });
  assert.equal(other.outcome, 'completed'); assert.deepEqual(other.steps[0]!.fallbacks, [{ from: 'gemini-4-neon', to: 'gpt-6.2-sol', reason: 'PROVIDER_TIMEOUT' }]);
  // 시간 초과가 아닌 공급자 오류는 같은 공급자라도 첫 후보로
  const busy: StepExecutor = async ({ step }) => step.workStep!.model === 'gemini-4-neon'
    ? { ok: false, error: '과부하', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_UNAVAILABLE', retryable: true } } : ok('대체 결과입니다.');
  const first = await runWorkflowAgent(w, '목표', busy, { fallbacks: { a: [{ provider: 'gemini', model: 'gemini-4-carbon' }, { provider: 'openai', model: 'gpt-6.2-sol' }] } });
  assert.equal(first.outcome, 'completed'); assert.equal(first.steps[0]!.fallbacks![0]!.to, 'gemini-4-carbon');
});

test('생성기 지시문 0.1.14: 웹 검색으로 여러 항목을 모으는 작업은 사용자가 정하지 않았으면 대표 항목 최대 5개로 제한하고 가정으로 밝힌다', () => {
  assert.equal(PROMPT_VERSION, 'workflow-generator-0.1.14');
  const rule = SYSTEM_PROMPT.split('\n').find(l => l.includes('대표 항목을 최대 5개'));
  assert.ok(rule, '조사 범위 상한 지시가 없음');
  assert.match(rule, /사용자가 항목 개수나 범위를 정하지 않았으면/);
  assert.match(rule, /완료 기준에도 같은 상한/);
  assert.match(rule, /가정한 조사 범위: 대상마다 대표 항목 최대 5개\(사용자가 바꿀 수 있음\)/);
  assert.match(rule, /사용자가 개수나 범위를 정했으면 그대로 따른다/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runWorkflowAgent, levelsOf, dependenciesOf, formatReport, type AgentReport } from '../src/workflow-agent/agent.js';
import { emptyResultOf, reviewStepOutput } from '../src/workflow-agent/review.js';
import { describeFailure } from '../src/workflow-agent/failure.js';
import { preflightWorkflow } from '../src/workflow-agent/preflight.js';
import { WorkflowSchema, type StepExecutor, type StepInput, type StepOutput } from '../src/workflow/schema.js';

const LONG_GOAL = 'ChatGPT, Claude, Gemini의 기능과 가격을 조사하고 장단점을 비교한 보고서를 만들어줘.';
const meta = (tokens = 10) => ({ provider: 'openai' as const, model: 'm', execution: 'Model' as const, modelCalls: 1, toolCalls: [], usage: { input_tokens: tokens / 2, output_tokens: tokens / 2, total_tokens: tokens } });
const ok = (text: string, extra: Partial<Extract<StepOutput, { ok: true }>> = {}): StepOutput => ({ ok: true, text, outputs: { out: text }, metadata: meta(), ...extra });

type Spec = { id: string; deps?: string[]; reviewBefore?: boolean; prompt?: string };
function workflow(specs: Spec[]) {
  return WorkflowSchema.parse({
    schemaVersion: 1, id: 'agent-test', name: '에이전트 테스트',
    steps: specs.map(s => ({
      id: s.id, provider: 'openai', ...(s.reviewBefore && { reviewBefore: true }),
      workStep: {
        prompt: s.prompt ?? `${s.id} 작업`, outputs: [{ name: 'out', type: 'text' }],
        bindings: s.deps?.length ? s.deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' })) : [{ port: 'goal_in', from: 'goal' }],
      },
    })),
  });
}
const chain = () => workflow([{ id: 'research' }, { id: 'compare', deps: ['research'] }, { id: 'report', deps: ['compare'] }]);
const fanout = () => workflow([{ id: 'plan' }, { id: 'feature', deps: ['plan'] }, { id: 'price', deps: ['plan'] }, { id: 'pros', deps: ['plan'] },
  { id: 'compare', deps: ['feature', 'price', 'pros'] }]);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const statuses = (r: AgentReport) => Object.fromEntries(r.steps.map(s => [s.id, s.status]));
const answerOf = (input: StepInput) => `${input.step.id} 결과: 근거에 따라 정리한 내용입니다.`;

test('순차 워크플로를 끝까지 실행하고 마지막 결과를 모은다', async () => {
  const seen: string[] = [];
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => { seen.push(input.step.id); return ok(answerOf(input)); });
  assert.deepEqual(seen, ['research', 'compare', 'report']);
  assert.equal(report.outcome, 'completed'); assert.equal(report.productStatus, 'Completed');
  assert.deepEqual(report.finalOutputs.map(f => f.stepId), ['report']);
  assert.equal(report.usage.modelCalls, 3); assert.equal(report.usage.tokens, 30); assert.equal(report.usage.tokensComplete, true);
  assert.deepEqual(report.trace.filter(e => e.type === 'step.done').map(e => e.stepId), seen);
  assert.match(formatReport(report), /completed/);
});

test('의존성은 바인딩에서 읽고 병렬 가능한 묶음을 계산한다', () => {
  const w = fanout();
  assert.deepEqual(dependenciesOf(w.steps), [[], ['plan'], ['plan'], ['plan'], ['feature', 'price', 'pros']]);
  assert.deepEqual(levelsOf(w.steps), [['plan'], ['feature', 'price', 'pros'], ['compare']]);
});

test('독립 단계는 동시 실행 한도 안에서 함께 실행하고 합치는 단계는 모두 기다린다', async () => {
  for (const concurrency of [1, 3]) {
    let active = 0, peak = 0; const order: string[] = [];
    const report = await runWorkflowAgent(fanout(), LONG_GOAL, async input => {
      active++; peak = Math.max(peak, active); order.push(input.step.id);
      await sleep(15); active--;
      if (input.step.id === 'compare') assert.deepEqual(input.previous.map(p => p.stepId).sort(), ['feature', 'price', 'pros']);
      return ok(answerOf(input));
    }, { concurrency });
    assert.equal(report.outcome, 'completed');
    assert.equal(peak, concurrency); assert.equal(order[0], 'plan'); assert.equal(order.at(-1), 'compare');
  }
});

test('코드 검토가 미완성·복사 결과를 찾아 보완을 요청하고 통과시킨다', async () => {
  const prompts: string[] = [];
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => {
    if (input.step.id !== 'compare') return ok(answerOf(input));
    prompts.push(input.step.workStep!.prompt);
    return prompts.length === 1 ? ok('TODO: 비교표 작성 필요') : ok('기능은 비슷하고 가격 정책이 다르다는 점을 근거로 비교했습니다.');
  });
  assert.equal(report.outcome, 'completed');
  const compare = report.steps.find(s => s.id === 'compare')!;
  assert.equal(compare.attempts, 2); assert.equal(compare.repairs, 1);
  assert.equal(prompts[0], 'compare 작업');
  assert.match(prompts[1]!, /자동 검토 의견/); assert.match(prompts[1]!, /미완성 표시/); assert.ok(prompts[1]!.startsWith('compare 작업'));
  assert.equal(report.usage.modelCalls, 4);
  assert.ok(report.trace.some(e => e.type === 'step.repair' && e.stepId === 'compare'));
});

test('입력을 그대로 옮긴 결과는 ECHOES_INPUT으로 잡는다', () => {
  const step = chain().steps[0]!;
  const issues = reviewStepOutput(step, ok(LONG_GOAL) as Extract<StepOutput, { ok: true }>, { goal: LONG_GOAL, previous: [] });
  assert.deepEqual(issues.map(i => i.code), ['ECHOES_INPUT']);
});

test('보완 한도 뒤에도 문제가 남으면 needs_review로 멈추고 뒤 단계는 시작하지 않는다', async () => {
  const seen: string[] = [];
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => { seen.push(input.step.id); return input.step.id === 'compare' ? ok('TBD') : ok(answerOf(input)); }, { maxRepairs: 1 });
  assert.equal(report.outcome, 'needs_review'); assert.equal(report.productStatus, 'Attention');
  assert.deepEqual(statuses(report), { research: 'Completed', compare: 'Attention', report: 'Pending' });
  assert.equal(seen.filter(s => s === 'compare').length, 2);
  const compare = report.steps[1]!;
  assert.equal(compare.attention?.kind, 'review'); assert.equal(compare.output, 'TBD');
  assert.ok(!seen.includes('report'));
});

test('사용자가 검토 의견을 수락하면 결과를 그대로 쓰고 이어서 실행한다', async () => {
  const exec: StepExecutor = async input => input.step.id === 'compare' ? ok('TBD') : ok(answerOf(input));
  const first = await runWorkflowAgent(chain(), LONG_GOAL, exec, { maxRepairs: 0 });
  assert.equal(first.outcome, 'needs_review');
  const seen: string[] = [];
  const second = await runWorkflowAgent(chain(), LONG_GOAL, async input => { seen.push(input.step.id); return ok(answerOf(input)); }, { resume: first, acceptedReviews: ['compare'] });
  assert.equal(second.outcome, 'completed'); assert.deepEqual(seen, ['report']);
  const compare = second.steps[1]!;
  assert.equal(compare.acceptedWithIssues, true); assert.equal(compare.output, 'TBD'); assert.equal(compare.reused, true);
});

test('추가 검토기의 의견도 보완으로 이어지고 검토기 오류는 실행을 막지 않는다', async () => {
  let reviews = 0;
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => ok(answerOf(input) + (input.step.workStep!.prompt.includes('자동 검토 의견') ? ' 수정됨' : '')), {
    reviewer: ({ step }) => step.id === 'report' && reviews++ === 0 ? [{ code: 'CUSTOM', message: '결론에 추천 근거가 없습니다.' }] : [],
  });
  assert.equal(report.outcome, 'completed'); assert.equal(report.steps[2]!.repairs, 1);
  const broken = await runWorkflowAgent(chain(), LONG_GOAL, async input => ok(answerOf(input)), { reviewer: () => { throw new Error('boom'); } });
  assert.equal(broken.outcome, 'completed'); assert.equal(broken.steps[0]!.warnings?.length, 1);
});

test('출력 형식 오류는 보완하고, 고칠 수 없는 오류는 그 갈래만 건너뛴다', async () => {
  let tries = 0;
  const w = workflow([{ id: 'plan' }, { id: 'feature', deps: ['plan'] }, { id: 'price', deps: ['plan'] }, { id: 'compare', deps: ['feature', 'price'] }, { id: 'extra', deps: ['plan'] }]);
  const report = await runWorkflowAgent(w, LONG_GOAL, async input => {
    if (input.step.id === 'feature') return ++tries === 1 ? { ok: false, error: '출력 형식이 맞지 않습니다.', errorCode: 'INVALID_OUTPUT', metadata: meta() } : ok(answerOf(input));
    if (input.step.id === 'price') return { ok: false, error: '인증 실패', errorCode: 'MODEL_ERROR', metadata: meta() };
    return ok(answerOf(input));
  });
  assert.equal(report.outcome, 'failed'); assert.equal(report.productStatus, 'Failed');
  assert.deepEqual(statuses(report), { plan: 'Completed', feature: 'Completed', price: 'Failed', compare: 'Skipped', extra: 'Completed' });
  assert.equal(report.steps[1]!.repairs, 1); assert.equal(report.steps[3]!.skippedBecause, 'price');
  assert.match(report.nextAction, /price/);
});

test('사용자 질문에서 멈추고 답변과 함께 재개하면 앞 단계는 다시 실행하지 않는다', async () => {
  const calls: string[] = [];
  const ask: StepExecutor = async input => {
    calls.push(input.step.id);
    if (input.step.id === 'compare' && !input.clarifications?.length)
      return { ok: false, error: '질문', attention: { kind: 'input', questions: ['비교 기준은 무엇인가요?'] }, metadata: meta() };
    if (input.step.id === 'compare') assert.equal(input.clarifications![0]!.answer, '가격과 기능');
    return ok(answerOf(input));
  };
  const first = await runWorkflowAgent(chain(), LONG_GOAL, ask);
  assert.equal(first.outcome, 'needs_input'); assert.deepEqual(statuses(first), { research: 'Completed', compare: 'Attention', report: 'Pending' });
  assert.match(formatReport(first), /비교 기준은 무엇인가요/);
  calls.length = 0;
  const second = await runWorkflowAgent(chain(), LONG_GOAL, ask, { resume: first, answers: { compare: '가격과 기능' } });
  assert.equal(second.outcome, 'completed'); assert.deepEqual(calls, ['compare', 'report']);
  assert.equal(second.steps[0]!.reused, true);
});

test('도구 승인 요청과 reviewBefore 게이트는 승인 뒤에 이어서 실행한다', async () => {
  const w = workflow([{ id: 'research' }, { id: 'report', deps: ['research'], reviewBefore: true }]);
  const exec: StepExecutor = async input => input.step.id === 'research' && !input.approvedTools?.includes('web_search')
    ? { ok: false, error: '승인 필요', attention: { kind: 'approval', tool: 'web_search', args: { query: '가격' }, risk: 'MEDIUM', mutating: false }, metadata: meta() }
    : ok(answerOf(input));
  const a = await runWorkflowAgent(w, LONG_GOAL, exec);
  assert.equal(a.outcome, 'needs_approval'); assert.equal(a.steps[0]!.attention?.kind, 'approval');
  const b = await runWorkflowAgent(w, LONG_GOAL, exec, { resume: a, toolApprovals: { research: ['web_search'] } });
  assert.equal(b.outcome, 'needs_approval'); assert.equal(b.steps[1]!.attention?.kind, 'gate'); assert.equal(b.steps[0]!.status, 'Completed');
  const c = await runWorkflowAgent(w, LONG_GOAL, exec, { resume: b, toolApprovals: { research: ['web_search'] }, approvedGates: ['report'] });
  assert.equal(c.outcome, 'completed');
});

test('모델 호출 한도에 닿으면 limit_reached로 멈추고 한도를 늘려 재개한다', async () => {
  const exec: StepExecutor = async input => ok(answerOf(input));
  const first = await runWorkflowAgent(chain(), LONG_GOAL, exec, { maxModelCalls: 2 });
  assert.equal(first.outcome, 'limit_reached'); assert.equal(first.limit?.kind, 'model_calls');
  assert.deepEqual(statuses(first), { research: 'Completed', compare: 'Completed', report: 'Pending' });
  const second = await runWorkflowAgent(chain(), LONG_GOAL, exec, { resume: first, maxModelCalls: 5 });
  assert.equal(second.outcome, 'completed'); assert.equal(second.usage.modelCalls, 1);
  const tokens = await runWorkflowAgent(chain(), LONG_GOAL, exec, { maxTokens: 15 });
  assert.equal(tokens.limit?.kind, 'tokens');
});

test('시간 한도와 보완 중 한도는 받은 결과를 보존한다', async () => {
  let t = 0;
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => { t += 125; return input.step.id === 'compare' ? ok('TODO') : ok(answerOf(input)); }, { maxDurationMs: 250, now: () => t });
  assert.equal(report.outcome, 'limit_reached'); assert.equal(report.limit?.kind, 'time');
  const compare = report.steps[1]!;
  assert.equal(compare.status, 'Attention'); assert.equal(compare.output, 'TODO'); assert.equal(compare.attention?.kind, 'review');
});

test('취소하면 완료된 결과는 남기고 나머지는 Skipped로 표시한다', async () => {
  const controller = new AbortController();
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => { if (input.step.id === 'compare') controller.abort(); return ok(answerOf(input)); }, { signal: controller.signal });
  assert.equal(report.outcome, 'cancelled'); assert.equal(report.productStatus, 'Cancelled');
  assert.equal(report.steps[0]!.status, 'Completed'); assert.notEqual(report.steps[2]!.status, 'Completed');
  assert.ok(report.steps.every(s => s.status !== 'Pending' && s.status !== 'Running'));
});

test('단계나 목표가 바뀌면 그 단계와 뒤 단계만 다시 실행한다', async () => {
  const exec = (seen: string[]): StepExecutor => async input => { seen.push(input.step.id); return ok(answerOf(input)); };
  const first = await runWorkflowAgent(chain(), LONG_GOAL, exec([]));
  const edited = workflow([{ id: 'research' }, { id: 'compare', deps: ['research'], prompt: '가격 기준으로만 비교하세요.' }, { id: 'report', deps: ['compare'] }]);
  const seen: string[] = [];
  const again = await runWorkflowAgent(edited, LONG_GOAL, exec(seen), { resume: first });
  assert.deepEqual(seen, ['compare', 'report']); assert.equal(again.steps[0]!.reused, true);
  const other: string[] = [];
  await runWorkflowAgent(chain(), LONG_GOAL + ' 한국 시장 기준으로.', exec(other), { resume: first });
  assert.deepEqual(other, ['research', 'compare', 'report']);
  const same: string[] = [];
  const done = await runWorkflowAgent(chain(), LONG_GOAL, exec(same), { resume: first });
  assert.deepEqual(same, []); assert.equal(done.outcome, 'completed'); assert.equal(done.usage.modelCalls, 0);
});

test('잘못된 정의와 옵션은 실행 전에 거절한다', async () => {
  const exec: StepExecutor = async () => ok('x');
  await assert.rejects(runWorkflowAgent({ steps: [] }, LONG_GOAL, exec), /워크플로 정의 오류/);
  await assert.rejects(runWorkflowAgent(chain(), '  ', exec), /목표/);
  await assert.rejects(runWorkflowAgent(chain(), LONG_GOAL, exec, { concurrency: 9 }), /concurrency/);
  await assert.rejects(runWorkflowAgent(chain(), LONG_GOAL, exec, { maxRepairs: 4 }), /maxRepairs/);
  await assert.rejects(runWorkflowAgent(chain(), LONG_GOAL, exec, { answers: { nope: 'x' } }), /없는 단계/);
  await assert.rejects(runWorkflowAgent(chain(), LONG_GOAL, exec, { maxTokens: -1 }), /양수/);
});

test('실행기가 예외를 던져도 에이전트는 Failed 결과를 돌려준다', async () => {
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async () => { throw new Error('secret-key-123'); });
  assert.equal(report.outcome, 'failed');
  assert.ok(!JSON.stringify(report).includes('secret-key-123'));
});

test('시도 기록은 보완마다 쌓이고 덮어쓰지 않는다', async () => {
  let n = 0;
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => input.step.id === 'compare' && n++ === 0 ? ok('TODO') : ok(answerOf(input)));
  const log = report.steps[1]!.attemptLog;
  assert.deepEqual(log.map(a => [a.sequence, a.kind, a.status]), [[1, 'initial', 'Failed'], [2, 'repair', 'Completed']]);
  assert.equal(log[0]!.errorCode, 'REVIEW_REJECTED'); assert.deepEqual(log[0]!.issues, ['PLACEHOLDER_TEXT']);
  assert.equal(log[1]!.errorCode, undefined); assert.equal(log[0]!.modelCalls, 1); assert.equal(log[0]!.tokens, 10);
  assert.equal(report.steps[0]!.attemptLog.length, 1);
});

test('이벤트에는 실행 안에서 증가하는 순번이 붙는다', async () => {
  const seen: number[] = [];
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => ok(answerOf(input)), { onEvent: e => seen.push(e.seq) });
  assert.deepEqual(seen, report.trace.map((_, i) => i + 1));
  assert.equal(report.trace.at(-1)!.type, 'run.end');
});

test('이어서 실행한 보고서는 부모 실행과 재사용 출처를 남긴다', async () => {
  const exec: StepExecutor = async input => ok(answerOf(input));
  const first = await runWorkflowAgent(chain(), LONG_GOAL, exec, { maxModelCalls: 2 });
  const second = await runWorkflowAgent(chain(), LONG_GOAL, exec, { resume: first });
  assert.equal(second.parentAgentRunId, first.agentRunId);
  assert.deepEqual(second.steps[0]!.reusedFrom, { agentRunId: first.agentRunId, stepId: 'research' });
  assert.equal(second.steps[2]!.reusedFrom, undefined);
  const third = await runWorkflowAgent(chain(), LONG_GOAL, exec, { resume: second });
  assert.equal(third.steps[0]!.reusedFrom!.agentRunId, first.agentRunId, '재사용 출처는 결과를 만든 최초 실행을 가리킨다');
  assert.equal(third.steps[2]!.reusedFrom!.agentRunId, second.agentRunId);
});

test('rerunFrom은 그 단계와 뒤 단계만 다시 실행한다', async () => {
  const exec = (seen: string[]): StepExecutor => async input => { seen.push(input.step.id); return ok(answerOf(input)); };
  const first = await runWorkflowAgent(fanout(), LONG_GOAL, exec([]));
  const seen: string[] = [];
  const again = await runWorkflowAgent(fanout(), LONG_GOAL, exec(seen), { resume: first, rerunFrom: 'price' });
  assert.deepEqual(seen, ['price', 'compare']);
  assert.equal(again.rerunFrom, 'price');
  assert.deepEqual(again.steps.map(s => !!s.reused), [true, true, false, true, false]);
  await assert.rejects(runWorkflowAgent(fanout(), LONG_GOAL, exec([]), { resume: first, rerunFrom: 'nope' }), /없는 단계/);
});

test('승인을 거부하면 그 단계는 DENIED_BY_USER로 실패하고 읽는 단계는 막힌다', async () => {
  const w = workflow([{ id: 'plan' }, { id: 'research', deps: ['plan'] }, { id: 'report', deps: ['research'] }, { id: 'side', deps: ['plan'] }]);
  const calls: string[] = [];
  const exec: StepExecutor = async input => {
    calls.push(input.step.id);
    return input.step.id === 'research'
      ? { ok: false, error: '승인 필요', attention: { kind: 'approval', tool: 'web_search', args: { query: 'x' }, risk: 'MEDIUM', mutating: false }, metadata: meta() }
      : ok(answerOf(input));
  };
  const asked = await runWorkflowAgent(w, LONG_GOAL, exec);
  assert.equal(asked.outcome, 'needs_approval');
  calls.length = 0;
  const denied = await runWorkflowAgent(w, LONG_GOAL, exec, { resume: asked, toolDenials: { research: ['web_search'] } });
  assert.equal(denied.outcome, 'failed'); assert.ok(!calls.includes('research'));
  const research = denied.steps.find(s => s.id === 'research')!;
  assert.equal(research.errorCode, 'DENIED_BY_USER'); assert.equal(research.failure?.category, 'PERMISSION');
  const report = denied.steps.find(s => s.id === 'report')!;
  assert.equal(report.status, 'Skipped'); assert.equal(report.blocked, true);
  assert.equal(denied.steps.find(s => s.id === 'side')!.status, 'Completed');
  assert.match(denied.nextAction, /거부/);
  await assert.rejects(runWorkflowAgent(w, LONG_GOAL, exec, { toolDenials: { research: ['web_search'] } }), /거부할 web_search 승인 요청이 없습니다/);
  await assert.rejects(runWorkflowAgent(w, LONG_GOAL, exec, { resume: asked, toolDenials: { research: ['read_artifact'] } }), /거부할 read_artifact/);
});

test('실패한 단계는 분류·재시도 가능 여부·사용자 안내를 가진다', async () => {
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => input.step.id === 'compare'
    ? { ok: false, error: '429', errorCode: 'MODEL_ERROR', providerError: { code: 'PROVIDER_RATE_LIMIT', retryable: true, status: 429 }, metadata: meta() } : ok(answerOf(input)));
  const failure = report.steps[1]!.failure!;
  assert.deepEqual([failure.category, failure.code, failure.retryable], ['PROVIDER', 'PROVIDER_RATE_LIMIT', true]);
  assert.match(failure.userMessage, /잠시 후/);
  assert.match(formatReport(report), /원인\(PROVIDER, 재시도 가능\)/);
  assert.deepEqual(describeFailure('STEP_TIMEOUT').category, 'TIMEOUT');
  assert.equal(describeFailure('INVALID_OUTPUT').category, 'VALIDATION');
  assert.equal(describeFailure('SOMETHING_NEW').category, 'RUNTIME');
  assert.equal(describeFailure('MODEL_ERROR', { code: 'PROVIDER_AUTH', retryable: false }).retryable, false);
  assert.equal(describeFailure('MODEL_ERROR', { code: 'PROVIDER_NETWORK', retryable: true }).category, 'NETWORK');
});

test('실행 전 검증: 오류는 실행을 막고 경고는 보고서에 남는다', async () => {
  const w = workflow([{ id: 'plan' }, { id: 'a', deps: ['plan'], reviewBefore: true }, { id: 'b', deps: ['plan'] }, { id: 'c', deps: ['plan'] }]);
  const env = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'k', OPENAI_MODEL: 'm' };
  const issues = preflightWorkflow(w, { env, allowedTools: [], concurrency: 2, maxModelCalls: 6 });
  assert.deepEqual(issues.map(i => i.code).sort(), ['GATE_PAUSES', 'LIMIT_TIGHT', 'WIDE_FANOUT']);
  assert.ok(issues.every(i => i.severity === 'warning'));
  assert.deepEqual(preflightWorkflow(w, { env, allowedTools: [], maxModelCalls: 3 }).filter(i => i.severity === 'error').map(i => i.code), ['BUDGET_TOO_SMALL']);
  assert.deepEqual(preflightWorkflow(w, { env: { AI_BACKEND: 'factchat' }, allowedTools: [] }).filter(i => i.severity === 'error').map(i => i.code).slice(0, 1), ['PROVIDER_UNAVAILABLE']);

  let called = 0;
  const exec: StepExecutor = async input => { called++; return ok(answerOf(input)); };
  await assert.rejects(runWorkflowAgent(w, LONG_GOAL, exec, { preflight: { env: { AI_BACKEND: 'factchat' }, allowedTools: [] } }), /실행 전 검증 오류/);
  assert.equal(called, 0);
  const report = await runWorkflowAgent(w, LONG_GOAL, exec, { preflight: { env, allowedTools: [] }, concurrency: 2, approvedGates: ['a'] });
  assert.equal(report.outcome, 'completed'); assert.ok(report.preflight?.some(i => i.code === 'WIDE_FANOUT'));
});

test('도구가 허용되지 않은 단계는 실행 전에 막는다', () => {
  const w = WorkflowSchema.parse({ schemaVersion: 1, id: 't', name: 't', steps: [{ id: 'r', provider: 'openai',
    workStep: { prompt: '조사', execution: 'Agent', tools: ['web_search'], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  // Built-in search off: a host search gateway would ask before each use.
  const env = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'k', OPENAI_MODEL: 'm', AGENT_WEB_SEARCH: 'off' };
  assert.deepEqual(preflightWorkflow(w, { env, allowedTools: ['text_stats'] }).map(i => i.code), ['TOOL_NOT_ALLOWED']);
  assert.deepEqual(preflightWorkflow(w, { env, allowedTools: ['web_search'] }).map(i => i.code), ['APPROVAL_EXPECTED']);
});

// 실모델 첫 실행(v0.52.0)에서 나온 실제 문장. 도구 없이 조사를 시켜 "확인하지 못했다"는 보고가 Completed로 통과했다.
const REAL_NO_EVIDENCE = '제공된 자료에는 제품명·사양·판매 가격이 없고, 외부 자료를 조회할 수 있는 도구도 제공되지 않아 제품별 정보를 확인하지 못했습니다.';
const researchFlow = (tools: string[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'research-flow', name: '조사', steps: [
  { id: 'features', provider: 'openai', workStep: { prompt: '노트북 기능을 조사해 정리하세요.', ...(tools.length && { execution: 'Agent' }), tools,
    bindings: [{ port: 'topic', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } },
  { id: 'compare', provider: 'openai', workStep: { prompt: '비교하세요.', bindings: [{ port: 'notes', from: 'step', stepId: 'features', outputPort: 'out' }], outputs: [{ name: 'out', type: 'text' }] } },
] });

test('도구 없이 조사하지 못했다는 보고는 Completed가 아니라 검토 필요이고 소용없는 보완은 하지 않는다', async () => {
  const seen: string[] = [];
  const report = await runWorkflowAgent(researchFlow([]), LONG_GOAL, async input => { seen.push(input.step.id); return ok(REAL_NO_EVIDENCE); });
  assert.equal(report.outcome, 'needs_review'); assert.equal(report.productStatus, 'Attention');
  const features = report.steps.find(s => s.id === 'features')!;
  assert.equal(features.status, 'Attention'); assert.equal(features.repairs, 0); assert.equal(features.attempts, 1);
  assert.deepEqual(features.issues?.map(i => i.code), ['NO_EVIDENCE_REPORT']);
  assert.match(features.issues![0]!.message, /필요한 정보가 든 자료/);
  assert.deepEqual(seen, ['features']);                       // 근거 없는 보고를 다음 단계로 넘기지 않는다
  assert.equal(report.usage.modelCalls, 1);
  assert.match(formatReport(report), /조사하지 못했다는 보고/);
});

test('도구가 있는 단계의 조사 실패 보고는 한 번 다시 시도하고 통과하면 Completed', async () => {
  let n = 0;
  const report = await runWorkflowAgent(researchFlow(['web_search']), LONG_GOAL, async input => {
    if (input.step.id !== 'features') return ok(answerOf(input));
    n++; return ok(n === 1 ? REAL_NO_EVIDENCE : '갤럭시북4 프로는 16GB 메모리에 약 218만원입니다(다나와, 12월 1일 확인).');
  });
  assert.equal(report.outcome, 'completed');
  assert.equal(report.steps.find(s => s.id === 'features')!.repairs, 1);
  assert.equal(n, 2);
});

test('근거 부족 검토는 정상 조사 결과를 거르지 않는다', () => {
  const step = researchFlow([]).steps[0]!;
  const run = (text: string) => reviewStepOutput(step, ok(text) as Extract<StepOutput, { ok: true }>, { goal: LONG_GOAL, previous: [] }).map(i => i.code);
  assert.deepEqual(run('갤럭시북4 프로는 인텔 울트라 7과 16GB 메모리를 갖추고 약 218만원에 판매됩니다. 그램 16은 1.2kg입니다.'), []);
  assert.deepEqual(run('세 제품 모두 OLED 화면을 제공합니다. 가격은 판매처별로 다르고 할인은 12월 말까지입니다.'), []);
  assert.deepEqual(run('두 자료 모두 제품명·사양·판매 가격을 포함하지 않아 제품별 장단점을 비교할 수 없습니다.'), ['NO_EVIDENCE_REPORT']);
  // 실모델 두 번째 실행(v0.53.0)의 오탐: 정상 비교 보고서가 끝의 단서 한 줄 때문에 걸렸다.
  const goodReport = ['두 자료의 가격 정보는 A노트북 129만원, B노트북 99만원으로 일치합니다.', '■ A노트북', '- 장점: 1.2kg으로 B보다 0.6kg 가볍고, 배터리 지속 시간이 20시간으로 8시간 더 깁니다.',
    '- 단점: B보다 30만원 비싸고, 14인치 화면은 아쉬울 수 있습니다.', '■ B노트북', '- 장점: 99만원으로 A보다 30만원 저렴하며, 16인치의 넓은 화면을 제공합니다.',
    '- 단점: 1.8kg으로 A보다 무겁고, 배터리는 12시간으로 더 짧습니다.', '종합하면 휴대성과 배터리를 우선하면 A, 큰 화면과 저렴한 가격을 우선하면 B를 추천합니다.',
    '다만 처리 성능 등은 제공된 정보만으로 비교할 수 없습니다.'].join('\n');
  const prev = [{ stepId: 'features', output: 'A노트북 14인치 1.2kg 20시간 129만원 B노트북 16인치 1.8kg 12시간 99만원', outputs: {} }] as unknown as StepInput['previous'];
  assert.deepEqual(reviewStepOutput(step, ok(goodReport) as Extract<StepOutput, { ok: true }>, { goal: LONG_GOAL, previous: prev }).map(i => i.code), []);
  // 긴 정상 보고서 끝의 단서는 자료를 재사용하지 않는 경우에도 걸지 않는다(앞부분만 본다).
  assert.deepEqual(run('세 제품의 화면과 무게를 정리했습니다. '.repeat(15) + '배터리는 확인하지 못했습니다.'), []);
  assert.deepEqual(run('We were unable to verify the prices, and no tool was available.'), ['NO_EVIDENCE_REPORT']);
  assert.deepEqual(run('조사 기준일: 확인 불가 (이 단계에는 웹 검색이나 파일 읽기의 성공 결과가 제공되지 않았습니다.)\n\n| a | b |\n|---|---|\n| x | 자료 부족 |'), ['NO_EVIDENCE_REPORT']);
  assert.deepEqual(run('이번 실행에서는 웹 검색 도구를 사용할 수 없어 공식 페이지를 조회하지 못했습니다.\n\n| a | b |\n|---|---|\n| x | 자료 부족 |'), ['NO_EVIDENCE_REPORT']);
});

test('근거 부족 검토: 단계에 직접 준 자료를 재사용하거나 인용한 결과는 정직한 단서가 있어도 거르지 않는다', () => {
  // v0.58.10 probe:repair에서 확인된 오탐: 올바르게 고친 결과가 "정보가 없어"·"비교할 수 없습니다" 단서 때문에 조사 실패 보고로 멈췄다.
  const stepWith = (material: string) => WorkflowSchema.parse({ schemaVersion: 1, id: 'm', name: 'm', steps: [{ id: 'work', provider: 'claude',
    workStep: { prompt: '자료를 정리하세요.', tools: [], outputs: [{ name: 'out', type: 'text' }],
      inputs: [{ port: 'material_1', source: { node: 'input', port: 'material_1' }, type: 'text', value: material }], bindings: [{ port: 'goal_in', from: 'goal' }] } }] }).steps[0]!;
  const codes = (material: string, text: string) => reviewStepOutput(stepWith(material), ok(text) as Extract<StepOutput, { ok: true }>, { goal: '자료를 정리해줘', previous: [] }).map(i => i.code);
  const laptops = 'A노트북: 14인치, 1.2kg, 129만원, 배터리 정보 없음. B노트북: 16인치, 1.8kg, 99만원, 배터리 20시간.';
  // 자료의 수치 3개 이상을 쓴 서술형 답: 자료 입력 숫자도 재사용으로 센다.
  assert.deepEqual(codes(laptops, 'A노트북(1.2kg, 129만원)은 가볍습니다. B노트북(1.8kg, 99만원)은 배터리 20시간입니다. A의 배터리는 자료에 없어 비교할 수 없습니다.'), []);
  // 수치가 하나뿐이어도 자료 문장을 그대로 인용한 표는 작업한 결과다.
  const price = 'ChatGPT Plus는 월 20달러다. Claude Pro와 Gemini Advanced의 가격은 이 자료에 없다.';
  const table = '| 제품 | 월 가격 | 근거 |\n|---|---|---|\n| ChatGPT Plus | 20달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 자료 부족 | 자료 부족: 원문에 가격 정보가 없어 인용 없음 |';
  assert.deepEqual(codes(price, table), []);
  // 자료를 인용하지 않고 조사하지 못했다고만 하는 보고는 여전히 걸린다.
  assert.deepEqual(codes(price, '제공된 자료에는 가격 정보가 없어 제품별 가격을 확인하지 못했습니다.'), ['NO_EVIDENCE_REPORT']);
  assert.deepEqual(codes(price, '| 제품 | 월 가격 |\n|---|---|\n| ChatGPT Plus | 자료 부족 |\n| Claude Pro | 자료 부족 |\n입력 자료에 가격 정보가 없어 확인하지 못했습니다.'), ['NO_EVIDENCE_REPORT']);
});

test('실행 전 검증: 조사를 시키는데 도구가 없으면 경고한다', () => {
  const env = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'k', OPENAI_MODEL: 'm', AGENT_WEB_SEARCH: 'off' };
  const without = preflightWorkflow(researchFlow([]), { env, allowedTools: ['web_search'] });
  assert.deepEqual(without.map(i => [i.code, i.stepId]), [['TOOLS_MISSING', 'features']]);   // '비교하세요' 단계는 경고하지 않는다
  assert.equal(without[0]!.severity, 'warning');
  assert.deepEqual(preflightWorkflow(researchFlow(['web_search']), { env, allowedTools: ['web_search'] }).map(i => i.code), ['APPROVAL_EXPECTED']);
});

// 실모델 request 실행(v0.54.0): 계획의 가정 "외부 검색이 꺼져 있어…"의 '검색' 때문에 세 단계 모두에 도구 누락 경고가 잘못 붙었다.
test('실행 전 검증: 검색이 꺼져 있다는 가정이나 검색 없이라는 지시는 도구 누락 경고를 내지 않는다', () => {
  const env = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'k', OPENAI_MODEL: 'm' };
  const flow = (prompt: string) => WorkflowSchema.parse({ schemaVersion: 1, id: 'p', name: 'p', steps: [{ id: 's', provider: 'openai',
    workStep: { prompt, tools: [], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  const codes = (prompt: string) => preflightWorkflow(flow(prompt), { env, allowedTools: [] }).map(i => i.code);
  const generated = '목적: 비교표를 바탕으로 추천한다.\n\n지시: 비교표와 사용자 요청만 근거로 상황별 추천을 작성한다.\n\n작업 전체에 적용되는 가정 (따르세요):\n- 외부 검색이 꺼져 있어 제공된 자료 범위 안에서만 판단한다.';
  assert.deepEqual(codes(generated), []);
  assert.deepEqual(codes('외부 검색 없이 주어진 자료만으로 조사하세요.'), []);
  assert.deepEqual(codes('웹 검색을 하지 않고 정리하세요. 최신 가격 언급 금지.'), []);
  assert.deepEqual(codes('웹에서 최신 노트북 가격을 검색해 정리하세요.'), ['TOOLS_MISSING']);
  assert.deepEqual(codes('지시: 시장을 조사해 정리한다.\n\n작업 전체에 적용되는 가정 (따르세요):\n- 외부 검색이 꺼져 있어 제공된 자료 범위 안에서만 판단한다.'), ['TOOLS_MISSING']);
});

test('부분 입력: 허용한 단계만 실패한 앞 단계를 빼고 계속하고, 없는 자료를 추정하지 말라고 알린다', async () => {
  const seen: Record<string, StepInput> = {};
  const run = (partialInput?: string[]) => runWorkflowAgent(fanout(), LONG_GOAL, async input => {
    seen[input.step.id] = input;
    return input.step.id === 'price' ? { ok: false, error: '실패', errorCode: 'MODEL_ERROR' } : ok(answerOf(input));
  }, { ...(partialInput && { partialInput }) });
  const blocked = await run();
  assert.equal(blocked.steps.find(s => s.id === 'compare')!.status, 'Skipped');
  const partial = await run(['compare']);
  const compare = partial.steps.find(s => s.id === 'compare')!;
  assert.equal(compare.status, 'Completed'); assert.deepEqual(compare.partialMissing, ['price']);
  assert.equal(partial.outcome, 'failed'); // the failed step is still reported as failed
  assert.deepEqual(seen.compare!.previous.map(p => p.stepId).sort(), ['feature', 'pros']);
  assert.ok(seen.compare!.step.workStep!.prompt.includes('[부분 입력]'));
  assert.ok(!seen.compare!.step.workStep!.bindings.some(b => b.from === 'step' && b.stepId === 'price'));
  assert.ok(formatReport(partial).includes('부분 입력(price 없음)'));
});

test('부분 입력: 읽을 결과가 하나도 없으면 막히고, 실패를 고친 뒤 이어서 실행하면 부분 결과를 재사용하지 않는다', async () => {
  const none = await runWorkflowAgent(chain(), LONG_GOAL, async input => input.step.id === 'research' ? { ok: false, error: 'x', errorCode: 'MODEL_ERROR' } : ok(answerOf(input)), { partialInput: ['compare'] });
  assert.equal(none.steps.find(s => s.id === 'compare')!.status, 'Skipped');
  const first = await runWorkflowAgent(fanout(), LONG_GOAL, async input => input.step.id === 'price' ? { ok: false, error: 'x', errorCode: 'MODEL_ERROR' } : ok(answerOf(input)), { partialInput: ['compare'] });
  const reran: string[] = [];
  const second = await runWorkflowAgent(fanout(), LONG_GOAL, async input => { reran.push(input.step.id); return ok(answerOf(input)); }, { resume: first });
  assert.deepEqual(reran.sort(), ['compare', 'price']);
  assert.equal(second.outcome, 'completed');
  await assert.rejects(runWorkflowAgent(fanout(), LONG_GOAL, async input => ok(answerOf(input)), { partialInput: ['nope'] }), /없는 단계 ID/);
});

test('같은 오류가 보완 뒤에도 반복되면 남은 보완을 쓰지 않고 멈춘다', async () => {
  let calls = 0;
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => {
    if (input.step.id !== 'research') return ok(answerOf(input));
    calls++; return { ok: false, error: '출력 형식 오류 3', errorCode: 'INVALID_OUTPUT' };
  }, { maxRepairs: 3 });
  const research = report.steps.find(s => s.id === 'research')!;
  assert.equal(calls, 2); assert.equal(research.repairs, 1); assert.equal(research.status, 'Failed');
  assert.ok(research.warnings!.some(w => w.includes('반복')));
  assert.ok(report.trace.some(e => e.type === 'step.repeated'));
  // a different error after the repair is still allowed to repair again
  let n = 0;
  const varied = await runWorkflowAgent(chain(), LONG_GOAL, async input => {
    if (input.step.id !== 'research') return ok(answerOf(input));
    n++; return n < 3 ? { ok: false, error: n === 1 ? '형식 오류' : '인용 오류', errorCode: 'INVALID_OUTPUT' } : ok(answerOf(input));
  }, { maxRepairs: 3 });
  assert.equal(varied.outcome, 'completed'); assert.equal(n, 3);
});

test('워크플로 변경 제안: 실패 원인에 맞는 제안만 만들고 직접 바꾸지 않는다', async () => {
  const report = await runWorkflowAgent(fanout(), LONG_GOAL, async input => input.step.id === 'price' ? { ok: false, error: 'x', errorCode: 'CONTEXT_LIMIT' } : ok(answerOf(input)));
  const kinds = (report.proposals ?? []).map(p => `${p.kind}:${p.stepId}`);
  assert.ok(kinds.includes('split_step:price')); assert.ok(kinds.includes('allow_partial_input:compare'));
  assert.ok((report.proposals ?? []).every(p => p.requiresApproval === true));
  assert.ok(formatReport(report).includes('워크플로 변경 제안'));
  const clean = await runWorkflowAgent(chain(), LONG_GOAL, async input => ok(answerOf(input)));
  assert.equal(clean.proposals, undefined);
});

test('동시 실행 폭 경고는 실제로 실행할 단계만 센다: 모두 재사용하면 경고가 없다', async () => {
  const exec: StepExecutor = async input => ok(answerOf(input));
  const env = { OPENAI_API_KEY: 'k', OPENAI_MODEL: 'm' };
  const first = await runWorkflowAgent(fanout(), LONG_GOAL, exec, { preflight: { env } });
  assert.ok(first.preflight?.some(i => i.code === 'WIDE_FANOUT'));
  const again = await runWorkflowAgent(fanout(), LONG_GOAL, exec, { preflight: { env }, resume: first });
  assert.ok(!again.preflight?.some(i => i.code === 'WIDE_FANOUT')); assert.equal(again.usage.modelCalls, 0);
  const partial = await runWorkflowAgent(fanout(), LONG_GOAL, exec, { preflight: { env }, resume: first, rerunFrom: 'feature' });
  assert.ok(!partial.preflight?.some(i => i.code === 'WIDE_FANOUT')); // only feature and the step reading it run again
});

// 실모델 시험(v0.58.3): "자료에서 가격을 찾아 정리한다" 같은 추출 지시의 '찾아'에 도구 누락 경고가 세 단계 모두 잘못 붙었다.
test('실행 전 검증: 주어진 자료에서 값을 찾아 정리하라는 지시는 도구 누락 경고를 내지 않는다', () => {
  const env = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'k', OPENAI_MODEL: 'm' };
  const flow = WorkflowSchema.parse({ schemaVersion: 1, id: 'p', name: 'p', steps: [{ id: 's', provider: 'openai',
    workStep: { prompt: '목적: 자료에서 제품명과 가격 정보를 찾아 정리한다.\n\n작업 전체 목표: 각 제품의 월 가격을 찾아 제품별로 정리한다.', tools: [], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  assert.deepEqual(preflightWorkflow(flow, { env, allowedTools: [] }).map(i => i.code), []);
});

test('빈 결과 경고: 표의 값이 거의 전부 "자료 부족"이면 알리고, 채워진 표는 알리지 않는다', () => {
  const empty = '| 항목 | a | b | c | d |\n|---|---|---|---|---|\n| 기능 | 자료 부족 | 자료 부족 | 자료 부족 | 자료 부족 |\n| 가격 | 자료 부족 | 자료 부족 | 자료 부족 | 자료 부족 |';
  assert.match(emptyResultOf(empty) ?? '', /자료 부족/);
  const filled = '| category | item | chatgpt | claude |\n|---|---|---|---|\n| 기능 | 이미지 | 지원 | 자료 부족 |\n| 가격 | 월 | 20달러 | 20달러 |';
  assert.equal(emptyResultOf(filled), undefined);
  assert.equal(emptyResultOf('표가 없는 글입니다.'), undefined);
});

test('빈 결과 경고는 보고서에 붙고 상태는 그대로 completed다', async () => {
  const flow = WorkflowSchema.parse({ schemaVersion: 1, id: 'p', name: 'p', steps: [{ id: 's', provider: 'openai',
    workStep: { prompt: '표로 정리하세요.', tools: [], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  const table = '| a | b | c | d |\n|---|---|---|---|\n| x | 자료 부족 | 자료 부족 | 자료 부족 |\n| y | 자료 부족 | 자료 부족 | 자료 부족 |';
  const report = await runWorkflowAgent(flow, LONG_GOAL, async () => ok(table));
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resultWarnings?.[0]?.code, 'EMPTY_RESULT');
  assert.match(formatReport(report), /주의\(EMPTY_RESULT, s\)/);
});

test('근거 없는 보고 제안: 자료 보강(change_input)을 먼저, 도구 연결(add_tool)을 대안으로 제안한다', async () => {
  const report = await runWorkflowAgent(researchFlow([]), LONG_GOAL, async () => ok(REAL_NO_EVIDENCE));
  const kinds = (report.proposals ?? []).filter(p => p.stepId === 'features').map(p => p.kind);
  assert.deepEqual(kinds.slice(0, 2), ['change_input', 'add_tool']);
});

test('반려된 시도는 검토 의견을 기록하고, 출력 본문은 켠 경우에만 남긴다(GitBook 19.6)', async () => {
  const flow = WorkflowSchema.parse({ schemaVersion: 1, id: 'p', name: 'p', steps: [{ id: 's', provider: 'openai',
    workStep: { prompt: '정리하세요.', tools: [], bindings: [{ port: 'g', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } }] });
  const run = (options: Parameters<typeof runWorkflowAgent>[3] = {}) => { let n = 0;
    return runWorkflowAgent(flow, LONG_GOAL, async () => ok(++n === 1 ? 'TODO 작성 필요' : '제대로 정리한 결과입니다. 항목마다 근거를 붙였습니다.'), options); };
  const report = await run();
  const first = report.steps[0]!.attemptLog[0]!;
  assert.equal(first.errorCode, 'REVIEW_REJECTED');
  assert.match(first.issueMessages?.[0] ?? '', /미완성/);
  assert.equal(first.rejectedOutput, undefined);
  assert.equal(report.steps[0]!.attemptLog[1]!.issueMessages, undefined);
  assert.match(formatReport(report), /반려 #1:/);
  const kept = await run({ keepRejectedText: true });
  assert.equal(kept.steps[0]!.attemptLog[0]!.rejectedOutput, 'TODO 작성 필요');
  assert.equal(kept.steps[0]!.attemptLog[1]!.rejectedOutput, undefined);
});

test('실행 이벤트는 모두 실행 ID를 달고 Run별 순서를 지킨다(GitBook 18.5)', async () => {
  const seen: AgentReport['trace'] = [];
  const report = await runWorkflowAgent(chain(), LONG_GOAL, async input => ok(answerOf(input)), { onEvent: e => seen.push(e) });
  assert.ok(seen.length > 0 && seen.every(e => e.runId === report.agentRunId));
  assert.ok(report.trace.every(e => e.runId === report.agentRunId));
  assert.deepEqual(seen.map(e => e.seq), seen.map((_, i) => i + 1));
});

test('실제 실행에서 나온 두 가지 구멍: 같은 "조사 못함"의 표현 차이와 값·근거가 모두 빈 표', async () => {
  const { emptyResultOf, reviewResult } = await import('../src/workflow-agent/review.js') as unknown as { emptyResultOf: (s: string) => string | undefined; reviewResult?: unknown };
  void reviewResult;
  const empty = ['| category | item | value | source_url | source_quote |', '|---|---|---|---|---|',
    '| 요금제 | 이름 | 자료 부족 | 자료 부족 | 자료에 언급 없음 |', '| 요금제 | 월 이용료 | 자료 부족 | 자료 부족 | 자료에 언급 없음 |', '| 기능 | 모델 | 자료 부족 | 자료 부족 | 자료에 언급 없음 |'].join('\n');
  assert.match(emptyResultOf(empty) ?? '', /3행 중 3행/);
  const partial = ['| category | item | value | source_url | source_quote |', '|---|---|---|---|---|',
    '| 요금제 | 이름 | 베이직 | https://x.test | 베이직 플랜 |', '| 요금제 | 월 이용료 | 9,900원 | https://x.test | 월 9,900원에 제공 |', '| 기능 | 모델 | 자료 부족 | 자료 부족 | 자료에 언급 없음 |'].join('\n');
  assert.equal(emptyResultOf(partial), undefined);
});

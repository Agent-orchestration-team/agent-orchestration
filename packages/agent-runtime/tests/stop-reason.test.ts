import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeDraft, type ExecutionRecord, type StepCall, type StepObserver } from '../src/execution/run.js';
import { stopFailure } from '../src/execution/errors.js';
import { resumeExecution } from '../src/execution/resume.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-42: a stopped run says whether the person cancelled it or the whole-run time limit passed.
const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
const inputs = { proposals: '원본 A 제안', requirements: '첨부 자료만 사용' };
const answer = (p: any) => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과`])),
  verdict: p.task.kind === 'final_review' ? 'pass' : null, issues: [] });
// The model call of `stopAt` waits until the run is stopped, then rejects like a real provider.
const stopping = (stopAt: string, stop: () => void): StepCall => async (prompt, signal) => {
  const p = JSON.parse(prompt);
  if (p.node.id !== stopAt) return answer(p);
  stop();
  signal.throwIfAborted();
  return answer(p);
};
const timeoutReason = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

async function run(reason: unknown) {
  const ac = new AbortController(), events: Parameters<StepObserver>[0][] = [], saves: ExecutionRecord[] = [];
  const record = await executeDraft(saved, inputs, stopping('compare', () => ac.abort(reason)), ac.signal, { concurrency: 1 },
    { checkpoint: async r => { saves.push(r); }, onStep: e => events.push(e) });
  return { record, events, saves };
}

test('사용자 취소: 실행 기록과 응답의 오류는 CANCELLED, 진단 문구는 취소', async () => {
  const { record, events, saves } = await run(undefined);
  assert.equal(record.status, 'cancelled');
  assert.equal(record.error, 'CANCELLED');
  assert.equal(record.diagnostic?.message, '사용자가 실행을 취소했습니다.');
  assert.equal(saves.at(-1)!.error, 'CANCELLED');
  // Step events and their reason stay as they were (KAN-40).
  assert.deepEqual(events.filter(e => e.status !== 'Running' && e.status !== 'Completed').map(e => `${e.stepId}:${e.status}:${e.reason ?? ''}`),
    ['compare:Cancelled:', 'recommend:Skipped:cancelled', 'write:Skipped:cancelled', 'review:Skipped:cancelled']);
  assert.equal(record.node_runs!.find(r => r.node_id === 'compare')!.status, 'cancelled');
});

test('시간 초과: 전체 제한 시간이 지나 멈추면 오류는 RUN_TIMEOUT, 실행 상태와 단계 이벤트는 취소와 같다', async () => {
  const { record, events } = await run(timeoutReason());
  assert.equal(record.status, 'cancelled');
  assert.equal(record.error, 'RUN_TIMEOUT');
  assert.equal(record.diagnostic?.message, '전체 실행 제한 시간이 지나 중단했습니다.');
  assert.deepEqual(events.filter(e => e.status === 'Cancelled').map(e => e.stepId), ['compare']);
});

test('구분 방법: 제한 시간 signal은 AbortSignal.any로 합쳐도 TimeoutError로 남고, 사용자 취소는 CANCELLED', async () => {
  // Same wiring as desktopTask: AbortSignal.any([AbortSignal.timeout(limit), external signal]).
  const user = new AbortController();
  const timed = AbortSignal.any([AbortSignal.timeout(0), user.signal]);
  await new Promise(resolve => timed.addEventListener('abort', resolve, { once: true }));
  assert.equal(stopFailure(timed).code, 'RUN_TIMEOUT');
  const other = new AbortController();
  const cancelled = AbortSignal.any([AbortSignal.timeout(300_000), other.signal]);
  other.abort();
  assert.equal(stopFailure(cancelled).code, 'CANCELLED');
  // Any other abort reason is the person's cancellation.
  const custom = new AbortController(); custom.abort(new Error('stop'));
  assert.equal(stopFailure(custom.signal).code, 'CANCELLED');
});

test('예전 기록: CANCELLED_OR_TIMEOUT으로 멈춘 기록도 그대로 이어서 실행할 수 있다', async () => {
  const { record } = await run(undefined);
  const old = { ...structuredClone(record), error: 'CANCELLED_OR_TIMEOUT', diagnostic: { ...record.diagnostic!, message: '취소 또는 전체 실행 제한 시간 초과로 중단했습니다.' } };
  const resumed = await resumeExecution(old, async p => answer(JSON.parse(p)), new AbortController().signal);
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.resumed_from, record.id);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import workflow from '../workflows/content-tools.json' with { type: 'json' };
import { executeDraft, nodeRunsOf, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { runStep, STEP_CONTEXT_CHARS, type StepRequest } from '../src/execution/step.js';
import { writerIds } from '../src/execution/node-runs.js';
import { pendingArtifacts } from '../src/execution/report.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
const inputs = { proposals: '원본 A 제안', requirements: '첨부 자료만 사용' };
const WORK = ['summarize', 'compare', 'recommend', 'write', 'review'];
const answer = (p: any, verdict = 'pass', issues: string[] = []) => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' ? issues : [] });
async function run(call: StepCall, options: { maxRevisions?: number; concurrency?: number } = {}, abortOn?: string) {
  const saves: ExecutionRecord[] = [], ac = new AbortController();
  const record = await executeDraft(saved, inputs, call, ac.signal, options, {
    checkpoint: async r => { saves.push(r); },
    onStep: e => { if (`${e.stepId}:${e.status}` === abortOn) ac.abort(); } });
  return { record, saves };
}
const shape = (r: ExecutionRecord) => r.node_runs!.map(n => `${n.node_id}:${n.status}:${n.attempts.map(a => `${a.sequence}${a.cause[0]}${a.status[0]}`).join(',')}`);

test('기록 모델: 완료된 실행은 record_version 2, 동시 1개, 작업 단계마다 NodeRun과 Attempt가 steps와 맞는다', async () => {
  // KAN-40: pinned to concurrency 1 (the default became 4); behavior at 1 stays the KAN-29 one.
  const { record, saves } = await run(async p => answer(JSON.parse(p)), { concurrency: 1 });
  assert.equal(record.status, 'completed');
  assert.equal(record.record_version, 2); assert.equal(record.concurrency, 1);
  assert.ok(record.started_at && record.completed_at && record.started_at <= record.completed_at);
  assert.deepEqual(record.node_runs!.map(n => n.node_id), WORK);
  assert.deepEqual(shape(record), WORK.map(id => `${id}:completed:1ic`));
  for (const n of record.node_runs!) {
    const a = n.attempts[0]!;
    assert.equal(record.steps[a.step_index!]!.node_id, n.node_id);
    assert.equal(record.steps[a.step_index!]!.attempt, a.sequence);
    assert.ok(n.started_at! <= n.completed_at!);
  }
  // Checkpoints are saved in order: updated_at never goes back, and the last save is the final record.
  for (let i = 1; i < saves.length; i++) assert.ok(saves[i - 1]!.updated_at <= saves[i]!.updated_at);
  assert.deepEqual(saves.at(-1), record);
  // Before a step's model call, its NodeRun is saved as running with an open attempt.
  const before = saves.find(s => s.node_runs?.find(n => n.node_id === 'compare')?.status === 'running')!;
  assert.deepEqual(before.node_runs!.find(n => n.node_id === 'compare')!.attempts.map(a => a.status), ['running']);
});

test('기록 모델: 자동 수정은 작성·검토에 revision Attempt를 더하고, needs_review로 끝나면 검토만 attention', async () => {
  let reviews = 0;
  const once = await run(async p => { const x = JSON.parse(p); return answer(x, x.task.kind === 'final_review' && ++reviews === 1 ? 'needs_revision' : 'pass', reviews === 1 ? ['근거 부족'] : []); });
  assert.deepEqual(shape(once.record).slice(3), ['write:completed:1ic,2rc', 'review:completed:1ic,2rc']);
  const stuck = await run(async p => answer(JSON.parse(p), 'needs_revision', ['근거 부족']), { maxRevisions: 1 });
  assert.equal(stuck.record.status, 'needs_review');
  assert.deepEqual(shape(stuck.record).slice(3), ['write:completed:1ic,2rc', 'review:attention:1ic,2rc']);
  assert.ok(stuck.record.completed_at);
  assert.deepEqual(stuck.saves.at(-1), stuck.record);
});

test('기록 모델: 실패한 시도는 steps에 없고 Attempt에 오류 코드·단계가 남으며, 실패의 후손은 blocked(취소로 시작 못 한 단계는 skipped)', async () => {
  // KAN-40: descendants of a failure are blocked by it (was skipped while a failure stopped the whole run).
  const { record } = await run(async p => (JSON.parse(p).node.id === 'compare' ? 'not json' : answer(JSON.parse(p))), { concurrency: 1 });
  assert.equal(record.status, 'failed');
  assert.deepEqual(shape(record), ['summarize:completed:1ic', 'compare:failed:1if', 'recommend:blocked:', 'write:blocked:', 'review:blocked:']);
  assert.deepEqual(record.node_runs!.filter(n => n.status === 'blocked').map(n => n.blocked_by), [['compare'], ['compare'], ['compare']]);
  assert.deepEqual(record.node_runs![1]!.attempts[0]!.error, { code: 'MODEL_INVALID_JSON', phase: 'json_parse' });
  assert.ok(!record.steps.some(s => s.node_id === 'compare'));
  const cancelled = await run(async p => answer(JSON.parse(p)), { concurrency: 1 }, 'recommend:Running');
  assert.deepEqual(shape(cancelled.record), ['summarize:completed:1ic', 'compare:completed:1ic', 'recommend:cancelled:1ic', 'write:skipped:', 'review:skipped:']);
  assert.equal(cancelled.record.node_runs![2]!.attempts[0]!.error, undefined);
});

test('기록 모델: 준비 검사에서 막힌 기록에는 새 필드가 없고, 옛 기록은 steps에서 NodeRun을 만들어 읽는다', async () => {
  const blocked = await executeDraft(saved, { proposals: '원본' }, async () => { throw new Error('no call'); }, new AbortController().signal);
  assert.equal(blocked.error, 'MISSING_INPUT');
  for (const k of ['record_version', 'node_runs', 'started_at', 'completed_at', 'concurrency']) assert.ok(!(k in blocked), k);
  const { record } = await run(async p => answer(JSON.parse(p), 'needs_revision', ['근거 부족']), { maxRevisions: 0 });
  const old = structuredClone(record) as Partial<ExecutionRecord> & ExecutionRecord;
  for (const k of ['record_version', 'node_runs', 'started_at', 'completed_at', 'concurrency'] as const) delete old[k];
  const derived = nodeRunsOf(old);
  assert.deepEqual(derived.map(n => `${n.node_id}:${n.status}:${n.attempts.map(a => a.step_index).join(',')}`),
    ['summarize:completed:0', 'compare:completed:1', 'recommend:completed:2', 'write:completed:3', 'review:attention:4']);
  assert.equal(nodeRunsOf(record), record.node_runs);
  const failed = (await run(async p => (JSON.parse(p).node.id === 'write' ? 'not json' : answer(JSON.parse(p))))).record;
  delete (failed as Partial<ExecutionRecord>).node_runs;
  assert.deepEqual(nodeRunsOf(failed).map(n => n.status), ['completed', 'completed', 'completed', 'failed', 'pending']);
});

test('작성 노드 규칙: 검토에만 들어가는 작업 단계. 순차 계획은 하나, 갈래가 둘이면 둘', () => {
  assert.deepEqual(writerIds(sampleDraft().workflow!), ['write']);
  const n = (id: string, type = 'work_step', kind = 'work') => ({ id, type, task: type === 'work_step' ? { kind } : null });
  const graph = { nodes: [n('in', 'input'), n('a'), n('b'), n('c'), n('rev', 'work_step', 'final_review'), n('out', 'output')],
    edges: [['in', 'a'], ['a', 'b'], ['a', 'c'], ['b', 'rev'], ['c', 'rev'], ['a', 'rev'], ['in', 'rev'], ['rev', 'out']].map(([s, t]) => ({ source_node: s!, target_node: t! })) };
  assert.deepEqual(writerIds(graph), ['b', 'c']);
  // draft.md joins every writer's last result; one writer keeps the earlier text.
  const record = { status: 'needs_review', snapshot: { version: 1, generation: { response: { workflow: graph } }, inputs: {}, max_revisions: 2 },
    steps: [{ node_id: 'b', attempt: 1, outputs: { x: 'B' }, verdict: null, issues: [] }, { node_id: 'c', attempt: 1, outputs: { y: 'C' }, verdict: null, issues: [] },
      { node_id: 'rev', attempt: 1, outputs: { r: 'R' }, verdict: 'needs_revision', issues: ['i'] }] } as unknown as ExecutionRecord;
  assert.equal(pendingArtifacts(record).draft, '# 미완료 작업 결과 — 최종 승인되지 않음\n\nB\n\nC\n');
});

test('runStep: 프롬프트 검사 뒤 beforeCall을 부르고, 문맥 한도 초과는 모델·beforeCall 없이 input_routing 실패, beforeCall 오류는 그대로 던짐', async () => {
  const node = sampleDraft().workflow!.nodes.find(x => x.id === 'summarize')!;
  const order: string[] = [];
  const request = (extra: Partial<StepRequest> = {}): StepRequest => ({ node, intent: sampleDraft().intent, inputs: { proposals: '원본' }, revision: null, reviewRound: 0,
    limits: { contextChars: STEP_CONTEXT_CHARS, outputChars: {} }, signal: new AbortController().signal, beforeCall: async () => { order.push('before'); }, ...extra });
  const ok = await runStep(request(), async (prompt, _s, schema) => { order.push('call'); assert.ok(schema); return answer(JSON.parse(prompt)); });
  assert.deepEqual(order, ['before', 'call']);
  assert.ok(ok.ok); assert.equal(ok.verdict, null);
  const big = await runStep(request({ limits: { contextChars: 100, outputChars: {} } }), async () => { throw new Error('no call'); });
  assert.deepEqual(big.ok ? null : [big.code, big.phase], ['CONTEXT_LIMIT', 'input_routing']);
  assert.deepEqual(order, ['before', 'call']);
  const bad = await runStep(request(), async () => '{"outputs":{}}');
  assert.deepEqual(bad.ok ? null : [bad.code, bad.phase], ['MODEL_OUTPUT_SCHEMA_INVALID', 'output_validation']);
  await assert.rejects(runStep(request({ beforeCall: async () => { throw new Error('save failed'); } }), async () => '{}'), /save failed/);
});

test('run.start 계열 이벤트에도 runId가 붙고, 응답의 실행 ID와 같다', async t => {
  const store = new SqliteWorkflowStore(':memory:'); t.after(() => store.close());
  const messages: Message[] = [];
  await createService(store, m => messages.push(m))(JSON.stringify({ protocolVersion: 1, requestId: 'one', method: 'run.start', params: { mode: 'demo', goal: '개발 계획', workflow } }));
  const reply = messages.at(-1)!;
  assert.ok(reply.type === 'response' && reply.ok);
  const runId = (reply.data as { run: { runId: string } }).run.runId;
  const events = messages.filter(m => m.type === 'event');
  assert.equal(events.length, 6);
  assert.ok(events.every(e => e.type === 'event' && e.runId === runId && e.event === 'step.status'));
});

test('옛 기록 읽기: 단계 사이에서 취소·실패한 기록은 직전에 끝난 단계를 completed로 둔다', () => {
  const steps = [{ node_id: 'summarize', attempt: 1 }, { node_id: 'compare', attempt: 1 }];
  const between = nodeRunsOf({ status: 'cancelled', steps, diagnostic: { node_id: 'compare' } });
  assert.deepEqual(between.map(r => `${r.node_id}:${r.status}`), ['summarize:completed', 'compare:completed']);
  // A node stopped while running has no step of its own at the end: it is the stopped one.
  const running = nodeRunsOf({ status: 'cancelled', steps: [...steps, { node_id: 'summarize', attempt: 2 }], diagnostic: { node_id: 'compare' } });
  assert.deepEqual(running.map(r => `${r.node_id}:${r.status}`), ['summarize:completed', 'compare:cancelled']);
  // A writer re-run after the review is stopped: the last step is the review, so the writer is the stopped node.
  const revising = nodeRunsOf({ status: 'failed', steps: [...steps, { node_id: 'review', attempt: 1 }], diagnostic: { node_id: 'compare' } });
  assert.equal(revising.find(r => r.node_id === 'compare')!.status, 'failed');
});

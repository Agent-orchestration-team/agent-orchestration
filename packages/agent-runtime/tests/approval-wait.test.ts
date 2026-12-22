import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeDraft, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution, ApprovalError, ResumeError } from '../src/execution/resume.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { validateDraft } from '../src/generator/validate.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask, decisionState, setAside, claimDecision, commitDecision } from '../src/task/desktop.js';
import { STEP_CONTEXT_CHARS } from '../src/execution/step.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-64 (approval design R1): a step marked `hitl_policy: before_run` waits for approval before it runs; the run ends
// waiting_approval and task.approve continues it as a new run. Hand-marked plans and fixed responses only (no model call).
const port = (name: string) => ({ name, type: 'text' as const, description: `${name} 자료`, required: true, fields: [] });
const task = (kind: 'work' | 'final_review') => ({ kind, purpose: '목적', instructions: '지시', completion_criteria: ['완료 기준'],
  rationale: { kind: 'model_proposal' as const, reference_id: null, location: null, reason: '이유' }, prerequisites: [], required_tools: [], missing_capabilities: [], requirement_refs: [] });
/** deps: work step → the work steps it reads (none: the input); the last one is the final review. gates: marked steps. */
function plan(deps: Record<string, string[]>, gates: string[] = [], reason?: string) {
  const ids = Object.keys(deps), review = ids.at(-1)!;
  const nodes: any[] = [{ id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: [port('source')], task: null }];
  const edges: any[] = [];
  const draft = sampleDraft(), refs = draft.intent.requirements;
  for (const id of ids) {
    const from = deps[id]!.length ? [...deps[id]!] : ['input'];
    if (id === review && !from.includes('input')) from.push('input');
    nodes.push({ id, type: 'work_step', name: id, input_ports: from.map(f => port(`in_${f}`)), output_ports: [port('result')],
      task: { ...task(id === review ? 'final_review' : 'work'), requirement_refs: refs,
        ...(gates.includes(id) ? { hitl_policy: 'before_run', ...(reason ? { hitl_reason: reason } : {}) } : {}) } });
    for (const f of from) edges.push({ source_node: f, source_port: f === 'input' ? 'source' : 'result', target_node: id, target_port: `in_${f}` });
  }
  nodes.push({ id: 'output', type: 'output', name: '출력', input_ports: [port('report')], output_ports: [], task: null });
  edges.push({ source_node: review, source_port: 'result', target_node: 'output', target_port: 'report' });
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: { ...draft, workflow: { name: '손 계획', nodes, edges } } };
  assert.equal(validateDraft(saved.response, DEMO_REQUEST).validation.passed, true, '계획 검사');
  return saved;
}
const INPUTS = { source: '원본 자료' };
const sig = () => new AbortController().signal;
const answer = (p: any, verdict = 'pass') => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과${p.revision ? ' 수정' : ''}`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' && verdict !== 'pass' ? ['고칠 점'] : [] });
/** A run that logs calls and events. reviews: verdicts of the review in turn (then pass). */
function recorder(reviews: string[] = []) {
  const calls: string[] = [], events: string[] = [];
  let round = 0;
  const call: StepCall = async prompt => {
    const p = JSON.parse(prompt); calls.push(p.node.id);
    return answer(p, p.task.kind === 'final_review' ? (reviews[round++] ?? 'pass') : 'pass');
  };
  const onStep = (e: { stepId: string; status: string; reason?: string; reused?: true }) => events.push(`${e.stepId}:${e.status}${e.reason ? `:${e.reason}` : ''}${e.reused ? ':reused' : ''}`);
  return { calls, events, call, onStep };
}
async function first(saved: unknown, options: { concurrency?: number; reviews?: string[]; fail?: string[] } = {}) {
  const r = recorder(options.reviews), saves: ExecutionRecord[] = [];
  const call: StepCall = async (prompt, s, schema) => options.fail?.includes(JSON.parse(prompt).node.id) ? (r.calls.push(JSON.parse(prompt).node.id), 'not json') : r.call(prompt, s, schema);
  const record = await executeDraft(saved, INPUTS, call, sig(), { concurrency: options.concurrency ?? 4, retryDelayMs: 0 },
    { onStep: r.onStep, checkpoint: async c => { saves.push(c); } });
  return { record, calls: r.calls, events: r.events, saves };
}
async function approve(old: ExecutionRecord, nodes: string[], reviews: string[] = []) {
  const r = recorder(reviews);
  const record = await resumeExecution(structuredClone(old), r.call, sig(), { onStep: r.onStep }, { approve: { nodes, decidedAt: '2026-12-18T00:00:00.000Z' } });
  return { record, calls: r.calls, events: r.events };
}
const nodeRun = (r: ExecutionRecord, id: string) => r.node_runs!.find(n => n.node_id === id)!;

test('순차 계획: 승인 지점 앞에서 waiting_approval로 끝나고, 승인하면 새 실행이 끝난 단계를 다시 부르지 않고 나머지를 돈다', async () => {
  const saved = plan({ a: [], b: ['a'], review: ['b'] }, ['b'], '보내기 전에 확인');
  const w = await first(saved);
  assert.equal(w.record.status, 'waiting_approval');
  assert.equal(w.record.error, null);
  assert.equal(w.record.current_node, null);
  assert.ok(w.record.completed_at);
  assert.deepEqual(w.calls, ['a']);
  assert.deepEqual(w.events, ['a:Running', 'a:Completed', 'b:Attention:approval']);
  const b = nodeRun(w.record, 'b');
  assert.equal(b.status, 'waiting_approval');
  assert.deepEqual(b.attempts, []);
  assert.equal(b.approval_request!.reason, '보내기 전에 확인');
  // Step outputs are pointed at, not copied (PR #128 review): the value is the record's own step result.
  assert.deepEqual(b.approval_request!.inputs, {});
  assert.deepEqual(b.approval_request!.step_inputs, { in_a: { node_id: 'a', port: 'result', step_index: 0 } });
  assert.equal(w.record.steps[0]!.outputs.result, 'a 결과');
  assert.equal(b.approval_request!.missing, undefined);
  assert.ok(!Number.isNaN(Date.parse(b.approval_request!.requested_at)));
  // The steps after the waiting one stay pending (approving runs them); nothing is skipped.
  assert.equal(nodeRun(w.record, 'review').status, 'pending');
  assert.deepEqual(w.record.output, {});
  // The record was saved before the Attention: the last save already has the waiting step.
  assert.equal(w.saves.at(-1)!.status, 'waiting_approval');

  const a = await approve(w.record, ['b']);
  assert.equal(a.record.status, 'completed');
  assert.deepEqual(a.calls, ['b', 'review']);
  assert.deepEqual(a.events, ['a:Completed:reused', 'b:Running', 'b:Completed', 'review:Running', 'review:Completed']);
  assert.equal(a.record.resumed_from, w.record.id);
  assert.deepEqual(a.record.resume, { kind: 'approval', approved: ['b'] });
  assert.deepEqual(a.record.approvals, [{ node_id: 'b', decision: 'approved', decided_at: '2026-12-18T00:00:00.000Z', asked_in: w.record.id }]);
  assert.deepEqual(nodeRun(a.record, 'b').attempts.map(x => [x.sequence, x.cause, x.status]), [[1, 'initial', 'completed']]);
  assert.equal(nodeRun(a.record, 'b').approval_request, undefined);
  assert.equal(nodeRun(a.record, 'a').attempts[0]!.cause, 'reused');
  // Same result as the plan without the mark.
  const plain = await first(plan({ a: [], b: ['a'], review: ['b'] }));
  assert.deepEqual(a.record.output, plain.record.output);
});

test('병렬 2갈래 + 합류: 대기 단계는 자리를 쓰지 않고, 관계없는 갈래는 끝까지 돈다(동시 실행 1에서도)', async () => {
  const deps = { a: [], b: [], c: ['a', 'b'], review: ['c'] };
  for (const concurrency of [1, 4]) {
    const w = await first(plan(deps, ['a']), { concurrency });
    assert.equal(w.record.status, 'waiting_approval', `동시 실행 ${concurrency}`);
    assert.deepEqual(w.calls, ['b']);
    assert.equal(nodeRun(w.record, 'a').status, 'waiting_approval');
    assert.deepEqual(nodeRun(w.record, 'a').approval_request!.inputs, { in_input: '원본 자료' }, '첫 단계의 입력은 Input 값');
    assert.equal(nodeRun(w.record, 'a').approval_request!.step_inputs, undefined);
    assert.equal(nodeRun(w.record, 'a').approval_request!.reason, null);
    assert.equal(nodeRun(w.record, 'b').status, 'completed');
    assert.deepEqual(['c', 'review'].map(id => nodeRun(w.record, id).status), ['pending', 'pending']);
    assert.ok(!w.events.some(e => e.startsWith('a:Running')));
    const a = await approve(w.record, ['a']);
    assert.equal(a.record.status, 'completed');
    assert.deepEqual(a.calls.sort(), ['a', 'c', 'review']);
    const plain = await first(plan(deps), { concurrency });
    assert.deepEqual(a.record.output, plain.record.output);
  }
});

test('일부 입력으로 도는 합류 단계의 대기: approval_request에 빈 포트(missing)가 남는다', async () => {
  const saved = plan({ a: [], b: [], c: ['a', 'b'], review: ['c'] }, ['c']);
  (saved.response.workflow.nodes.find((n: any) => n.id === 'c') as any).task.partial_input = true;
  const failed = await first(saved, { fail: ['a'] });
  assert.equal(failed.record.status, 'failed');
  const w = await resumeExecution(structuredClone(failed.record), recorder().call, sig(), {}, { exclude: ['a'] });
  assert.equal(w.status, 'waiting_approval');
  assert.deepEqual(nodeRun(w, 'c').approval_request!.inputs, {});
  const ref = nodeRun(w, 'c').approval_request!.step_inputs!.in_b!;
  assert.deepEqual([ref.node_id, ref.port, w.steps[ref.step_index]!.node_id, w.steps[ref.step_index]!.outputs.result], ['b', 'result', 'b', 'b 결과']);
  assert.deepEqual(nodeRun(w, 'c').approval_request!.missing, [{ port: 'in_a', source_node: 'a', reason: 'excluded' }]);
});

test('실패와 승인 대기가 함께 있으면 실행은 failed이고 대기 단계는 waiting_approval로 남는다', async () => {
  const w = await first(plan({ a: [], b: [], c: ['a', 'b'], review: ['c'] }, ['a']), { fail: ['b'] });
  assert.equal(w.record.status, 'failed');
  assert.equal(nodeRun(w.record, 'a').status, 'waiting_approval');
  assert.equal(nodeRun(w.record, 'b').status, 'failed');
  assert.deepEqual(w.events.filter(e => e.startsWith('a:')), ['a:Attention:approval']);
  // Resuming the failed run asks again at the same step (it was never approved).
  const again = await resumeExecution(structuredClone(w.record), recorder().call, sig(), {}, {});
  assert.equal(again.status, 'waiting_approval');
  assert.equal(nodeRun(again, 'a').status, 'waiting_approval');
});

test('자동 수정 때는 다시 묻지 않는다: 승인한 작성 단계가 검토 뒤 다시 돌아도 멈추지 않는다', async () => {
  const w = await first(plan({ a: [], b: ['a'], review: ['b'] }, ['b']));
  const a = await approve(w.record, ['b'], ['needs_revision', 'pass']);
  assert.equal(a.record.status, 'completed');
  assert.deepEqual(a.calls, ['b', 'review', 'b', 'review']);
  assert.ok(!a.events.some(e => e.includes('Attention')));
  assert.deepEqual(nodeRun(a.record, 'b').attempts.map(x => x.cause), ['initial', 'revision']);
});

test('일부만 결정: 결정하지 않은 단계는 모델 호출 없이 다시 기다리고, 그 기록은 따로 결정을 받는다', async () => {
  const deps = { a: [], b: [], c: ['a', 'b'], review: ['c'] };
  const w = await first(plan(deps, ['a', 'b']));
  assert.deepEqual(w.calls, []);
  assert.deepEqual(['a', 'b'].map(id => nodeRun(w.record, id).status), ['waiting_approval', 'waiting_approval']);
  const one = await approve(w.record, ['a']);
  assert.equal(one.record.status, 'waiting_approval');
  assert.deepEqual(one.calls, ['a']);
  assert.equal(nodeRun(one.record, 'b').status, 'waiting_approval');
  assert.deepEqual(one.events, ['a:Running', 'b:Attention:approval', 'a:Completed']);
  const two = await approve(one.record, ['b']);
  assert.equal(two.record.status, 'completed');
  assert.deepEqual(two.calls.sort(), ['b', 'c', 'review']);
  // The chain's decisions: a (carried, asked in the first run) and b (asked in the second).
  assert.deepEqual(two.record.approvals!.map(x => [x.node_id, x.asked_in]), [['a', w.record.id], ['b', one.record.id]]);
});

test('결정 유효성(엔진): 기다리지 않는 단계, 기다리지 않는 실행은 거부하고 아무 결정도 적용하지 않는다', async () => {
  const w = await first(plan({ a: [], b: ['a'], review: ['b'] }, ['b']));
  await assert.rejects(approve(w.record, ['a']), (e: unknown) => e instanceof ApprovalError && e.reason === 'not_waiting_step');
  await assert.rejects(approve(w.record, ['b', 'zz']), (e: unknown) => e instanceof ApprovalError && e.reason === 'not_waiting_step');
  const done = await approve(w.record, ['b']);
  await assert.rejects(approve(done.record, ['b']), (e: unknown) => e instanceof ApprovalError && e.reason === 'not_waiting_run');
  // Duplicates in one list count once.
  const dup = await approve(w.record, ['b', 'b']);
  assert.deepEqual(dup.record.resume, { kind: 'approval', approved: ['b'] });
  // A waiting run is not resumed as is (that would skip the approval).
  await assert.rejects(resumeExecution(structuredClone(w.record), recorder().call, sig(), {}, {}), ResumeError);
});

test('from: 대기 기록에서 다시 도는 단계의 승인은 지우고 다시 묻는다. 이어받은 승인은 다시 돌지 않는 단계에만 남는다', async () => {
  const deps = { a: [], b: ['a'], c: ['b'], review: ['c'] };
  const w1 = await first(plan(deps, ['b', 'c']));
  const w2 = (await approve(w1.record, ['b'])).record;
  assert.equal(w2.status, 'waiting_approval');
  assert.equal(nodeRun(w2, 'c').status, 'waiting_approval');
  // from c: b's approval stays (b is reused), c asks again.
  const fromC = await resumeExecution(structuredClone(w2), recorder().call, sig(), {}, { from: ['c'] });
  assert.equal(fromC.status, 'waiting_approval');
  assert.deepEqual(fromC.approvals!.map(x => x.node_id), ['b']);
  // from b: b runs again, so its approval is dropped and b asks again.
  const fromB = await resumeExecution(structuredClone(w2), recorder().call, sig(), {}, { from: ['b'] });
  assert.equal(fromB.status, 'waiting_approval');
  assert.equal(nodeRun(fromB, 'b').status, 'waiting_approval');
  assert.equal(fromB.approvals, undefined);
});

test('승인 지점이 없는 계획은 지금과 같다: approvals·resume.kind approval이 없다', async () => {
  const r = await first(plan({ a: [], b: ['a'], review: ['b'] }));
  assert.equal(r.record.status, 'completed');
  assert.equal(r.record.approvals, undefined);
  assert.ok(r.record.node_runs!.every(n => n.approval_request === undefined));
});

test('무작위 그래프 300개: 승인 사슬의 끝은 승인 지점 없는 실행과 결과·호출 수가 같고 끝난 단계를 다시 부르지 않는다', async t => {
  let s = 64;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  let chains2 = 0, chainsMore = 0;
  for (let k = 0; k < 300; k++) {
    // Work steps, then a final review reading every step nothing else reads (as in the KAN-49 random test).
    const n = 2 + Math.floor(rand() * 6), ids = Array.from({ length: n }, (_, i) => `s${i}`), deps: Record<string, string[]> = {};
    for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => rand() < 0.4);
    deps.review = ids.filter(id => !ids.some(o => deps[o]!.includes(id)));
    const gates = ids.filter(() => rand() < 0.35).slice(0, 3);
    const concurrency = 1 + Math.floor(rand() * 4);
    const plain = await first(plan(deps), { concurrency });
    let cur = (await first(plan(deps, gates), { concurrency })).record, links = 1;
    const called: string[] = [...(await first(plan(deps, gates), { concurrency })).calls];
    while (cur.status === 'waiting_approval') {
      const waiting = cur.node_runs!.filter(r => r.status === 'waiting_approval').map(r => r.node_id);
      const next = await approve(cur, waiting);
      called.push(...next.calls); cur = next.record; links++;
      assert.ok(links <= gates.length + 1, `계획 ${k}: 기록 수`);
    }
    assert.equal(cur.status, plain.record.status, `계획 ${k}`);
    assert.deepEqual(cur.output, plain.record.output, `계획 ${k}`);
    assert.equal(called.length, plain.calls.length, `계획 ${k}: 호출 수`);
    assert.equal(new Set(called).size, called.length, `계획 ${k}: 다시 부른 단계`);
    if (links === 2) chains2++; else if (links > 2) chainsMore++;
  }
  assert.ok(chains2 > 0 && chainsMore > 0, `사슬 길이 분포 ${chains2}/${chainsMore}`);
  t.diagnostic(`승인 지점 없는 계획 ${300 - chains2 - chainsMore}, 기록 2개 ${chains2}, 3개 이상 ${chainsMore}`);
});

// --- desktop paths: task.approve (sidecar) and the one-shot approve action ---
const cwd = fileURLToPath(new URL('../', import.meta.url));
const line = (requestId: string, method: string, params: unknown) => JSON.stringify({ protocolVersion: 1, requestId, method, params });
async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'approval-wait-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
/** A Demo plan saved as the app does, with the named steps marked before_run, run once: the run waits. */
async function waitingRun(root: string, gates: string[] = ['compare']) {
  const made = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  const path = join(root, made.taskId, 'record.json'), record = JSON.parse(await readFile(path, 'utf8'));
  for (const n of record.response.workflow.nodes) if (gates.includes(n.id)) Object.assign(n.task, { hitl_policy: 'before_run', hitl_reason: '확인 후 진행' });
  await writeFile(path, JSON.stringify(record));
  const run = await desktopTask({ action: 'run', taskId: made.taskId, inputs: {} }, { root, env: {} });
  return { taskId: made.taskId as string, runId: run.runId as string, run };
}
function service(root: string) {
  const messages: Message[] = [];
  const handle = createService(new SqliteWorkflowStore(':memory:'), m => { messages.push(m); }, { env: {} }, { root });
  const response = (id: string) => messages.find(m => m.type === 'response' && m.requestId === id) as any;
  return { messages, handle, response };
}
const runIds = async (root: string, taskId: string) => (await readdir(join(root, taskId, 'runs'))).sort();

test('한 번 실행 경로: approve 동작의 응답과 기록, 결정 표식', () => withRoot(async root => {
  const { taskId, runId, run } = await waitingRun(root);
  assert.equal(run.status, 'waiting_approval');
  assert.equal(run.markdown, '');
  assert.deepEqual(run.artifacts, []);
  assert.equal(run.draft, null);
  assert.equal(run.error, null);
  const done = await desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} });
  assert.equal(done.status, 'completed');
  assert.notEqual(done.runId, runId);
  // Both replies pass the screen's own check (read only; a variable path keeps it out of this package's type check).
  const screen = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
  const { validateRun } = await import(screen);
  assert.equal(validateRun(run, taskId, 'demo').kind, 'waiting_approval');
  assert.equal(validateRun(done, taskId, 'demo').kind, 'completed');
  const record = JSON.parse(await readFile(join(root, taskId, 'runs', done.runId, 'execution.json'), 'utf8'));
  assert.equal(record.resumed_from, runId);
  assert.equal(record.resume.kind, 'approval');
  const mark = JSON.parse(await readFile(join(root, taskId, 'approvals', `${runId}.json`), 'utf8'));
  assert.deepEqual(Object.keys(mark).sort(), ['approved', 'decided_at', 'run_id']);
  assert.deepEqual(mark.approved, ['compare']);
  assert.equal(mark.run_id, done.runId);
  assert.equal(mark.decided_at, record.approvals[0].decided_at);
  // The first save was committed by this run (PR #128 review).
  assert.deepEqual(JSON.parse(await readFile(join(root, taskId, 'approvals', `${runId}.commit.json`), 'utf8')), { run_id: done.runId });
  // The waiting run's own record is unchanged.
  assert.equal(JSON.parse(await readFile(join(root, taskId, 'runs', runId, 'execution.json'), 'utf8')).status, 'waiting_approval');
  assert.deepEqual(await readdir(join(root, taskId, 'runs', runId)), ['execution.json']);
}));

test('task.approve 결정 유효성: 형식은 INVALID_REQUEST, 찾을 수 없음은 TASK/RUN_NOT_FOUND, 상태·두 번째 결정은 OPERATION_FAILED', () => withRoot(async root => {
  const { taskId, runId } = await waitingRun(root);
  const missing = '00000000-0000-4000-8000-000000000000';
  const { handle, response, messages } = service(root);
  const cases: [string, unknown, string][] = [
    ['empty', { taskId, runId }, 'INVALID_REQUEST'],
    ['empty-list', { taskId, runId, approve: [] }, 'INVALID_REQUEST'],
    ['both-sides', { taskId, runId, approve: ['compare'], reject: ['compare'] }, 'INVALID_REQUEST'],
    ['bad-id', { taskId, runId, approve: ['Compare'] }, 'INVALID_REQUEST'],
    ['extra', { taskId, runId, approve: ['compare'], note: 'x' }, 'INVALID_REQUEST'],
    ['no-task', { taskId: missing, runId, approve: ['compare'] }, 'TASK_NOT_FOUND'],
    ['no-run', { taskId, runId: missing, approve: ['compare'] }, 'RUN_NOT_FOUND'],
    ['not-waiting-step', { taskId, runId, approve: ['summarize'] }, 'OPERATION_FAILED'],
    ['some-not-waiting', { taskId, runId, approve: ['compare', 'write'] }, 'OPERATION_FAILED'],
    ['reject', { taskId, runId, reject: ['compare'] }, 'OPERATION_FAILED'],
  ];
  for (const [id, params, code] of cases) {
    await handle(line(id, 'task.approve', params));
    assert.equal(response(id)?.error?.code, code, id);
  }
  // Nothing above made a run or a mark.
  assert.deepEqual(await runIds(root, taskId), [runId]);
  await assert.rejects(readdir(join(root, taskId, 'approvals')));
  await handle(line('ok', 'task.approve', { taskId, runId, approve: ['compare', 'compare'] }));
  assert.equal(response('ok').ok, true, JSON.stringify(response('ok')));
  assert.equal(response('ok').data.status, 'completed');
  assert.ok(messages.some(m => m.type === 'event' && m.requestId === 'ok' && m.stepId === 'compare' && m.status === 'Running'));
  // The new completed run is not waiting; the waiting one has its decision.
  await handle(line('again', 'task.approve', { taskId, runId, approve: ['compare'] }));
  assert.equal(response('again').error.code, 'OPERATION_FAILED');
  assert.equal(response('again').error.message, '이미 결정한 승인입니다.');
  await handle(line('done', 'task.approve', { taskId, runId: response('ok').data.runId, approve: ['compare'] }));
  assert.equal(response('done').error.code, 'OPERATION_FAILED');
  assert.equal((await runIds(root, taskId)).length, 2);
}));

test('대기 기록에 그냥 이어하기와 exclude는 거부하고 from은 받는다. 승인 이벤트는 Attention + reason approval', () => withRoot(async root => {
  const made = await waitingRun(root, []);
  assert.equal(made.run.status, 'completed');
  const { taskId, runId } = await waitingRun(root);
  const { handle, response, messages } = service(root);
  await handle(line('resume', 'task.resume', { taskId, runId }));
  assert.equal(response('resume').error.code, 'OPERATION_FAILED');
  await handle(line('exclude', 'task.resume', { taskId, runId, exclude: ['compare'] }));
  assert.equal(response('exclude').error.code, 'OPERATION_FAILED');
  await handle(line('from', 'task.resume', { taskId, runId, from: ['summarize'] }));
  assert.equal(response('from').ok, true);
  assert.equal(response('from').data.status, 'waiting_approval');
  const attention = messages.filter(m => m.type === 'event' && m.requestId === 'from' && m.status === 'Attention');
  assert.deepEqual(attention.map(m => m.type === 'event' ? [m.stepId, m.reason] : null), [['compare', 'approval']]);
  await handle(line('cancel', 'run.cancel', { targetRequestId: 'from' }));
  assert.equal(response('cancel').error.code, 'NOT_RUNNING');
}));

/** Follow-on runs of a waiting run: records that continue it by approval. */
async function followOn(root: string, taskId: string, runId: string) {
  const out: string[] = [];
  for (const id of await runIds(root, taskId)) {
    const r = JSON.parse(await readFile(join(root, taskId, 'runs', id, 'execution.json'), 'utf8'));
    if (r.resumed_from === runId && r.resume?.kind === 'approval') out.push(r.id);
  }
  return out;
}
const writeMark = async (root: string, taskId: string, runId: string, decidedAt: string) => {
  await mkdir(join(root, taskId, 'approvals'), { recursive: true });
  await writeFile(join(root, taskId, 'approvals', `${runId}.json`), JSON.stringify({ run_id: '11111111-1111-4111-8111-111111111111', decided_at: decidedAt, approved: ['compare'] }));
};

test('표식 직후 중단(표식만 있고 기록 없음), 360초 안: 처리 중으로 보고 거부하며 from으로는 다시 시작할 수 있다', () => withRoot(async root => {
  const { taskId, runId } = await waitingRun(root);
  await writeMark(root, taskId, runId, new Date().toISOString());
  await assert.rejects(desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} }), /결정을 처리하는 중입니다/);
  assert.deepEqual(await followOn(root, taskId, runId), []);
  const again = await desktopTask({ action: 'resume', taskId, runId, from: ['compare'] }, { root, env: {} });
  assert.equal(again.status, 'waiting_approval');
  const done = await desktopTask({ action: 'approve', taskId, runId: again.runId, approve: ['compare'] }, { root, env: {} });
  assert.equal(done.status, 'completed');
}));

test('표식 직후 중단, 360초가 지남: 버려진 결정으로 보고 옆으로 옮긴 뒤 새 결정을 받는다. 동시에 둘이 와도 이어지는 기록은 하나', () => withRoot(async root => {
  const { taskId, runId } = await waitingRun(root);
  await writeMark(root, taskId, runId, new Date(Date.now() - 361_000).toISOString());
  const both = await Promise.allSettled([0, 1].map(() => desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} })));
  assert.deepEqual(both.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  const ok = (both.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<any>).value;
  assert.deepEqual(await followOn(root, taskId, runId), [ok.runId]);
  const files = (await readdir(join(root, taskId, 'approvals'))).sort();
  assert.equal(files.length, 3, files.join());
  assert.equal(files.filter(f => f.endsWith('.abandoned.json')).length, 1);
  assert.ok(files.includes(`${runId}.json`) && files.includes(`${runId}.commit.json`));
  const mark = JSON.parse(await readFile(join(root, taskId, 'approvals', `${runId}.json`), 'utf8'));
  assert.deepEqual([mark.run_id, mark.approved], [ok.runId, ['compare']]);
  // Decided now: a further approval is refused.
  await assert.rejects(desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} }), /이미 결정한 승인입니다/);
}));

test('첫 저장 실패: 그 요청은 SAVE 오류로 끝나고 자기 표식을 거둬, 다시 승인하면 이어지는 기록이 하나 생긴다', { skip: process.platform === 'win32' }, () => withRoot(async root => {
  const { chmod } = await import('node:fs/promises');
  const { taskId, runId } = await waitingRun(root);
  const runs = join(root, taskId, 'runs');
  await chmod(runs, 0o500);
  try {
    await assert.rejects(desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} }), (e: Error) => e.name === 'ExecutionSaveError' || /실행 기록 저장/.test(e.message));
  } finally { await chmod(runs, 0o700); }
  // The commit and the mark are both given back.
  assert.deepEqual(await readdir(join(root, taskId, 'approvals')), []);
  assert.deepEqual(await followOn(root, taskId, runId), []);
  const done = await desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} });
  assert.equal(done.status, 'completed');
  assert.deepEqual(await followOn(root, taskId, runId), [done.runId]);
}));

// Order-controlled races on one waiting run (PR #128 review 3): the steps of decidableRun (decisionState, setAside,
// claimDecision) and of the first save (commitDecision, then the save) are called one by one in the order under test.
const STALE = () => new Date(Date.now() - 361_000).toISOString();
const ID = { x: '33333333-3333-4333-8333-333333333333', r1: '44444444-4444-4444-8444-444444444444', r2: '55555555-5555-4555-8555-555555555555' };
async function taskDir(root: string) {
  const { taskId, runId } = await waitingRun(root);
  return { dir: join(root, taskId), taskId, runId };
}
const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

test('경합(순서 제어) 만료 복구 둘이 겹침: 나중 복구는 앞선 복구의 새 표식을 옮기지 않고 되돌린 뒤 멈춘다', () => withRoot(async root => {
  const { dir, runId } = await taskDir(root);
  await writeMark(root, dir.split('/').at(-1)!, runId, STALE());
  // Both judge the same abandoned mark stale.
  const s1 = await decisionState(dir, runId), s2 = await decisionState(dir, runId);
  assert.deepEqual([s1.state, s2.state], ['stale', 'stale']);
  await setAside(dir, runId, s1.mark!);
  await claimDecision(dir, runId, ID.r1, new Date().toISOString(), ['compare']);
  // The second recovery now moves r1's fresh mark: not the file it judged, so it puts it back and stops.
  await assert.rejects(setAside(dir, runId, s2.mark!), /결정을 처리하는 중입니다/);
  assert.equal((await readJson(join(dir, 'approvals', `${runId}.json`))).run_id, ID.r1);
  assert.equal((await readdir(join(dir, 'approvals'))).filter(f => f.endsWith('.abandoned.json')).length, 1);
  await commitDecision(dir, runId, ID.r1);
  await assert.rejects(commitDecision(dir, runId, ID.r2), /다른 요청이 이어받았습니다/);
}));

test('경합(순서 제어) 만료 복구가 첫 저장 직전의 요청을 이어받음: 원래 요청은 커밋하지 못하고 복구한 쪽만 저장한다', () => withRoot(async root => {
  const { dir, taskId, runId } = await taskDir(root);
  // x claimed long ago and is only now reaching its first save.
  await claimDecision(dir, runId, ID.x, STALE(), ['compare']);
  const judged = await decisionState(dir, runId);
  assert.equal(judged.state, 'stale');
  await setAside(dir, runId, judged.mark!);
  await claimDecision(dir, runId, ID.r1, new Date().toISOString(), ['compare']);
  await assert.rejects(commitDecision(dir, runId, ID.x), /다른 요청이 이어받았습니다/);
  await commitDecision(dir, runId, ID.r1);
  assert.equal((await readJson(join(dir, 'approvals', `${runId}.commit.json`))).run_id, ID.r1);
  assert.deepEqual(await followOn(root, taskId, runId), []);
}));

test('경합(순서 제어) 복구가 판단한 뒤 원래 요청이 먼저 커밋: 복구는 표식을 옮겨도 커밋하지 못하고, 이어지는 기록은 원래 요청의 것 하나', () => withRoot(async root => {
  const { dir, taskId, runId } = await taskDir(root);
  await claimDecision(dir, runId, ID.x, STALE(), ['compare']);
  const judged = await decisionState(dir, runId);
  assert.equal(judged.state, 'stale');
  // x passes its check and commits between the recovery's judgement and its move.
  await commitDecision(dir, runId, ID.x);
  await setAside(dir, runId, judged.mark!);
  await claimDecision(dir, runId, ID.r1, new Date().toISOString(), ['compare']);
  await assert.rejects(commitDecision(dir, runId, ID.r1), /이미 결정한 승인입니다/);
  // Any later request sees the commit as decided.
  assert.equal((await decisionState(dir, runId)).state, 'decided');
  await assert.rejects(desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} }), /이미 결정한 승인입니다/);
}));

test('경합(순서 제어) 실제 approve와 늦은 첫 저장: 승인이 끝난 뒤 첫 저장에 이른 옛 요청은 커밋하지 못해 기록을 남기지 않는다', () => withRoot(async root => {
  const { dir, taskId, runId } = await taskDir(root);
  await claimDecision(dir, runId, ID.x, STALE(), ['compare']);
  const done = await desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} });
  assert.equal(done.status, 'completed');
  await assert.rejects(commitDecision(dir, runId, ID.x), /다른 요청이 이어받았습니다/);
  assert.deepEqual(await followOn(root, taskId, runId), [done.runId]);
}));

test('커밋만 남음(커밋과 첫 저장 사이 중단): 결정한 것으로 보고 거부하며, from으로 다시 시작할 수 있다', () => withRoot(async root => {
  const { dir, taskId, runId } = await taskDir(root);
  await claimDecision(dir, runId, ID.x, STALE(), ['compare']);
  await commitDecision(dir, runId, ID.x);
  await assert.rejects(desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} }), /이미 결정한 승인입니다/);
  assert.deepEqual(await followOn(root, taskId, runId), []);
  const again = await desktopTask({ action: 'resume', taskId, runId, from: ['compare'] }, { root, env: {} });
  assert.equal(again.status, 'waiting_approval');
}));

test('한 프로세스 안에서 같은 대기 기록에 결정 둘을 동시에: 하나만 이어지는 기록을 남긴다', () => withRoot(async root => {
  const { taskId, runId } = await waitingRun(root);
  const both = await Promise.allSettled([0, 1].map(() => desktopTask({ action: 'approve', taskId, runId, approve: ['compare'] }, { root, env: {} })));
  assert.deepEqual(both.map(r => r.status).sort(), ['fulfilled', 'rejected']);
  assert.match(String((both.find(r => r.status === 'rejected') as PromiseRejectedResult).reason), /이미 결정한 승인입니다/);
  assert.equal((await runIds(root, taskId)).length, 2);
}));

/** One desktop-cli process (the agent_task path), started now; resolves with its reply. */
function cli(input: unknown, root: string): Promise<{ status: number | null; reply: any }> {
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AI_BACKEND|WORKFLOW_|FACTCHAT_|OPENAI_|GEMINI_|CLAUDE_)/.test(k)));
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/task/desktop-cli.ts'], { cwd, env: { ...base, AGENT_DESKTOP_TASKS_DIR: root } });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stdin.end(JSON.stringify(input));
  return new Promise((resolve, reject) => { child.on('error', reject); child.on('close', status => resolve({ status, reply: JSON.parse(out) })); });
}

test('프로세스 두 개가 같은 대기 기록에 approve를 동시에 보내면: 하나만 받고 이어지는 기록이 하나만 남는다', () => withRoot(async root => {
  for (let round = 0; round < 3; round++) {
    const { taskId, runId } = await waitingRun(root);
    const request = { action: 'approve', taskId, runId, approve: ['compare'] };
    const replies = await Promise.all([cli(request, root), cli(request, root)]);
    const ok = replies.filter(r => r.status === 0), failed = replies.filter(r => r.status !== 0);
    assert.equal(ok.length, 1, JSON.stringify(replies.map(r => r.reply)));
    assert.equal(ok[0]!.reply.status, 'completed');
    // The one-shot path reports any refusal as RUNTIME_ERROR (design 4.4).
    assert.deepEqual(failed.map(r => [r.status, r.reply.status, r.reply.error]), [[1, 'failed', 'RUNTIME_ERROR']]);
    const runs = await runIds(root, taskId);
    assert.equal(runs.length, 2, `round ${round}`);
    const follow = [];
    for (const id of runs) {
      const r = JSON.parse(await readFile(join(root, taskId, 'runs', id, 'execution.json'), 'utf8'));
      if (r.resumed_from === runId) follow.push(r.id);
    }
    assert.deepEqual(follow, [ok[0]!.reply.runId]);
    assert.equal(JSON.parse(await readFile(join(root, taskId, 'approvals', `${runId}.json`), 'utf8')).run_id, ok[0]!.reply.runId);
  }
}));

/** A plan whose first step reads two Input ports (원문·첨부, as in the review's case). */
function twoInputs(gates: string[]) {
  const saved = plan({ a: [], b: ['a'], review: ['b'] }, gates);
  const wf = saved.response.workflow as any;
  wf.nodes[0].output_ports.push(port('attachment'));
  wf.nodes.find((n: any) => n.id === 'a').input_ports.push(port('in_attachment'));
  wf.edges.push({ source_node: 'input', source_port: 'attachment', target_node: 'a', target_port: 'in_attachment' });
  // The final review reads every original input directly (plan check REVIEW_ORIGINAL_INPUT_MISSING).
  wf.nodes.find((n: any) => n.id === 'review').input_ports.push(port('in_attachment'));
  wf.edges.push({ source_node: 'input', source_port: 'attachment', target_node: 'review', target_port: 'in_attachment' });
  assert.equal(validateDraft(saved.response, DEMO_REQUEST).validation.passed, true, '계획 검사');
  return saved;
}
const shape = (r: ExecutionRecord) => r.node_runs!.map(n => [n.node_id, n.status, n.attempts.map(a => a.error?.code ?? a.status)]);
test('문맥 한도(리뷰 재현: 원문·첨부 20,000자씩): 승인 지점이어도 기다리지 않고 표시가 없을 때와 같은 CONTEXT_LIMIT로 실패한다', async () => {
  const big = { source: '가'.repeat(20_000), attachment: '나'.repeat(20_000) };
  const run = async (gates: string[], inputs = big) => {
    const r = recorder(), saves: ExecutionRecord[] = [];
    const record = await executeDraft(twoInputs(gates), inputs, r.call, sig(), { concurrency: 4, retryDelayMs: 0 }, { onStep: r.onStep, checkpoint: async c => { saves.push(c); } });
    return { record, calls: r.calls, events: r.events, saves };
  };
  const plain = await run([]), marked = await run(['a']);
  assert.deepEqual([plain.record.status, plain.record.error], ['failed', 'CONTEXT_LIMIT']);
  assert.deepEqual([marked.record.status, marked.record.error], ['failed', 'CONTEXT_LIMIT']);
  assert.deepEqual(marked.calls, []);
  assert.equal(nodeRun(marked.record, 'a').approval_request, undefined);
  assert.ok(!marked.saves.some(c => c.status === 'waiting_approval' || c.node_runs?.some(n => n.status === 'waiting_approval')));
  assert.ok(!marked.events.some(e => e.endsWith(':approval')));
  // Same failure, events and stored diagnostic as the unmarked run.
  assert.deepEqual(shape(marked.record), shape(plain.record));
  assert.deepEqual(marked.events, plain.events);
  assert.deepEqual(marked.record.diagnostic, plain.record.diagnostic);
  // Inputs that fit: the same mark waits as before.
  const fits = await run(['a'], { source: '가'.repeat(15_000), attachment: '나'.repeat(15_000) });
  assert.equal(fits.record.status, 'waiting_approval');
  assert.deepEqual(nodeRun(fits.record, 'a').approval_request!.inputs, { in_input: '가'.repeat(15_000), in_attachment: '나'.repeat(15_000) });
});

/**
 * The boundary of the review's case (PR #128 review 1): 3 approval points and 24 completed steps in a 30-node plan, with
 * step outputs sized so that the waiting record fits the readers' 2,000,000-byte limit (Rust store::LIMIT) only because
 * the approval requests point at step outputs instead of copying them.
 */
function boundaryPlan() {
  const feeders = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'], sinks = Array.from({ length: 18 }, (_, i) => `s${String(i + 1).padStart(2, '0')}`);
  const deps: Record<string, string[]> = {};
  for (const id of [...feeders, ...sinks]) deps[id] = [];
  deps.g1 = ['f1', 'f2']; deps.g2 = ['f3', 'f4']; deps.g3 = ['f5', 'f6'];
  deps.review = ['g1', 'g2', 'g3', ...sinks];
  const saved = plan(deps, ['g1', 'g2', 'g3']);
  // Each sink also keeps a second, unread output (as a plan may), to bring the record up to the boundary.
  for (const n of saved.response.workflow.nodes as any[]) if (sinks.includes(n.id)) n.output_ports.push(port('extra'));
  assert.equal(validateDraft(saved.response, DEMO_REQUEST).validation.passed, true, '계획 검사');
  return { saved, feeders, sinks };
}
const BOUNDARY = { feeder: 18_000, sink: 20_000, extra: 7_000 };
const boundaryCall: StepCall = async prompt => {
  const p = JSON.parse(prompt), id: string = p.node.id;
  const outputs = id.startsWith('f') ? { result: '가'.repeat(BOUNDARY.feeder) }
    : id.startsWith('s') ? { result: '가'.repeat(BOUNDARY.sink), extra: '나'.repeat(BOUNDARY.extra) } : { result: `${id} 결과` };
  return JSON.stringify({ outputs, verdict: p.task.kind === 'final_review' ? 'pass' : null, issues: [] });
};
test('경계값(리뷰 재현: 승인 지점 3개, 완료 단계 24개): 대기 기록이 읽는 쪽 한도 2,000,000바이트 안에 들고, 복사했다면 넘었을 크기다', async t => {
  const { saved } = boundaryPlan();
  assert.equal(saved.response.workflow.nodes.length, 30);
  const record = await executeDraft(saved, INPUTS, boundaryCall, sig(), { concurrency: 4, retryDelayMs: 0 }, {});
  assert.equal(record.status, 'waiting_approval');
  assert.equal(record.steps.length, 24);
  assert.deepEqual(['g1', 'g2', 'g3'].map(g => nodeRun(record, g).status), Array(3).fill('waiting_approval'));
  // Bytes as the desktop path writes the record (desktop.ts encode).
  const bytes = Buffer.byteLength(JSON.stringify(record, null, 2));
  let copied = 0;
  for (const g of ['g1', 'g2', 'g3']) {
    const req = nodeRun(record, g).approval_request!;
    for (const [port, ref] of Object.entries(req.step_inputs!)) {
      const value = record.steps[ref.step_index]!.outputs[ref.port]!;
      assert.equal(record.steps[ref.step_index]!.node_id, ref.node_id);
      assert.equal(value.length, BOUNDARY.feeder, port);
      copied += Buffer.byteLength(JSON.stringify(port)) + Buffer.byteLength(JSON.stringify(value)) + 2;
    }
    // The prompt each gate would send fits (it waits instead of failing).
    assert.ok(2 * BOUNDARY.feeder < STEP_CONTEXT_CHARS);
  }
  assert.ok(bytes < 2_000_000, `대기 기록 ${bytes}바이트`);
  assert.ok(bytes + copied > 2_000_000, `복사했다면 ${bytes + copied}바이트`);
  t.diagnostic(`대기 기록 ${bytes}바이트, 복사했다면 ${bytes + copied}바이트`);
  // Approving all three ends like the unmarked plan (whose final review, reading 21 large outputs, does not fit its context).
  const a = await resumeExecution(structuredClone(record), boundaryCall, sig(), {}, { approve: { nodes: ['g1', 'g2', 'g3'], decidedAt: '2026-12-22T00:00:00.000Z' } });
  const plain = boundaryPlan().saved;
  for (const n of plain.response.workflow.nodes as any[]) if (n.task) delete n.task.hitl_policy;
  const unmarked = await executeDraft(plain, INPUTS, boundaryCall, sig(), { concurrency: 4, retryDelayMs: 0 }, {});
  assert.deepEqual([a.status, a.error, shape(a).map(x => x.slice(0, 2))], [unmarked.status, unmarked.error, shape(unmarked).map(x => x.slice(0, 2))]);
});

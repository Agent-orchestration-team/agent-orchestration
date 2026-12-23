import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeDraft, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution, resumePlan, ApprovalError, ResumeExcludeError, type ResumeOptions } from '../src/execution/resume.js';
import { reviseExecution } from '../src/execution/revise.js';
import { exclusionPlan, rejectImpact, type PartialGraph } from '../src/execution/partial.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { validateDraft } from '../src/generator/validate.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask } from '../src/task/desktop.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-72 (approval design R2): a rejected step is left out and the new run goes on with what was obtained, or ends without a
// model call when the final review cannot run. Hand-marked plans and fixed responses only (no model call).
type Deps = Record<string, string[]>;
const port = (name: string) => ({ name, type: 'text' as const, description: `${name} 자료`, required: true, fields: [] });
/** deps: work step → the work steps it reads (none: the input); the last one is the final review. */
function plan(deps: Deps, gates: string[] = [], partial: string[] = []) {
  const ids = Object.keys(deps), review = ids.at(-1)!, draft = sampleDraft();
  const nodes: any[] = [{ id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: [port('source')], task: null }], edges: any[] = [];
  for (const id of ids) {
    const from = deps[id]!.length ? [...deps[id]!] : ['input'];
    if (id === review && !from.includes('input')) from.push('input');
    nodes.push({ id, type: 'work_step', name: id, input_ports: from.map(f => port(`in_${f}`)), output_ports: [port('result')],
      task: { kind: id === review ? 'final_review' : 'work', purpose: '목적', instructions: '지시', completion_criteria: ['완료 기준'],
        rationale: { kind: 'model_proposal', reference_id: null, location: null, reason: '이유' }, prerequisites: [], required_tools: [], missing_capabilities: [],
        requirement_refs: draft.intent.requirements, partial_input: partial.includes(id), ...(gates.includes(id) ? { hitl_policy: 'before_run' } : {}) } });
    for (const f of from) edges.push({ source_node: f, source_port: f === 'input' ? 'source' : 'result', target_node: id, target_port: `in_${f}` });
  }
  nodes.push({ id: 'output', type: 'output', name: '출력', input_ports: [port('report')], output_ports: [], task: null });
  edges.push({ source_node: review, source_port: 'result', target_node: 'output', target_port: 'report' });
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: { ...draft, workflow: { name: '손 계획', nodes, edges } } };
  assert.equal(validateDraft(saved.response, DEMO_REQUEST).validation.passed, true, '계획 검사');
  return saved;
}
const graph = (saved: ReturnType<typeof plan>) => saved.response.workflow as unknown as PartialGraph;
const INPUTS = { source: '원본 자료' };
const sig = () => new AbortController().signal;
/** Calls, prompts and events of one run. The answer names the inputs it had, so a missing branch shows in the result. */
function recorder(options: { reviews?: string[]; fail?: string[]; abortAt?: string; controller?: AbortController } = {}) {
  const calls: string[] = [], prompts: any[] = [], events: string[] = [];
  let round = 0;
  const call: StepCall = async prompt => {
    const p = JSON.parse(prompt), id: string = p.node.id; calls.push(id); prompts.push(p);
    if (options.abortAt === id) { options.controller!.abort(); throw new Error('aborted'); }
    if (options.fail?.includes(id)) return 'not json';
    const review = p.task.kind === 'final_review', verdict = review ? (options.reviews?.[round++] ?? 'pass') : null;
    const text = `${id}(${Object.values(p.inputs).join('+')})${p.revision ? ' 수정' : ''}`;
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: { name: string }) => [x.name, text])), verdict, issues: verdict === 'needs_revision' ? ['고칠 점'] : [] });
  };
  const onStep = (e: { stepId: string; status: string; reason?: string; reused?: true }) => events.push(`${e.stepId}:${e.status}${e.reason ? `:${e.reason}` : ''}${e.reused ? ':reused' : ''}`);
  return { calls, prompts, events, call, onStep };
}
type Script = Parameters<typeof recorder>[0];
async function first(saved: unknown, options: Script & { concurrency?: number } = {}) {
  const r = recorder(options);
  return { ...r, record: await executeDraft(saved, INPUTS, r.call, sig(), { concurrency: options.concurrency ?? 4, retryDelayMs: 0 }, { onStep: r.onStep }) };
}
async function again(old: ExecutionRecord, options: ResumeOptions, script: Script = {}) {
  const r = recorder(script), saves: ExecutionRecord[] = [];
  const record = await resumeExecution(structuredClone(old), r.call, script.controller?.signal ?? sig(), { onStep: r.onStep, checkpoint: async c => { saves.push(c); } }, options);
  return { ...r, record, saves };
}
const AT = '2026-12-22T00:00:00.000Z';
const decide = (old: ExecutionRecord, d: { approve?: string[]; reject?: string[] }, script: Script = {}) => again(old, { decide: { ...d, decidedAt: AT } }, script);
const node = (r: ExecutionRecord, id: string) => r.node_runs!.find(n => n.node_id === id)!;
const states = (r: ExecutionRecord) => Object.fromEntries(r.node_runs!.map(n => [n.node_id, n.skip_reason ? `${n.status}:${n.skip_reason}` : n.status]));

const EXCLUDED_RULES = '일부 입력 없이 실행한다. missing_inputs의 포트는 앞 단계가 실패해 사용자가 빼고 계속하기로 했거나(excluded) 그 때문에 실행되지 않아(blocked) 비어 있다. 빠진 갈래의 내용을 추측해 채우지 않고, 결과에 어떤 갈래가 빠졌는지와 그 한계를 밝힌다.';
const REJECTED_RULES = EXCLUDED_RULES.replace('(excluded) ', '(excluded) 사용자가 앞 단계의 실행을 거절했거나(rejected) ');

test('거절: 그 단계를 빼고 확보된 결과로 끝까지 간다(skipped·rejected, 막힌 단계는 blocked, 합류는 빠진 입력을 알고 돈다)', async () => {
  const deps = { a: [], b: [], c: ['a'], m: ['b', 'c'], review: ['m'] };
  const w = await first(plan(deps, ['a'], ['m']));
  assert.equal(w.record.status, 'waiting_approval');
  assert.deepEqual(w.calls, ['b']);
  const r = await decide(w.record, { reject: ['a'] });
  assert.equal(r.record.status, 'completed');
  assert.equal(r.record.error, null);
  assert.deepEqual(r.calls, ['m', 'review']);
  assert.deepEqual(states(r.record), { a: 'skipped:rejected', b: 'completed', c: 'blocked', m: 'completed', review: 'completed' });
  assert.deepEqual(node(r.record, 'a').attempts, []);
  assert.deepEqual(node(r.record, 'c').blocked_by, ['a']);
  // After the first save, in plan order, before any other event.
  assert.deepEqual(r.events, ['a:Skipped:rejected', 'c:Skipped:upstream_failed', 'b:Completed:reused', 'm:Running', 'm:Completed', 'review:Running', 'review:Completed']);
  assert.deepEqual(r.saves[0]!.node_runs!.find(n => n.node_id === 'a')!.skip_reason, 'rejected');
  assert.deepEqual(r.record.resume, { kind: 'approval', rejected: ['a'] });
  assert.equal(r.record.resumed_from, w.record.id);
  assert.deepEqual(r.record.approvals, [{ node_id: 'a', decision: 'rejected', decided_at: AT, asked_in: w.record.id }]);
  // The result lacks a branch: the run is marked partial, with the rejected step apart from the left-out failed ones.
  assert.deepEqual(r.record.partial, { excluded: [], rejected: ['a'] });
  // m reads only the blocked c, not the rejected a: the rules still name the rejection behind it. review misses nothing.
  assert.deepEqual(r.prompts[0].missing_inputs, [{ port: 'in_c', source_node: 'c', reason: 'blocked' }]);
  assert.equal(r.prompts[0].missing_rules, REJECTED_RULES);
  assert.equal('missing_rules' in r.prompts[1], false);
  assert.deepEqual(r.record.output, { report: 'review(m(b(원본 자료))+원본 자료)' });
});

test('합류 단계가 거절한 단계를 직접 읽으면 빠진 입력의 이유가 rejected이고 지시문도 거절이라고 말한다. 뺀 실패 단계의 지시문은 그대로다', async () => {
  const deps = { a: [], b: [], review: ['a', 'b'] };
  const r = await decide((await first(plan(deps, ['a'], ['review']))).record, { reject: ['a'] });
  assert.deepEqual(r.prompts[0].missing_inputs, [{ port: 'in_a', source_node: 'a', reason: 'rejected' }]);
  assert.equal(r.prompts[0].missing_rules, REJECTED_RULES);
  const failed = await first(plan(deps, [], ['review']), { fail: ['a'] });
  const x = await again(failed.record, { exclude: ['a'] });
  assert.deepEqual(x.prompts[0].missing_inputs, [{ port: 'in_a', source_node: 'a', reason: 'excluded' }]);
  assert.equal(x.prompts[0].missing_rules, EXCLUDED_RULES);
  assert.deepEqual(x.record.partial, { excluded: ['a'] });
  // Blocked behind a left-out failed step, with no rejection: the same text as before.
  const behind = await first(plan({ a: [], b: [], c: ['a'], review: ['b', 'c'] }, [], ['review']), { fail: ['a'] });
  const y = await again(behind.record, { exclude: ['a'] });
  assert.deepEqual(y.prompts[0].missing_inputs, [{ port: 'in_c', source_node: 'c', reason: 'blocked' }]);
  assert.equal(y.prompts[0].missing_rules, EXCLUDED_RULES);
});

test('한 실행에 거절과 뺀 실패 단계가 함께 있으면, 거절 때문에 빠진 입력이 있는 단계의 지시문만 거절을 말한다', async () => {
  // m misses c (behind the rejected a); n misses e (behind the left-out d).
  const deps = { a: [], b: [], c: ['a'], d: [], e: ['d'], m: ['b', 'c'], n: ['b', 'e'], review: ['m', 'n'] };
  // Both a and d wait; a is rejected, d is approved and then fails.
  const one = await decide((await first(plan(deps, ['a', 'd'], ['m', 'n']))).record, { approve: ['d'], reject: ['a'] }, { fail: ['d'] });
  assert.equal(one.record.status, 'failed');
  const r = await again(one.record, { exclude: ['d'] });
  assert.equal(r.record.status, 'completed');
  const rules = Object.fromEntries([...one.prompts, ...r.prompts].map(p => [p.node.id, p.missing_rules]));
  assert.deepEqual([rules.m, rules.n, rules.review], [REJECTED_RULES, EXCLUDED_RULES, undefined]);
  // Neither the left-out d nor the rejected a is in the preview's lists, and what they block is, for a plain resume and from alike.
  assert.deepEqual(await resumePlan(structuredClone(r.record), { from: ['n'] }), { reuse: ['b', 'm'], rerun: ['n', 'review'], blocked: ['c', 'e'], canExclude: [] });
  const stopped = await again(one.record, { exclude: ['d'] }, { fail: ['review'] });
  assert.deepEqual(await resumePlan(structuredClone(stopped.record)), { reuse: ['b', 'm', 'n'], rerun: ['review'], blocked: ['c', 'e'], canExclude: [{ node: 'review', ok: false, reason: 'final_review_blocked' }] });
});

test('최종 검토까지 막히면(순차 계획): 모델 호출 없이 cancelled + APPROVAL_REJECTED, 끝난 단계의 결과는 새 기록에 남는다', async () => {
  const w = await first(plan({ a: [], b: ['a'], c: ['b'], review: ['c'] }, ['b']));
  const r = await decide(w.record, { reject: ['b'] });
  assert.deepEqual([r.record.status, r.record.error], ['cancelled', 'APPROVAL_REJECTED']);
  assert.deepEqual(r.calls, []);
  assert.deepEqual(states(r.record), { a: 'completed', b: 'skipped:rejected', c: 'blocked', review: 'blocked' });
  assert.deepEqual(r.events, ['b:Skipped:rejected', 'c:Skipped:upstream_failed', 'review:Skipped:upstream_failed', 'a:Completed:reused']);
  assert.deepEqual(r.record.steps, w.record.steps);
  assert.ok(r.record.completed_at);
  assert.equal(r.record.current_node, null);
  // No result was made without the branch, so the record is not marked partial.
  assert.equal(r.record.partial, undefined);
  assert.equal(r.record.diagnostic!.node_id, 'b');
  // Rejecting the final review itself ends the same way.
  const review = await decide((await first(plan({ a: [], review: ['a'] }, ['review']))).record, { reject: ['review'] });
  assert.deepEqual([review.record.status, review.record.error, review.calls], ['cancelled', 'APPROVAL_REJECTED', []]);
});

test('최종 검토가 막히는 거절: 함께 승인한 단계와 결정하지 않은 단계는 돌지도 다시 묻지도 않고 skipped·cancelled로 끝난다', async () => {
  const deps = { a: [], b: [], c: [], d: ['c'], review: ['a', 'b', 'd'] };
  const w = await first(plan(deps, ['a', 'b', 'c']));
  const r = await decide(w.record, { approve: ['b'], reject: ['a'] });
  assert.deepEqual([r.record.status, r.record.error, r.calls], ['cancelled', 'APPROVAL_REJECTED', []]);
  assert.deepEqual(states(r.record), { a: 'skipped:rejected', b: 'skipped', c: 'skipped', d: 'skipped', review: 'blocked' });
  assert.deepEqual(r.events, ['a:Skipped:rejected', 'review:Skipped:upstream_failed', 'b:Skipped:cancelled', 'c:Skipped:cancelled', 'd:Skipped:cancelled']);
  assert.deepEqual(r.record.resume, { kind: 'approval', approved: ['b'], rejected: ['a'] });
  // Resuming that record as is carries the rejection and ends the same way, without a call.
  const same = await again(r.record, {});
  assert.deepEqual([same.record.status, same.record.error, same.calls, same.record.resume], ['cancelled', 'APPROVAL_REJECTED', [], { kind: 'resume' }]);
  assert.deepEqual(same.record.approvals, r.record.approvals);
  assert.deepEqual(await resumePlan(structuredClone(r.record)), { reuse: [], rerun: [], blocked: ['review'], canExclude: [] });
  // From the rejected step: its rejection is dropped and it asks again; the approval of b stays.
  const from = await again(r.record, { from: ['a'] });
  assert.equal(from.record.status, 'waiting_approval');
  assert.deepEqual(states(from.record), { a: 'waiting_approval', b: 'completed', c: 'waiting_approval', d: 'pending', review: 'pending' });
  assert.deepEqual(from.record.approvals!.map(x => [x.node_id, x.decision]), [['b', 'approved']]);
});

test('일부는 승인하고 일부는 거절, 나머지는 다시 기다린다. 거절은 사슬 끝까지 이어받는다', async () => {
  const deps = { a: [], b: [], c: [], review: ['a', 'b', 'c'] };
  const w = await first(plan(deps, ['a', 'b', 'c'], ['review']));
  const one = await decide(w.record, { approve: ['a'], reject: ['b'] });
  assert.equal(one.record.status, 'waiting_approval');
  assert.deepEqual(one.calls, ['a']);
  assert.deepEqual(states(one.record), { a: 'completed', b: 'skipped:rejected', c: 'waiting_approval', review: 'pending' });
  const two = await decide(one.record, { approve: ['c'] });
  assert.equal(two.record.status, 'completed');
  assert.deepEqual(two.calls, ['c', 'review']);
  assert.deepEqual(two.record.approvals!.map(x => [x.node_id, x.decision, x.asked_in]), [['a', 'approved', w.record.id], ['b', 'rejected', w.record.id], ['c', 'approved', one.record.id]]);
  // resume names this decision only; partial lists every rejected step of the run.
  assert.deepEqual(two.record.resume, { kind: 'approval', approved: ['c'] });
  assert.deepEqual(two.record.partial, { excluded: [], rejected: ['b'] });
  assert.ok(two.events.includes('b:Skipped:rejected'));
  // Rejecting the last ones too leaves the review nothing to read: the run ends.
  const none = await decide((await decide(w.record, { reject: ['a', 'b'] })).record, { reject: ['c'] });
  assert.deepEqual([none.record.status, none.record.error, none.calls], ['cancelled', 'APPROVAL_REJECTED', []]);
});

test('결정 유효성(엔진): 기다리지 않는 단계를 거절하거나 한 단계를 양쪽에 주면 거부하고, 중복은 한 번으로 센다', async () => {
  const w = await first(plan({ a: [], b: ['a'], review: ['a', 'b'] }, ['b'], ['review']));
  for (const d of [{ reject: ['a'] }, { reject: ['zz'] }, { approve: ['b'], reject: ['review'] }, { approve: ['b'], reject: ['b'] }, {}])
    await assert.rejects(decide(w.record, d), (e: unknown) => e instanceof ApprovalError && e.reason === 'not_waiting_step', JSON.stringify(d));
  const done = await decide(w.record, { reject: ['b', 'b'] });
  assert.deepEqual(done.record.resume, { kind: 'approval', rejected: ['b'] });
  await assert.rejects(decide(done.record, { reject: ['b'] }), (e: unknown) => e instanceof ApprovalError && e.reason === 'not_waiting_run');
});

test('from: 다시 도는 단계의 거절만 지우고 다시 묻는다. 다시 돌지 않는 거절한 단계는 계속 빠진다', async () => {
  const saved = plan({ x: [], a: ['x'], b: [], m: ['a', 'b'], review: ['m'] }, ['a'], ['m']);
  const r = (await decide((await first(saved)).record, { reject: ['a'] })).record;
  assert.equal(r.status, 'completed');
  const other = await again(r, { from: ['b'] });
  assert.equal(other.record.status, 'completed');
  assert.deepEqual(other.calls, ['b', 'm', 'review']);
  assert.deepEqual([node(other.record, 'a').skip_reason, other.record.partial], ['rejected', { excluded: [], rejected: ['a'] }]);
  // Named, or after a named step: asked again, and approving brings it back.
  for (const from of ['a', 'x']) {
    const back = await again(r, { from: [from] });
    assert.equal(back.record.status, 'waiting_approval', from);
    assert.deepEqual([node(back.record, 'a').status, back.record.approvals, back.record.partial], ['waiting_approval', undefined, undefined], from);
    const done = await decide(back.record, { approve: ['a'] });
    assert.deepEqual([done.record.status, done.calls], ['completed', ['a', 'm', 'review']], from);
  }
});

test('자동 수정: 거절한 작성 단계는 검토가 수정을 요청해도 돌지 않고 다시 묻지 않는다. 이어하기·사용자 수정도 거절을 이어받는다', async () => {
  const w = await first(plan({ a: [], b: [], review: ['a', 'b'] }, ['a'], ['review']));
  const r = await decide(w.record, { reject: ['a'] }, { reviews: ['needs_revision', 'pass'] });
  assert.equal(r.record.status, 'completed');
  assert.deepEqual(r.calls, ['review', 'b', 'review']);
  // Cancelled in the middle of the revision, then resumed: still left out.
  const controller = new AbortController();
  const stopped = await decide(w.record, { reject: ['a'] }, { reviews: ['needs_revision'], abortAt: 'b', controller });
  assert.deepEqual([stopped.record.status, stopped.record.error], ['cancelled', 'CANCELLED']);
  assert.deepEqual(stopped.events.filter(e => e.startsWith('a:')), ['a:Skipped:rejected']);
  const more = await again(stopped.record, {});
  assert.deepEqual([more.record.status, more.calls, node(more.record, 'a').skip_reason], ['completed', ['b', 'review'], 'rejected']);
  // needs_review after a rejection can be revised by the user (the saved history replays without a call).
  const handed = await decide(w.record, { reject: ['a'] }, { reviews: Array(9).fill('needs_revision') });
  assert.equal(handed.record.status, 'needs_review');
  const revised = await reviseExecution(structuredClone(handed.record), '짧게', recorder().call, sig());
  assert.equal(revised.status, 'completed');
});

test('실패한 단계 빼기와 함께: exclude의 막힘 판단은 이어받은 거절과 합쳐 하고, 두 이유가 따로 남는다', async () => {
  const deps = { a: [], b: [], c: [], review: ['a', 'b', 'c'] };
  const w = await first(plan(deps, ['a'], ['review']), { fail: ['b'] });
  assert.equal(w.record.status, 'failed');
  // Resume (b passes now), a asks again, reject it, with c failing in a from-run: exclude c on top of the rejection.
  const waiting = await again(w.record, {});
  assert.equal(waiting.record.status, 'waiting_approval');
  const rejected = await decide(waiting.record, { reject: ['a'] });
  const failed = await again(rejected.record, { from: ['c'] }, { fail: ['c'] });
  assert.equal(failed.record.status, 'failed');
  assert.deepEqual((await resumePlan(structuredClone(failed.record))).canExclude, [{ node: 'c', ok: true }]);
  const both = await again(failed.record, { exclude: ['c'] });
  assert.equal(both.record.status, 'completed');
  assert.deepEqual(both.record.partial, { excluded: ['c'], rejected: ['a'] });
  assert.deepEqual(both.events.slice(0, 2), ['a:Skipped:rejected', 'c:Skipped:excluded']);
  // With only b and c left out possible, leaving both out on top of the rejection leaves the review nothing.
  const worse = await again(rejected.record, { from: ['b', 'c'] }, { fail: ['b', 'c'] });
  await assert.rejects(again(worse.record, { exclude: ['b', 'c'] }), (e: unknown) => e instanceof ResumeExcludeError && e.reason === 'final_review_blocked');
});

test('KAN-74: 승인 대기로 큐에서 빠진 뒤 단계는 pending으로 남고, 자리를 기다리는 단계의 queued는 그대로다. queued로 저장된 옛 기록도 결과가 같다', async () => {
  // d reads b (blocked behind the left-out x) and c: ready once c is done, then out of the queue when w waits, as b comes after w.
  const deps = { x: [], c: [], w: ['c'], b: ['x', 'w'], d: ['b', 'c'], e: ['w'], review: ['d', 'e'] };
  for (const concurrency of [1, 2, 4]) {
    const failed = (await first(plan(deps, ['w'], ['d']), { fail: ['x'], concurrency })).record;
    const w = await again(failed, { exclude: ['x'], concurrency });
    const label = `동시 ${concurrency}`;
    assert.equal(w.record.status, 'waiting_approval', label);
    assert.deepEqual(states(w.record), { x: 'skipped:excluded', c: 'completed', w: 'waiting_approval', b: 'blocked', d: 'pending', e: 'pending', review: 'pending' }, label);
    assert.deepEqual(node(w.record, 'd').attempts, [], label);
    assert.deepEqual(w.events, ['x:Skipped:excluded', 'b:Skipped:upstream_failed', 'c:Completed:reused', 'w:Attention:approval'], label);
    // While d was ready and in the queue, it was saved as queued.
    assert.ok(w.saves.some(s => node(s, 'c').status === 'completed' && node(s, 'd').status === 'queued'), label);
    // The first save with w waiting, made before its event, has d pending already.
    const asked = w.saves.find(s => node(s, 'w').status === 'waiting_approval')!;
    assert.deepEqual([node(asked, 'd').status, node(asked, 'd').attempts], ['pending', []], label);
    // A record saved before this fix has d queued: every way on gives the same states, calls and events.
    const old = structuredClone(w.record);
    node(old, 'd').status = 'queued';
    const expected: [ResumeOptions, string, string | null, Record<string, string>][] = [
      [{ decide: { reject: ['w'], decidedAt: AT } }, 'cancelled', 'APPROVAL_REJECTED', { x: 'skipped:excluded', c: 'completed', w: 'skipped:rejected', b: 'blocked', d: 'skipped', e: 'blocked', review: 'blocked' }],
      [{ decide: { approve: ['w'], decidedAt: AT } }, 'completed', null, { x: 'skipped:excluded', c: 'completed', w: 'completed', b: 'blocked', d: 'completed', e: 'completed', review: 'completed' }],
      [{ from: ['c'] }, 'waiting_approval', null, { x: 'skipped:excluded', c: 'completed', w: 'waiting_approval', b: 'blocked', d: 'pending', e: 'pending', review: 'pending' }],
    ];
    for (const [options, status, error, after] of expected) {
      const [now, before] = [await again(w.record, { ...options, concurrency }), await again(old, { ...options, concurrency })];
      for (const r of [now, before]) assert.deepEqual([r.record.status, r.record.error, states(r.record)], [status, error, after], `${label} ${JSON.stringify(options)}`);
      assert.deepEqual([before.calls, before.events, before.record.output], [now.calls, now.events, now.record.output], label);
    }
  }
  // A ready step on another branch, waiting for the only slot: still queued in the record saved when w begins to wait.
  const saves: ExecutionRecord[] = [];
  const slot = await executeDraft(plan({ w: [], a: ['w'], free: [], review: ['a', 'free'] }, ['w']), INPUTS, recorder().call, sig(), { concurrency: 1, retryDelayMs: 0 }, { checkpoint: async c => { saves.push(c); } });
  assert.deepEqual(states(saves.find(s => node(s, 'w').status === 'waiting_approval')!), { w: 'waiting_approval', a: 'pending', free: 'queued', review: 'pending' });
  assert.deepEqual(states(slot), { w: 'waiting_approval', a: 'pending', free: 'completed', review: 'pending' });
});

test('거절의 영향: 그 단계만 거절했을 때 새로 막히는 단계·일부 입력으로 도는 단계·최종 검토. 이미 빠진 것은 세지 않는다', async () => {
  // The brief's case: a→c→m, b→m, m takes partial input. Each alone leaves m running; both together block it.
  const saved = plan({ a: [], b: [], c: ['a'], m: ['c', 'b'], review: ['m'] }, ['a', 'b'], ['m']);
  const w = await first(saved);
  const impact = (r: ExecutionRecord, id: string) => node(r, id).approval_request!.reject_impact;
  assert.deepEqual(impact(w.record, 'a'), { blocked: ['c'], partial: ['m'], final_review_blocked: false });
  assert.deepEqual(impact(w.record, 'b'), { blocked: [], partial: ['m'], final_review_blocked: false });
  assert.deepEqual([...exclusionPlan(graph(saved), ['a', 'b']).blocked.keys()], ['c', 'm', 'review']);
  // After rejecting a, b's impact is on top of it: c is not counted again, m and the review now are.
  const one = await decide(w.record, { reject: ['a'] });
  assert.deepEqual(impact(one.record, 'b'), { blocked: ['m', 'review'], partial: [], final_review_blocked: true });
  // Sequential plan, and the final review itself.
  const seq = await first(plan({ a: [], b: ['a'], review: ['b'] }, ['b']));
  assert.deepEqual(impact(seq.record, 'b'), { blocked: ['review'], partial: [], final_review_blocked: true });
  assert.deepEqual(rejectImpact(graph(saved), [], 'review'), { blocked: [], partial: [], final_review_blocked: true });
});

test('무작위 그래프: 거절한 결과는 "그 단계를 뺀 결과"와 같고, 영향 값은 실제로 막힌 단계와 같다', async t => {
  let ended = 0, finished = 0, mixed = 0;
  for (let seed = 1; seed <= 300; seed++) {
    let s = (seed * 7919) >>> 0;
    const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const ids = Array.from({ length: 3 + Math.floor(rand() * 6) }, (_, i) => `n${i}`), deps: Deps = {};
    for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => rand() < 0.35);
    deps.review = ids.filter(id => !ids.some(o => deps[o]!.includes(id)));
    const partial = Object.keys(deps).filter(id => deps[id]!.length >= 2 && rand() < 0.7);
    const gates = [...ids].sort(() => rand() - 0.5).slice(0, 1 + Math.floor(rand() * 3));
    const saved = plan(deps, gates, partial), concurrency = 1 + Math.floor(rand() * 4), label = `seed ${seed}`;
    const refuse = new Set(gates.filter(() => rand() < 0.6));
    let cur = await first(saved, { concurrency });
    const called = [...cur.calls], rejected: string[] = [];
    let approvedAny = false;
    while (cur.record.status === 'waiting_approval') {
      const waiting = cur.record.node_runs!.filter(n => n.status === 'waiting_approval').map(n => n.node_id);
      const reject = waiting.filter(id => refuse.has(id)), approve = waiting.filter(id => !refuse.has(id));
      // The impact shown for one step is what rejecting it alone does.
      for (const id of waiting) {
        const i = node(cur.record, id).approval_request!.reject_impact!;
        const alone = await decide(cur.record, { reject: [id], ...(waiting.length > 1 ? { approve: waiting.filter(x => x !== id) } : {}) });
        const blocked = (r: ExecutionRecord) => r.node_runs!.filter(n => n.status === 'blocked').map(n => n.node_id);
        assert.deepEqual(blocked(alone.record), Object.keys(deps).filter(x => i.blocked.includes(x) || blocked(cur.record).includes(x)), `${label} ${id}`);
        assert.equal(alone.record.error === 'APPROVAL_REJECTED', i.final_review_blocked, `${label} ${id}`);
        if (i.final_review_blocked) assert.deepEqual(alone.calls, [], `${label} ${id}`);
      }
      const next = await decide(cur.record, { ...(approve.length ? { approve } : {}), ...(reject.length ? { reject } : {}) });
      rejected.push(...reject); approvedAny ||= approve.length > 0; called.push(...next.calls);
      cur = next as unknown as typeof cur;
    }
    assert.equal(new Set(called).size, called.length, `${label}: 끝난 단계를 다시 부르지 않음`);
    const left = exclusionPlan(graph(saved), rejected);
    if (rejected.length && left.reviewBlocked) {
      assert.deepEqual([cur.record.status, cur.record.error], ['cancelled', 'APPROVAL_REJECTED'], label);
      ended++; continue;
    }
    // Same plan with those steps left out from the start (the KAN-49 engine path) and no approval points.
    const r = recorder();
    const without = await executeDraft(plan(deps, [], partial), INPUTS, r.call, sig(), { concurrency, retryDelayMs: 0, exclude: rejected });
    assert.equal(cur.record.status, 'completed', label);
    assert.deepEqual(cur.record.output, without.output, label);
    assert.deepEqual([...called].sort(), [...r.calls].sort(), label);
    assert.deepEqual(cur.record.node_runs!.map(n => [n.node_id, n.status, n.blocked_by]), without.node_runs!.map(n => [n.node_id, n.status, n.blocked_by]), label);
    if (rejected.length) { finished++; if (approvedAny) mixed++; }
  }
  assert.ok(ended >= 20 && finished >= 20 && mixed >= 10, `${ended}/${finished}/${mixed}`);
  t.diagnostic(`거절로 끝남 ${ended}, 거절하고 결과까지 ${finished}(그중 승인도 함께 ${mixed})`);
});

// --- desktop paths ---
const cwd = fileURLToPath(new URL('../', import.meta.url));
const screenRun = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'approval-reject-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
async function waitingRun(root: string) {
  const made = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  const path = join(root, made.taskId, 'record.json'), record = JSON.parse(await readFile(path, 'utf8'));
  for (const n of record.response.workflow.nodes) if (n.id === 'compare') Object.assign(n.task, { hitl_policy: 'before_run' });
  await writeFile(path, JSON.stringify(record));
  const run = await desktopTask({ action: 'run', taskId: made.taskId, inputs: {} }, { root, env: {} });
  assert.equal(run.status, 'waiting_approval');
  return { taskId: made.taskId as string, runId: run.runId as string };
}
const recordOf = async (root: string, taskId: string, runId: string) => JSON.parse(await readFile(join(root, taskId, 'runs', runId, 'execution.json'), 'utf8'));

test('한 번 실행 경로와 sidecar의 reject: 응답은 화면 validateRun을 통과하고, 두 번째 결정(승인이든 거절이든)은 거부한다', () => withRoot(async root => {
  const { validateRun } = await import(screenRun);
  const { taskId, runId } = await waitingRun(root);
  const before = await readFile(join(root, taskId, 'runs', runId, 'execution.json'), 'utf8');
  const done = await desktopTask({ action: 'approve', taskId, runId, reject: ['compare'] }, { root, env: {} });
  assert.deepEqual([done.status, done.error, done.markdown], ['cancelled', 'APPROVAL_REJECTED', '']);
  // The finished step's text is kept as the unfinished draft, as for any cancelled run.
  assert.deepEqual(done.artifacts.map((a: { name: string }) => a.name), ['draft.md']);
  assert.deepEqual([validateRun(done, taskId, 'demo').kind, validateRun(done, taskId, 'demo').runId], ['failed', done.runId]);
  const mark = JSON.parse(await readFile(join(root, taskId, 'approvals', `${runId}.json`), 'utf8'));
  assert.deepEqual([mark.run_id, mark.approved, mark.rejected], [done.runId, [], ['compare']]);
  assert.deepEqual((await readdir(join(root, taskId, 'approvals'))).sort(), [`${runId}.commit.json`, `${runId}.json`]);
  assert.equal(await readFile(join(root, taskId, 'runs', runId, 'execution.json'), 'utf8'), before, '원래 기록은 그대로');
  for (const d of [{ approve: ['compare'] }, { reject: ['compare'] }])
    await assert.rejects(desktopTask({ action: 'approve', taskId, runId, ...d }, { root, env: {} }), /이미 결정한 승인입니다/);

  const other = await waitingRun(root), messages: Message[] = [];
  const handle = createService(new SqliteWorkflowStore(':memory:'), m => { messages.push(m); }, { env: {} }, { root });
  const send = async (requestId: string, params: unknown) => {
    await handle(JSON.stringify({ protocolVersion: 1, requestId, method: 'task.approve', params }));
    return messages.find(m => m.type === 'response' && m.requestId === requestId) as any;
  };
  const ok = await send('reject', { ...other, reject: ['compare'] });
  assert.deepEqual([ok.ok, ok.data.status, ok.data.error], [true, 'cancelled', 'APPROVAL_REJECTED']);
  const events = messages.filter(m => m.type === 'event').map(m => m.type === 'event' ? [m.stepId, m.status, m.reason ?? null] : null);
  assert.deepEqual(events[0], ['compare', 'Skipped', 'rejected']);
  assert.ok(events.every(e => e![1] !== 'Running' && e![1] !== 'Cancelled'), JSON.stringify(events));
  assert.equal((await send('second', { ...other, approve: ['compare'] })).error.code, 'OPERATION_FAILED');
}));

test('계획을 읽을 수 없는 대기 기록: 거절도 승인처럼 OPERATION_FAILED이고, 결정으로 남지 않는다', () => withRoot(async root => {
  const messages: Message[] = [], handle = createService(new SqliteWorkflowStore(':memory:'), m => { messages.push(m); }, { env: {} }, { root });
  const { taskId, runId } = await waitingRun(root), path = join(root, taskId, 'runs', runId, 'execution.json');
  const record = await recordOf(root, taskId, runId);
  const workflow = record.snapshot.generation.response.workflow;
  let n = 0;
  for (const broken of [undefined, null, { ...workflow, nodes: null }, { ...workflow, edges: 'x' }, { ...workflow, nodes: [], edges: [] }]) {
    // Without saved steps, nothing before the rejection check looks at the plan.
    for (const steps of [record.steps, []]) {
      const damaged = structuredClone(record);
      damaged.snapshot.generation.response.workflow = broken; damaged.steps = steps;
      await writeFile(path, JSON.stringify(damaged));
      for (const d of [{ reject: ['compare'] }, { approve: ['compare'] }]) {
        const requestId = `broken-${n++}`;
        await handle(JSON.stringify({ protocolVersion: 1, requestId, method: 'task.approve', params: { taskId, runId, ...d } }));
        const reply = messages.find(m => m.type === 'response' && m.requestId === requestId) as any;
        assert.deepEqual([reply.ok, reply.error?.code], [false, 'OPERATION_FAILED'], `${JSON.stringify(broken)?.slice(0, 40)} ${JSON.stringify(d)}`);
      }
    }
  }
  assert.equal(messages.some(m => m.type === 'event'), false);
  assert.deepEqual(await readdir(join(root, taskId, 'runs')), [runId]);
  // The refusal is no decision: the record as it was can still be decided.
  await writeFile(path, JSON.stringify(record));
  assert.equal((await desktopTask({ action: 'approve', taskId, runId, reject: ['compare'] }, { root, env: {} })).error, 'APPROVAL_REJECTED');
}));

test('프로세스 두 개가 같은 대기 기록을 하나는 승인, 하나는 거절: 이어지는 기록은 하나뿐이다', () => withRoot(async root => {
  const cli = (input: unknown) => new Promise<{ status: number | null; reply: any }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/task/desktop-cli.ts'], { cwd, env: { ...process.env, AGENT_DESKTOP_TASKS_DIR: root }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, reply: JSON.parse(out) }));
    child.stdin.end(JSON.stringify(input));
  });
  const { taskId, runId } = await waitingRun(root);
  const replies = await Promise.all([cli({ action: 'approve', taskId, runId, approve: ['compare'] }), cli({ action: 'approve', taskId, runId, reject: ['compare'] })]);
  const won = replies.filter(r => r.status === 0), lost = replies.filter(r => r.status !== 0);
  assert.equal(won.length, 1, JSON.stringify(replies));
  assert.deepEqual([lost[0]!.reply.status, lost[0]!.reply.error], ['failed', 'RUNTIME_ERROR']);
  const runs = (await readdir(join(root, taskId, 'runs'))).filter(id => id !== runId);
  assert.deepEqual(runs, [won[0]!.reply.runId]);
  assert.equal((await recordOf(root, taskId, runs[0]!)).resumed_from, runId);
}));

/**
 * First link of the stored record → Rust query → screen check chain for rejecting, as approval-waiting-record.json is for
 * waiting (KAN-64): a waiting run and the run that rejected in it, once with a result and once ended by the rejection.
 * src-tauri/tests/workspace_ipc.rs reads this file and keeps approval-rejected-reply.json, which tests/domain.test.ts decodes.
 */
test('저장 기록 → Rust 조회 → 화면 검증의 첫 고리: 거절한 기록이 고정 파일과 같다', async () => {
  const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
  const run = async (saved: unknown, waiting: string, next: string, reject: string[]) => {
    const w = await executeDraft(saved, INPUTS, recorder().call, sig(), { concurrency: 1, retryDelayMs: 0 }, { id: waiting });
    return [w, await resumeExecution(structuredClone(w), recorder().call, sig(), { id: next }, { concurrency: 1, decide: { reject, decidedAt: AT } })];
  };
  const records = [...await run(plan({ a: [], b: [], c: ['a'], m: ['b', 'c'], review: ['m'] }, ['a'], ['m']), id(31), id(32), ['a']),
    ...await run(plan({ a: [], b: ['a'], review: ['b'] }, ['b']), id(33), id(34), ['b'])];
  assert.deepEqual(records.map(r => [r.status, r.error]), [['waiting_approval', null], ['completed', null], ['waiting_approval', null], ['cancelled', 'APPROVAL_REJECTED']]);
  const text = JSON.stringify(records, null, 2).replace(/"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/g, `"${AT}"`) + '\n';
  const fixture = fileURLToPath(new URL('../../../apps/desktop/tests/fixtures/approval-rejected-records.json', import.meta.url));
  if (process.env.UPDATE_WORKSPACE_FIXTURE) await writeFile(fixture, text);
  assert.equal(await readFile(fixture, 'utf8'), text, 'the record changed: check it, then rerun with UPDATE_WORKSPACE_FIXTURE=1');
});

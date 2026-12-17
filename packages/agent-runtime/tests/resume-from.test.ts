import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeDraft, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution, resumePlan, ResumeError, ResumeFromError } from '../src/execution/resume.js';
import { AgentError } from '../src/types.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask } from '../src/task/desktop.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-47: "run again from this step". The chosen work steps and their descendants run again, other finished steps are
// reused. Hand-written plans as in tests/resume-keyed.test.ts: the last listed step is the final review. Fixed responses only.
const port = (name: string) => ({ name, type: 'text' as const, description: `${name} 자료`, required: true, fields: [] });
const task = (kind: 'work' | 'final_review') => ({ kind, purpose: '목적', instructions: '지시', completion_criteria: ['완료 기준'],
  rationale: { kind: 'model_proposal' as const, reference_id: null, location: null, reason: '이유' }, prerequisites: [], required_tools: [], missing_capabilities: [], requirement_refs: [] });
function plan(deps: Record<string, string[]>) {
  const ids = Object.keys(deps), review = ids.at(-1)!;
  const nodes: any[] = [{ id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: [port('source')], task: null }];
  const edges: any[] = [];
  const draft = sampleDraft(), refs = draft.intent.requirements;
  for (const id of ids) {
    const from = deps[id]!.length ? [...deps[id]!] : ['input'];
    if (id === review && !from.includes('input')) from.push('input');
    nodes.push({ id, type: 'work_step', name: id, input_ports: from.map(f => port(`in_${f}`)), output_ports: [port('result')],
      task: { ...task(id === review ? 'final_review' : 'work'), requirement_refs: refs } });
    for (const f of from) edges.push({ source_node: f, source_port: f === 'input' ? 'source' : 'result', target_node: id, target_port: `in_${f}` });
  }
  nodes.push({ id: 'output', type: 'output', name: '출력', input_ports: [port('report')], output_ports: [], task: null });
  edges.push({ source_node: review, source_port: 'result', target_node: 'output', target_port: 'report' });
  return { outcome: 'draft', request: DEMO_REQUEST, response: { ...draft, workflow: { name: '손 계획', nodes, edges } } };
}
const INPUTS = { source: '원본 자료' };
const answer = (p: any, tag: string, verdict = 'pass') => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} ${tag}${p.revision ? ' 수정' : ''}`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' && verdict !== 'pass' ? ['고칠 점'] : [] });
const ticks = async (n: number) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
function rng(seed: number) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const sig = () => new AbortController().signal;

// The original run. fail: nodes whose answer is broken JSON; reviews: the verdicts of the review's answers in turn
// (then pass); http: 503s before the answer.
async function original(saved: unknown, o: { fail?: Set<string>; reviews?: string[]; http?: Map<string, number>; delay?: Record<string, number>; maxRevisions?: number } = {}) {
  let round = 0;
  const http = new Map(o.http ?? []);
  const call: StepCall = async (prompt, signal) => {
    const p = JSON.parse(prompt);
    await ticks(o.delay?.[p.node.id] ?? 1);
    signal.throwIfAborted();
    if ((http.get(p.node.id) ?? 0) > 0) { http.set(p.node.id, http.get(p.node.id)! - 1); throw new AgentError('API HTTP 503: 공급자 서비스 상태를 확인하세요.'); }
    if (o.fail?.has(p.node.id)) return 'not json';
    return answer(p, '원래', p.task.kind === 'final_review' ? (o.reviews?.[round++] ?? 'pass') : 'pass');
  };
  return executeDraft(saved, INPUTS, call, sig(), { concurrency: 4, retryDelayMs: 0, ...(o.maxRevisions !== undefined ? { maxRevisions: o.maxRevisions } : {}) });
}
async function rerunFrom(old: ExecutionRecord, from: string[]) {
  const live: string[] = [];
  const record = await resumeExecution(structuredClone(old), async prompt => { const p = JSON.parse(prompt); live.push(p.node.id); await ticks(1 + (p.node.id.length % 3)); return answer(p, '다시'); },
    sig(), {}, { from });
  return { record, live };
}
const attempts = (r: ExecutionRecord, id: string) => r.node_runs!.find(n => n.node_id === id)!.attempts.map(a => `${a.sequence}:${a.cause}:${a.status}`);
const output = (r: ExecutionRecord, id: string) => r.steps.filter(s => s.node_id === id).at(-1)?.outputs.result;
// Work steps reading, directly or not, from any of the given nodes (themselves included).
function after(deps: Record<string, string[]>, from: string[]) {
  const out = new Set(from);
  for (let grew = true; grew;) { grew = false; for (const [id, ds] of Object.entries(deps)) if (!out.has(id) && ds.some(d => out.has(d))) { out.add(id); grew = true; } }
  return out;
}

const DIAMOND = { a: [], b: [], c: ['a'], d: ['b'], review: ['c', 'd'] };

test('완료된 실행에서 중간 단계를 고르면 그 단계와 후손만 다시 돌고 다른 갈래는 재사용한다', async () => {
  const old = await original(plan(DIAMOND));
  assert.equal(old.status, 'completed');
  for (const [from, rerun] of [[['c'], ['c', 'review']], [['a'], ['a', 'c', 'review']], [['c', 'd'], ['c', 'd', 'review']], [['review'], ['review']]] as const) {
    const preview = await resumePlan(structuredClone(old), { from: [...from] });
    const reuse = Object.keys(DIAMOND).filter(id => !rerun.includes(id as never));
    assert.deepEqual(preview, { reuse, rerun: [...rerun], blocked: [], canExclude: [] }, `plan ${from}`);
    const { record, live } = await rerunFrom(old, [...from]);
    assert.equal(record.status, 'completed');
    assert.deepEqual([...live].sort(), [...rerun].sort(), `live ${from}`);
    assert.deepEqual(record.resume, { kind: 'from_step', from: [...from] });
    assert.equal(record.resumed_from, old.id); assert.equal(record.reused_steps, reuse.length);
    for (const id of reuse) {
      assert.deepEqual(attempts(record, id), ['1:reused:completed']);
      assert.equal(output(record, id), output(old, id));
      assert.equal(record.node_runs!.find(n => n.node_id === id)!.reused_from!.run_id, old.id);
    }
    // A step run again even though it had finished: numbered after its original attempt, with a new result.
    for (const id of rerun) {
      assert.deepEqual(attempts(record, id), ['2:initial:completed']);
      assert.equal(output(record, id), `${id} 다시`);
      assert.equal(record.node_runs!.find(n => n.node_id === id)!.reused_from, undefined);
    }
    // Every step entry stays linked to an attempt.
    const linked = record.node_runs!.flatMap(r => r.attempts.map(a => a.step_index)).filter(i => i !== undefined).sort((x, y) => x! - y!);
    assert.deepEqual(linked, record.steps.map((_, i) => i));
  }
});

test('무작위 DAG: 고른 단계의 후손과 끝나지 않은 단계만 부르고, 나머지는 원래 마지막 결과 그대로', async () => {
  let checked = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const r = rng(seed * 104729), n = 3 + Math.floor(r() * 8);
    const deps: Record<string, string[]> = {};
    const ids = Array.from({ length: n }, (_, i) => `n${i}`);
    for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => r() < 0.3);
    deps.review = ids.filter(id => !ids.some(o => deps[o]!.includes(id)));
    const fail = new Set(ids.filter(() => r() < 0.12));
    const http = new Map(ids.filter(() => r() < 0.15).map(id => [id, 1 + Math.floor(r() * 2)] as [string, number]));
    const reviews = r() < 0.3 ? ['needs_revision'] : [];
    const old = await original(plan(deps), { fail, http, reviews });
    if (old.status === 'cancelled') continue;
    const work = Object.keys(deps);
    const from = work.filter(() => r() < 0.25);
    if (!from.length) from.push(work[Math.floor(r() * work.length)]!);
    const finished = new Set(old.node_runs!.filter(x => x.status === 'completed' || x.status === 'attention').map(x => x.node_id));
    const rerun = after(deps, from);
    const expected = work.filter(id => rerun.has(id) || !finished.has(id));
    const { record, live } = await rerunFrom(old, from);
    const label = `seed ${seed} from ${from} (${old.status})`;
    assert.equal(record.status, 'completed', label);
    // Each expected node is called (writers may be called again by a revision the new review asks for: here it passes).
    assert.deepEqual([...new Set(live)].sort(), expected.sort(), label);
    for (const id of work.filter(id => !expected.includes(id))) {
      // The last completed result (revised or not), with the sequence and position of that attempt.
      const lastAttempt = old.node_runs!.find(x => x.node_id === id)!.attempts.filter(a => a.status === 'completed').at(-1)!;
      assert.deepEqual(attempts(record, id), [`${lastAttempt.sequence}:reused:completed`], label);
      assert.deepEqual(record.node_runs!.find(x => x.node_id === id)!.reused_from, { run_id: old.id, step_index: lastAttempt.step_index }, label);
      assert.deepEqual(record.steps.find(s => s.node_id === id)!.outputs, old.steps.filter(s => s.node_id === id).at(-1)!.outputs, label);
    }
    assert.equal(record.reused_steps, work.length - expected.length, label);
    const linked = record.node_runs!.flatMap(r => r.attempts.map(a => a.step_index)).filter(i => i !== undefined).sort((x, y) => x! - y!);
    assert.deepEqual(linked, record.steps.map((_, i) => i), label);
    for (const id of expected) {
      const last = Math.max(0, ...old.node_runs!.find(x => x.node_id === id)!.attempts.map(a => a.sequence));
      assert.equal(record.node_runs!.find(x => x.node_id === id)!.attempts[0]!.sequence, last + 1, label);
    }
    checked++;
  }
  assert.ok(checked >= 150, `${checked}`);
});

test('자동 수정이 있던 기록: 재사용하는 작성 단계는 고친 뒤 결과를 쓰고 부르지 않으며, 새 검토가 수정을 요청하면 다시 부르고 번호가 이어진다', async () => {
  // w and x feed only the review, so a revision asked by the review reruns both; a feeds w.
  const deps = { a: [], w: ['a'], x: [], review: ['w', 'x'] };
  const old = await original(plan(deps), { reviews: ['needs_revision'] });
  assert.equal(old.status, 'completed');
  assert.deepEqual(attempts(old, 'w'), ['1:initial:completed', '2:revision:completed']);
  const wLast = old.steps.map((s, i) => [s, i] as const).filter(([s]) => s.node_id === 'w').at(-1)!;
  assert.equal(wLast[0].outputs.result, 'w 원래 수정');
  // from the other branch x: w is reused with its revised result and not called.
  const plain = await rerunFrom(old, ['x']);
  assert.equal(plain.record.status, 'completed');
  assert.deepEqual(plain.live.sort(), ['review', 'x']);
  assert.deepEqual(attempts(plain.record, 'w'), ['2:reused:completed']);
  assert.equal(output(plain.record, 'w'), 'w 원래 수정');
  assert.deepEqual(plain.record.node_runs!.find(n => n.node_id === 'w')!.reused_from, { run_id: old.id, step_index: wLast[1] });
  assert.deepEqual(attempts(plain.record, 'x'), ['3:initial:completed']);
  assert.equal(plain.record.reused_steps, 2);
  assert.deepEqual(await resumePlan(structuredClone(old), { from: ['x'] }), { reuse: ['a', 'w'], rerun: ['x', 'review'], blocked: [], canExclude: [] });
  // The new review asks for a revision: w is called for real, numbered after its last original attempt.
  let reviews = 0;
  const live: string[] = [];
  const record = await resumeExecution(structuredClone(old), async prompt => {
    const p = JSON.parse(prompt); live.push(p.node.id);
    return answer(p, '다시', p.task.kind === 'final_review' && reviews++ === 0 ? 'needs_revision' : 'pass');
  }, sig(), {}, { from: ['x'] });
  assert.equal(record.status, 'completed');
  assert.deepEqual(live.sort(), ['review', 'review', 'w', 'x', 'x']);
  assert.deepEqual(attempts(record, 'w'), ['2:reused:completed', '3:revision:completed']);
  assert.deepEqual(attempts(record, 'a'), ['1:reused:completed']);
  assert.equal(record.reused_steps, 2);
  const linked = record.node_runs!.flatMap(r => r.attempts.map(a => a.step_index)).filter(i => i !== undefined).sort((x, y) => x! - y!);
  assert.deepEqual(linked, record.steps.map((_, i) => i));
  // A needs_review original is accepted with from.
  const stuck = await original(plan(deps), { reviews: ['needs_revision', 'needs_revision'], maxRevisions: 1 });
  assert.equal(stuck.status, 'needs_review');
  await assert.rejects(resumeExecution(structuredClone(stuck), async () => { throw new Error('호출 안 됨'); }, sig()), ResumeError);
  const again = await rerunFrom(stuck, ['review']);
  assert.equal(again.record.status, 'completed'); assert.deepEqual(again.live, ['review']);
  assert.deepEqual(attempts(again.record, 'review'), ['3:initial:completed']);
});

test('실패한 실행에서 from: 고른 단계의 후손과 실패·막힌 단계를 함께 다시 돈다', async () => {
  const old = await original(plan(DIAMOND), { fail: new Set(['c']) });
  assert.equal(old.status, 'failed');
  assert.deepEqual(await resumePlan(structuredClone(old), { from: ['b'] }), { reuse: ['a'], rerun: ['b', 'c', 'd', 'review'], blocked: [], canExclude: [] });
  const { record, live } = await rerunFrom(old, ['b']);
  assert.equal(record.status, 'completed'); assert.deepEqual(live.sort(), ['b', 'c', 'd', 'review']);
  assert.deepEqual(attempts(record, 'c'), ['2:initial:completed']);
});

test('from 거부: 계획에 없는 노드·작업 단계가 아닌 노드·빈 목록은 ResumeFromError, 손상 기록은 그대로 ResumeError (호출 0)', async () => {
  const old = await original(plan(DIAMOND));
  let calls = 0;
  const call: StepCall = async () => { calls++; return ''; };
  for (const from of [['zzz'], ['input'], ['output'], [], ['a', 'zzz']]) {
    await assert.rejects(resumeExecution(structuredClone(old), call, sig(), {}, { from }), ResumeFromError, `${from}`);
    await assert.rejects(resumePlan(structuredClone(old), { from }), ResumeFromError);
  }
  // A finished run without from stays refused (KAN-46).
  await assert.rejects(resumeExecution(structuredClone(old), call, sig()), ResumeError);
  const damaged = structuredClone(old); damaged.steps.reverse();
  await assert.rejects(resumeExecution(damaged, call, sig(), {}, { from: ['c'] }), ResumeError);
  // A rerun node's saved result is not used, but a reused one that does not pass the output check still stops it.
  const broken = structuredClone(old); broken.steps.find(s => s.node_id === 'a')!.outputs = { wrong: 'x' };
  await assert.rejects(resumeExecution(broken, call, sig(), {}, { from: ['c'] }), ResumeError);
  const brokenRerun = structuredClone(old); brokenRerun.steps.find(s => s.node_id === 'c')!.outputs = { wrong: 'x' };
  const ok = await rerunFrom(brokenRerun, ['c']);
  assert.equal(ok.record.status, 'completed');
  assert.equal(calls, 0);
});

// Sidecar: task.resumePlan and task.resume with from, on a completed Demo run of the app.
const line = (requestId: string, method: string, params: unknown) => JSON.stringify({ protocolVersion: 1, requestId, method, params });
const screenRun = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
const validateRun = async (value: unknown, taskId: string, mode: 'demo' | 'live') => (await import(screenRun)).validateRun(value, taskId, mode);

test('sidecar: 완료된 앱 실행을 from으로 다시 돌린다 (미리보기·이벤트·기록·오류)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'resume-from-'));
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  const handle = createService(store, m => messages.push(m), { env: {} }, { root });
  const response = (id: string) => messages.find(m => m.type === 'response' && m.requestId === id) as any;
  const events = (id: string) => messages.filter(m => m.type === 'event' && m.requestId === id).map(m => m.type === 'event' ? `${m.stepId}:${m.status}${m.reused ? ':reused' : ''}` : '');
  try {
    const { taskId } = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
    await handle(line('run-1', 'task.run', { taskId, inputs: {} }));
    const first = response('run-1').data;
    assert.equal(first.status, 'completed');
    const params = { taskId, runId: first.runId, from: ['recommend'] };
    await handle(line('plan-1', 'task.resumePlan', params));
    assert.deepEqual(response('plan-1').data, { taskId, runId: first.runId, reuse: ['summarize', 'compare'], rerun: ['recommend', 'write', 'review'], blocked: [], canExclude: [] });
    await handle(line('resume-1', 'task.resume', params));
    assert.deepEqual(events('resume-1'), ['summarize:Completed:reused', 'compare:Completed:reused',
      ...['recommend', 'write', 'review'].flatMap(id => [`${id}:Running`, `${id}:Completed`])]);
    const data = response('resume-1').data;
    assert.equal(data.status, 'completed'); assert.notEqual(data.runId, first.runId);
    assert.equal((await validateRun(data, taskId, 'demo')).kind, 'completed');
    const record = JSON.parse(await readFile(data.recordPath, 'utf8'));
    assert.deepEqual(record.resume, { kind: 'from_step', from: ['recommend'] });
    assert.equal(record.resumed_from, first.runId);
    // Errors: a finished run without from (KAN-46), a node outside the plan's work steps, malformed from, from with exclude (KAN-49).
    const cases: [string, unknown, string][] = [
      ['no-from', { taskId, runId: first.runId }, 'OPERATION_FAILED'],
      ['input', { ...params, from: ['input'] }, 'OPERATION_FAILED'],
      ['unknown', { ...params, from: ['nowhere'] }, 'OPERATION_FAILED'],
      ['empty', { ...params, from: [] }, 'INVALID_REQUEST'],
      ['format', { ...params, from: ['Bad Id'] }, 'INVALID_REQUEST'],
      ['exclude', { ...params, exclude: ['compare'] }, 'INVALID_REQUEST'],
    ];
    for (const [id, p, code] of cases) for (const method of ['task.resume', 'task.resumePlan']) {
      const rid = `${id}-${method.replace('.', '_')}`;
      await handle(line(rid, method, p));
      assert.equal(response(rid).error?.code, code, rid);
      assert.deepEqual(events(rid), []);
    }
    assert.match(response('input-task_resume').error.message, /작업 단계/);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

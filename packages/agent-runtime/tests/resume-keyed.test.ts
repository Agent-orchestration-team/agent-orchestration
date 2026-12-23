import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeDraft, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution, ResumeError } from '../src/execution/resume.js';
import { reviseExecution } from '../src/execution/revise.js';
import { ProviderError } from '../src/types.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { validateDraft } from '../src/generator/validate.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-45: resuming reuses saved steps by node ID, so parallel records resume in any completion order.
// Hand-written plans as in tests/parallel-run.test.ts: the last listed step is the final review. Fixed responses only.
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

interface Original { delay?: Record<string, number>; fail?: Set<string>; http?: Map<string, number>; cancelAt?: string; concurrency?: number; firstReview?: 'pass' | 'needs_revision'; maxRevisions?: number }
// The original run: each node answers after delay[node] turns; fail → JSON error, http → that many 503s first, cancelAt → stop
// during that node's call; the first review may ask for a revision.
async function original(saved: unknown, o: Original = {}) {
  const ac = new AbortController();
  let reviews = 0;
  const http = new Map(o.http ?? []);
  const call: StepCall = async (prompt, signal) => {
    const p = JSON.parse(prompt);
    if (p.node.id === o.cancelAt) { await ticks(1); ac.abort(); }
    await ticks(o.delay?.[p.node.id] ?? 1);
    signal.throwIfAborted();
    if ((http.get(p.node.id) ?? 0) > 0) { http.set(p.node.id, http.get(p.node.id)! - 1); throw new ProviderError('http', 'API HTTP 503: 공급자 서비스 상태를 확인하세요.', { status: 503 }); }
    if (p.task.kind === 'final_review') {
      // A failing review still answers the first time when that answer asks for a revision.
      const round = reviews++;
      if (o.fail?.has(p.node.id) && (round > 0 || o.firstReview !== 'needs_revision')) return 'not json';
      return answer(p, '원래', round === 0 ? (o.firstReview ?? 'pass') : 'pass');
    }
    if (o.fail?.has(p.node.id)) return 'not json';
    return answer(p, '원래');
  };
  return executeDraft(saved, INPUTS, call, ac.signal, { concurrency: o.concurrency ?? 4, retryDelayMs: 0, ...(o.maxRevisions !== undefined ? { maxRevisions: o.maxRevisions } : {}) });
}
// Resumes with a provider that answers pass and records which nodes it was asked for.
async function resume(old: ExecutionRecord) {
  const live: string[] = [], saves: ExecutionRecord[] = [];
  const record = await resumeExecution(structuredClone(old), async prompt => { const p = JSON.parse(prompt); live.push(p.node.id); await ticks(1 + (p.node.id.length % 3)); return answer(p, '이어'); },
    sig(), { checkpoint: async r => { saves.push(r); } });
  return { record, live, saves };
}

// Checks one resumed record against its original (the properties of design R1).
function checkResumed(old: ExecutionRecord, record: ExecutionRecord, live: string[], label: string) {
  const completedBefore = new Set(old.node_runs!.filter(r => r.status === 'completed').map(r => r.node_id));
  // Completed steps are never asked for again.
  assert.deepEqual(live.filter(id => completedBefore.has(id)), [], `${label}: 끝난 단계를 다시 부름`);
  // Every saved result is reused, unchanged, and linked back to where it came from.
  assert.equal(record.reused_steps, old.steps.length, `${label}: 남은 저장 결과`);
  assert.equal(record.resumed_from, old.id);
  for (const run of record.node_runs!) {
    const reused = run.attempts.filter(a => a.cause === 'reused');
    const savedOfNode = old.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.node_id === run.node_id);
    assert.equal(reused.length, savedOfNode.length, `${label}: ${run.node_id} 재사용 수`);
    reused.forEach((a, k) => assert.deepEqual(record.steps[a.step_index!]!.outputs, savedOfNode[k]!.s.outputs, `${label}: ${run.node_id} 출력`));
    if (reused.length) assert.deepEqual(run.reused_from, { run_id: old.id, step_index: savedOfNode.at(-1)!.i });
    else assert.equal(run.reused_from, undefined);
    // Attempt numbers: reused attempts keep the original numbers, new ones continue after the original's last attempt.
    const before = old.node_runs!.find(r => r.node_id === run.node_id)!.attempts;
    const last = Math.max(0, ...before.map(a => a.sequence));
    reused.forEach((a, k) => assert.equal(a.sequence, before.find(b => b.step_index === savedOfNode[k]!.i)!.sequence));
    const fresh = run.attempts.filter(a => a.cause !== 'reused').map(a => a.sequence);
    assert.deepEqual(fresh, fresh.map((_, k) => last + k + 1), `${label}: ${run.node_id} 시도 번호`);
  }
  // Every steps entry is still linked to exactly one attempt (contract 3.10).
  const links = record.node_runs!.flatMap(r => r.attempts.filter(a => a.step_index !== undefined).map(a => a.step_index!)).sort((a, b) => a - b);
  assert.deepEqual(links, record.steps.map((_, i) => i), `${label}: step_index 연결`);
  // The resume runs to the end with a provider that always passes.
  assert.equal(record.status, 'completed', `${label}: 끝까지 가지 않음 (${record.error})`);
}

test('무작위 DAG 300개: 실패·취소·자동 수정·재시도가 섞인 기록을 이으면 끝난 단계는 다시 부르지 않고 저장 결과를 모두 그대로 쓰며 시도 번호가 이어진다', async () => {
  const kinds: Record<string, number> = {};
  let reusedTotal = 0, calledTotal = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const random = rng(seed * 7919);
    const n = 3 + Math.floor(random() * 10), ids = Array.from({ length: n - 1 }, (_, i) => `w${i}`), deps: Record<string, string[]> = {};
    for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => random() < Math.min(0.5, 2 / (i + 1)));
    deps.review = ids.filter(id => !ids.some(other => deps[other]!.includes(id)));
    const saved = plan(deps);
    assert.ok(validateDraft(saved.response as never, saved.request as never).validation.passed, `seed ${seed}: 계획 검사`);
    const o: Original = {
      delay: Object.fromEntries([...ids, 'review'].map(id => [id, 1 + Math.floor(random() * 6)])),
      fail: new Set(ids.filter(() => random() < 0.12).slice(0, 2)),
      http: new Map(ids.filter(() => random() < 0.1).map(id => [id, 1 + Math.floor(random() * 3)])),
      concurrency: 1 + Math.floor(random() * 8),
      firstReview: random() < 0.3 ? 'needs_revision' : 'pass',
    };
    if (random() < 0.25) o.cancelAt = [...ids, 'review'][Math.floor(random() * n)]!;
    // A review that asks for a revision, then a review failure: the record stops in the middle of a revision.
    if (o.firstReview === 'needs_revision' && random() < 0.5) o.fail!.add('review');
    const old = await original(saved, o);
    if (old.status === 'completed' || old.status === 'needs_review') { kinds[old.status] = (kinds[old.status] ?? 0) + 1; continue; }
    kinds[old.status] = (kinds[old.status] ?? 0) + 1;
    if (old.revisions) kinds.revised = (kinds.revised ?? 0) + 1;
    if (old.node_runs!.some(r => r.attempts.some(a => a.cause === 'retry'))) kinds.retried = (kinds.retried ?? 0) + 1;
    const { record, live } = await resume(old);
    checkResumed(old, record, live, `seed ${seed}`);
    reusedTotal += record.reused_steps!; calledTotal += live.length;
  }
  // The generator really produced each kind of record.
  for (const k of ['failed', 'cancelled', 'revised', 'retried']) assert.ok((kinds[k] ?? 0) >= 5, `${k} 기록이 적음: ${JSON.stringify(kinds)}`);
  assert.ok(reusedTotal > 0 && calledTotal > 0);
});

test('위치 순서 재생에서 막히지 않고 틀리게 끝나던 기록 유형(KAN-44 실험 1): 노드 ID 기준으로는 끝까지 간다', async () => {
  // Completion order differs from plan order, and the record stops in the middle (cancel or isolated failures).
  // Before KAN-45 these resumed into a failed run that recorded MODEL_CALL_FAILED for a step it never called.
  const cases: Array<[string, Record<string, string[]>, Original]> = [
    ['n1만 끝나고 n0·n2·n3 취소', { n0: [], n1: [], n2: ['n1'], n3: ['n1'], n4: ['n0', 'n2', 'n3'] }, { delay: { n0: 6, n1: 1 }, cancelAt: 'n2', concurrency: 7 }],
    ['n0·n4 실패, n1만 끝남', { n0: [], n1: [], n2: ['n0', 'n1'], n3: ['n2'], n4: [], n5: ['n1', 'n4'], n6: ['n3', 'n5'] }, { delay: { n1: 1 }, fail: new Set(['n0', 'n4']), concurrency: 6 }],
    ['n2·n3 실패, 사슬 n0→n1은 끝남', { n0: [], n1: ['n0'], n2: ['n1'], n3: [], n4: ['n2', 'n3'] }, { delay: { n0: 1, n1: 1, n3: 6 }, fail: new Set(['n2', 'n3']), concurrency: 8 }],
  ];
  for (const [label, deps, o] of cases) {
    const old = await original(plan(deps), o);
    assert.notEqual(old.status, 'completed', label);
    const { record, live } = await resume(old);
    checkResumed(old, record, live, label);
    assert.ok(!record.node_runs!.some(r => r.attempts.some(a => a.error?.code === 'MODEL_CALL_FAILED')), `${label}: 거짓 모델 호출 실패`);
    // Every step that had not finished was actually asked for.
    const unfinished = old.node_runs!.filter(r => r.status !== 'completed').map(r => r.node_id);
    assert.deepEqual([...new Set(live)].sort(), unfinished.sort(), label);
  }
});

test('뒤 갈래가 먼저 끝난 기록과 실패 격리 뒤 완료가 있는 기록(동시 1개여도)이 이어진다', async () => {
  const branches = { a: [], b: [], c: ['a'], d: ['b'], review: ['c', 'd'] };
  for (const [label, deps, o] of [
    ['b가 먼저 끝남, 검토 실패', { a: [], b: [], review: ['a', 'b'] }, { delay: { a: 5, b: 1 }, fail: new Set(['review']) }],
    ['a 실패 뒤 b·d 완료', branches, { delay: { a: 3, b: 1, d: 1 }, fail: new Set(['a']) }],
    ['동시 1개, a 실패 뒤 b·d 완료', branches, { fail: new Set(['a']), concurrency: 1 }],
  ] as Array<[string, Record<string, string[]>, Original]>) {
    const old = await original(plan(deps), o);
    const { record, live } = await resume(old);
    checkResumed(old, record, live, label);
  }
});

test('시도 번호는 원래 기록에 이어서 센다: 503 세 번으로 실패한 단계는 4번 시도부터, 재사용한 단계는 원래 번호와 출처', async () => {
  const old = await original(plan({ a: [], b: ['a'], review: ['b'] }), { http: new Map([['a', 1], ['b', 3]]) });
  assert.equal(old.status, 'failed');
  assert.deepEqual(old.node_runs!.map(r => r.attempts.map(a => `${a.sequence}:${a.cause}:${a.status}`)), [['1:initial:failed', '2:retry:completed'], ['1:initial:failed', '2:retry:failed', '3:retry:failed'], []]);
  const { record, live } = await resume(old);
  assert.deepEqual(live, ['b', 'review']);
  assert.deepEqual(record.node_runs!.map(r => r.attempts.map(a => `${a.sequence}:${a.cause}:${a.status}`)), [['2:reused:completed'], ['4:initial:completed'], ['1:initial:completed']]);
  assert.deepEqual(record.node_runs![0]!.reused_from, { run_id: old.id, step_index: 0 });
  assert.equal(record.node_runs![1]!.reused_from, undefined);
  // Each checkpoint of the resumed run already carries the marks.
  const { saves } = await resume(old);
  assert.ok(saves.every(s => s.resumed_from === old.id && s.node_runs![0]!.attempts.every(a => a.cause === 'reused')));
  assert.ok(saves.some(s => s.node_runs![0]!.attempts.length === 1));
});

test('자동 수정 중에 멈춘 병렬 기록: 작성 단계의 두 시도와 첫 검토를 재사용하고 둘째 검토만 부른다', async () => {
  const old = await original(plan({ a: [], b: [], review: ['a', 'b'] }), { delay: { a: 3, b: 1 }, firstReview: 'needs_revision', fail: new Set(['review']) });
  // The second review failed after a revision.
  assert.deepEqual(old.steps.map(s => `${s.node_id}#${s.attempt}`), ['b#1', 'a#1', 'review#1', 'b#2', 'a#2']);
  const { record, live } = await resume(old);
  assert.deepEqual(live, ['review']);
  assert.equal(record.revisions, 1);
  assert.deepEqual(record.steps.filter(s => s.node_id === 'a').map(s => s.outputs.result), ['a 원래', 'a 원래 수정']);
  checkResumed(old, record, live, '자동 수정');
});

test('저장된 단계 순서가 완료 순서로 읽히지 않거나 시도 번호가 어긋나면 새 호출 전에 거부한다', async () => {
  const old = await original(plan({ a: [], b: [], c: ['a'], review: ['b', 'c'] }), { delay: { a: 1, b: 9 }, fail: new Set(['b']) });
  assert.deepEqual(old.steps.map(s => s.node_id), ['a', 'c']);
  const damaged: Array<(r: ExecutionRecord) => void> = [
    r => { r.steps.reverse(); },                 // c before its predecessor a
    r => { r.steps[0]!.attempt = 2; },           // a's first completed attempt numbered 2
    r => { r.steps.push({ ...r.steps[0]! }); },  // a saved twice with the same number
    r => { r.steps[1]!.node_id = 'zz'; },        // a node the plan does not have
  ];
  for (const edit of damaged) {
    const record = structuredClone(old); edit(record);
    let calls = 0;
    await assert.rejects(resumeExecution(record, async () => { calls++; return ''; }, sig()), ResumeError);
    assert.equal(calls, 0);
  }
});

test('저장 결과가 계획에서 쓰이지 않으면(남는 결과) 거부한다', async () => {
  const old = await original(plan({ a: [], b: ['a'], review: ['b'] }), { fail: new Set(['b']) });
  // A second completed result for a, which the plan never asks for without a revision.
  const record = structuredClone(old);
  record.steps.push({ ...record.steps[0]!, attempt: 2 });
  await assert.rejects(resumeExecution(record, async () => '', sig()), ResumeError);
});

test('병렬 needs_review 기록의 사용자 수정은 완료 순서와 상관없이 된다', async () => {
  for (const [label, delay] of [['a 먼저 끝남', { a: 1, b: 5 }], ['b 먼저 끝남', { a: 5, b: 1 }]] as const) {
    const old = await original(plan({ a: [], b: [], review: ['a', 'b'] }), { delay, firstReview: 'needs_revision', maxRevisions: 0 });
    assert.equal(old.status, 'needs_review', label);
    const prompts: any[] = [];
    const r = await reviseExecution(old, '표를 더해 주세요', async prompt => { const p = JSON.parse(prompt); prompts.push(p); return answer(p, '사용자 수정'); }, sig());
    assert.equal(r.status, 'completed', label);
    assert.equal(r.revised_from, old.id);
    // The previous draft carries both writers.
    assert.deepEqual(Object.keys(JSON.parse(prompts[0].inputs.previous_draft)).sort(), ['a', 'b'], label);
  }
});

test('KAN-55: 재사용 재생 중 취소돼도 그 시도는 cause reused·원래 번호이고, reused_from은 완료한 재사용에만 (체크포인트와 기록이 같음)', async () => {
  const old = await original(plan({ a: [], b: ['a'], c: ['b'], review: ['c'] }), { fail: new Set(['c']) });
  assert.equal(old.status, 'failed');
  assert.deepEqual(old.steps.map(s => s.node_id), ['a', 'b']);
  // Cancel at each checkpoint in turn: before a starts, while a replays, after a, while b replays, after b.
  for (let at = 1; at <= 5; at++) {
    const ac = new AbortController(), saves: ExecutionRecord[] = [];
    let calls = 0;
    const record = await resumeExecution(structuredClone(old), async () => { calls++; return ''; }, ac.signal,
      { checkpoint: async r => { saves.push(structuredClone(r)); if (saves.length === at) ac.abort(); } });
    assert.equal(record.status, 'cancelled', `${at}`);
    assert.equal(calls, 0, `${at}: 모델 호출`);
    for (const r of [...saves, record]) for (const run of r.node_runs!) {
      for (const a of run.attempts) {
        // Every attempt here replays a saved result: never a new number or a live cause.
        assert.equal(a.cause, 'reused', `${at} ${run.node_id}`);
        assert.equal(a.sequence, old.node_runs!.find(o => o.node_id === run.node_id)!.attempts[0]!.sequence, `${at} ${run.node_id}`);
      }
      // reused_from only with a completed reused attempt.
      assert.equal(!!run.reused_from, run.attempts.some(a => a.status === 'completed'), `${at} ${run.node_id} reused_from`);
    }
    // The attempt that the cancellation closed while it replayed keeps its reused number in the record.
    const closed = record.node_runs!.flatMap(r => r.attempts.filter(a => a.status === 'cancelled').map(a => `${r.node_id}:${a.sequence}:${a.cause}`));
    if (at === 2) assert.deepEqual(closed, ['a:1:reused']);
    if (at === 4) assert.deepEqual(closed, ['b:1:reused']);
    assert.equal(record.reused_steps, record.steps.length, `${at}`);
  }
});

test('KAN-55: 손상된 스냅샷(nodes·edges에 객체가 아닌 원소)은 node_runs가 있든 없든 ResumeError', async () => {
  const old = await original(plan({ a: [], b: ['a'], review: ['b'] }), { fail: new Set(['b']) });
  const damaged = [
    { response: { workflow: { nodes: [null], edges: [] } } },
    { response: { workflow: { nodes: [{ id: 'a', type: 'work_step' }], edges: [null] } } },
    { response: { workflow: { nodes: [null] } } },
    { response: { workflow: { nodes: [1, 'a'], edges: [[]] } } },
    { response: { workflow: { ...structuredClone((old.snapshot!.generation as any).response.workflow), edges: [...(old.snapshot!.generation as any).response.workflow.edges, null] } } },
  ];
  let calls = 0;
  for (const generation of damaged) for (const legacy of [false, true]) {
    const bad: any = structuredClone(old);
    bad.snapshot.generation = { ...bad.snapshot.generation, ...generation };
    if (legacy) { delete bad.node_runs; delete bad.record_version; }
    await assert.rejects(resumeExecution(bad, async () => { calls++; return ''; }, sig()), ResumeError, `${JSON.stringify(generation).slice(0, 60)} ${legacy}`);
    await assert.rejects(reviseExecution({ ...bad, status: 'needs_review' }, '고쳐', async () => { calls++; return ''; }, sig()));
  }
  assert.equal(calls, 0);
});

test('KAN-55 리뷰: 같은 노드를 두 번 재사용하다 두 번째 재생 중 취소되면 reused_from은 첫 완료 결과의 출처를 유지한다', async () => {
  // a → write → review: the first review asks for a revision, write completes twice, the second review fails.
  const old = await original(plan({ a: [], write: ['a'], review: ['write'] }), { firstReview: 'needs_revision', fail: new Set(['review']) });
  assert.equal(old.status, 'failed');
  assert.deepEqual(old.steps.map(s => s.node_id), ['a', 'write', 'review', 'write']);
  const first = old.steps.findIndex(s => s.node_id === 'write'), second = old.steps.map(s => s.node_id).lastIndexOf('write');
  const ac = new AbortController(), saves: ExecutionRecord[] = [];
  let calls = 0;
  const writeRun = (r: ExecutionRecord) => r.node_runs!.find(n => n.node_id === 'write')!;
  const record = await resumeExecution(structuredClone(old), async () => { calls++; return ''; }, ac.signal, { checkpoint: async r => {
    saves.push(structuredClone(r));
    // Stop while write's second saved result replays.
    if (writeRun(r).attempts.length === 2 && writeRun(r).attempts[1]!.status === 'running') ac.abort();
  } });
  assert.equal(record.status, 'cancelled');
  assert.equal(calls, 0);
  const atStop = saves.find(r => writeRun(r).attempts[1]?.status === 'running');
  assert.ok(atStop, '두 번째 재생 중 체크포인트');
  const attempts = (r: ExecutionRecord) => writeRun(r).attempts.map(a => `${a.sequence}:${a.cause}:${a.status}`);
  assert.deepEqual(attempts(atStop), ['1:reused:completed', '2:reused:running']);
  assert.deepEqual(attempts(record), ['1:reused:completed', '2:reused:cancelled']);
  // Both keep the source of the reuse that completed (the first write result), not the second one that never landed.
  for (const r of [atStop, record]) assert.deepEqual(writeRun(r).reused_from, { run_id: old.id, step_index: first });
  assert.notEqual(first, second);
  // Every checkpoint agrees: reused_from points at the latest completed reuse, or is absent before one completes.
  for (const r of saves) {
    const done = writeRun(r).attempts.filter(a => a.status === 'completed').length;
    assert.deepEqual(writeRun(r).reused_from, done ? { run_id: old.id, step_index: done === 1 ? first : second } : undefined);
  }
});

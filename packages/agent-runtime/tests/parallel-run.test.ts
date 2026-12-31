import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envConcurrency, executeDraft, DEFAULT_CONCURRENCY, type ExecutionRecord, type StepCall, type StepObserver } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { desktopTask, desktopDemoProvider } from '../src/task/desktop.js';
import { ProviderError } from '../src/types.js';
import { post } from '../src/providers/http.js';
import { validateDraft } from '../src/generator/validate.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// Hand-written plans (KAN-29 design 2.1) that pass plan validation (KAN-39 DAG rules), run through executeDraft.
// `deps` lists each work step's predecessors; steps without predecessors read the run input. The last step is the
// final review: it reads every listed predecessor and the original input, and every step maps every requirement.
type Event = Parameters<StepObserver>[0];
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
    // The final review also reads the original input directly (REVIEW_ORIGINAL_INPUT_MISSING).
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
const ok = (p: any, verdict = 'pass', issues: string[] = []) => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' ? issues : [] });
// The desktop Demo fixed response (src/task/desktop.ts), so the Demo path's answers drive the parallel plan.
const demo = (p: any) => JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '# 데모 실행 결과\n\n고정 응답이며 실제 AI 답변이 아닙니다.'])), verdict: p.task.kind === 'final_review' ? 'pass' : null, issues: [] });
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
function rng(seed: number) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// Model calls wait on gates the test opens; the provider rejects on abort like the real one.
interface Gate { node: string; prompt: any; settle: (fn: () => void) => void; resolve: (v: string) => void; reject: (e: unknown) => void }
function gates() {
  const open: Gate[] = [], starts: string[] = [];
  let active = 0, peak = 0;
  const call: StepCall = (prompt, signal) => new Promise<string>((resolve, reject) => {
    const p = JSON.parse(prompt);
    active++; peak = Math.max(peak, active); starts.push(p.node.id);
    let settled = false;
    const g: Gate = { node: p.node.id, prompt: p,
      settle: fn => { if (settled) return; settled = true; active--; open.splice(open.indexOf(g), 1); fn(); },
      resolve: v => g.settle(() => resolve(v)), reject: e => g.settle(() => reject(e)) };
    signal.addEventListener('abort', () => g.reject(new DOMException('aborted', 'AbortError')), { once: true });
    open.push(g);
  });
  return { call, open, starts, get peak() { return peak; } };
}
// Checkpoints that take a while: each waits a few turns; at most one may be in flight.
function slowSaves(random: () => number) {
  const saves: ExecutionRecord[] = [];
  let inFlight = 0, overlap = false;
  const checkpoint = async (r: ExecutionRecord) => { inFlight++; if (inFlight > 1) overlap = true; await flush(1 + Math.floor(random() * 3)); saves.push(r); inFlight--; };
  return { saves, checkpoint, get overlap() { return overlap; } };
}
async function drive(record: Promise<ExecutionRecord>, g: ReturnType<typeof gates>, pick: (open: Gate[]) => void) {
  let result: ExecutionRecord | undefined;
  void record.then(r => { result = r; });
  for (let idle = 0; !result; ) {
    await flush();
    if (result) break;
    if (!g.open.length) { if (++idle > 200) throw new Error('stuck'); continue; }
    idle = 0; pick(g.open);
  }
  return result!;
}
const ancestors = (deps: Record<string, string[]>, id: string): Set<string> => {
  const seen = new Set<string>(), stack = [...deps[id]!];
  while (stack.length) { const a = stack.pop()!; if (!seen.has(a)) { seen.add(a); stack.push(...deps[a]!); } }
  return seen;
};
function randomDag(random: () => number) {
  const n = 2 + Math.floor(random() * 26); // 2..27 work steps: with input and output nodes, 4..29 nodes in all
  const ids = Array.from({ length: n - 1 }, (_, i) => `w${i}`), deps: Record<string, string[]> = {};
  for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => random() < Math.min(0.5, 2 / (i + 1)));
  const sinks = ids.filter(id => !ids.some(other => deps[other]!.includes(id)));
  deps.review = sinks.length ? sinks : [];
  return deps;
}

test('무작위 DAG 300개: 선행 완료 전 시작 없음·동시 수 한도 이하·실패의 후손만 건너뜀·원인은 실패한 조상·저장은 호출 순서·같은 입력이면 같은 시작 순서', async () => {
  for (let seed = 1; seed <= 300; seed++) {
    const shapeRandom = rng(seed);
    const deps = randomDag(shapeRandom), ids = Object.keys(deps);
    const limit = 1 + Math.floor(shapeRandom() * 8);
    const failing = new Set(ids.slice(0, -1).filter(() => shapeRandom() < 0.12));
    const cancelAfter = shapeRandom() < 0.2 ? Math.floor(shapeRandom() * ids.length) : -1;
    const once = async () => {
      const random = rng(seed * 7919), g = gates(), store = slowSaves(random), events: Event[] = [], ac = new AbortController();
      const status = new Map<string, string>();
      let resolved = 0;
      const started = executeDraft(plan(deps), INPUTS, async (prompt, signal) => {
        const id = JSON.parse(prompt).node.id;
        // Invariant: every predecessor reported Completed before this step's model call.
        for (const d of deps[id]!) assert.equal(status.get(d), 'Completed', `seed ${seed}: ${id} started before ${d}`);
        assert.ok(!ac.signal.aborted, `seed ${seed}: ${id} started after cancellation`);
        return g.call(prompt, signal);
      }, ac.signal, { concurrency: limit }, {
        checkpoint: store.checkpoint,
        onStep: e => {
          events.push(e); status.set(e.stepId, e.status);
          // Invariant: an event follows the save that records it.
          const last = store.saves.at(-1)!, run = last.node_runs?.find(r => r.node_id === e.stepId);
          const expected = { Running: 'running', Completed: 'completed', Failed: 'failed', Skipped: e.reason === 'upstream_failed' ? 'blocked' : 'skipped', Cancelled: 'cancelled', Attention: 'attention' }[e.status];
          if (run && e.status !== 'Cancelled') assert.equal(run.status, expected, `seed ${seed}: ${e.stepId} ${e.status} before its save`);
        } });
      const record = await drive(started, g, open => {
        if (resolved === cancelAfter) { ac.abort(); resolved++; return; }
        const gate = open[Math.floor(random() * open.length)]!;
        resolved++;
        gate.resolve(failing.has(gate.node) ? 'not json' : ok(gate.prompt));
      });
      return { record, events, starts: g.starts, peak: g.peak, saves: store.saves, overlap: store.overlap };
    };
    const first = await once(), again = await once();
    const { record, events } = first;
    assert.ok(first.peak <= limit, `seed ${seed}: peak ${first.peak} > ${limit}`);
    assert.ok(!first.overlap, `seed ${seed}: overlapping saves`);
    assert.deepEqual(events.map(e => e.sequence), events.map((_, i) => i + 1), `seed ${seed}: sequence`);
    assert.ok(events.every(e => e.runId === record.id));
    // Saves are taken in call order: progress never goes back between consecutive checkpoints.
    const progress = (r: ExecutionRecord) => (r.node_runs ?? []).reduce((n, x) => n + x.attempts.length + (x.status === 'completed' ? 1 : 0), 0) + r.steps.length;
    for (let i = 1; i < first.saves.length; i++) assert.ok(progress(first.saves[i]!) >= progress(first.saves[i - 1]!), `seed ${seed}: save ${i} went back`);
    assert.deepEqual(first.saves.at(-1), record);
    // Same input and the same completion order: the same start order and the same events.
    assert.deepEqual(again.starts, first.starts, `seed ${seed}: start order`);
    assert.deepEqual(again.events.map(e => `${e.stepId}:${e.status}:${e.reason ?? ''}`), events.map(e => `${e.stepId}:${e.status}:${e.reason ?? ''}`));
    const failed = record.node_runs!.filter(r => r.status === 'failed').map(r => r.node_id);
    const cancelled = record.status === 'cancelled';
    for (const r of record.node_runs!) {
      const failedAncestors = failed.filter(f => ancestors(deps, r.node_id).has(f));
      if (r.status === 'blocked') {
        // Invariant: blocked only below a failure, and blocked_by names the failed ancestors (not the direct predecessor).
        assert.ok(failedAncestors.length > 0, `seed ${seed}: ${r.node_id} blocked without a failed ancestor`);
        assert.deepEqual([...r.blocked_by!].sort(), [...failedAncestors].sort(), `seed ${seed}: ${r.node_id} blocked_by`);
        assert.equal(r.attempts.length, 0);
      } else assert.equal(r.blocked_by, undefined);
      if (!cancelled) {
        if (failedAncestors.length) assert.equal(r.status, 'blocked', `seed ${seed}: ${r.node_id} below a failure`);
        else assert.ok(['completed', 'failed'].includes(r.status), `seed ${seed}: independent ${r.node_id} is ${r.status}`);
      }
      if (r.status === 'failed' && !cancelled) assert.ok(failing.has(r.node_id));
    }
    const skippedUpstream = events.filter(e => e.status === 'Skipped' && e.reason === 'upstream_failed').map(e => e.stepId).sort();
    assert.deepEqual(skippedUpstream, record.node_runs!.filter(r => r.status === 'blocked').map(r => r.node_id).sort(), `seed ${seed}: upstream_failed events`);
    if (cancelled) {
      assert.equal(record.error, 'CANCELLED');
      assert.ok(record.node_runs!.every(r => r.status !== 'running' && r.status !== 'queued' && r.status !== 'pending'));
      assert.ok(record.node_runs!.every(r => r.attempts.every(a => a.status !== 'running')));
    } else if (failed.length) {
      assert.equal(record.status, 'failed');
      assert.equal(record.error, 'MODEL_INVALID_JSON');
    } else assert.equal(record.status, 'completed');
    // Every step reaches exactly one final event.
    const finals = events.filter(e => e.status !== 'Running');
    assert.equal(new Set(finals.map(e => e.stepId)).size, finals.length, `seed ${seed}: duplicate final events`);
  }
});

test('병렬·Fan-in(Demo 고정 응답): 의존 없는 두 단계가 함께 돌고, 합치는 단계는 둘 다 끝난 뒤 두 결과를 받는다', async () => {
  const deps = { a: [], b: [], merge: ['a', 'b'], review: ['merge'] };
  const g = gates(), events: Event[] = [];
  const done = executeDraft(plan(deps), INPUTS, g.call, new AbortController().signal, {}, { onStep: e => events.push(e) });
  await flush();
  assert.deepEqual(g.open.map(x => x.node), ['a', 'b']);
  g.open[1]!.resolve(demo(g.open[1]!.prompt));
  await flush();
  assert.deepEqual(g.open.map(x => x.node), ['a'], 'merge waits for a');
  g.open[0]!.resolve(demo(g.open[0]!.prompt));
  await flush();
  assert.equal(g.open[0]!.node, 'merge');
  assert.deepEqual(Object.keys(g.open[0]!.prompt.inputs).sort(), ['in_a', 'in_b']);
  g.open[0]!.resolve(demo(g.open[0]!.prompt));
  await flush();
  g.open[0]!.resolve(demo(g.open[0]!.prompt));
  const record = await done;
  assert.equal(record.status, 'completed');
  assert.equal(record.concurrency, DEFAULT_CONCURRENCY);
  assert.equal(g.peak, 2);
  assert.deepEqual(events.map(e => `${e.sequence}:${e.stepId}:${e.status}`), ['1:a:Running', '2:b:Running', '3:b:Completed', '4:a:Completed', '5:merge:Running', '6:merge:Completed', '7:review:Running', '8:review:Completed']);
  assert.match(record.output.report!, /데모 실행 결과/);
});

test('실패 격리: 한 갈래가 실패해도 다른 갈래는 끝나고, 실패의 후손은 blocked·Skipped(upstream_failed)이며 원인은 실제로 실패한 조상', async () => {
  // a → c → review, b → d → review: a fails; c and review are blocked by a (c's direct predecessor, review's grand-ancestor).
  const deps = { a: [], b: [], c: ['a'], d: ['b'], review: ['c', 'd'] };
  const events: Event[] = [];
  const record = await executeDraft(plan(deps), INPUTS, async p => (JSON.parse(p).node.id === 'a' ? 'not json' : demo(JSON.parse(p))),
    new AbortController().signal, { concurrency: 4 }, { onStep: e => events.push(e) });
  assert.equal(record.status, 'failed');
  assert.equal(record.error, 'MODEL_INVALID_JSON');
  assert.equal(record.diagnostic?.node_id, 'a');
  assert.deepEqual(record.node_runs!.map(r => `${r.node_id}:${r.status}:${(r.blocked_by ?? []).join('+')}`), ['a:failed:', 'b:completed:', 'c:blocked:a', 'd:completed:', 'review:blocked:a']);
  assert.deepEqual(record.steps.map(s => s.node_id), ['b', 'd']);
  const skips = events.filter(e => e.status === 'Skipped');
  assert.deepEqual(skips.map(e => `${e.stepId}:${e.reason}`), ['c:upstream_failed', 'review:upstream_failed']);
  assert.ok(events.findIndex(e => e.stepId === 'a' && e.status === 'Failed') < events.findIndex(e => e.stepId === 'c'));
  assert.ok(events.some(e => e.stepId === 'd' && e.status === 'Completed'));
  // A failure that ends the run is saved once with the final record, then reported (as before KAN-40).
  const saves: ExecutionRecord[] = [], seen: string[] = [];
  const last = await executeDraft(plan({ a: [], review: ['a'] }), INPUTS, async () => 'not json', new AbortController().signal, {}, {
    checkpoint: async r => { saves.push(r); }, onStep: e => { if (e.status !== 'Running') seen.push(`${e.stepId}:${e.status}:${saves.at(-1)!.status}`); } });
  assert.deepEqual(seen, ['a:Failed:failed', 'review:Skipped:failed']);
  assert.deepEqual(saves.map(r => r.status), ['running', 'running', 'failed']);
  assert.deepEqual(saves.at(-1), last);
  // A failure while another branch still runs is saved and reported at once.
  const g = gates(), early: string[] = [];
  const pending = executeDraft(plan(deps), INPUTS, g.call, new AbortController().signal, {}, { onStep: e => early.push(`${e.stepId}:${e.status}`) });
  await flush();
  g.open.find(x => x.node === 'a')!.resolve('not json');
  await flush();
  assert.deepEqual(early.slice(-3), ['a:Failed', 'c:Skipped', 'review:Skipped']);
  assert.deepEqual(g.open.map(x => x.node), ['b']);
  g.open[0]!.resolve(ok(g.open[0]!.prompt)); await flush();
  g.open[0]!.resolve(ok(g.open[0]!.prompt));
  assert.equal((await pending).status, 'failed');
  // A second failure below the same review adds itself to blocked_by.
  const both = await executeDraft(plan(deps), INPUTS, async p => (['a', 'd'].includes(JSON.parse(p).node.id) ? 'not json' : demo(JSON.parse(p))),
    new AbortController().signal, { concurrency: 4 });
  assert.deepEqual(both.node_runs!.find(r => r.node_id === 'review')!.blocked_by!.sort(), ['a', 'd']);
});

test('자동 수정: 검토 직전 작업이 여럿이면 모두 다시 돌고 Attempt는 revision, 수정 한도는 그대로', async () => {
  const deps = { a: [], b: [], review: ['a', 'b'] };
  const prompts: any[] = [];
  let reviews = 0;
  const record = await executeDraft(plan(deps), INPUTS, async raw => {
    const p = JSON.parse(raw); prompts.push(p);
    return p.task.kind === 'final_review' ? ok(p, ++reviews === 1 ? 'needs_revision' : 'pass', reviews === 1 ? ['근거 보강'] : []) : ok(p);
  }, new AbortController().signal, { concurrency: 4, maxRevisions: 2 });
  assert.equal(record.status, 'completed');
  assert.equal(record.revisions, 1);
  assert.deepEqual(prompts.map(p => p.node.id), ['a', 'b', 'review', 'a', 'b', 'review']);
  assert.deepEqual(prompts.slice(3, 5).map(p => p.revision?.node_id), ['a', 'b']);
  assert.deepEqual(record.node_runs!.map(r => `${r.node_id}:${r.attempts.map(x => x.cause).join(',')}`), ['a:initial,revision', 'b:initial,revision', 'review:initial,revision']);
  // The limit is the same: with 0, the review hands over to a person.
  const stop = await executeDraft(plan(deps), INPUTS, async raw => { const p = JSON.parse(raw); return ok(p, 'needs_revision', ['x']); },
    new AbortController().signal, { concurrency: 4, maxRevisions: 0 });
  assert.equal(stop.status, 'needs_review');
});

test('API 재시도: 429·5xx는 두 번까지 다시 시도하고 시도마다 Attempt가 남으며, 출력 계약 위반과 취소는 다시 시도하지 않는다', async () => {
  const deps = { a: [], review: ['a'] };
  const http = (status: number) => new ProviderError('http', `API HTTP ${status}: 서비스 상태를 확인하세요.`, { status });
  const run = async (call: StepCall, signal = new AbortController().signal) => {
    const events: Event[] = [];
    const record = await executeDraft(plan(deps), INPUTS, call, signal, { retryDelayMs: 0 }, { onStep: e => events.push(e) });
    return { record, events: events.map(e => `${e.stepId}:${e.status}`), a: record.node_runs![0]! };
  };
  let calls = 0;
  const recovered = await run(async raw => { const p = JSON.parse(raw); if (p.node.id === 'a' && calls++ === 0) throw http(503); return ok(p); });
  assert.equal(recovered.record.status, 'completed');
  assert.deepEqual(recovered.a.attempts.map(x => `${x.sequence}:${x.cause}:${x.status}:${x.error?.code ?? ''}:${x.error?.phase ?? ''}`), ['1:initial:failed:API_HTTP_503:model_call', '2:retry:completed::']);
  assert.equal(recovered.a.attempts[1]!.step_index, 0);
  assert.deepEqual(recovered.events, ['a:Running', 'a:Completed', 'review:Running', 'review:Completed'], 'a retry stays Running');
  assert.equal(recovered.record.steps[0]!.attempt, 1);

  calls = 0;
  const limited = await run(async raw => { const p = JSON.parse(raw); if (p.node.id === 'a') { calls++; throw http(429); } return ok(p); });
  assert.equal(calls, 3);
  assert.equal(limited.record.error, 'API_HTTP_429');
  assert.deepEqual(limited.a.attempts.map(x => `${x.sequence}:${x.cause}:${x.status}:${x.error?.code}`),
    ['1:initial:failed:API_HTTP_429', '2:retry:failed:API_HTTP_429', '3:retry:failed:API_HTTP_429']);
  assert.deepEqual(limited.events, ['a:Running', 'a:Failed', 'review:Skipped']);

  for (const [name, call] of [
    ['400', async () => { calls++; throw http(400); }],
    ['JSON', async () => { calls++; return 'not json'; }],
    ['계약', async () => { calls++; return JSON.stringify({ outputs: {}, verdict: null, issues: [] }); }],
  ] as const) {
    calls = 0;
    const once = await run(call as StepCall);
    assert.equal(calls, 1, `${name}: no retry`);
    assert.equal(once.a.attempts.length, 1);
  }

  // Cancelled while the call fails with a retryable code: the stopped step is not tried again.
  calls = 0;
  const ac = new AbortController();
  const cancelled = await run(async () => { calls++; ac.abort(); throw http(503); }, ac.signal);
  assert.equal(calls, 1);
  assert.equal(cancelled.record.status, 'cancelled');
  assert.deepEqual(cancelled.a.attempts.map(x => `${x.cause}:${x.status}`), ['initial:cancelled']);
  assert.deepEqual(cancelled.events, ['a:Running', 'a:Cancelled', 'review:Skipped']);

  // Cancelled during the wait before a retry: no second call.
  calls = 0;
  const waiting = new AbortController();
  const during = executeDraft(plan(deps), INPUTS, async () => { calls++; throw http(502); }, waiting.signal, { retryDelayMs: 60_000 });
  await flush();
  waiting.abort();
  const stopped = await during;
  assert.equal(calls, 1);
  assert.equal(stopped.status, 'cancelled');
  assert.deepEqual(stopped.node_runs![0]!.attempts.map(x => `${x.cause}:${x.status}`), ['initial:failed', 'retry:cancelled']);
});

// Mocked setTimeout: the waits are checked to the millisecond without waiting. flush uses setImmediate, which stays real.
test('재시도 대기: 서버 대기 시간이 있으면 그 값, 없으면 지수 백오프로 기다리고, 상한을 넘는 요구는 다시 시도하지 않는다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deps = { a: [], review: ['a'] };
  // One failure per listed Retry-After value, then success. `waits` are the expected waits before each further call.
  const check = async (name: string, failures: (string | null)[], waits: number[], end: string, options: { retryDelayMs?: number } = {}) => {
    let calls = 0, result: ExecutionRecord | undefined;
    // The real HTTP layer with a fixed response, so the header reaches the engine the way it does in a run.
    const call: StepCall = async (raw, signal) => {
      const p = JSON.parse(raw);
      if (p.node.id !== 'a') return ok(p);
      const header = failures[calls++];
      if (header === undefined) return ok(p);
      await post('https://example.test', {}, {}, async () => new Response('', { status: calls % 2 ? 429 : 503, ...(header === null ? {} : { headers: { 'retry-after': header } }) }), signal);
      throw new Error('unreachable');
    };
    void executeDraft(plan(deps), INPUTS, call, new AbortController().signal, options).then(r => { result = r; });
    await flush(30);
    for (const [i, ms] of waits.entries()) {
      // A zero wait continues without a timer, so there is no moment to observe.
      if (ms > 0) {
        assert.equal(calls, i + 1, `${name}: call ${i + 1} made`);
        t.mock.timers.tick(ms - 1); await flush(30);
        assert.equal(calls, i + 1, `${name}: no call before ${ms}ms`);
        t.mock.timers.tick(1); await flush(30);
      }
    }
    assert.ok(result, `${name}: finished`);
    assert.equal(calls, waits.length + 1, `${name}: calls`);
    assert.equal(result.error ?? result.status, end, name);
    assert.deepEqual(result.node_runs![0]!.attempts.map(x => x.cause), ['initial', ...waits.map(() => 'retry')], name);
  };
  await check('기본 지수 백오프', [null, null], [1000, 2000], 'completed');
  await check('설정한 기준값', [null, null, null], [300, 600], 'API_HTTP_429', { retryDelayMs: 300 });
  await check('백오프 상한', [null, null], [60_000, 60_000], 'completed', { retryDelayMs: 60_000 });
  await check('서버 값 우선', ['7', '3'], [7000, 3000], 'completed');
  await check('섞인 경우', ['5', null], [5000, 2000], 'completed');
  await check('0초', ['0'], [0], 'completed');
  await check('읽을 수 없는 값', ['soon'], [1000], 'completed');
  await check('상한과 같음', ['60'], [60_000], 'completed');
  await check('상한 초과', ['61'], [], 'API_HTTP_429');
  await check('재시도 뒤 상한 초과', [null, '3600'], [1000], 'API_HTTP_503');
});

test('재시도 대기 취소: 서버 대기 시간을 기다리는 중에도 취소하면 바로 끝난다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ac = new AbortController();
  let calls = 0;
  const done = executeDraft(plan({ a: [], review: ['a'] }), INPUTS, async () => { calls++; throw new ProviderError('http', 'API HTTP 429', { status: 429, retryAfterMs: 30_000 }); }, ac.signal);
  await flush(30);
  ac.abort();
  const record = await done;
  assert.equal(calls, 1);
  assert.equal(record.status, 'cancelled');
  assert.deepEqual(record.node_runs![0]!.attempts.map(x => `${x.cause}:${x.status}`), ['initial:failed', 'retry:cancelled']);
});

test('취소: 진행 중인 단계는 모두 Cancelled, 시작 안 한 단계는 Skipped(cancelled), 취소 뒤 새 시작 없음', async () => {
  const deps = { a: [], b: [], c: [], d: ['a', 'b', 'c'], review: ['d'] };
  const g = gates(), events: Event[] = [], ac = new AbortController();
  const done = executeDraft(plan(deps), INPUTS, g.call, ac.signal, { concurrency: 2 }, { onStep: e => events.push(e) });
  await flush();
  assert.deepEqual(g.open.map(x => x.node), ['a', 'b']);
  g.open[0]!.resolve(ok(g.open[0]!.prompt));
  await flush();
  assert.deepEqual(g.open.map(x => x.node), ['b', 'c']);
  ac.abort();
  const record = await done;
  assert.deepEqual(g.starts, ['a', 'b', 'c']);
  assert.equal(record.status, 'cancelled');
  assert.deepEqual(record.node_runs!.map(r => `${r.node_id}:${r.status}`), ['a:completed', 'b:cancelled', 'c:cancelled', 'd:skipped', 'review:skipped']);
  assert.deepEqual(events.slice(-4).map(e => `${e.stepId}:${e.status}:${e.reason ?? ''}`), ['b:Cancelled:', 'c:Cancelled:', 'd:Skipped:cancelled', 'review:Skipped:cancelled']);
});

test('동시 실행 수: 기본 4, AGENT_RUN_CONCURRENCY와 옵션으로 1~8, 범위 밖 옵션은 실행 없이 실패', async () => {
  assert.equal(envConcurrency({}), 4);
  assert.equal(envConcurrency({ AGENT_RUN_CONCURRENCY: '2' }), 2);
  assert.equal(envConcurrency({ AGENT_RUN_CONCURRENCY: ' 8 ' }), 8);
  for (const bad of ['0', '9', 'x', '2.5', '-1', '']) assert.equal(envConcurrency({ AGENT_RUN_CONCURRENCY: bad }), 4, bad);
  const deps = { a: [], b: [], c: [], d: [], e: [], review: ['a', 'b', 'c', 'd', 'e'] };
  for (const limit of [1, 3, 8]) {
    const g = gates();
    const done = executeDraft(plan(deps), INPUTS, g.call, new AbortController().signal, { concurrency: limit });
    const record = await drive(done, g, open => open[0]!.resolve(ok(open[0]!.prompt)));
    assert.equal(record.concurrency, limit);
    assert.equal(g.peak, Math.min(limit, 5));
  }
  for (const bad of [0, 9, 1.5]) {
    let called = false;
    const record = await executeDraft(plan(deps), INPUTS, async () => { called = true; return ''; }, new AbortController().signal, { concurrency: bad });
    assert.equal(record.status, 'failed');
    assert.equal(called, false);
  }
});

test('앱 경로(KAN-39 뒤): 갈래 3개 병렬 계획이 계획 검사를 통과해 저장되고, task.run(Demo)에서 갈래가 함께 돌아 완료되며 AGENT_RUN_CONCURRENCY를 기록에 남긴다', async () => {
  const parallel = plan({ a: [], b: [], c: [], review: ['a', 'b', 'c'] }) as any;
  // The app runs plans in request mode: the input node carries the request as user_request.
  parallel.response.workflow.nodes[0].output_ports[0].name = 'user_request';
  for (const e of parallel.response.workflow.edges) if (e.source_node === 'input') e.source_port = 'user_request';
  // Here the plan is a model reply, which must carry the approval mark (KAN-75).
  for (const n of parallel.response.workflow.nodes) if (n.task) n.task.hitl_policy = 'none';
  const root = await mkdtemp(join(tmpdir(), 'parallel-run-'));
  try {
    // A provider that answers plan generation with the parallel plan: the app's own plan check (validateDraft) decides.
    const provider = { ...desktopDemoProvider(), async generate() { return { value: structuredClone(parallel.response), usage: null, response_id: null }; } };
    const planned = await desktopTask({ action: 'plan', request: '자료를 세 관점으로 나눠 검토해줘', mode: 'demo' }, { root, env: {}, provider }) as any;
    assert.equal(planned.status, 'draft', JSON.stringify({ codes: planned.validationCodes, error: planned.error }));
    const env = { AGENT_RUN_CONCURRENCY: '3' };
    const events: Event[] = [];
    const ran = await desktopTask({ action: 'run', taskId: planned.taskId, inputs: {} }, { root, env, onStep: e => events.push(e) }) as any;
    assert.equal(ran.status, 'completed');
    const record = JSON.parse(await readFile(join(root, planned.taskId, 'runs', ran.runId, 'execution.json'), 'utf8'));
    assert.equal(record.concurrency, 3);
    assert.deepEqual(events.map(e => e.sequence), events.map((_, i) => i + 1));
    // All three branches start before any of them completes; the review starts after all three complete.
    const order = events.map(e => `${e.stepId}:${e.status}`);
    const firstDone = order.findIndex(x => x.endsWith(':Completed'));
    assert.deepEqual(order.slice(0, firstDone).sort(), ['a:Running', 'b:Running', 'c:Running']);
    assert.ok(order.indexOf('review:Running') > Math.max(...['a', 'b', 'c'].map(id => order.indexOf(`${id}:Completed`))));
    assert.deepEqual(record.node_runs.map((r: any) => r.node_id).sort(), ['a', 'b', 'c', 'review']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('검사에서 막힌 계획은 실행되지 않는다: UNREACHABLE_NODE(Input에서 닿지 않는 작업)·NOT_REVIEWED(검토에 닿지 않는 갈래)', async () => {
  const unreachable = plan({ a: [], b: [], review: ['a', 'b'] }) as any;
  unreachable.response.workflow.edges = unreachable.response.workflow.edges.filter((e: any) => e.target_node !== 'b');
  // side's result goes nowhere: the review lists only a and b.
  const unreviewed = plan({ a: [], side: ['a'], b: [], review: ['a', 'b'] }) as any;
  for (const [saved, code] of [[unreachable, 'UNREACHABLE_NODE'], [unreviewed, 'NOT_REVIEWED']] as const) {
    assert.ok(validateDraft(saved.response, saved.request).validation.errors.some((e: any) => e.code === code), code);
    let called = false;
    const blocked = await executeDraft(saved, INPUTS, async () => { called = true; return ''; }, new AbortController().signal);
    assert.equal(blocked.error, 'INVALID_WORKFLOW', code);
    assert.equal(called, false, code);
    assert.deepEqual(blocked.steps, [], code);
  }
});

test('실패 즉시 알림: 다른 갈래가 시작 저장을 기다리는 동안 실패해도 Failed·Skipped(upstream_failed)는 그 갈래가 끝나기 전에 나간다', async () => {
  const deps = { a: [], b: [], review: ['a', 'b'] };
  const g = gates(), events: string[] = [];
  let release!: () => void, held = false;
  const hold = new Promise<void>(r => { release = r; });
  const done = executeDraft(plan(deps), INPUTS, async (prompt, signal) => {
    if (JSON.parse(prompt).node.id === 'a') return 'not json';
    return g.call(prompt, signal);
  }, new AbortController().signal, { concurrency: 2 }, {
    // b's start save waits until the test releases it; a fails meanwhile.
    checkpoint: async r => { if (!held && r.node_runs?.find(x => x.node_id === 'b')?.status === 'running') { held = true; await hold; } },
    onStep: e => events.push(`${e.stepId}:${e.status}`) });
  await flush();
  assert.ok(held, 'b is waiting for its start save');
  release();
  await flush();
  assert.deepEqual(g.open.map(x => x.node), ['b'], 'b is still running');
  assert.deepEqual(events, ['a:Running', 'b:Running', 'a:Failed', 'review:Skipped']);
  g.open[0]!.resolve(ok(g.open[0]!.prompt));
  const record = await done;
  assert.equal(record.status, 'failed');
  assert.deepEqual(events.slice(-1), ['b:Completed']);
});

test('재시도 대기 취소: 재시도 저장 중에 취소되면 기다리지 않고 다시 호출하지 않는다', async () => {
  const deps = { a: [], review: ['a'] };
  const ac = new AbortController(), saves: ExecutionRecord[] = [];
  let calls = 0, result: ExecutionRecord | undefined;
  void executeDraft(plan(deps), INPUTS, async () => { calls++; throw new ProviderError('http', 'API HTTP 503: 서비스 상태를 확인하세요.', { status: 503 }); },
    ac.signal, { retryDelayMs: 60_000 }, {
      checkpoint: async r => {
        saves.push(r);
        // The save of the retry attempt: cancel while it is being written.
        if (r.node_runs?.[0]?.attempts.length === 2 && !ac.signal.aborted) { await flush(1); ac.abort(); }
      } }).then(r => { result = r; });
  for (let i = 0; i < 50 && !result; i++) await flush();
  assert.ok(result, 'the run ends without waiting for the retry delay');
  assert.equal(calls, 1);
  assert.equal(result.status, 'cancelled');
  assert.deepEqual(result.node_runs![0]!.attempts.map(x => `${x.cause}:${x.status}`), ['initial:failed', 'retry:cancelled']);
  // running, a's start, the retry attempt, the final record: no further start save.
  assert.equal(saves.length, 4);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeDraft, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution, resumePlan, ResumeError, ResumeExcludeError } from '../src/execution/resume.js';
import { reviseExecution } from '../src/execution/revise.js';
import { exclusionPlan } from '../src/execution/partial.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { validateDraft } from '../src/generator/validate.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask, desktopDemoProvider } from '../src/task/desktop.js';
import { runTask } from '../src/task/session.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-49: continue with what was obtained. Failed work steps are left out (exclude); steps that accept partial input
// (`partial_input: true`) run without their outputs, others stay blocked. Hand-written plans: the last listed step is
// the final review; `partial` lists the steps that accept partial input. Fixed responses only.
const port = (name: string) => ({ name, type: 'text' as const, description: `${name} 자료`, required: true, fields: [] });
const task = (kind: 'work' | 'final_review') => ({ kind, purpose: '목적', instructions: '지시', completion_criteria: ['완료 기준'],
  rationale: { kind: 'model_proposal' as const, reference_id: null, location: null, reason: '이유' }, prerequisites: [], required_tools: [], missing_capabilities: [], requirement_refs: [] });
function plan(deps: Record<string, string[]>, partial: string[] = []) {
  const ids = Object.keys(deps), review = ids.at(-1)!;
  const nodes: any[] = [{ id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: [port('source')], task: null }];
  const edges: any[] = [];
  const draft = sampleDraft(), refs = draft.intent.requirements;
  for (const id of ids) {
    const from = deps[id]!.length ? [...deps[id]!] : ['input'];
    if (id === review && !from.includes('input')) from.push('input');
    nodes.push({ id, type: 'work_step', name: id, input_ports: from.map(f => port(`in_${f}`)), output_ports: [port('result')],
      task: { ...task(id === review ? 'final_review' : 'work'), requirement_refs: refs, partial_input: partial.includes(id) } });
    for (const f of from) edges.push({ source_node: f, source_port: f === 'input' ? 'source' : 'result', target_node: id, target_port: `in_${f}` });
  }
  nodes.push({ id: 'output', type: 'output', name: '출력', input_ports: [port('report')], output_ports: [], task: null });
  edges.push({ source_node: review, source_port: 'result', target_node: 'output', target_port: 'report' });
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: { ...draft, workflow: { name: '손 계획', nodes, edges } } };
  assert.equal(validateDraft(saved.response, DEMO_REQUEST).validation.passed, true, '계획 검사');
  return saved;
}
const INPUTS = { source: '원본 자료' };
const answer = (p: any, tag: string, verdict = 'pass') => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} ${tag}${p.revision ? ' 수정' : ''}`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' && verdict !== 'pass' ? ['고칠 점'] : [] });
const sig = () => new AbortController().signal;
async function original(saved: unknown, fail: string[]) {
  return executeDraft(saved, INPUTS, async prompt => { const p = JSON.parse(prompt); return fail.includes(p.node.id) ? 'not json' : answer(p, '원래'); }, sig(), { concurrency: 4, retryDelayMs: 0 });
}
// Continues without `exclude`, recording every prompt and event. reviews: verdicts of the new review in turn (then pass).
async function continueWithout(old: ExecutionRecord, exclude: string[], reviews: string[] = []) {
  const prompts: any[] = [], events: string[] = [];
  let round = 0;
  const record = await resumeExecution(structuredClone(old), async prompt => {
    const p = JSON.parse(prompt); prompts.push(p);
    return answer(p, '계속', p.task.kind === 'final_review' ? (reviews[round++] ?? 'pass') : 'pass');
  }, sig(), { onStep: e => events.push(`${e.stepId}:${e.status}${e.reason ? `:${e.reason}` : ''}${e.reused ? ':reused' : ''}`) }, { exclude });
  return { record, prompts, live: prompts.map(p => p.node.id as string), events };
}
const run = (r: ExecutionRecord, id: string) => r.node_runs!.find(n => n.node_id === id)!;

test('뺀 노드는 skipped·excluded, 허용하지 않은 단계는 blocked, 일부 입력 검토는 빠진 갈래를 알고 돌아 partial로 끝난다', async () => {
  // a and b feed m (no partial input); m and c feed the review, which accepts partial input.
  const saved = plan({ a: [], b: [], c: [], m: ['a', 'b'], review: ['m', 'c'] }, ['review']);
  const old = await original(saved, ['a']);
  assert.equal(old.status, 'failed');
  assert.deepEqual([run(old, 'a').status, run(old, 'm').status, run(old, 'review').status], ['failed', 'blocked', 'blocked']);
  // Before: a can be left out (the review still runs).
  assert.deepEqual((await resumePlan(structuredClone(old))).canExclude, [{ node: 'a', ok: true }]);
  assert.deepEqual(await resumePlan(structuredClone(old), { exclude: ['a'] }), { reuse: ['b', 'c'], rerun: ['review'], blocked: ['m'], canExclude: [] });
  const { record, prompts, live, events } = await continueWithout(old, ['a']);
  assert.equal(record.status, 'completed');
  assert.deepEqual(live, ['review']);
  assert.deepEqual(run(record, 'a'), { ...run(record, 'a'), status: 'skipped', skip_reason: 'excluded', attempts: [] });
  assert.deepEqual([run(record, 'm').status, run(record, 'm').blocked_by], ['blocked', ['a']]);
  assert.deepEqual(record.partial, { excluded: ['a'] });
  assert.deepEqual(record.resume, { kind: 'partial', excluded: ['a'] });
  assert.equal(record.resumed_from, old.id); assert.equal(record.reused_steps, 2);
  // Events: the left-out step is Skipped (excluded), the step it blocks Skipped (upstream_failed), reused steps Completed (reused).
  assert.deepEqual(events.slice(0, 2), ['a:Skipped:excluded', 'm:Skipped:upstream_failed']);
  assert.deepEqual(events.slice(2).sort(), ['b:Completed:reused', 'c:Completed:reused', 'review:Completed', 'review:Running']);
  // The review is told which branch is missing and why; the missing port is empty, the other is there.
  assert.deepEqual(prompts[0].missing_inputs, [{ port: 'in_m', source_node: 'm', reason: 'blocked' }]);
  assert.match(prompts[0].missing_rules, /추측해 채우지 않/);
  assert.deepEqual(Object.keys(prompts[0].inputs).sort(), ['in_c', 'in_input']);
  assert.equal(record.output.report, 'review 계속');
});

test('일부 입력을 허용하는 작업 단계는 뺀 포트를 비운 채 돌고(excluded), 그 뒤 단계는 그대로 돈다', async () => {
  const saved = plan({ a: [], b: [], m: ['a', 'b'], review: ['m'] }, ['m']);
  const old = await original(saved, ['b']);
  assert.equal(old.status, 'failed');
  const { record, prompts, live, events } = await continueWithout(old, ['b']);
  assert.equal(record.status, 'completed');
  assert.deepEqual(live, ['m', 'review']);
  assert.deepEqual(prompts[0].missing_inputs, [{ port: 'in_b', source_node: 'b', reason: 'excluded' }]);
  assert.equal(prompts[1].missing_inputs, undefined);
  assert.equal(events[0], 'b:Skipped:excluded');
  assert.deepEqual(record.steps.map(s => s.node_id), ['a', 'm', 'review']);
  // Every step entry stays linked to an attempt; the left-out step has none.
  const linked = record.node_runs!.flatMap(r => r.attempts.map(a => a.step_index)).filter(i => i !== undefined).sort((x, y) => x! - y!);
  assert.deepEqual(linked, record.steps.map((_, i) => i));
});

test('최종 검토의 자동 수정은 뺀 노드를 돌리지 않는다', async () => {
  const saved = plan({ a: [], b: [], review: ['a', 'b'] }, ['review']);
  const old = await original(saved, ['b']);
  const { record, live } = await continueWithout(old, ['b'], ['needs_revision']);
  assert.equal(record.status, 'completed');
  assert.deepEqual(live, ['review', 'a', 'review']);
  assert.deepEqual(run(record, 'a').attempts.map(a => `${a.sequence}:${a.cause}`), ['1:reused', '2:revision']);
  assert.deepEqual(run(record, 'b').attempts, []);
  assert.equal(record.revisions, 1);
});

test('canExclude: 받는 단계가 일부 입력을 허용하지 않으면 ok:false, task.resume은 모델 호출 전에 거부', async () => {
  const saved = plan({ a: [], b: [], review: ['a', 'b'] });
  const old = await original(saved, ['a']);
  assert.deepEqual((await resumePlan(structuredClone(old))).canExclude, [{ node: 'a', ok: false, reason: 'final_review_blocked' }]);
  let calls = 0;
  const call: StepCall = async () => { calls++; return ''; };
  await assert.rejects(resumeExecution(structuredClone(old), call, sig(), {}, { exclude: ['a'] }), (e: unknown) => e instanceof ResumeExcludeError && e.reason === 'final_review_blocked');
  assert.equal(calls, 0);
  // Two failures: each alone can be checked, and one excluded already changes what the other would do.
  const two = plan({ a: [], b: [], c: [], review: ['a', 'b', 'c'] }, ['review']);
  const both = await original(two, ['a', 'b']);
  assert.deepEqual((await resumePlan(structuredClone(both))).canExclude, [{ node: 'a', ok: true }, { node: 'b', ok: true }]);
  assert.deepEqual((await resumePlan(structuredClone(both), { exclude: ['a'] })).canExclude, [{ node: 'b', ok: true }]);
  const all = await continueWithout(both, ['a', 'b']);
  assert.equal(all.record.status, 'completed'); assert.deepEqual(all.live, ['review']);
  // Leaving out only one: the other failed step runs again.
  const one = await continueWithout(both, ['a']);
  assert.deepEqual(one.live.sort(), ['b', 'review']);
});

test('exclude 거부: 완료한 노드·없는 노드·작업 단계가 아닌 노드, 실패가 아닌 실행, from과 함께 (호출 0)', async () => {
  const saved = plan({ a: [], b: [], review: ['a', 'b'] }, ['review']);
  const old = await original(saved, ['b']);
  let calls = 0;
  const call: StepCall = async () => { calls++; return ''; };
  const reason = (r: string) => (e: unknown) => e instanceof ResumeExcludeError && e.reason === r;
  for (const exclude of [['a'], ['zzz'], ['input'], ['review'], []]) {
    await assert.rejects(resumeExecution(structuredClone(old), call, sig(), {}, { exclude }), reason('not_failed_step'), `${exclude}`);
    await assert.rejects(resumePlan(structuredClone(old), { exclude }), reason('not_failed_step'));
  }
  await assert.rejects(resumeExecution(structuredClone(old), call, sig(), {}, { exclude: ['b'], from: ['a'] }), reason('with_from'));
  const cancelled = { ...structuredClone(old), status: 'cancelled' };
  await assert.rejects(resumeExecution(cancelled, call, sig(), {}, { exclude: ['b'] }), reason('not_failed_run'));
  const done = await original(saved, []);
  await assert.rejects(resumeExecution(structuredClone(done), call, sig(), {}, { exclude: ['b'] }), reason('not_failed_run'));
  // A reused result that does not pass the output check still stops it (the original has one saved step, a).
  const damaged = structuredClone(old); damaged.steps[0]!.outputs = { wrong: 'x' };
  await assert.rejects(resumeExecution(damaged, call, sig(), {}, { exclude: ['b'] }), ResumeError);
  assert.equal(calls, 0);
});

test('exclusionPlan: 막힘은 일부 입력을 허용하는 단계에서 멈추고, 허용해도 입력이 모두 빠지면 막힌다', () => {
  const g = (deps: Record<string, string[]>, partial: string[]) => plan(deps, partial).response.workflow as any;
  const p1 = exclusionPlan(g({ a: [], b: [], m: ['a', 'b'], n: ['m'], review: ['n', 'a'] }, ['m', 'review']), ['a', 'b']);
  assert.deepEqual([...p1.blocked], [['m', ['a', 'b']], ['n', ['a', 'b']], ['review', ['a', 'b']]]);
  assert.equal(p1.reviewBlocked, true);
  const p2 = exclusionPlan(g({ a: [], b: [], c: [], m: ['a', 'b'], review: ['m', 'c'] }, ['review']), ['a']);
  assert.deepEqual([...p2.blocked], [['m', ['a']]]);
  assert.deepEqual([...p2.partial], [['review', [{ port: 'in_m', source_node: 'm', reason: 'blocked' }]]]);
  assert.equal(p2.reviewBlocked, false);
});

// Sidecar: the app's Demo plan, changed so that the review also reads the first step and accepts partial input.
const line = (requestId: string, method: string, params: unknown) => JSON.stringify({ protocolVersion: 1, requestId, method, params });
const screenRun = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
const validateRun = async (value: unknown, taskId: string, mode: 'demo' | 'live') => (await import(screenRun)).validateRun(value, taskId, mode);

test('sidecar: 실패한 앱 실행을 exclude로 계속한다 (미리보기·이벤트·기록·validateRun·오류)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'resume-partial-'));
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  const handle = createService(store, m => messages.push(m), { env: {} }, { root });
  const response = (id: string) => messages.find(m => m.type === 'response' && m.requestId === id) as any;
  const events = (id: string) => messages.filter(m => m.type === 'event' && m.requestId === id).map(m => m.type === 'event' ? `${m.stepId}:${m.status}${m.reason ? `:${m.reason}` : ''}${m.reused ? ':reused' : ''}` : '');
  try {
    const fixture = desktopDemoProvider();
    const { taskId } = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {}, provider: { ...fixture, async generate(call) {
      const r = await fixture.generate(call); const v = r.value as any;
      const review = v.workflow.nodes.find((n: any) => n.task?.kind === 'final_review');
      const first = v.workflow.nodes.find((n: any) => n.id === 'summarize');
      review.input_ports.push({ name: 'summary_in', type: 'text', description: '요약', required: true, fields: [] });
      v.workflow.edges.push({ source_node: 'summarize', source_port: first.output_ports[0].name, target_node: review.id, target_port: 'summary_in' });
      review.task.partial_input = true;
      return r;
    } } });
    // The original run fails at recommend (fixed failure), saved where agent_task saves it.
    const dir = join(root, taskId), saved = JSON.parse(await readFile(join(dir, 'record.json'), 'utf8'));
    const old = await runTask(saved, {}, async prompt => {
      const p = JSON.parse(prompt);
      if (p.node.id === 'recommend') return 'not json';
      return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과`])), verdict: p.task.kind === 'final_review' ? 'pass' : null, issues: [] });
    }, sig(), { checkpoint: async r => { await mkdir(join(dir, 'runs', r.id), { recursive: true }); await writeFile(join(dir, 'runs', r.id, 'execution.json'), JSON.stringify(r)); } }, { concurrency: 1 });
    assert.equal(old.status, 'failed');
    await handle(line('plan-0', 'task.resumePlan', { taskId, runId: old.id }));
    assert.deepEqual(response('plan-0').data.canExclude, [{ node: 'recommend', ok: true }]);
    const params = { taskId, runId: old.id, exclude: ['recommend'] };
    await handle(line('plan-1', 'task.resumePlan', params));
    assert.deepEqual(response('plan-1').data, { taskId, runId: old.id, reuse: ['summarize', 'compare'], rerun: ['review'], blocked: ['write'], canExclude: [] });
    await handle(line('resume-1', 'task.resume', params));
    // The review reads summarize and write only, so it may start before compare's reused result is reported.
    const sent = events('resume-1');
    assert.deepEqual(sent.slice(0, 2), ['recommend:Skipped:excluded', 'write:Skipped:upstream_failed']);
    assert.deepEqual(sent.slice(2).sort(), ['compare:Completed:reused', 'review:Completed', 'review:Running', 'summarize:Completed:reused']);
    const data = response('resume-1').data;
    assert.equal(data.status, 'completed');
    assert.equal((await validateRun(data, taskId, 'demo')).kind, 'completed');
    const record = JSON.parse(await readFile(data.recordPath, 'utf8'));
    assert.deepEqual(record.partial, { excluded: ['recommend'] });
    assert.deepEqual(record.resume, { kind: 'partial', excluded: ['recommend'] });
    assert.equal(record.node_runs.find((r: any) => r.node_id === 'recommend').skip_reason, 'excluded');
    // Errors: a completed step, from with exclude, malformed exclude.
    const cases: [string, unknown, string][] = [
      ['done', { ...params, exclude: ['summarize'] }, 'OPERATION_FAILED'],
      ['both', { ...params, from: ['summarize'] }, 'INVALID_REQUEST'],
      ['empty', { ...params, exclude: [] }, 'INVALID_REQUEST'],
      ['format', { ...params, exclude: ['Bad Id'] }, 'INVALID_REQUEST'],
    ];
    for (const [id, p, code] of cases) for (const method of ['task.resume', 'task.resumePlan']) {
      const rid = `${id}-${method.replace('.', '_')}`;
      await handle(line(rid, method, p));
      assert.equal(response(rid).error?.code, code, rid);
      assert.deepEqual(events(rid), []);
    }
    assert.match(response('done-task_resume').error.message, /실패한 작업 단계/);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('무작위 DAG: 고를 수 있는(canExclude ok) 실패를 빼면 끝까지 가고, 부르는 단계·막히는 단계가 exclusionPlan과 같다', async () => {
  let checked = 0;
  for (let seed = 1; seed <= 150; seed++) {
    let s = (seed * 7919) >>> 0 || 1;
    const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const n = 3 + Math.floor(r() * 7);
    const ids = Array.from({ length: n }, (_, i) => `n${i}`), deps: Record<string, string[]> = {};
    for (const [i, id] of ids.entries()) deps[id] = ids.slice(0, i).filter(() => r() < 0.35);
    deps.review = ids.filter(id => !ids.some(o => deps[o]!.includes(id)));
    if (deps.review.length < 2) deps.review.push(...ids.filter(id => !deps.review!.includes(id)).slice(0, 1));
    const fanIn = Object.keys(deps).filter(id => deps[id]!.length >= 2);
    const partial = fanIn.filter(() => r() < 0.6);
    const fail = ids.filter(() => r() < 0.25);
    if (!fail.length) continue;
    const saved = plan(deps, partial);
    const old = await original(saved, fail);
    if (old.status !== 'failed') continue;
    const options = (await resumePlan(structuredClone(old))).canExclude.filter(c => c.ok).map(c => c.node);
    if (!options.length) continue;
    // Leave out every failed step that can be left out together (one at a time while the review still runs).
    const exclude: string[] = [];
    for (const id of options) if (!exclusionPlan(saved.response.workflow as any, [...exclude, id]).reviewBlocked) exclude.push(id);
    const left = exclusionPlan(saved.response.workflow as any, exclude);
    const finished = new Set(old.node_runs!.filter(x => x.status === 'completed').map(x => x.node_id));
    const expected = Object.keys(deps).filter(id => !exclude.includes(id) && !left.blocked.has(id) && !finished.has(id));
    const { record, live, prompts } = await continueWithout(old, exclude);
    const label = `seed ${seed} exclude ${exclude} partial ${partial}`;
    assert.equal(record.status, 'completed', label);
    assert.deepEqual([...live].sort(), expected.sort(), label);
    for (const id of exclude) assert.deepEqual([run(record, id).status, run(record, id).skip_reason], ['skipped', 'excluded'], label);
    for (const [id, by] of left.blocked) assert.deepEqual([run(record, id).status, run(record, id).blocked_by], ['blocked', by], label);
    for (const p of prompts) assert.deepEqual(p.missing_inputs, left.partial.get(p.node.id), label);
    assert.deepEqual(record.partial, { excluded: Object.keys(deps).filter(id => exclude.includes(id)) }, label);
    checked++;
  }
  assert.ok(checked >= 20, `${checked}`);
});

// Review of PR #100 (2026-12-18). Fixed responses; `log` collects the node of every live call.
type Rule = (p: any, nth: number) => string | 'abort' | null;
async function call(saved: unknown, rule: Rule, ctrl = new AbortController(), log: string[] = []) {
  const seen = new Map<string, number>();
  const events: string[] = [];
  const record = await executeDraft(saved, INPUTS, async prompt => {
    const p = JSON.parse(prompt), nth = (seen.get(p.node.id) ?? 0) + 1;
    seen.set(p.node.id, nth); log.push(p.node.id);
    const r = rule(p, nth);
    if (r === 'abort') { ctrl.abort(); throw new Error('aborted'); }
    return r ?? answer(p, '원래');
  }, ctrl.signal, { concurrency: 1, retryDelayMs: 0, maxRevisions: 2 }, { onStep: e => events.push(`${e.stepId}:${e.status}${e.reason ? `:${e.reason}` : ''}`) });
  return { record, events };
}
async function resumeWith(old: ExecutionRecord, options: { exclude?: string[]; from?: string[] }, rule: Rule = () => null, ctrl = new AbortController()) {
  const seen = new Map<string, number>(), live: string[] = [], prompts: any[] = [], events: string[] = [];
  const record = await resumeExecution(structuredClone(old), async prompt => {
    const p = JSON.parse(prompt), nth = (seen.get(p.node.id) ?? 0) + 1;
    seen.set(p.node.id, nth); live.push(p.node.id); prompts.push(p);
    const r = rule(p, nth);
    if (r === 'abort') { ctrl.abort(); throw new Error('aborted'); }
    return r ?? answer(p, '계속');
  }, ctrl.signal, { onStep: e => events.push(`${e.stepId}:${e.status}${e.reason ? `:${e.reason}` : ''}${e.reused ? ':reused' : ''}`) }, options);
  return { record, live, prompts, events };
}
const reviewAsks = (p: any) => p.task.kind === 'final_review' ? answer(p, '원래', 'needs_revision') : null;

test('리뷰 1: 자동 수정 중 실패한 작성 단계를 빼면 최종 검토는 옛 결과를 쓰지 않고 빠진 입력을 알고 새로 돈다 (첫·두 번째 수정)', async () => {
  // a→b, (a,b)→review(partial input). b is the only writer; the review always asks for a revision.
  const saved = plan({ a: [], b: ['a'], review: ['a', 'b'] }, ['review']);
  for (const failAt of [2, 3]) {
    const { record: old } = await call(saved, (p, nth) => p.node.id === 'b' && nth === failAt ? 'not json' : reviewAsks(p));
    assert.equal(old.status, 'failed', `${failAt}`);
    assert.deepEqual(old.steps.map(s => s.node_id), failAt === 2 ? ['a', 'b', 'review'] : ['a', 'b', 'review', 'b', 'review']);
    assert.equal(run(old, 'b').status, 'failed');
    // Preview and run agree: the review runs again; canExclude ok and the run does not throw.
    assert.deepEqual((await resumePlan(structuredClone(old))).canExclude, [{ node: 'b', ok: true }]);
    assert.deepEqual(await resumePlan(structuredClone(old), { exclude: ['b'] }), { reuse: ['a'], rerun: ['review'], blocked: [], canExclude: [] });
    const { record, live, prompts } = await resumeWith(old, { exclude: ['b'] });
    assert.deepEqual(live, ['review'], `${failAt}`);
    assert.deepEqual(prompts[0].missing_inputs, [{ port: 'in_b', source_node: 'b', reason: 'excluded' }]);
    assert.equal(prompts[0].inputs.in_b, undefined);
    assert.equal(record.status, 'completed');
    assert.equal(record.output.report, 'review 계속');
    assert.deepEqual(run(record, 'a').attempts.map(a => `${a.sequence}:${a.cause}`), ['1:reused']);
    assert.deepEqual(run(record, 'review').attempts.map(a => `${a.sequence}:${a.cause}`), [`${failAt}:initial`]);
  }
});

test('리뷰 2: 부분 기록도 이어하기·이 단계부터 다시·사용자 수정에 쓸 수 있고, 뺀 단계는 계속 빠진다', async () => {
  // a,b→m(partial input)→review. b fails; the partial run leaves it out and m runs without it.
  const saved = plan({ a: [], b: [], m: ['a', 'b'], review: ['m'] }, ['m']);
  const old = await original(saved, ['b']);
  const keep = (r: ExecutionRecord) => { assert.deepEqual(r.partial, { excluded: ['b'] }); assert.deepEqual([run(r, 'b').status, run(r, 'b').skip_reason], ['skipped', 'excluded']); };
  // The partial run fails at the review, then is resumed: a and m are reused, b stays out, only the review runs.
  const failed = (await resumeWith(old, { exclude: ['b'] }, p => p.node.id === 'review' ? 'not json' : null)).record;
  assert.equal(failed.status, 'failed'); keep(failed);
  // The failed step is the review itself: it can never be left out.
  assert.deepEqual(await resumePlan(structuredClone(failed)), { reuse: ['a', 'm'], rerun: ['review'], blocked: [], canExclude: [{ node: 'review', ok: false, reason: 'final_review_blocked' }] });
  const again = await resumeWith(failed, {});
  assert.equal(again.record.status, 'completed'); keep(again.record);
  assert.deepEqual(again.live, ['review']);
  assert.deepEqual(again.record.resume, { kind: 'resume' });
  assert.deepEqual(again.events, ['b:Skipped:excluded', 'a:Completed:reused', 'm:Completed:reused', 'review:Running', 'review:Completed']);
  // Cancelled at the review: the left-out step gets no second Skipped (cancelled); resuming it works the same way.
  const ctrl = new AbortController();
  const cancelled = await resumeWith(old, { exclude: ['b'] }, p => p.node.id === 'review' ? 'abort' : null, ctrl);
  assert.equal(cancelled.record.status, 'cancelled'); keep(cancelled.record);
  assert.equal(cancelled.events.filter(e => e.startsWith('b:')).join(), 'b:Skipped:excluded');
  assert.deepEqual((await resumeWith(cancelled.record, {})).live, ['review']);
  // Completed: from m reruns m and the review without b; from b brings b back (it and what follows run again).
  const done = again.record;
  const fromM = await resumeWith(done, { from: ['m'] });
  assert.deepEqual(fromM.live, ['m', 'review']); keep(fromM.record);
  assert.deepEqual(fromM.prompts[0].missing_inputs, [{ port: 'in_b', source_node: 'b', reason: 'excluded' }]);
  assert.deepEqual(await resumePlan(structuredClone(done), { from: ['m'] }), { reuse: ['a'], rerun: ['m', 'review'], blocked: [], canExclude: [] });
  const fromB = await resumeWith(done, { from: ['b'] });
  assert.deepEqual(fromB.live, ['b', 'm', 'review']);
  assert.equal(fromB.record.partial, undefined);
  assert.equal(fromB.prompts[1].missing_inputs, undefined);
  // needs_review: the user's revision reads it (no ReviewEditError).
  const review = (await resumeWith(old, { exclude: ['b'] }, p => p.task.kind === 'final_review' ? answer(p, '계속', 'needs_revision') : null)).record;
  assert.equal(review.status, 'needs_review'); keep(review);
  const revised = await reviseExecution(structuredClone(review), '더 짧게', async prompt => answer(JSON.parse(prompt), '사용자'), sig());
  assert.equal(revised.status, 'completed');
  assert.equal(revised.revised_from, review.id);
});

test('리뷰 4: 막힘 원인과 첫 이벤트는 요청 순서가 아니라 계획 순서', async () => {
  // Plan order m, b, c, a, review; a and b fail; the review reads m and c and accepts partial input.
  const saved = plan({ m: ['a', 'b'], b: [], c: [], a: [], review: ['m', 'c'] }, ['review']);
  const old = await original(saved, ['a', 'b']);
  const { record, events } = await continueWithout(old, ['a', 'b']);
  assert.deepEqual(run(record, 'm').blocked_by, ['b', 'a']);
  assert.deepEqual(events.slice(0, 3), ['m:Skipped:upstream_failed', 'b:Skipped:excluded', 'a:Skipped:excluded']);
  assert.deepEqual(record.partial, { excluded: ['b', 'a'] });
  assert.deepEqual(record.resume, { kind: 'partial', excluded: ['b', 'a'] });
});

test('리뷰 5: node_runs가 없는 옛 형식 실패 기록도 diagnostic.node_id로 실패 단계를 찾는다', async () => {
  const saved = plan({ a: [], b: [], review: ['a', 'b'] }, ['review']);
  const old = await original(saved, ['b']);
  const legacy: any = structuredClone(old);
  delete legacy.node_runs; delete legacy.record_version;
  assert.equal(legacy.diagnostic.node_id, 'b');
  assert.deepEqual((await resumePlan(structuredClone(legacy))).canExclude, [{ node: 'b', ok: true }]);
  const { record, live } = await continueWithout(legacy, ['b']);
  assert.equal(record.status, 'completed'); assert.deepEqual(live, ['review']);
});

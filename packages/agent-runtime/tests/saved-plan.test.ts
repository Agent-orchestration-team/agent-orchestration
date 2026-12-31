import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REQUEST_UPDATES_RULES, intentChanges, requestUpdates } from '../src/execution/request-updates.js';
import { ResumeError } from '../src/execution/resume.js';
import type { ExecutionRecord } from '../src/execution/run.js';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { desktopTask } from '../src/task/desktop.js';
import { PlanUnreadableError, readSavedPlan } from '../src/task/saved-plan.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { approveMerge, promptsOf, recorder, REQUEST, resume, run, savedPlan, SOURCES, TABLE } from './saved-plan-helper.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-103: the plan a run reads (plan.json, else record.json) and request_updates. plan.json has no writer yet (KAN-98), so
// these tests write the file themselves (plan-management.md 3.2). Demo and fixed answers only.
const TASK = '00000000-0000-4000-8000-0000000000a1', REVISION = '00000000-0000-4000-8000-0000000000c1';
const cwd = fileURLToPath(new URL('../', import.meta.url));
type Plan = ReturnType<typeof savedPlan>;
/** The saved plan after an edit. */
function edited(change: (response: Plan['response']) => void) { const { response } = savedPlan(); change(response); return response; }
const planFile = (response: unknown, dropped: string[] = []) => ({ version: 1, revision: REVISION, saved_at: '2026-12-30T05:20:00.000Z', response, dropped_requirements: dropped, markdown: '# 계획' });
/** The edit most tests use: another deliverable, no table any more (TABLE dropped), one more requirement and assumption. */
const OUTLINE = edited(r => {
  r.intent = { goal: r.intent.goal, deliverable: '발표 개요', requirements: [SOURCES, '10장 이내'], assumptions: ['발표는 10분이다'] };
  for (const n of r.workflow!.nodes) if (n.task) n.task.requirement_refs = n.id === 'table' ? ['10장 이내'] : n.id === 'review' ? [SOURCES, '10장 이내'] : [SOURCES];
  r.workflow!.nodes.find(n => n.id === 'table')!.task!.instructions = '발표 순서를 정한다';
});
const UPDATES = { deliverable: { before: '비교 보고서', after: '발표 개요' }, requirements: { added: ['10장 이내'], removed: [TABLE, '말로 더했다가 뺀 조건'] },
  assumptions: { added: ['발표는 10분이다'], removed: ['기준은 셋이다'] } };
const DROPPED = [TABLE, '말로 더했다가 뺀 조건'];

async function withTask(fn: (t: { root: string; dir: string; put: (plan: unknown) => Promise<void>; runs: () => Promise<string[]> }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'saved-plan-')), dir = join(root, TASK);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'record.json'), JSON.stringify(savedPlan()));
    await writeFile(join(dir, 'session.json'), '{"mode":"demo"}');
    await fn({ root, dir, put: plan => writeFile(join(dir, 'plan.json'), typeof plan === 'string' ? plan : JSON.stringify(plan)),
      runs: () => readdir(join(dir, 'runs')).catch(() => []) });
  } finally { await rm(root, { recursive: true, force: true }); }
}
/** The same run request on the two paths of the app: one process per request (agent_task) and the resident sidecar (task.run). */
const PATHS: Record<string, (root: string) => Promise<{ data?: any; refused?: any }>> = {
  'desktop-cli': async root => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/task/desktop-cli.ts'], { cwd, encoding: 'utf8', timeout: 30000,
      input: JSON.stringify({ action: 'run', taskId: TASK, inputs: {} }), env: { ...process.env, AGENT_DESKTOP_TASKS_DIR: root } });
    const reply = JSON.parse(r.stdout);
    return 'runId' in reply ? { data: reply } : { refused: reply };
  },
  sidecar: async root => {
    const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
    try {
      await createService(store, m => messages.push(m), { env: {} }, { root })(JSON.stringify({ protocolVersion: 1, requestId: 'r1', method: 'task.run', params: { taskId: TASK, inputs: {} } }));
    } finally { store.close(); }
    const reply = messages.at(-1) as any;
    return reply.ok ? { data: reply.data } : { refused: reply };
  },
};

test('intent 비교는 달라진 항목만 담고 순서만 바뀐 것은 담지 않는다', () => {
  const first = savedPlan().response.intent;
  assert.deepEqual(intentChanges(first, { ...first, requirements: [SOURCES, TABLE] }), {});
  assert.deepEqual(intentChanges(first, { ...first, goal: '새 목적' }), { goal: { before: '기획안을 비교한다', after: '새 목적' } });
  assert.deepEqual(intentChanges(first, OUTLINE.intent), { ...UPDATES, requirements: { added: ['10장 이내'], removed: [TABLE] } });
  assert.deepEqual(requestUpdates(first, OUTLINE.intent, DROPPED), UPDATES);
  assert.equal(requestUpdates(first, first, []), undefined);
  // Only the dropped list tells: the requirement was never in the first plan.
  assert.deepEqual(requestUpdates(first, first, ['말로 더했다가 뺀 조건']), { requirements: { added: [], removed: ['말로 더했다가 뺀 조건'] } });
});

for (const [name, request] of Object.entries(PATHS)) {
  test(`${name}: 고쳐 저장한 계획이 있으면 그 계획으로 돌고 기록에도 남으며, 없으면 처음 계획으로 돈다`, () => withTask(async t => {
    const ran = async () => {
      const { data } = await request(t.root);
      return JSON.parse(await readFile(data.recordPath, 'utf8')) as ExecutionRecord & { snapshot: { generation: any } };
    };
    const first = await ran();
    assert.equal(first.status, 'waiting_approval'); // the plan asks before merge
    assert.deepEqual(first.snapshot.generation, savedPlan());
    // The edit takes the approval point off too: only the edited plan can finish without asking.
    const plan = structuredClone(OUTLINE), merge = plan.workflow!.nodes.find(n => n.id === 'merge')!.task!;
    delete merge.hitl_policy; delete merge.hitl_reason;
    await t.put(planFile(plan, DROPPED));
    const second = await ran();
    assert.equal(second.status, 'completed');
    assert.deepEqual(second.snapshot.generation, { ...savedPlan(), response: plan, request_updates: UPDATES });
    assert.deepEqual(second.snapshot.inputs, { user_request: REQUEST });
    assert.deepEqual(JSON.parse(await readFile(join(t.dir, 'record.json'), 'utf8')), JSON.parse(JSON.stringify(savedPlan())));
  }));
  test(`${name}: 고쳐 저장한 계획을 읽지 못하면 PLAN_UNREADABLE로 거부하고 실행 기록을 만들지 않는다`, () => withTask(async t => {
    await t.put('{"version":1');
    const { refused } = await request(t.root);
    const message = '고친 계획을 읽을 수 없습니다. 실행하려면 처음 계획으로 되돌리세요.';
    assert.deepEqual(refused, name === 'sidecar' ? { protocolVersion: 1, type: 'response', requestId: 'r1', ok: false, error: { code: 'PLAN_UNREADABLE', message } }
      : { status: 'failed', taskId: TASK, error: 'PLAN_UNREADABLE', message });
    assert.deepEqual(await t.runs(), []);
  }));
}

test('형식이 다르거나 검사를 통과하지 못하거나 열 수 없는 plan.json은 모두 읽지 못한 것이다', () => withTask(async t => {
  const good = planFile(OUTLINE, DROPPED), { dropped_requirements: _dropped, ...noList } = good;
  const broken = edited(r => { r.workflow!.edges.pop(); });
  const question = { ...OUTLINE, status: 'needs_clarification', workflow: null, questions: ['무엇인가요?'] };
  const cases: Record<string, unknown> = { 'JSON 아님': 'x', '빈 파일': '', 'null': 'null', 버전: { ...good, version: 2 }, 판: { ...good, revision: '1' }, '뺀 조건 없음': noList,
    '끊긴 연결': planFile(broken), '질문 응답': planFile(question), '크기 초과': { ...good, markdown: '가'.repeat(700_000) } };
  for (const [name, plan] of Object.entries(cases)) {
    await t.put(plan);
    await assert.rejects(readSavedPlan(t.dir, TASK), e => e instanceof PlanUnreadableError && e.taskId === TASK, name);
  }
  await rm(join(t.dir, 'plan.json')); await mkdir(join(t.dir, 'plan.json'));
  await assert.rejects(readSavedPlan(t.dir, TASK), PlanUnreadableError, '폴더');
  await rm(join(t.dir, 'plan.json'), { recursive: true });
  if (process.platform !== 'win32') { // creating links needs a privilege on Windows
    await symlink(join(t.dir, 'nowhere'), join(t.dir, 'plan.json'));
    await assert.rejects(readSavedPlan(t.dir, TASK), PlanUnreadableError, '끊긴 링크');
    await rm(join(t.dir, 'plan.json'));
  }
  await t.put(good);
  const read = await readSavedPlan(t.dir, TASK);
  assert.equal(read.revision, REVISION); assert.deepEqual(read.droppedRequirements, DROPPED);
  await rm(join(t.dir, 'plan.json'));
  assert.deepEqual(await readSavedPlan(t.dir, TASK), { generation: JSON.parse(JSON.stringify(savedPlan())), revision: null, droppedRequirements: [] });
}));

test('고치지 않은 계획은 단계에 보내는 글이 KAN-103 전과 한 글자도 다르지 않다', () => withTask(async t => {
  // Recorded with the code before KAN-103 (develop bd2d2b0): a run, its approval, a revision, a run without a failed step.
  // KAN-105 recorded the final review's prompts again (its place for opinions); the work steps' prompts are still the first ones.
  const before = JSON.parse(readFileSync(new URL('./fixtures/step-prompts.json', import.meta.url), 'utf8'));
  assert.equal(before.approved.length + before.partial.length, 10);
  assert.deepEqual(await promptsOf(savedPlan()), before);
  // Saved again with the same intent: nothing to tell either.
  await t.put(planFile(savedPlan().response));
  assert.deepEqual(await promptsOf((await readSavedPlan(t.dir, TASK)).generation), before);
}));

test('목적·결과물·조건·가정 가운데 하나만 바뀌어도 모든 단계와 최종 검토에 바뀐 내용과 규칙이 간다', () => withTask(async t => {
  const add = (r: Plan['response']) => { r.intent.requirements.push('새 조건'); for (const n of r.workflow!.nodes) n.task?.requirement_refs.push('새 조건'); };
  const cases: [string, Plan['response'], string[], unknown][] = [
    ['목적', edited(r => { r.intent.goal = '새 목적'; }), [], { goal: { before: '기획안을 비교한다', after: '새 목적' } }],
    ['결과물', edited(r => { r.intent.deliverable = '발표 개요'; }), [], { deliverable: UPDATES.deliverable }],
    ['조건', edited(add), [], { requirements: { added: ['새 조건'], removed: [] } }],
    ['가정', edited(r => { r.intent.assumptions = []; }), [], { assumptions: { added: [], removed: ['기준은 셋이다'] } }],
    ['뺀 조건', savedPlan().response, ['말로 더했다가 뺀 조건'], { requirements: { added: [], removed: ['말로 더했다가 뺀 조건'] } }],
    ['모두', OUTLINE, DROPPED, UPDATES],
  ];
  for (const [name, response, dropped, updates] of cases) {
    await t.put(planFile(response, dropped));
    const sent = await promptsOf((await readSavedPlan(t.dir, TASK)).generation), plain = await promptsOf({ ...savedPlan(), response });
    for (const chain of ['approved', 'partial']) {
      const prompts = sent[chain]!.map(p => JSON.parse(p));
      assert.equal(prompts.length, plain[chain]!.length);
      for (const id of ['facts', 'table', 'merge', 'review']) assert.ok(prompts.some(p => p.node.id === id), `${name} ${id}`);
      for (const [i, p] of prompts.entries()) {
        const { request_updates, request_updates_rules, ...rest } = p;
        assert.deepEqual(request_updates, updates, `${name} ${p.node.id}`);
        assert.equal(request_updates_rules, REQUEST_UPDATES_RULES);
        assert.equal(JSON.stringify(rest), plain[chain]![i], `${name} ${p.node.id}`); // every other key as before, in the same order
      }
    }
  }
  // The three meanings of the rules (contract 3.13).
  assert.match(REQUEST_UPDATES_RULES, /다르면 intent와 task를 따른다/); assert.match(REQUEST_UPDATES_RULES, /지적하지 않는다/); assert.match(REQUEST_UPDATES_RULES, /겹쳐 보여도 지킨다/);
}));

test('승인하거나 이어하면 그 사이 계획이 또 바뀌었어도 실행 당시의 바뀐 내용이 간다', () => withTask(async t => {
  await t.put(planFile(OUTLINE, DROPPED));
  const generation = (await readSavedPlan(t.dir, TASK)).generation;
  const failing = recorder([], ['table']);
  const waiting = await run(generation, recorder()), stopped = await run(generation, failing);
  assert.equal(waiting.status, 'waiting_approval'); assert.equal(stopped.status, 'failed');
  await t.put(planFile(edited(r => { r.intent.goal = '또 바뀐 목적'; })));
  for (const [old, options, ids] of [[waiting, approveMerge, ['merge', 'review']], [stopped, {}, ['table']], [stopped, { exclude: ['table'] }, []]] as const) {
    const later = recorder(), record = await resume(old, later, options as any);
    assert.deepEqual(record.snapshot, old.snapshot);
    const prompts = later.prompts.map(p => JSON.parse(p));
    assert.deepEqual(prompts.map(p => p.node.id), [...ids]);
    for (const p of prompts) { assert.deepEqual(p.request_updates, UPDATES); assert.equal(p.intent.goal, '기획안을 비교한다'); }
  }
  // The same through the app's own requests: the new record keeps the plan the first run had.
  await t.put(planFile(OUTLINE, DROPPED));
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as ExecutionRecord;
  const first = await desktopTask({ action: 'run', taskId: TASK, inputs: {} }, { root: t.root, env: {} });
  await t.put('읽을 수 없는 계획');
  const approved = await desktopTask({ action: 'approve', taskId: TASK, runId: first.runId, approve: ['merge'] }, { root: t.root, env: {} });
  assert.equal(approved.status, 'completed');
  assert.deepEqual((await read(approved.recordPath)).snapshot, (await read(first.recordPath)).snapshot);
}));

test('필드가 없는 예전 실행 기록은 그대로 이어지고, 손상된 바뀐 내용은 이어하지 않는다', async () => {
  const old = await run(savedPlan(), recorder());
  assert.equal('request_updates' in (old.snapshot!.generation as object), false);
  const later = recorder(), record = await resume(old, later, approveMerge);
  assert.equal(record.status, 'completed'); assert.deepEqual(record.snapshot, old.snapshot);
  assert.ok(later.prompts.every(p => !p.includes('request_updates')));
  const damaged = structuredClone(old);
  (damaged.snapshot!.generation as any).request_updates = { requirements: '없음' };
  await assert.rejects(resume(damaged, recorder(), approveMerge), ResumeError);
});

test('바뀐 내용 때문에 문맥 한도를 넘는 승인 단계는 묻지 않고 CONTEXT_LIMIT로 실패한다', async () => {
  const plan = savedPlan(), facts = plan.response.workflow!.nodes.find(n => n.id === 'facts')!.task!;
  facts.hitl_policy = 'before_run';
  const r = recorder(), record = await run({ ...plan, request_updates: { requirements: { added: [], removed: ['가'.repeat(40_000)] } } }, r);
  assert.equal(record.status, 'failed'); assert.equal(record.error, 'CONTEXT_LIMIT'); assert.deepEqual(r.prompts, []);
  assert.equal(record.node_runs!.find(n => n.node_id === 'facts')!.status, 'failed'); // not waiting_approval
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createService } from '../src/ipc/service.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask } from '../src/task/desktop.js';
import { runTask } from '../src/task/session.js';
import type { ExecutionRecord, StepCall } from '../src/execution/run.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const line = (requestId: string, method: string, params: unknown) => JSON.stringify({ protocolVersion: 1, requestId, method, params });
// The screen's own response check, read only. A variable path keeps it out of this package's type check.
const screenRun = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
const validateRun = async (value: unknown, taskId: string, mode: 'demo' | 'live') => (await import(screenRun)).validateRun(value, taskId, mode);
// Demo work steps of desktopDemoProvider, in execution order.
const STEPS = ['summarize', 'compare', 'recommend', 'write', 'review'];
const MISSING = '00000000-0000-4000-8000-000000000000';

async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'task-resume-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
function service(root: string, onMessage: (m: Message, handle: (line: string) => Promise<void>) => void = () => {}) {
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  const handle: (line: string) => Promise<void> = createService(store, m => { messages.push(m); onMessage(m, handle); }, { env: {} }, { root });
  return { store, messages, handle };
}
const events = (messages: Message[], requestId: string) =>
  messages.filter(m => m.type === 'event' && m.requestId === requestId).map(m => m.type === 'event' ? `${m.stepId}:${m.status}${m.reused ? ':reused' : ''}` : '');
const response = (messages: Message[], requestId: string) => messages.find(m => m.type === 'response' && m.requestId === requestId) as any;
const plan = (root: string) => desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
// The Demo fixed answer of desktopTask, so a record made here matches one the app would make.
const demo: StepCall = async prompt => {
  const p = JSON.parse(prompt);
  return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((port: { name: string }) => [port.name, `${p.node.id} 결과`])), verdict: p.task.kind === 'final_review' ? 'pass' : null, issues: [] });
};
/**
 * Runs the plan with runTask, saving into the plan's runs folder as agent_task does. fail: the node whose call fails.
 * dieAfter: the save after which the process "dies" (the checkpoint throws), leaving a running record.
 */
async function original(root: string, taskId: string, opts: { fail?: string; dieAfter?: number } = {}) {
  const dir = join(root, taskId), saved = await readJson(join(dir, 'record.json'));
  let saves = 0, id = '';
  const call: StepCall = async (prompt, sig, schema) => {
    if (JSON.parse(prompt).node.id === opts.fail) throw new Error('고정 실패');
    return demo(prompt, sig, schema);
  };
  const result = await runTask(saved, {}, call, new AbortController().signal, { checkpoint: async (r: ExecutionRecord) => {
    id = r.id;
    await mkdir(join(dir, 'runs', r.id), { recursive: true });
    await writeFile(join(dir, 'runs', r.id, 'execution.json'), JSON.stringify(r));
    if (++saves === opts.dieAfter) throw new Error('프로세스 죽음');
  } }, { concurrency: 1 }).catch(() => null);
  return { id, saves, path: join(dir, 'runs', id, 'execution.json'), result };
}

test('sidecar: task.run 취소 → task.resumePlan → task.resume, 재사용 노드는 Completed + reused', async () => withRoot(async root => {
  const { taskId } = await plan(root);
  let cancelSent: Promise<void> | undefined;
  const { store, messages, handle } = service(root, (m, h) => {
    // Cancel when the second step starts, so the first is saved as completed.
    if (m.type === 'event' && m.requestId === 'run-1' && m.stepId === 'compare' && m.status === 'Running' && !cancelSent) cancelSent = h(line('cancel-1', 'run.cancel', { targetRequestId: 'run-1' }));
  });
  try {
    await handle(line('run-1', 'task.run', { taskId, inputs: {} }));
    await cancelSent;
    const first = response(messages, 'run-1').data;
    assert.equal(first.status, 'cancelled');
    const before = await readFile(first.recordPath, 'utf8');

    await handle(line('plan-1', 'task.resumePlan', { taskId, runId: first.runId }));
    assert.deepEqual(response(messages, 'plan-1').data, { taskId, runId: first.runId, reuse: ['summarize'], rerun: STEPS.slice(1), blocked: [], canExclude: [] });
    assert.deepEqual(events(messages, 'plan-1'), []);

    await handle(line('resume-1', 'task.resume', { taskId, runId: first.runId }));
    assert.deepEqual(events(messages, 'resume-1'), ['summarize:Completed:reused', ...STEPS.slice(1).flatMap(id => [`${id}:Running`, `${id}:Completed`])]);
    const sent = messages.filter(m => m.type === 'event' && m.requestId === 'resume-1') as any[];
    const data = response(messages, 'resume-1').data;
    // sequence counts the events sent, and every event carries the new run ID.
    assert.deepEqual(sent.map(m => m.sequence), sent.map((_, i) => i + 1));
    assert.ok(sent.every(m => m.runId === data.runId));
    // Same response fields as task.run; the screen's validateRun accepts it unchanged.
    assert.deepEqual(Object.keys(data).sort(), Object.keys(first).sort());
    assert.notEqual(data.runId, first.runId);
    assert.equal(data.status, 'completed');
    assert.equal((await validateRun(data, taskId, 'demo')).kind, 'completed');
    const record = await readJson(data.recordPath);
    assert.equal(record.resumed_from, first.runId); assert.equal(record.reused_steps, 1);
    assert.deepEqual(record.resume, { kind: 'resume' });
    assert.deepEqual(record.node_runs[0].reused_from, { run_id: first.runId, step_index: 0 });
    assert.deepEqual(record.node_runs[0].attempts.map((a: any) => a.cause), ['reused']);
    // The original record is left as it was.
    assert.equal(await readFile(first.recordPath, 'utf8'), before);
  } finally { store.close(); }
}));

test('실패한 실행을 이어하면 실패한 단계부터만 다시 돈다 (sidecar와 한 번 실행 경로가 같은 결과)', async () => withRoot(async root => {
  const { taskId } = await plan(root);
  const failed = await original(root, taskId, { fail: 'recommend' });
  assert.equal(failed.result?.status, 'failed');
  const { store, messages, handle } = service(root);
  try {
    await handle(line('plan-1', 'task.resumePlan', { taskId, runId: failed.id }));
    assert.deepEqual(response(messages, 'plan-1').data, { taskId, runId: failed.id, reuse: ['summarize', 'compare'], rerun: ['recommend', 'write', 'review'], blocked: [], canExclude: [{ node: 'recommend', ok: false, reason: 'final_review_blocked' }] });
    await handle(line('resume-1', 'task.resume', { taskId, runId: failed.id }));
    assert.deepEqual(events(messages, 'resume-1'), ['summarize:Completed:reused', 'compare:Completed:reused',
      ...['recommend', 'write', 'review'].flatMap(id => [`${id}:Running`, `${id}:Completed`])]);
    const viaSidecar = response(messages, 'resume-1').data;
    assert.equal(viaSidecar.status, 'completed');
    // A failed step runs again numbered after its failed attempt.
    const record = await readJson(viaSidecar.recordPath);
    assert.deepEqual(record.node_runs.find((r: any) => r.node_id === 'recommend').attempts.map((a: any) => `${a.sequence}:${a.cause}`), ['2:initial']);
    // The one-shot path (agent_task → desktop-cli, action resume) uses the same function and gives the same fields.
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/task/desktop-cli.ts'], { cwd, encoding: 'utf8', timeout: 20000,
      input: JSON.stringify({ action: 'resume', taskId, runId: failed.id }), env: { PATH: process.env.PATH, AGENT_DESKTOP_TASKS_DIR: root } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const oneShot = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(oneShot).sort(), Object.keys(viaSidecar).sort());
    assert.equal(oneShot.status, 'completed'); assert.equal(oneShot.markdown, viaSidecar.markdown);
    assert.equal((await readJson(oneShot.recordPath)).resumed_from, failed.id);
    assert.equal((await validateRun(oneShot, taskId, 'demo')).kind, 'completed');
  } finally { store.close(); }
}));

test('저장 N번째 뒤 프로세스가 죽어 running으로 남은 기록: recoverInterrupted 없이는 거부, 있으면 이어짐', async () => withRoot(async root => {
  const { taskId } = await plan(root);
  const total = (await original(root, taskId)).saves;
  assert.ok(total >= STEPS.length);
  // Every save point except the last (which already records the end of the run).
  for (let n = 1; n < total; n++) {
    const died = await original(root, taskId, { dieAfter: n });
    const left = await readJson(died.path);
    assert.equal(left.status, 'running', `save ${n}`);
    const done = left.steps.map((s: any) => s.node_id);
    const { store, messages, handle } = service(root);
    try {
      await handle(line(`plan-${n}`, 'task.resumePlan', { taskId, runId: died.id }));
      await handle(line(`refuse-${n}`, 'task.resume', { taskId, runId: died.id }));
      for (const id of [`plan-${n}`, `refuse-${n}`]) {
        const error = response(messages, id).error;
        assert.equal(error.code, 'OPERATION_FAILED'); assert.match(error.message, /recoverInterrupted/);
      }
      assert.deepEqual(events(messages, `refuse-${n}`), []);
      await handle(line(`plan2-${n}`, 'task.resumePlan', { taskId, runId: died.id, recoverInterrupted: true }));
      assert.deepEqual(response(messages, `plan2-${n}`).data.reuse, done);
      await handle(line(`resume-${n}`, 'task.resume', { taskId, runId: died.id, recoverInterrupted: true }));
      const data = response(messages, `resume-${n}`).data;
      assert.equal(data.status, 'completed', `save ${n}`);
      // Steps saved before the "death" are reused, never called again; a step that was running starts over.
      const sent = events(messages, `resume-${n}`);
      assert.deepEqual(sent.filter(e => e.endsWith(':reused')), done.map((id: string) => `${id}:Completed:reused`));
      assert.deepEqual(sent.filter(e => e.endsWith(':Running')).map(e => e.split(':')[0]), STEPS.filter(id => !done.includes(id)));
      const record = await readJson(data.recordPath);
      assert.deepEqual(record.resume, { kind: 'resume', recovered_interrupted: true });
      assert.equal(record.reused_steps, done.length);
    } finally { store.close(); }
  }
}));

test('sidecar 프로세스: ready.methods에 새 메서드, 중단된 기록을 이어한다', async () => withRoot(async root => {
  const { taskId } = await plan(root);
  const died = await original(root, taskId, { dieAfter: 3 });
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/ipc/sidecar.ts'], { cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, AGENT_DESKTOP_TASKS_DIR: root, AGENT_RUNTIME_DB: join(root, 'runtime.sqlite') } });
  const lines: any[] = [];
  const closed = new Promise<number | null>(resolve => child.on('close', resolve));
  const timer = setTimeout(() => child.kill(), 20000);
  for await (const text of createInterface({ input: child.stdout })) {
    const message = JSON.parse(text); lines.push(message);
    if (message.type === 'ready') {
      assert.ok(message.methods.includes('task.resume') && message.methods.includes('task.resumePlan'));
      child.stdin.write(line('resume-1', 'task.resume', { taskId, runId: died.id, recoverInterrupted: true }) + '\n');
    }
    if (message.type === 'response') child.stdin.end();
  }
  clearTimeout(timer);
  assert.equal(await closed, 0);
  const reply = lines.find(m => m.type === 'response');
  assert.equal(reply.ok, true, JSON.stringify(reply.error)); assert.equal(reply.data.status, 'completed');
  assert.ok(lines.some(m => m.type === 'event' && m.reused === true));
  assert.equal((await validateRun(reply.data, taskId, 'demo')).kind, 'completed');
}));

test('task.resume·task.resumePlan 오류: 없는 계획·실행, 끝난 실행, 손상된 기록, 아직 받지 않는 params, BUSY', async () => withRoot(async root => {
  const { taskId } = await plan(root);
  const other = await plan(root);
  const failed = await original(root, taskId, { fail: 'compare' });
  const done = await original(root, taskId);
  let busy: Promise<void> | undefined;
  const { store, messages, handle } = service(root, (m, h) => {
    if (m.type === 'event' && m.requestId === 'run-1' && !busy) busy = h(line('busy', 'task.resume', { taskId, runId: failed.id }));
  });
  try {
    for (const method of ['task.resume', 'task.resumePlan']) {
      const m = method.replace('.', '_');
      await handle(line(`${m}-task`, method, { taskId: MISSING, runId: failed.id }));
      assert.equal(response(messages, `${m}-task`).error.code, 'TASK_NOT_FOUND');
      await handle(line(`${m}-run`, method, { taskId, runId: MISSING }));
      assert.deepEqual(response(messages, `${m}-run`).error, { code: 'RUN_NOT_FOUND', message: '실행 ID를 찾을 수 없습니다.' });
      // A run of another plan is not found under this one.
      await handle(line(`${m}-other`, method, { taskId: other.taskId, runId: failed.id }));
      assert.equal(response(messages, `${m}-other`).error.code, 'RUN_NOT_FOUND');
      await handle(line(`${m}-done`, method, { taskId, runId: done.id }));
      assert.equal(response(messages, `${m}-done`).error.code, 'OPERATION_FAILED');
      // from (KAN-47) and exclude (KAN-49) are checked in their own test files. Here: excluding the failed step of a
      // sequential plan leaves the review without input, so it is refused before any call.
      await handle(line(`${m}-exclude`, method, { taskId, runId: failed.id, exclude: ['compare'] }));
      assert.equal(response(messages, `${m}-exclude`).error.code, 'OPERATION_FAILED');
    }
    // A damaged record (steps out of completion order) is refused before any step runs.
    const damaged = await readJson(done.path);
    damaged.status = 'failed'; damaged.steps.reverse();
    await writeFile(done.path, JSON.stringify(damaged));
    await handle(line('damaged', 'task.resume', { taskId, runId: done.id }));
    assert.equal(response(messages, 'damaged').error.code, 'OPERATION_FAILED');
    assert.deepEqual(events(messages, 'damaged'), []);
    await handle(line('run-1', 'task.run', { taskId, inputs: {} }));
    await busy;
    assert.equal(response(messages, 'busy').error.code, 'BUSY');
    // The plan works while nothing runs, and it never calls a model.
    await handle(line('plan-ok', 'task.resumePlan', { taskId, runId: failed.id }));
    assert.deepEqual(response(messages, 'plan-ok').data.reuse, ['summarize']);
  } finally { store.close(); }
}));

test('KAN-56: 다시 읽을 수 없는 execution.json은 OPERATION_FAILED, 다른 실행 ID의 기록만 RUN_NOT_FOUND (두 메서드·한 번 실행 경로)', async () => withRoot(async root => {
  const { store, messages, handle } = service(root);
  try {
    const { taskId } = await plan(root);
    const runId = '11111111-1111-4111-8111-111111111111', dir = join(root, taskId, 'runs', runId);
    await mkdir(dir, { recursive: true });
    const cases: [string, string, string][] = [
      ['truncated', `{"id":"${runId}","status":`, 'OPERATION_FAILED'],
      ['null', 'null', 'OPERATION_FAILED'],
      ['empty', '{}', 'OPERATION_FAILED'],
      ['number', '123', 'OPERATION_FAILED'],
      ['array', '[]', 'OPERATION_FAILED'],
      ['id-number', '{"id":5,"status":"failed"}', 'OPERATION_FAILED'],
      ['other-run', JSON.stringify({ id: MISSING, status: 'failed' }), 'RUN_NOT_FOUND'],
    ];
    for (const [name, text, code] of cases) {
      await writeFile(join(dir, 'execution.json'), text);
      for (const method of ['task.resume', 'task.resumePlan']) {
        const id = `${name}-${method.replace('.', '_')}`;
        await handle(line(id, method, { taskId, runId }));
        assert.equal(response(messages, id)?.error?.code, code, id);
        assert.deepEqual(events(messages, id), [], id);
      }
      // The one-shot path uses the same function: a damaged record is the same resume error, not a parse error.
      await assert.rejects(desktopTask({ action: 'resume', taskId, runId }, { root, env: {} }), (e: unknown) =>
        (e as Error).constructor.name === (code === 'RUN_NOT_FOUND' ? 'RunNotFoundError' : 'ResumeError'), name);
    }
    assert.match(response(messages, 'null-task_resume').error.message, /재개할 수 없는 기록/);
  } finally { store.close(); }
}));

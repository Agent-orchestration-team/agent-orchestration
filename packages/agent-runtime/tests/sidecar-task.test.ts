import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createService } from '../src/ipc/service.js';
import { MAX_FRAME_BYTES } from '../src/ipc/framing.js';
import type { Message } from '../src/ipc/protocol.js';
import { SqliteWorkflowStore } from '../src/workflow/sqlite-store.js';
import { desktopTask, desktopDemoProvider } from '../src/task/desktop.js';
import { executeDraft, type StepCall } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const line = (requestId: string, method: string, params: unknown) => JSON.stringify({ protocolVersion: 1, requestId, method, params });
// The screen's own response check, read only. A variable path keeps it out of this package's type check.
const screenRun = fileURLToPath(new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url));
const validateRun = async (value: unknown, taskId: string, mode: 'demo' | 'live') => (await import(screenRun)).validateRun(value, taskId, mode);
// Demo work steps of desktopDemoProvider, in execution order.
const STEPS = ['summarize', 'compare', 'recommend', 'write', 'review'];

async function withRoot(fn: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'sidecar-task-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
function service(root: string) {
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  const handle = createService(store, m => messages.push(m), { env: {} }, { root });
  return { store, messages, handle };
}
const events = (messages: Message[], requestId: string) =>
  messages.filter(m => m.type === 'event' && m.requestId === requestId).map(m => m.type === 'event' ? `${m.stepId}:${m.status}` : '');
const response = (messages: Message[], requestId: string) => messages.find(m => m.type === 'response' && m.requestId === requestId);
// A demo plan whose input node asks for two more text inputs (both required, both read by the review).
async function planWithInputs(root: string) {
  const fixture = desktopDemoProvider();
  return desktopTask({ action: 'plan', request: '자료를 설명해줘', mode: 'demo' }, { root, env: {}, provider: { ...fixture, async generate(call) {
    const r = await fixture.generate(call); const v = r.value as any;
    const review = v.workflow.nodes.find((n: any) => n.task?.kind === 'final_review');
    for (const name of ['source', 'notes']) {
      v.workflow.nodes.find((n: any) => n.type === 'input').output_ports.push({ name, type: 'text', description: '원문', required: true, fields: [] });
      review.input_ports.push({ name: `${name}_in`, type: 'text', description: '원문', required: true, fields: [] });
      v.workflow.edges.push({ source_node: 'input', source_port: name, target_node: review.id, target_port: `${name}_in` });
    }
    return r;
  } } });
}

test('task.run은 ready.methods에 있고, 앱 계획을 실행하며 노드 이벤트와 agent_task 실행 응답을 보낸다', async () => withRoot(async root => {
  const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  const { store, messages, handle } = service(root);
  try {
    await handle(line('task-1', 'task.run', { taskId: plan.taskId, inputs: {} }));
    assert.deepEqual(events(messages, 'task-1'), STEPS.flatMap(id => [`${id}:Running`, `${id}:Completed`]));
    const reply = response(messages, 'task-1');
    assert.ok(reply?.type === 'response' && reply.ok);
    const data = (reply as any).data;
    assert.equal(data.status, 'completed'); assert.equal(data.mode, 'demo'); assert.equal(data.taskId, plan.taskId);
    // Every event carries the run ID of the final response, next to the unchanged fields.
    const sent = messages.filter(m => m.type === 'event');
    assert.ok(sent.every(m => m.type === 'event' && m.runId === data.runId && m.event === 'step.status' && m.requestId === 'task-1'));
    // The same fields as a direct desktop run, and the screen's validateRun accepts it unchanged.
    const direct = await desktopTask({ action: 'run', taskId: plan.taskId, inputs: {} }, { root, env: {} });
    assert.deepEqual(Object.keys(data).sort(), Object.keys(direct).sort());
    assert.equal((await validateRun(data, plan.taskId, 'demo')).kind, 'completed');
    // Stored in desktop-tasks exactly as agent_task does, so workspace_query reads the same files.
    const runDir = join(root, plan.taskId, 'runs', data.runId);
    assert.deepEqual((await readdir(runDir)).sort(), (await readdir(join(root, plan.taskId, 'runs', direct.runId))).sort());
    assert.equal(JSON.parse(await readFile(join(runDir, 'execution.json'), 'utf8')).status, 'completed');
    // Every event is sent before the final response.
    assert.equal(messages.at(-1)?.type, 'response');
  } finally { store.close(); }
}));

test('task.run은 run.cancel로 멈추고 cancelled 기록과 Cancelled·Skipped 이벤트를 남긴다', async () => withRoot(async root => {
  const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  let cancelSent: Promise<void> | undefined;
  const handle = createService(store, m => {
    messages.push(m);
    // Cancel as soon as the first step starts.
    if (m.type === 'event' && m.status === 'Running' && !cancelSent) cancelSent = handle(line('cancel-1', 'run.cancel', { targetRequestId: 'task-1' }));
  }, { env: {} }, { root });
  try {
    await handle(line('task-1', 'task.run', { taskId: plan.taskId, inputs: {} }));
    await cancelSent;
    assert.deepEqual((response(messages, 'cancel-1') as any).data, { targetRequestId: 'task-1', accepted: true });
    assert.deepEqual(events(messages, 'task-1'), ['summarize:Running', 'summarize:Cancelled', ...STEPS.slice(1).map(id => `${id}:Skipped`)]);
    const data = (response(messages, 'task-1') as any).data;
    assert.equal(data.status, 'cancelled'); assert.equal(data.error, 'CANCELLED_OR_TIMEOUT'); assert.equal(data.markdown, '');
    assert.equal(JSON.parse(await readFile(data.recordPath, 'utf8')).status, 'cancelled');
    assert.equal((await validateRun(data, plan.taskId, 'demo')).kind, 'failed');
  } finally { store.close(); }
}));

test('준비 검사에서 막히는 계획은 task.run으로도 단계를 실행하지 않는다', async () => withRoot(async root => {
  const plan = await planWithInputs(root);
  const { store, messages, handle } = service(root);
  try {
    await handle(line('task-1', 'task.run', { taskId: plan.taskId, inputs: {} }));
    assert.deepEqual(events(messages, 'task-1'), []);
    const data = (response(messages, 'task-1') as any).data;
    assert.equal(data.status, 'failed'); assert.equal(data.error, 'MISSING_INPUT');
    assert.equal((await validateRun(data, plan.taskId, 'demo')).kind, 'blocked');
  } finally { store.close(); }
}));

test('task.run 오류: 없는 계획, 형식 오류, 실행 중 BUSY', async () => withRoot(async root => {
  const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  const store = new SqliteWorkflowStore(':memory:'), messages: Message[] = [];
  let busy: Promise<void> | undefined;
  const handle = createService(store, m => {
    messages.push(m);
    if (m.type === 'event' && !busy) busy = handle(line('task-2', 'task.run', { taskId: plan.taskId, inputs: {} }));
  }, { env: {} }, { root });
  try {
    await handle(line('missing', 'task.run', { taskId: '00000000-0000-4000-8000-000000000000', inputs: {} }));
    assert.deepEqual((response(messages, 'missing') as any).error, { code: 'TASK_NOT_FOUND', message: '계획 ID를 찾을 수 없습니다.' });
    await handle(line('bad', 'task.run', { taskId: plan.taskId, inputs: { x: '가'.repeat(20001) } }));
    assert.equal((response(messages, 'bad') as any).error.code, 'INVALID_REQUEST');
    await handle(line('override', 'task.run', { taskId: plan.taskId, inputs: { user_request: '덮어쓰기' } }));
    assert.equal((response(messages, 'override') as any).error.code, 'OPERATION_FAILED');
    await handle(line('task-1', 'task.run', { taskId: plan.taskId, inputs: {} }));
    await busy;
    assert.equal((response(messages, 'task-2') as any).error.code, 'BUSY');
    assert.equal((response(messages, 'task-1') as any).data.status, 'completed');
  } finally { store.close(); }
}));

test('task.run 저장 실패는 SAVE_ERROR', async () => withRoot(async root => {
  const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
  await writeFile(join(root, plan.taskId, 'runs'), 'not a folder');
  const { store, messages, handle } = service(root);
  try {
    await handle(line('task-1', 'task.run', { taskId: plan.taskId, inputs: {} }));
    const error = (response(messages, 'task-1') as any).error;
    assert.equal(error.code, 'SAVE_ERROR'); assert.match(error.message, /저장/);
  } finally { store.close(); }
}));

test('자동 수정 중인 검토는 Completed, 작성·검토 노드가 다시 Running으로 돈다', async () => {
  const seen: string[] = [];
  let reviews = 0;
  const call: StepCall = async raw => {
    const p = JSON.parse(raw), review = p.task.kind === 'final_review';
    const again = review && ++reviews === 1;
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '결과'])), verdict: review ? (again ? 'needs_revision' : 'pass') : null, issues: again ? ['근거 부족'] : [] });
  };
  const inputs = { proposals: '원본 A', requirements: '첨부 자료만 사용' };
  const r = await executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, inputs, call, new AbortController().signal, {}, { onStep: e => seen.push(`${e.stepId}:${e.status}`) });
  assert.equal(r.status, 'completed');
  assert.deepEqual(seen.slice(-6), ['review:Running', 'review:Completed', 'write:Running', 'write:Completed', 'review:Running', 'review:Completed']);
  assert.ok(!seen.some(s => s.endsWith(':Attention')));
});

test('수정 한도를 넘어 needs_review로 끝날 때만 검토가 Attention', async () => {
  const tail: string[] = [], ids = new Set<string>();
  const stuck = await executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, { proposals: '원본 A', requirements: '조건' }, async raw => {
    const p = JSON.parse(raw), review = p.task.kind === 'final_review';
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, '결과'])), verdict: review ? 'needs_revision' : null, issues: review ? ['근거 부족'] : [] });
  }, new AbortController().signal, { maxRevisions: 1 }, { onStep: e => { tail.push(`${e.stepId}:${e.status}`); ids.add(e.runId); } });
  assert.equal(stuck.status, 'needs_review');
  assert.deepEqual(tail.slice(-6), ['review:Running', 'review:Completed', 'write:Running', 'write:Completed', 'review:Running', 'review:Attention']);
  assert.equal(tail.filter(s => s.endsWith(':Attention')).length, 1);
  assert.deepEqual([...ids], [stuck.id]);
});

test('실패한 단계는 Failed, 뒤 단계는 Skipped', async () => {
  const seen: string[] = [];
  const r = await executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, { proposals: '원본', requirements: '조건' },
    async () => 'not json', new AbortController().signal, {}, { onStep: e => seen.push(`${e.stepId}:${e.status}`) });
  assert.equal(r.status, 'failed');
  assert.deepEqual(seen, ['summarize:Running', 'summarize:Failed', 'compare:Skipped', 'recommend:Skipped', 'write:Skipped', 'review:Skipped']);
});

test('sidecar 프로세스: 65,536바이트를 넘는 task.run 한 줄(입력 20,000자 + 6,000자)을 받아 Demo 실행한다', async () => withRoot(async root => {
  const plan = await planWithInputs(root);
  const request = line('big-1', 'task.run', { taskId: plan.taskId, inputs: { source: '가'.repeat(20000), notes: '나'.repeat(6000) } });
  // Both reach the review; 26,000 characters stay inside the 40,000-character step context.
  assert.ok(Buffer.byteLength(request) > 65536 && Buffer.byteLength(request) < MAX_FRAME_BYTES);
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/ipc/sidecar.ts'], { cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, AGENT_DESKTOP_TASKS_DIR: root, AGENT_RUNTIME_DB: join(root, 'runtime.sqlite') } });
  const lines: any[] = [];
  const closed = new Promise<number | null>(resolve => child.on('close', resolve));
  const timer = setTimeout(() => child.kill(), 20000);
  for await (const text of createInterface({ input: child.stdout })) {
    const message = JSON.parse(text); lines.push(message);
    if (message.type === 'ready') { assert.ok(message.methods.includes('task.run')); child.stdin.write(request + '\n'); }
    if (message.type === 'response') child.stdin.end();
  }
  clearTimeout(timer);
  assert.equal(await closed, 0);
  const reply = lines.find(m => m.type === 'response');
  assert.equal(reply.ok, true, JSON.stringify(reply.error)); assert.equal(reply.data.status, 'completed');
  assert.equal(lines.filter(m => m.type === 'event').length, STEPS.length * 2);
  assert.equal((await validateRun(reply.data, plan.taskId, 'demo')).kind, 'completed');
}));

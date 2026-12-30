import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeDraft, nodeRunsOf, type ExecutionRecord, type StepCall } from '../src/execution/run.js';
import { resumeExecution } from '../src/execution/resume.js';
import { runUsage } from '../src/execution/usage.js';
import { desktopTask, desktopDemoProvider } from '../src/task/desktop.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { ProviderError, type Usage } from '../src/types.js';
for (const k of ['LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING_V2', 'LANGSMITH_TRACING', 'LANGCHAIN_TRACING']) process.env[k] = '';

// KAN-106: the tokens of each attempt in execution.json. Fixed replies only: no model is called.
const saved = { outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() };
const INPUTS = { proposals: '원본 A 제안', requirements: '첨부 자료만 사용' };
const WORK = ['summarize', 'compare', 'recommend', 'write', 'review'];
const tokens = (input: number, output: number): Usage => ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
const text = (p: any, verdict = 'pass') => JSON.stringify({
  outputs: Object.fromEntries(p.output_ports.map((x: any) => [x.name, `${p.node.id} 결과`])),
  verdict: p.task.kind === 'final_review' ? verdict : null, issues: p.task.kind === 'final_review' && verdict !== 'pass' ? ['고칠 점'] : [] });
type Reply = Awaited<ReturnType<StepCall>>;
/** Runs the plan one step at a time. reply answers the nth call (from 1) of a node. */
function run(reply: (p: any, nth: number) => Reply, options: { signal?: AbortSignal; inputs?: Record<string, string> } = {}, saves: ExecutionRecord[] = []) {
  const count = new Map<string, number>();
  return executeDraft(saved, options.inputs ?? INPUTS, async prompt => {
    const p = JSON.parse(prompt), nth = (count.get(p.node.id) ?? 0) + 1;
    count.set(p.node.id, nth);
    return reply(p, nth);
  }, options.signal ?? new AbortController().signal, { concurrency: 1, retryDelayMs: 0 }, { checkpoint: async r => { saves.push(r); } });
}
const attempts = (r: ExecutionRecord, id: string) => r.node_runs!.find(n => n.node_id === id)!.attempts;
const usages = (r: ExecutionRecord, id: string) => attempts(r, id).map(a => a.usage);
const http = (status: number) => new ProviderError('http', `API HTTP ${status}`, { status });

/** A live run of the app's path (desktopTask → runModel → OpenAI adapter) against fixed HTTP replies. */
async function live(respond: (p: any) => object) {
  const root = await mkdtemp(join(tmpdir(), 'run-usage-')), real = globalThis.fetch;
  globalThis.fetch = async (_url, init) => Response.json(respond(JSON.parse(JSON.parse(String(init!.body)).input)));
  try {
    const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'live' }, { root, env: {}, provider: desktopDemoProvider() });
    const result = await desktopTask({ action: 'run', taskId: plan.taskId, inputs: {} },
      { root, env: { WORKFLOW_PROVIDER: 'openai', OPENAI_API_KEY: 'test-only', OPENAI_MODEL: 'test-model', AGENT_RUN_CONCURRENCY: '1' } });
    return JSON.parse(await readFile(result.recordPath, 'utf8')) as ExecutionRecord;
  } finally { globalThis.fetch = real; await rm(root, { recursive: true, force: true }); }
}
const openai = (p: any, extra: object = {}) => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: text(p) }] }], ...extra });

test('앱의 실제 연결 경로: 모의 HTTP 응답의 입력·출력·합계 토큰이 저장된 기록의 그 시도에 남는다', async () => {
  const record = await live(p => openai(p, { usage: tokens(10 + WORK.indexOf(p.node.id), 5) }));
  assert.equal(record.status, 'completed');
  for (const [i, id] of WORK.entries()) assert.deepEqual(usages(record, id), [tokens(10 + i, 5)], id);
  assert.deepEqual(runUsage(record), { usage: tokens(60, 25), usage_complete: true });
});

test('앱의 실제 연결 경로: 끊긴 답은 실패한 시도에 토큰이 남고, 사용량이 없는 답은 0이 아니라 null이다', async () => {
  const cut = await live(p => p.node.id === 'compare' ? { status: 'incomplete', output: [], usage: tokens(7, 100) } : openai(p, { usage: tokens(1, 1) }));
  assert.equal(cut.error, 'MODEL_INCOMPLETE');
  assert.equal(attempts(cut, 'compare')[0]!.status, 'failed');
  assert.deepEqual(usages(cut, 'compare'), [tokens(7, 100)]);
  const silent = await live(p => openai(p));
  assert.equal(silent.status, 'completed');
  for (const id of WORK) assert.deepEqual(usages(silent, id), [null], id);
  assert.deepEqual(runUsage(silent), { usage: tokens(0, 0), usage_complete: false });
});

test('자동 수정과 연결 오류 재시도: 시도마다 자기 토큰만 따로 남는다', async () => {
  const saves: ExecutionRecord[] = [];
  const record = await run((p, nth) => {
    if (p.node.id === 'compare' && nth === 1) throw http(503);
    return { text: text(p, p.node.id === 'review' && nth === 1 ? 'needs_revision' : 'pass'), usage: tokens(10 * nth, nth) };
  }, {}, saves);
  assert.equal(record.status, 'completed');
  assert.deepEqual(attempts(record, 'compare').map(a => `${a.cause}:${a.status}`), ['initial:failed', 'retry:completed']);
  assert.deepEqual(usages(record, 'compare'), [null, tokens(20, 2)]);
  for (const id of ['write', 'review']) {
    assert.deepEqual(attempts(record, id).map(a => a.cause), ['initial', 'revision']);
    assert.deepEqual(usages(record, id), [tokens(10, 1), tokens(20, 2)], id);
  }
  // summarize 11, compare 22, recommend 11, write and review 11 + 22 each; the 503 told nothing.
  assert.deepEqual(runUsage(record), { usage: tokens(100, 10), usage_complete: false });
  // The failed attempt is already saved with its value before the retry is called.
  assert.ok(saves.some(s => attempts(s, 'compare').length === 2 && attempts(s, 'compare')[1]!.status === 'running' && attempts(s, 'compare')[0]!.usage === null));
  assert.deepEqual(saves.at(-1), record);
});

test('실패한 시도: 형식이 틀린 답, 끊긴 답, 거절된 답도 공급자가 알려 준 토큰이 남는다', async () => {
  const bad: Record<string, () => Reply> = {
    MODEL_INVALID_JSON: () => ({ text: 'not json', usage: tokens(3, 4) }),
    MODEL_OUTPUT_SCHEMA_INVALID: () => ({ text: '{"outputs":{},"verdict":null,"issues":[]}', usage: tokens(3, 4) }),
    MODEL_INCOMPLETE: () => { throw new ProviderError('incomplete', '끊김', { usage: tokens(3, 4) }); },
    MODEL_REFUSAL: () => { throw new ProviderError('refused', '거절', { usage: tokens(3, 4) }); },
  };
  for (const [code, reply] of Object.entries(bad)) {
    const record = await run(p => p.node.id === 'summarize' ? reply() : { text: text(p), usage: tokens(1, 1) });
    assert.equal(record.error, code);
    assert.deepEqual(usages(record, 'summarize'), [tokens(3, 4)], code);
    assert.deepEqual(runUsage(record), { usage: tokens(3, 4), usage_complete: true }, code);
  }
});

test('취소: 답이 온 뒤 멈춘 시도는 토큰이 남고, 호출 중에 끊긴 시도는 null이다', async () => {
  const after = new AbortController();
  const answered = await run(p => { after.abort(); return { text: text(p), usage: tokens(3, 4) }; }, { signal: after.signal });
  assert.equal(attempts(answered, 'summarize')[0]!.status, 'cancelled');
  assert.deepEqual(usages(answered, 'summarize'), [tokens(3, 4)]);
  const during = new AbortController();
  const cut = await run(() => { during.abort(); throw new ProviderError('cancelled', '취소'); }, { signal: during.signal });
  assert.deepEqual(usages(cut, 'summarize'), [null]);
  assert.equal(runUsage(cut).usage_complete, false);
});

test('이어한 실행: 재사용한 시도에는 토큰이 없고, 합은 이 실행이 새로 부른 것만 센다', async () => {
  const old = await run((p, nth) => p.node.id === 'write' ? { text: 'not json', usage: tokens(5, 5) } : { text: text(p), usage: tokens(100, nth) });
  assert.equal(old.status, 'failed');
  assert.deepEqual(runUsage(old), { usage: tokens(305, 8), usage_complete: true });
  const before = structuredClone(old), saves: ExecutionRecord[] = [];
  const next = await resumeExecution(old, async prompt => ({ text: text(JSON.parse(prompt)), usage: tokens(2, 1) }), new AbortController().signal,
    { checkpoint: async r => { saves.push(r); } }, { concurrency: 1 });
  assert.equal(next.status, 'completed');
  for (const id of ['summarize', 'compare', 'recommend']) {
    assert.deepEqual(attempts(next, id).map(a => a.cause), ['reused']);
    for (const r of [...saves, next]) for (const a of attempts(r, id)) assert.ok(!('usage' in a), id);
  }
  assert.deepEqual(usages(next, 'write'), [tokens(2, 1)]);
  assert.deepEqual(runUsage(next), { usage: tokens(4, 2), usage_complete: true });
  assert.deepEqual(old, before, '원래 기록은 바뀌지 않는다');
});

test('이어하기를 시작하기 전에 취소한 기록: 부르지 않은 모델의 사용량을 적지 않는다', async () => {
  const old = await run(p => p.node.id === 'write' ? { text: 'not json', usage: tokens(5, 5) } : { text: text(p), usage: tokens(1, 1) });
  const ac = new AbortController();
  const next = await resumeExecution(old, async () => { throw new Error('no call'); }, ac.signal, { beforeRun: async () => { ac.abort(); } });
  assert.ok(next.node_runs!.flatMap(r => r.attempts).length > 0);
  for (const a of next.node_runs!.flatMap(r => r.attempts)) assert.ok(!('usage' in a));
});

test('합계: 모델을 부르기 전에 실패한 시도는 모르는 시도로 세지 않고, 끝나지 않은 시도는 모르는 시도다', async () => {
  const saves: ExecutionRecord[] = [];
  // review gets the original source and the draft: together over the context limit, so it fails before its call.
  const record = await run(p => ({ text: p.node.id === 'write' ? JSON.stringify({ outputs: { [p.output_ports[0].name]: '가'.repeat(20000) }, verdict: null, issues: [] }) : text(p), usage: tokens(1, 1) }),
    { inputs: { ...INPUTS, proposals: '원'.repeat(19000) } }, saves);
  assert.equal(record.error, 'CONTEXT_LIMIT');
  const [review] = attempts(record, 'review');
  assert.equal(review!.status, 'failed');
  assert.ok(!('usage' in review!));
  assert.deepEqual(runUsage(record), { usage: tokens(4, 4), usage_complete: true });
  // A record left while a call was under way (the process ended there) cannot say what that call used.
  const left = saves.find(s => attempts(s, 'compare').some(a => a.status === 'running'))!;
  assert.deepEqual(runUsage(left), { usage: tokens(1, 1), usage_complete: false });
});

test('Demo 실행과 예전 기록: 사용량 필드 없이 열리고 이어지며, 합은 알 수 없음으로 읽힌다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'run-usage-'));
  try {
    const plan = await desktopTask({ action: 'plan', request: '개념을 설명해줘', mode: 'demo' }, { root, env: {} });
    const result = await desktopTask({ action: 'run', taskId: plan.taskId, inputs: {} }, { root, env: {} });
    assert.equal(result.status, 'completed');
    assert.ok(!(await readFile(result.recordPath, 'utf8')).includes('"usage"'));
  } finally { await rm(root, { recursive: true, force: true }); }

  // Records made before KAN-106 (attempts without the field) and before KAN-29 (no node_runs).
  const old = await run(p => p.node.id === 'write' ? 'not json' : text(p));
  assert.ok(old.node_runs!.flatMap(r => r.attempts).every(a => !('usage' in a)));
  const older = structuredClone(old);
  delete older.node_runs; delete older.record_version;
  assert.equal(nodeRunsOf(older).length, WORK.length);
  for (const record of [old, older]) {
    assert.deepEqual(runUsage(record), { usage: tokens(0, 0), usage_complete: false });
    const next = await resumeExecution(record, async prompt => ({ text: text(JSON.parse(prompt)), usage: tokens(2, 1) }), new AbortController().signal);
    assert.equal(next.status, 'completed');
    assert.equal(next.reused_steps, 3);
    assert.deepEqual(runUsage(next), { usage: tokens(4, 2), usage_complete: true });
  }
});

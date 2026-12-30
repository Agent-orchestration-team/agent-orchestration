import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { BudgetStoppedError, Ledger, maxInputTokens } from '../src/evaluation/budget.js';
import { compareReports } from '../src/evaluation/compare.js';
import { evaluateSuite, fixtureProvider, MAX_CASE_CRITERIA, MAX_CRITERION_CHARS, score, SuiteSchema, type EvaluationCase, type SavedEvaluation } from '../src/evaluation/generator.js';
import { BASES, checkJudge, checkPlan, checkRequest, judgeCheckMarkdown, judgeCheckPassed } from '../src/evaluation/judge-check.js';
import { fixtureJudge, JUDGE_MAX_OUTPUT_TOKENS, MAX_REASON_CHARS, type Judge, type Verdict } from '../src/evaluation/judge.js';
import { attachedText, bundleIdentity, materialsOf, placeMaterials, ResultBundleSchema, type InputPort, type ResultBundle } from '../src/evaluation/materials.js';
import { parseJudgeCheckOptions, parseResultOptions, UsageError } from '../src/evaluation/options.js';
import { checkResult, RESULT_CHECK, RESULT_DEFECTS, resultCheckBases, type ResultDefect } from '../src/evaluation/result-check.js';
import { compareResults, resultComparisonMarkdown } from '../src/evaluation/result-compare.js';
import { MAX_PARTS, RESULT_CRITERIA, resultJudgeTask, resultParts } from '../src/evaluation/result-judge.js';
import { resultMarkdown } from '../src/evaluation/result-report.js';
import { evaluateResults, MAX_RUNS, planRuns, type ResultSettings, type ResultStore, type ResultSummary } from '../src/evaluation/results.js';
import { APP_RUN_LIMIT_MS, createRunner, fixtureRunner, type Runner } from '../src/evaluation/runner.js';
import { loadEvaluation, MAX_REPORT_BYTES } from '../src/evaluation/saved.js';
import type { ExecutionRecord } from '../src/execution/run.js';
import { generateWorkflow, type GenerationRecord } from '../src/generator/generate.js';
import type { DraftResponse } from '../src/generator/schema.js';
import { desktopTask } from '../src/task/desktop.js';
import { ProviderError, type ModelRequest, type Usage } from '../src/types.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const casesFile = resolve(root, 'examples/generator/evaluation-cases.json'), bundleFile = resolve(root, 'examples/generator/result-cases.json');
const suite = SuiteSchema.parse(JSON.parse(await readFile(casesFile, 'utf8'))), prepared = ResultBundleSchema.parse(JSON.parse(await readFile(bundleFile, 'utf8')));
const sig = () => new AbortController().signal, near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
const usage = (input: number, output: number): Usage => ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
const noStore: ResultStore = { async checkpoint() {}, async result() {}, async row() {} };

// 활동 기록을 받아 모집 글을 쓰는 작은 계획: pick → write → review.
const base = BASES[0]!, LOG = '3월 7일 별 보기 모임에 23명이 왔다.';
const recordOf = (request: GenerationRecord['request'], plan: DraftResponse) => generateWorkflow(request, { model: 'planner', mode: 'live', async generate() { return { value: plan, usage: null, response_id: null }; } });
const plain = await recordOf(checkRequest(base), checkPlan(base, null));
assert.equal(plain.outcome, 'draft');
const caseOf = (id: string, extra: Partial<EvaluationCase> = {}): EvaluationCase => ({ ...SuiteSchema.parse([{ id, kind: 'writing', traits: ['easy'], input: { request: base.request }, expected_status: 'draft', review: ['x'] }])[0]!, ...extra });
const bundleOf = (...ids: string[]): ResultBundle => ResultBundleSchema.parse({ version: 't1', cases: ids.map(id => ({ id, materials: [{ id: 'log', name: '활동 기록', words: ['활동 기록'], text: LOG }], criteria: ['사례가 두 가지다.'] })) });
const savedOf = (items: [string, GenerationRecord, number?][], mode: 'demo' | 'live' = 'live'): SavedEvaluation => ({ id: 'plans', mode, max_repairs: 2, planned: items.length, repeat: 1, items: items.map(([case_id, record, repetition = 1]) => ({ case_id, repetition, record })) });
const edit = (record: GenerationRecord, change: (nodes: NonNullable<DraftResponse['workflow']>['nodes'], workflow: NonNullable<DraftResponse['workflow']>) => void) => { const r = structuredClone(record); change(r.response!.workflow!.nodes, r.response!.workflow!); return r; };

type Step = { id: string; review: boolean; prompt: any; request: ModelRequest };
type Reply = { text?: string; verdict?: 'pass' | 'needs_revision'; issues?: string[]; usage?: Usage | null } | Error;
/** 단계마다 테스트가 정한 답을 내는 실행 모델. */
const runnerOf = (reply: (s: Step) => Reply | Promise<Reply> = () => ({}), mode: Runner['mode'] = 'live'): Runner => ({ model: 'fake-runner', mode, maxOutputTokens: 8192, provider: { async generate(request) {
  const prompt = JSON.parse(request.prompt), review = prompt.task.kind === 'final_review', r = await reply({ id: prompt.node.id, review, prompt, request });
  if (r instanceof Error) throw r;
  const answer = { ...(review ? { review_notes: [] } : {}), outputs: Object.fromEntries(prompt.output_ports.map((p: { name: string }) => [p.name, r.text ?? `${prompt.node.id}의 글`])), verdict: review ? r.verdict ?? 'pass' : null, issues: r.issues ?? [] };
  return { provider: 'openai', model: 'fake-runner', text: JSON.stringify(answer), finish: 'completed', usage: r.usage === undefined ? usage(1000, 100) : r.usage, responseId: null };
} } });
const judgeOf = (verdict: (criterion: string, data: any) => Verdict | [Verdict, string] = () => 'met', watch: (r: ModelRequest) => void = () => {}): Judge => ({ model: 'fake-judge', mode: 'live', provider: { async generate(request) {
  watch(request);
  const ids = Object.keys((request.output!.schema.properties as any).results.properties), data = JSON.parse(request.prompt);
  const results = Object.fromEntries(ids.map(id => { const v = verdict(id, data), [value, location] = Array.isArray(v) ? v : [v, 'whole']; return [id, { reason: `근거 ${id}`, location, verdict: value }]; }));
  return { provider: 'openai', model: 'fake-judge', text: JSON.stringify({ results }), finish: 'completed', usage: usage(2000, 200), responseId: null };
} } });
const price = { input: 1, output: 10 }, ledgerOf = (limitUsd = 100) => new Ledger({ limitUsd, prices: { runner: price, judge: price } });
const evaluate = (saved: SavedEvaluation, settings: Partial<ResultSettings> = {}, store: Partial<ResultStore> = {}, signal = sig(), cases = [...new Set(saved.items.map(i => i.case_id))].map(id => caseOf(id)), bundle = bundleOf(...cases.map(c => c.id))) =>
  evaluateResults(cases, bundle, saved, { mode: 'live', runner: runnerOf(), judge: judgeOf(), ledger: ledgerOf(), runConcurrency: 4, ...settings }, signal, { ...noStore, ...store });

test('저장한 계획을 다시 만들지 않고 실행해 단계별 상태, 최종 결과, 쓴 토큰을 사례마다 남긴다', async () => {
  const results: string[] = [], files: [string, number, string][] = [], ledger = ledgerOf(), prompts: Step[] = [];
  const before = structuredClone(plain);
  const r = await evaluate(savedOf([['a', plain, 1], ['a', plain, 2]]), { ledger, repeat: 2, runner: runnerOf(s => { prompts.push(s); return s.review ? { text: '완성한 모집 글' } : {}; }) },
    { async result(id, text) { results.push(`${id.case_id}-${id.repetition}-${id.run} ${text}`); }, async checkpoint(id, index, record) { files.push([`${id.repetition}-${id.run}`, index, record.status]); } });
  assert.equal(ledger.snapshot().generator.calls, 0); assert.deepEqual(plain, before);
  assert.deepEqual(r.rows.map(x => [x.case_id, x.repetition, x.run, x.status]), [['a', 1, 1, 'completed'], ['a', 1, 2, 'completed'], ['a', 2, 1, 'completed'], ['a', 2, 2, 'completed']]);
  assert.deepEqual(r.rows[0]!.steps.map(s => [s.id, s.status, s.attempts]), [['pick', 'completed', 1], ['write', 'completed', 1], ['review', 'completed', 1]]);
  assert.deepEqual(r.rows[0]!.usage, { ...usage(3000, 300), complete: true }); assert.equal(r.rows[0]!.model_calls, 3); assert.equal(r.rows[0]!.plan_model, 'planner');
  assert.deepEqual(results.map(x => x.trim()), ['a-1-1 완성한 모집 글', 'a-1-2 완성한 모집 글', 'a-2-1 완성한 모집 글', 'a-2-2 완성한 모집 글']);
  assert.ok(files.some(f => f[0] === '2-2' && f[2] === 'completed') && files.every(f => f[1] === 1));
  assert.deepEqual([r.usage.runner.calls, r.usage.judge.calls], [12, 4]); near(r.usage.spent_usd!, (12 * 2000 + 4 * 4000) / 1e6);
  assert.match(resultMarkdown(r), /활동 사례 고르기 completed → 모집 글 쓰기 completed → 최종 검토 completed/); assert.match(resultMarkdown(r), /입력 3000 \/ 출력 300토큰 · 승인 0/);
  // 일부만 고른다.
  const some = await evaluate(savedOf([['a', plain, 1], ['a', plain, 2], ['b', plain, 1], ['b', plain, 2]]), { select: { cases: ['b'], plans: [2] } });
  assert.deepEqual(some.rows.map(x => [x.case_id, x.repetition]), [['b', 2]]);
  for (const [select, message] of [[{ cases: ['c'], plans: null }, /없는 사례입니다: c/], [{ cases: null, plans: [5] }, /맞는 저장된 계획이 없습니다/]] as const) await assert.rejects(evaluate(savedOf([['a', plain]]), { select: { cases: select.cases ? [...select.cases] : null, plans: select.plans ? [...select.plans] : null } }), message);
  await assert.rejects(evaluate(savedOf([['a', plain]]), {}, {}, sig(), [caseOf('a', { input: { ...plain.request, request: '다른 요청' } as EvaluationCase['input'] })]), /요청이 달라진 사례/);
});

const port = (name: string, description: string, required = true): InputPort => ({ name, description, required }), userRequest = port('user_request', '요청');
const material = (id: string, words: string[], key: string | null = null, attached = false) => ({ id, name: id, words, key, text: `${id} 본문`, attached });
test('자료 넣기: 포트 이름이 아니라 무엇을 요청하는지로 자리를 찾고, 확실하지 않으면 넣지 않는다', () => {
  const abc = ['A', 'B', 'C'].map(k => material(`plan_${k.toLowerCase()}`, ['기획안'], k));
  const split = placeMaterials([userRequest, port('x1', '기획안 B 원문'), port('x2', '기획안 C 원문'), port('x3', '기획안 A 원문')], abc);
  assert.ok(split.ok); assert.deepEqual(split.inputs, { x1: 'plan_b 본문', x2: 'plan_c 본문', x3: 'plan_a 본문' });
  for (const description of ['비교할 기획안 원문', '기획안 A·B·C 원문']) { const one = placeMaterials([userRequest, port('all', description)], abc); assert.ok(one.ok); assert.equal(one.inputs.all, '[plan_a]\nplan_a 본문\n\n[plan_b]\nplan_b 본문\n\n[plan_c]\nplan_c 본문'); }
  const byName = placeMaterials(['a', 'b', 'c'].map(k => port(`proposal_${k}`, '기획안 원문')), abc); assert.ok(byName.ok); assert.equal(byName.inputs.proposal_b, 'plan_b 본문');
  // 하나만 찾은 묶음, 같은 자료를 두 곳이 요청, 무엇인지 모르는 필수 입력은 실행하지 않는다.
  const unclear = (ports: InputPort[], list = abc) => { const p = placeMaterials(ports, list); assert.ok(!p.ok); assert.equal(p.code, 'MATERIAL_PLACE_UNCLEAR'); return p.detail; };
  assert.match(unclear([port('x', '기획안 A 원문')]), /plan_b, plan_c/); assert.match(unclear([port('x', '기획안 원문'), port('y', '기획안 평가표')]), /둘 이상/);
  assert.match(unclear([port('x', '기획안 원문'), port('tone', '원하는 말투')]), /tone\(원하는 말투\)/);
  // 선택 입력은 비워 둘 수 있다. 계획이 요청하지 않은 자료는 적어 둔다.
  const optional = placeMaterials([port('x', '기획안 원문'), port('tone', '원하는 말투', false)], abc); assert.ok(optional.ok); assert.deepEqual(Object.keys(optional.inputs), ['x']);
  const none = placeMaterials([userRequest], [...abc, material('file', ['메모'], null, true)]); assert.ok(none.ok); assert.deepEqual([none.inputs, none.unplaced], [{}, ['plan_a', 'plan_b', 'plan_c']]);
  const missing = placeMaterials([port('x', '설문 응답')], []); assert.ok(!missing.ok); assert.equal(missing.code, 'MATERIAL_NOT_PREPARED');
  assert.equal(attachedText('요청\n\n[첨부 자료: a.txt]\n가\n\n[첨부 자료: b.txt]\n나\n', 'a.txt'), '가'); assert.equal(attachedText('요청', 'a.txt'), null);
});
test('자료가 필요한 요청: 준비한 자료가 단계의 입력으로 들어가고, 자료가 없으면 부르지 않고 이유를 적는다', async () => {
  const steps: Step[] = [], judged: any[] = [];
  const r = await evaluate(savedOf([['a', plain]]), { runner: runnerOf(s => { steps.push(s); return {}; }), judge: judgeOf(() => 'met', q => judged.push(JSON.parse(q.prompt))) });
  assert.deepEqual(steps[0]!.prompt.inputs, { user_request: base.request, activity_log: LOG }); assert.deepEqual(r.rows[0]!.inputs, [{ port: 'activity_log', materials: ['log'] }]);
  assert.deepEqual(judged[0].materials, [{ id: 'log', name: '활동 기록', text: LOG }]);
  let calls = 0; const count = runnerOf(() => { calls++; return {}; }), bare = ResultBundleSchema.parse({ version: 't', cases: [{ id: 'other', criteria: ['x'] }] });
  const noPorts = await recordOf(checkRequest(base), checkPlan(base, 'material')), needs = caseOf('b', { plan_checks: { materials: 'required' } });
  const without = await evaluate(savedOf([['a', plain], ['b', noPorts]]), { runner: count }, {}, sig(), [caseOf('a'), needs], bare);
  assert.equal(calls, 0); assert.deepEqual(without.rows.map(x => [x.status, x.code, x.content]), [['not_run', 'MATERIAL_NOT_PREPARED', null], ['not_run', 'MATERIAL_NOT_PREPARED', null]]);
  assert.match(without.rows[0]!.detail!, /activity_log/); assert.equal(without.usage.judge.calls, 0);
  // 자료는 있는데 계획이 요청하지 않으면 앱처럼 자료 없이 실행하고, 채점 모델에도 자료가 없었다고 알린다.
  judged.length = 0;
  const unasked = await evaluate(savedOf([['b', noPorts]]), { judge: judgeOf(() => 'met', q => judged.push(JSON.parse(q.prompt))) }, {}, sig(), [needs]);
  assert.deepEqual([unasked.rows[0]!.status, unasked.rows[0]!.unplaced_materials, judged[0].materials], ['completed', ['log'], []]); assert.match(resultMarkdown(unasked), /계획이 요청하지 않아 넣지 않은 자료: log/);
});
test('실행할 수 없는 계획은 모델을 부르지 않고 이유를 적는다', async () => {
  const human = edit(plain, n => { n[1]!.task!.prerequisites.push({ kind: 'human', description: '담당자에게 전화', input_port: null }); }), failed = { ...plain, outcome: 'failed' as const, error: { code: 'VALIDATION_FAILED', message: 'x' } };
  const asked = { ...plain, outcome: 'needs_clarification' as const, response: { ...plain.response!, status: 'needs_clarification' as const, workflow: null, questions: ['?'] } }, broken = edit(plain, (_n, w) => { w.edges.pop(); });
  let calls = 0; const list: [string, GenerationRecord][] = [['a', human], ['b', failed], ['c', asked], ['d', broken], ['e', plain]];
  const cases = list.map(([id]) => caseOf(id, id === 'e' ? { expected_status: 'needs_clarification' } : {}));
  const r = await evaluate(savedOf(list), { runner: runnerOf(() => { calls++; return {}; }) }, {}, sig(), cases);
  assert.equal(calls, 0); assert.deepEqual(r.rows.map(x => x.code), ['HUMAN_ACTION_REQUIRED', 'PLAN_FAILED', 'PLAN_ASKED_QUESTION', 'PLAN_INVALID', 'PLAN_STATUS_MISMATCH']);
  assert.ok(r.rows.every(x => x.status === 'not_run' && x.detail && !x.content)); assert.equal(r.metrics.all.mean, null); assert.equal(planRuns(cases, bundleOf('a', 'b', 'c', 'd', 'e'), savedOf(list), 2, { cases: null, plans: null }).ready, 0);
});

const approving = edit(plain, n => { for (const node of n) if (node.id === 'pick' || node.id === 'write') node.task!.hitl_policy = 'before_run'; });
test('승인: 승인 지점마다 승인으로 답해 끝까지 실행하고, 횟수와 이어진 기록이 남는다', async () => {
  const chain: ExecutionRecord[] = [], r = await evaluate(savedOf([['a', approving]]), {}, { async checkpoint(_id, index, record) { chain[index - 1] = record; } });
  assert.deepEqual([r.rows[0]!.status, r.rows[0]!.approvals, r.metrics.approvals], ['completed', 2, 2]);
  assert.deepEqual(chain.map(c => c.status), ['waiting_approval', 'waiting_approval', 'completed']); assert.deepEqual(chain[2]!.approvals!.map(a => [a.node_id, a.decision]), [['pick', 'approved'], ['write', 'approved']]);
  // 이어진 실행이 다시 쓴 결과는 토큰을 두 번 세지 않는다.
  assert.equal(r.rows[0]!.model_calls, 3); assert.deepEqual(r.rows[0]!.usage, { ...usage(3000, 300), complete: true }); assert.match(resultMarkdown(r), /승인 2번\(모두 승인으로 답함\)/);
});

test('앱과 같은 실행: 같은 계획과 자료로 앱이 보내는 요청과 평가가 보내는 요청이 같다', async () => {
  const work = await mkdtemp(resolve(tmpdir(), 'kan38-')), env = { AI_BACKEND: 'direct', WORKFLOW_PROVIDER: 'openai', WORKFLOW_MODEL: 'step-model', OPENAI_API_KEY: 'test-key' }, taskId = '11111111-1111-4111-8111-111111111111';
  const sent: unknown[] = [], original = globalThis.fetch;
  const transport: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init!.body)); sent.push(body);
    const format = body.text.format.schema, review = 'review_notes' in format.properties, outputs = Object.fromEntries(Object.keys(format.properties.outputs.properties).map(k => [k, '글']));
    return Response.json({ id: 'x', status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ ...(review ? { review_notes: [] } : {}), outputs, verdict: review ? 'pass' : null, issues: [] }) }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });
  };
  try {
    await mkdir(resolve(work, taskId)); await writeFile(resolve(work, taskId, 'record.json'), JSON.stringify(approving)); await writeFile(resolve(work, taskId, 'session.json'), '{"mode":"live"}');
    globalThis.fetch = transport;
    let app = await desktopTask({ action: 'run', taskId, inputs: { activity_log: LOG } }, { root: work, env });
    for (const node of ['pick', 'write']) app = await desktopTask({ action: 'approve', taskId, runId: app.runId, approve: [node] }, { root: work, env });
    assert.equal(app.status, 'completed');
    globalThis.fetch = original;
    const byApp = sent.splice(0), r = await evaluate(savedOf([['a', approving]]), { runner: createRunner(env, transport) });
    assert.equal(r.rows[0]!.status, 'completed'); assert.equal(byApp.length, 3); assert.deepEqual(sent, byApp); assert.equal(r.runner.model, 'step-model');
  } finally { globalThis.fetch = original; await rm(work, { recursive: true, force: true }); }
  assert.ok((await readFile(resolve(root, 'src/task/desktop.ts'), 'utf8')).includes(`AbortSignal.timeout(${APP_RUN_LIMIT_MS})`));
  assert.throws(() => createRunner({ AI_BACKEND: 'direct', WORKFLOW_PROVIDER: 'gemini', WORKFLOW_MODEL: 'g', GEMINI_API_KEY: 'k' }), ProviderError);
});

test('채점: 기준마다 판정과 이유가 남고, 근거가 된 글은 결과물에서 그대로 가져온다', async () => {
  const text = '# 모집 글\n\n별 보기 모임에 오세요.\n\n지난번에는 100명이 왔습니다.', seen: ModelRequest[] = [];
  const judge = judgeOf(id => id === 'nothing_invented' ? ['unmet', 'part:2'] : id === 'case_1' ? ['partial', 'material:log'] : 'met', q => seen.push(q));
  const r = await evaluate(savedOf([['a', plain]]), { judge, runner: runnerOf(s => s.id === 'pick' ? { text: '고른 사례' } : { text }) }), content = r.rows[0]!.content!;
  assert.deepEqual(content.verdicts.map(v => v.criterion), [...RESULT_CRITERIA.map(c => c.id), 'case_1']); near(content.score!, 3.5 / 5);
  assert.deepEqual(content.verdicts[1], { criterion: 'nothing_invented', title: RESULT_CRITERIA[1]!.title, reason: '근거 nothing_invented', location: 'part:2', verdict: 'unmet', evidence: '지난번에는 100명이 왔습니다.' });
  assert.deepEqual([content.verdicts[0]!.evidence, content.verdicts[4]!.evidence, content.verdicts[4]!.title], [null, null, '사례가 두 가지다.']);
  assert.match(resultMarkdown(r), /미충족: 없는 사실을 지어내지 않았다 \(part:2\) — 근거 nothing\\_invented\n  - 근거가 된 글: 지난번에는 100명이 왔습니다\./);
  // 채점 모델에는 요청과 자료와 결과물만 가고, 결과물 속 지시는 자료로만 간다.
  const data = JSON.parse(seen[0]!.prompt); assert.deepEqual(Object.keys(data), ['request', 'materials', 'result']); assert.equal(data.result.total_chars, text.length); assert.equal(data.result.parts.map((p: any) => p.text).join('\n\n'), text);
  assert.ok(!/planner|fake-runner|고른 사례/.test(JSON.stringify(seen))); assert.ok(!seen[0]!.system.includes('별 보기'));
});
test('결과물 나누기: 이으면 원래 글이 되고, 표와 제목을 떼지 않으며, 나눈 수가 한도를 넘지 않는다', () => {
  const table = '| 가 | 나 |\n|---|---|\n| 1 | 2 |', text = `# 제목\n\n## 작은 제목\n\n본문\n\n${table}\n\n끝`;
  assert.deepEqual(resultParts(text).map(p => p.text), ['# 제목\n\n## 작은 제목\n\n본문', table, '끝']);
  for (const n of [1, MAX_PARTS, MAX_PARTS + 1, 200]) { const long = Array.from({ length: n }, (_, i) => `문단 ${i}`).join('\n\n'), parts = resultParts(long); assert.ok(parts.length <= MAX_PARTS); assert.equal(parts.map(p => p.text).join('\n\n'), long); }
  assert.ok(resultJudgeTask({ request: 'r', materials: [], result: 'x', criteria: [] }).locations.includes('part:1'));
});

const cut = () => new ProviderError('incomplete', '끊김', { usage: usage(500, 8192) });
test('실행이나 채점이 실패하거나 잘리면 점수 없이 이유가 남고, 통과나 0점으로 섞이지 않는다', async () => {
  const ids = ['ok', 'review', 'judgecut'], cases = ids.map(id => caseOf(id, { input: { ...plain.request, request: `${base.request} ${id}` } as EvaluationCase['input'] })), of = (request: string) => request.split(' ').at(-1)!;
  const judge = judgeOf(), judging: Judge = { ...judge, provider: { async generate(q) { if (of(JSON.parse(q.prompt).request) === 'judgecut') throw cut(); return judge.provider.generate(q); } } };
  const r = await evaluate(savedOf(cases.map(c => [c.id, { ...plain, request: c.input }])), { judge: judging, concurrency: 3, runner: runnerOf(s => s.review && of(s.prompt.inputs.user_request) === 'review' ? { verdict: 'needs_revision', issues: ['사례가 하나뿐이다'] } : {}) }, {}, sig(), cases);
  assert.equal(r.rows[0]!.content!.score, 1); assert.deepEqual([r.rows[1]!.status, r.rows[1]!.code, r.rows[1]!.detail, r.rows[1]!.content, r.rows[1]!.revisions], ['needs_review', 'NEEDS_REVIEW', '사례가 하나뿐이다', null, 2]);
  assert.deepEqual([r.rows[2]!.status, r.rows[2]!.content!.status, r.rows[2]!.content!.code, r.rows[2]!.content!.score], ['completed', 'judge_failed', 'INCOMPLETE', null]);
  for (const [error, code] of [[new ProviderError('http', 'x', { status: 401 }), 'API_HTTP_401'], [cut(), 'MODEL_INCOMPLETE']] as const) {
    const f = await evaluate(savedOf([['good', plain], ['bad', plain]]), { runner: (() => { let n = 0; return runnerOf(s => s.id === 'write' && ++n === 2 ? error : {}); })() });
    assert.deepEqual([f.rows[1]!.status, f.rows[1]!.code, f.rows[1]!.content], ['failed', code, null]); assert.match(f.rows[1]!.detail!, /^write: /);
    assert.deepEqual([f.metrics.all.mean, f.metrics.all.scored, f.metrics.all.completed, f.metrics.all.runs], [1, 1, 1, 2]); assert.deepEqual(f.metrics.statuses, { completed: 1, failed: 1 }); assert.equal(f.metrics.final_review.passed, 1);
    assert.match(resultMarkdown(f), new RegExp(`\\| bad / 계획 1 / 실행 1 \\| 실패 \\| ${code} \\|`));
  }
  assert.deepEqual([r.metrics.all.mean, r.metrics.all.judge_failed], [1, 1]);
});
test('앱의 시간 제한에 걸린 실행은 실패이고, 평가를 취소한 실행은 돌리지 못함이다', async t => {
  t.mock.method(AbortSignal, 'timeout', () => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('x', 'TimeoutError')), 5); return c.signal; });
  const waiting = runnerOf(s => new Promise<Reply>(done => s.request.signal!.addEventListener('abort', () => done(new ProviderError('cancelled', 'x')), { once: true })));
  const late = await evaluate(savedOf([['a', plain]]), { runner: waiting }); assert.deepEqual([late.rows[0]!.status, late.rows[0]!.code, late.rows[0]!.content], ['failed', 'RUN_TIMEOUT', null]);
  t.mock.restoreAll();
  const stop = new AbortController(), r = await evaluate(savedOf([['a', plain], ['b', plain]]), { runner: runnerOf(s => { if (s.id === 'write') stop.abort(); return {}; }) }, {}, stop.signal);
  assert.equal(r.cancelled, true); assert.deepEqual(r.rows.map(x => [x.status, x.code, x.content]), [['stopped', 'CANCELLED', null], ['stopped', 'CANCELLED', null]]);
  const between = new AbortController(), w = await evaluate(savedOf([['a', approving]]), {}, { async checkpoint(_i, _n, record) { if (record.status === 'waiting_approval') between.abort(); } }, between.signal);
  assert.deepEqual([w.rows[0]!.status, w.rows[0]!.code, w.rows[0]!.approvals], ['stopped', 'CANCELLED', 0]);
});
test('저장에 실패하면 멈추고, 알 수 없는 오류는 그 사례만 실패로 남긴다', async () => {
  await assert.rejects(evaluate(savedOf([['a', plain]]), {}, { async checkpoint() { throw new Error('disk'); } }), /저장에 실패/);
  await assert.rejects(evaluate(savedOf([['a', plain]]), {}, { async row() { throw new Error('disk'); } }), /disk/);
  // 최종 결과의 저장만 실패해도 멈춘다. 뒤의 계획을 실행하지도 채점하지도 않는다.
  let calls = 0; const started: string[] = [];
  await assert.rejects(evaluate(savedOf([['a', plain], ['b', plain]]), { judge: judgeOf(() => 'met', () => { calls++; }) }, { async result(id) { started.push(id.case_id); throw new Error('disk'); } }), /저장에 실패/); assert.deepEqual([started, calls], [['a'], 0]);
  // 실행 도중 저장된 계획 객체가 깨져 알 수 없는 오류가 난 것처럼 만든다. 그 행에도 넣은 자료의 지문이 남아 같은 계획끼리 비교할 수 있다.
  const saved = () => savedOf([['a', structuredClone(plain)], ['b', plain]]), broken = saved(), whole = await evaluate(saved());
  const r = await evaluate(broken, { runner: runnerOf(s => { if (s.review) broken.items[0]!.record.response!.workflow!.nodes = []; return {}; }) });
  assert.deepEqual(r.rows.map(x => [x.status, x.code, x.content?.score]), [['failed', 'RUN_ERROR', undefined], ['completed', null, 1]]);
  const c = compareResults(whole, r); assert.deepEqual([c.plans_differ, c.all.both, c.one_sided.before], [[], 1, ['a']]);
});

const worstUsage = (r: ModelRequest) => usage(maxInputTokens(r.system, r.prompt, JSON.stringify(r.output!.schema)), r.maxOutputTokens);
test('비용 상한: 모든 호출이 가장 비싸게 끝나도 실행과 채점을 합쳐 상한을 넘지 않고, 멈춘 실행은 실패가 아니다', async () => {
  const many = savedOf(Array.from({ length: 6 }, (_, i) => [`c${i}`, plain] as [string, GenerationRecord]));
  for (const concurrency of [1, 3]) for (const limitUsd of [0.25, 0.42, 0.6]) {
    const ledger = ledgerOf(limitUsd), judge = judgeOf(), expensive: Judge = { ...judge, provider: { async generate(q) { return { ...await judge.provider.generate(q), usage: worstUsage(q) }; } } };
    const r = await evaluate(many, { ledger, concurrency, judge: expensive, runner: runnerOf(s => ({ usage: worstUsage(s.request) })) });
    assert.ok(r.usage.spent_usd! <= limitUsd && r.usage.budget_stopped, `${concurrency} ${limitUsd} ${r.usage.spent_usd}`); near(r.usage.spent_usd!, r.usage.runner.usd! + (r.usage.judge.usd ?? 0));
    assert.equal(r.rows.length, 6); assert.equal(r.metrics.statuses.failed, undefined); assert.ok(r.rows.filter(x => x.status !== 'completed').every(x => x.status === 'stopped' && x.code === 'BUDGET_STOPPED' && !x.content));
    assert.ok(r.metrics.statuses.stopped! > 0); assert.match(resultMarkdown(r), /비용 상한 때문에 멈췄습니다/); assert.throws(() => compareResults(r, r), /비용 상한/);
  }
  // 실행 한 번 안에서도 멈춘다. 첫 단계는 돌았고 둘째 단계의 호출은 시작하지 않는다.
  let calls = 0; const first = await evaluate(savedOf([['a', plain]]), { ledger: ledgerOf(0.12), runner: runnerOf(s => { calls++; return { usage: worstUsage(s.request) }; }) });
  assert.deepEqual([calls, first.rows[0]!.model_calls, first.rows[0]!.status, first.rows[0]!.code, first.rows[0]!.steps[0]!.status], [1, 1, 'stopped', 'BUDGET_STOPPED', 'completed']); assert.ok(first.rows[0]!.usage.output_tokens > 0);
  // 실행은 끝났는데 채점할 돈이 모자라면 결과는 남고 채점만 안 한 것이 된다.
  const dear = new Ledger({ limitUsd: 1, prices: { runner: price, judge: { input: 1, output: 1000 } } }); assert.ok(JUDGE_MAX_OUTPUT_TOKENS * 1000 > 1e6);
  const kept: string[] = [], unscored = await evaluate(savedOf([['a', plain]]), { ledger: dear }, { async result(_id, text) { kept.push(text); } });
  assert.equal(kept.length, 1); assert.deepEqual([unscored.rows[0]!.status, unscored.rows[0]!.content!.status, unscored.rows[0]!.content!.code], ['completed', 'not_run', 'BUDGET_STOPPED']);
});
test('상한이나 두 단가 가운데 하나라도 없으면 실제 모델을 한 번도 부르지 않는다', async () => {
  let calls = 0; const runner = runnerOf(() => { calls++; return {}; });
  for (const ledger of [new Ledger(), new Ledger({ limitUsd: 1, prices: { runner: price } }), new Ledger({ limitUsd: 1, prices: { judge: price } })]) await assert.rejects(evaluate(savedOf([['a', plain]]), { ledger, runner }), /EVALUATION_BUDGET_REQUIRED/);
  await assert.rejects(evaluate(savedOf([['a', plain]], 'demo'), { runner }), /고정 예시로 만든 계획/); await assert.rejects(evaluate(savedOf([['a', plain]]), { runner, judge: fixtureJudge() }), /MODE_MISMATCH/);
  assert.equal(calls, 0);
  const full = ['--live', '--plans', 'x', '--budget', '3', '--price', '1/2', '--judge-model', 'j', '--judge-price', '3/4'], without = (name: string) => { const i = full.indexOf(name); return [...full.slice(0, i), ...full.slice(i + 2)]; };
  for (const name of ['--plans', '--budget', '--price', '--judge-model', '--judge-price']) assert.throws(() => parseResultOptions(without(name)), (e: Error) => e instanceof UsageError && e.message.includes(name), name);
  for (const bad of [['--plan-number', '0'], ['--plan-number', '1,x'], ['--case', 'a,,b'], ['--repeat', '6'], ['--rejudge', 'x']]) assert.throws(() => parseResultOptions([...full, ...bad]), UsageError, bad.join(' '));
  const o = parseResultOptions([...full, '--case', 'a, b', '--plan-number', '1,3']); assert.ok(o !== 'help'); assert.deepEqual([o.select, o.budget], [{ cases: ['a', 'b'], plans: [1, 3] }, { limitUsd: 3, prices: { runner: { input: 1, output: 2 }, judge: { input: 3, output: 4 } } }]);
});

const LONG = Array.from({ length: 60 }, (_, i) => `낱말${i} 이야기${i * 7} 모임${i * 13}`).join(' '), OTHER = Array.from({ length: 60 }, (_, i) => `alpha${i} beta${i * 3}`).join(' ');
test('최종 결과 고르기와 최종 검토 비교: 초안으로 바꾼 횟수, 덧붙인 횟수, 통과했지만 미충족인 결과가 사례 이름과 함께 나온다', async () => {
  // write와 나란히 도는 갈래 하나를 더해, 최종 검토만 읽는 끝 작업을 둘로 만든다.
  const twoEnds = edit(plain, (nodes, w) => {
    const side = structuredClone(nodes.find(n => n.id === 'write')!); side.id = 'side'; side.name = '부록 쓰기'; nodes.splice(3, 0, side);
    nodes.find(n => n.id === 'review')!.input_ports.push({ ...side.output_ports[0]!, name: 'side' });
    w.edges.push({ source_node: 'pick', source_port: 'result', target_node: 'side', target_port: 'draft' }, { source_node: 'side', source_port: 'result', target_node: 'review', target_port: 'side' });
  });
  const answers = (review: string) => runnerOf(s => ({ text: s.review ? review : s.id === 'side' ? OTHER : s.id === 'write' ? LONG : '고른 사례' }));
  const opinion = '검토를 마쳤습니다. 모든 조건이 지켜졌으므로 통과입니다. 문장이 자연스럽고 순서도 알맞습니다. 사진을 더하면 더 좋겠습니다.';
  const swapped = await evaluate(savedOf([['opinion', plain]]), { runner: answers(opinion), judge: judgeOf(id => id === 'usable_as_is' ? 'unmet' : 'met') });
  assert.deepEqual(swapped.metrics.final_output, { drafts: [{ case_id: 'opinion', repetition: 1, run: 1, nodes: ['write'] }], review_and_drafts: [] });
  assert.deepEqual(swapped.metrics.final_review, { passed: 1, scored: 1, with_unmet: [{ case_id: 'opinion', repetition: 1, run: 1, criteria: ['고치지 않고 그대로 쓸 수 있는 모양이다'] }], partial_only: 0 });
  assert.match(resultMarkdown(swapped), /대신 초안을 쓴 실행 1번: opinion \/ 계획 1 \/ 실행 1 \(write\)/); assert.match(resultMarkdown(swapped), /미충족 판정이 하나라도 있는 결과가 1개/);
  const appended = await evaluate(savedOf([['left_out', twoEnds], ['fine', plain]]), { runner: answers(LONG), judge: judgeOf(id => id === 'case_1' ? 'partial' : 'met') });
  assert.deepEqual(appended.metrics.final_output, { drafts: [], review_and_drafts: [{ case_id: 'left_out', repetition: 1, run: 1, nodes: ['side'] }] }); assert.deepEqual([appended.metrics.final_review.with_unmet, appended.metrics.final_review.partial_only], [[], 2]);
  assert.match(resultMarkdown(appended), /덧붙인 실행 1번: left\_out \/ 계획 1 \/ 실행 1 \(side\)/);
});

const copy = (r: ResultSummary, change: (r: ResultSummary) => void) => { const c = structuredClone(r); change(c); return c; };
/** 사례의 점수를 차례대로 적는다. null이면 실행이 실패한 것으로 바꾼다. */
const scores = (r: ResultSummary, id: string, list: (number | null)[]) => r.rows.filter(x => x.case_id === id).forEach((x, i) => { const v = list[i]!; if (v === null) Object.assign(x, { status: 'failed', code: 'RUN_TIMEOUT', content: null }); else x.content!.score = v; });
const tuned = (purpose: string) => edit(plain, n => { n[1]!.task!.purpose = purpose; });
test('비교(같은 계획): 같은 실행끼리 짝짓고, 자료·기준·실행 수·채점 방법이 다르거나 끝나지 않았으면 거부한다', async () => {
  const saved = savedOf([['a', plain], ['b', plain]]), low = judgeOf((id, d) => id === 'usable_as_is' && d.result.total_chars ? 'unmet' : 'met');
  const before = await evaluate(saved, { judge: low, repeat: 2 }), after = await evaluate(saved, { repeat: 2 });
  const c = compareResults(before, after), text = resultComparisonMarkdown(c); near(c.all.delta!, 0.2); assert.equal(c.all.both, 4); assert.deepEqual(c.plans_differ, []); assert.deepEqual(c.cases.map(x => x.case_id), ['a', 'b']);
  assert.match(text, /\| a \| 80\.0 → 100\.0 \| \+20\.0 \| 2 \|/); assert.doesNotMatch(text, /계획이 다릅니다/);
  // 이후에 어려운 것이 실패해 평균만 오른 경우, 변화는 0이다. 요청마다 평균을 냈다면 0이 아니다.
  const uneven = copy(before, r => scores(r, 'a', [0.2, 0.8])), lost = copy(uneven, r => scores(r, 'a', [null, 0.8]));
  const bias = compareResults(uneven, lost).all; near(bias.delta!, 0); assert.ok(bias.after.mean! > bias.before.mean!); assert.equal(bias.both, 3);
  const material = structuredClone(bundleOf('a', 'b')); material.cases[1]!.materials[0]!.text = '바뀐 자료'; const otherMaterial = await evaluate(saved, { repeat: 2 }, {}, sig(), undefined, material);
  assert.notEqual(otherMaterial.materials.fingerprint, after.materials.fingerprint);
  const criteria = structuredClone(bundleOf('a', 'b')); criteria.cases[0]!.criteria = ['다른 기준']; const otherCriteria = await evaluate(saved, { repeat: 2 }, {}, sig(), undefined, criteria);
  for (const [other, message] of [[otherMaterial, /자료가 달라 비교할 수 없습니다: b$/], [otherCriteria, /채점 기준이 달라 비교할 수 없습니다: a$/], [copy(after, r => { r.rows[0]!.inputs_fingerprint = 'f'.repeat(64); }), /같은 계획에 넣은 자료가 달라 비교할 수 없습니다: a$/],
    [copy(after, r => { r.judge.model = 'x'; }), /채점 모델이 달라/], [copy(after, r => { r.judge.rubric = 'x'; }), /공통 채점 기준이 달라/], [copy(after, r => { r.judge.prompt_version = 'x'; }), /채점 지시문/], [copy(after, r => { r.mode = 'demo'; }), /고정 응답/],
    [copy(after, r => { r.rows.pop(); r.planned--; }), /실행 횟수가 달라/], [copy(after, r => { r.rows[1] = r.rows[0]!; }), /같은 실행이 두 번/],
    [copy(after, r => { Object.assign(r.rows[0]!, { status: 'stopped', content: null }); }), /끝나지 않은 실행/], [copy(after, r => { r.rows[0]!.content = { status: 'not_run', code: 'BUDGET_STOPPED', score: null, verdicts: [] }; }), /끝나지 않은 실행/], [{ scoring_version: '4' }, /계획 평가와는/]] as const) assert.throws(() => compareResults(after, other), message);
});
test('비교(다른 계획): 요청마다 평균을 내서 비교하고, 계획이 다르다는 것과 완료·채점 수, 한쪽만 채점된 요청을 적는다', async () => {
  const asked: GenerationRecord = { ...plain, outcome: 'needs_clarification', response: { ...plain.response!, status: 'needs_clarification', workflow: null, questions: ['?'] } };
  const plans = (of: (id: string, n: number) => GenerationRecord) => savedOf(['a', 'b', 'c', 'd'].flatMap(id => [1, 2].map((n): [string, GenerationRecord, number] => [id, of(id, n), n])));
  // c는 이전에는 질문만 나와 못 돌렸고 이후에 돌게 된다. d는 이후에 모두 실패한다.
  const before = copy(await evaluate(plans(id => id === 'c' ? asked : plain)), r => { scores(r, 'a', [0.2, 0.4]); scores(r, 'b', [1, null]); });
  const after = copy(await evaluate(plans((id, n) => tuned(`${id} ${n}`))), r => { scores(r, 'a', [0.8, 0.6]); scores(r, 'b', [0.8, 0.8]); scores(r, 'd', [null, null]); });
  assert.deepEqual(before.rows.filter(r => r.case_id === 'c').map(r => r.status), ['not_run', 'not_run']);
  const c = compareResults(before, after), text = resultComparisonMarkdown(c), of = (id: string) => c.cases.find(x => x.case_id === id)!;
  assert.deepEqual(c.plans_differ, ['a', 'b', 'c', 'd']); assert.match(text, /^# 결과물 평가 비교 \(live\)\n\n\*\*계획이 다릅니다\.\*\* .*: a, b, c, d\n/);
  // a는 +0.4, b는 -0.2. 실행끼리 짝지으면 +0.2, 실행을 모두 모아 평균끼리 빼면 또 다른 값이다.
  near(of('a').delta!, 0.4); near(of('b').delta!, -0.2); assert.deepEqual([of('c').delta, of('d').delta], [null, null]); near(c.all.delta!, 0.1); assert.equal(c.all.both, 2); near(c.kinds[0]!.delta!, 0.1);
  assert.deepEqual(c.one_sided, { before: ['d'], after: ['c'] }); assert.match(text, /- 이전만 채점됨: d\n- 이후만 채점됨: c/);
  assert.deepEqual([c.all.before, c.all.after].map(x => [x.runs, x.completed, x.scored]), [[8, 5, 5], [8, 6, 6]]);
  assert.match(text, /\| \+10\.0 \| 2 \|.*\| 8 \| 5 → 6 \| 5 → 6 \|/); assert.match(text, /\| c \| 없음 → 100\.0 \| 없음 \| 0 \|.*\| 2 \| 0 → 2 \| 0 → 2 \|/);
  // 하나만 달라도 다른 계획으로 보고 모두 요청마다 비교한다. a를 짝지었다면 변화가 0이다.
  const two = (b: GenerationRecord) => savedOf([['a', plain, 1], ['a', plain, 2], ['b', b, 1], ['b', b, 2]]);
  const part = compareResults(copy(await evaluate(two(plain)), r => scores(r, 'a', [0.2, 0.8])), copy(await evaluate(two(tuned('다름'))), r => scores(r, 'a', [null, 0.8])));
  assert.deepEqual(part.plans_differ, ['b']); near(part.all.delta!, 0.15); assert.equal(part.all.both, 2);
  // 계획 번호가 달라도 실행 수가 같으면 비교한다.
  const numbered = savedOf([['a', plain, 1], ['a', tuned('둘째'), 2]]), pick = (n: number) => evaluate(numbered, { select: { cases: null, plans: [n] } }); assert.deepEqual(compareResults(await pick(1), await pick(2)).plans_differ, ['a']);
});
test('비교(다른 계획): 요청, 자료, 기준, 사례, 실행 수가 다르면 거부하고, 계획이 요청한 자료가 다른 것은 적는다', async () => {
  const one = (record: GenerationRecord) => savedOf([['a', plain], ['b', record]]), before = await evaluate(one(plain)), other = tuned('다름');
  const text = `${base.request} 짧게 써줘.`, asking = { ...other, request: { ...other.request, request: text } }, reworded = await evaluate(one(asking), {}, {}, sig(), [caseOf('a'), caseOf('b', { input: asking.request as EvaluationCase['input'] })]);
  const material = structuredClone(bundleOf('a', 'b')); material.cases[1]!.materials[0]!.text = '바뀐 자료'; const criteria = structuredClone(bundleOf('a', 'b')); criteria.cases[1]!.criteria = ['다른 기준'];
  for (const [after, message] of [[reworded, /^요청이 달라 비교할 수 없습니다: b$/], [await evaluate(one(other), {}, {}, sig(), undefined, material), /^자료가 달라 비교할 수 없습니다: b$/], [await evaluate(one(other), {}, {}, sig(), undefined, criteria), /채점 기준이 달라 비교할 수 없습니다: b$/],
    [await evaluate(savedOf([['a', plain], ['c', other]])), /고른 사례나 사례마다의 실행 횟수가 달라/], [await evaluate(savedOf([['a', plain], ['b', other], ['b', other, 2]])), /고른 사례나 사례마다의 실행 횟수가 달라/]] as const) assert.throws(() => compareResults(before, after), (e: Error) => message.test(e.message), String(message));
  const without = await recordOf(checkRequest(base), checkPlan(base, 'material')), c = compareResults(before, await evaluate(one(without)));
  assert.deepEqual([c.plans_differ, c.materials_vary], [['b'], ['b']]); assert.match(resultComparisonMarkdown(c), /실행마다 넣은 자료가 다른 요청: b/);
});

test('자료 묶음: 계획이 나와야 하는 모든 시험 요청에 기준이 있고, 자료가 필요한 요청에는 새로 쓴 자료가 있다', () => {
  assert.deepEqual(prepared.cases.map(c => c.id).sort(), suite.filter(c => c.expected_status === 'draft').map(c => c.id).sort());
  for (const entry of prepared.cases) {
    const c = suite.find(c => c.id === entry.id)!, list = materialsOf(entry, c.input.request);
    if (c.plan_checks?.materials === 'required' || c.traits!.includes('missing_material')) assert.ok(list.some(m => !m.attached), c.id);
    assert.equal(list.filter(m => m.attached).length, c.input.request.split('[첨부 자료: ').length - 1, c.id);
    // 자료 하나를 그 이름으로 요청하는 계획이면 그 자료가 들어간다.
    for (const m of list) { const placed = placeMaterials([port('x', `${m.words[0]} 원문${m.key ? ` ${m.key}` : ''}`)], list.filter(o => o.id === m.id)); assert.ok(placed.ok); assert.equal(placed.inputs.x, m.text); }
  }
  const text = (id: string) => prepared.cases.find(c => c.id === id)!; assert.equal([45_000, 28_500, 6_000, 13_200].reduce((a, b) => a + b), 92_700); assert.ok(text('expense_table').criteria[0]!.includes('92,700'));
  assert.notEqual(bundleIdentity(prepared).fingerprint, bundleIdentity({ ...prepared, cases: prepared.cases.slice(1) }).fingerprint);
});

test('결과물 채점 점검: 결과물마다 한 가지씩 망가뜨리고, 구별하지 못하는 채점 모델은 드러난다', async () => {
  const names = Object.keys(RESULT_DEFECTS) as ResultDefect[], aimed = new Map(resultCheckBases.flatMap(b => names.map(d => [checkResult(b, d).trim(), RESULT_DEFECTS[d].criterion as string] as const)));
  assert.equal(aimed.size, resultCheckBases.length * names.length); for (const b of resultCheckBases) assert.ok(!aimed.has(b.result));
  assert.deepEqual(names.map(d => RESULT_DEFECTS[d].criterion), RESULT_CRITERIA.map(c => c.id));
  const text = (data: any) => data.result.parts.map((p: any) => p.text).join('\n\n'), sharp = judgeOf((id, data) => aimed.get(text(data)) === id ? 'unmet' : 'met'), check = (judge: Judge) => checkJudge(judge, { ledger: ledgerOf(), target: RESULT_CHECK }, sig());
  const ok = await check(sharp), blind = await check(judgeOf()); assert.deepEqual([ok, blind].map(judgeCheckPassed), [true, false]); assert.equal(ok.results.length, 10);
  assert.match(judgeCheckMarkdown(ok, RESULT_CHECK), /\| club_report \| 자료에 없는 사실을 넣음 \| 100\.0 \| 75\.0 \| -25\.0 \| 예 \| 없는 사실을 지어내지 않았다 \| 100\.0 → 0\.0 \|/);
  assert.equal((parseJudgeCheckOptions(['--demo', '--target', 'result']) as { target: string }).target, 'result'); assert.equal((parseJudgeCheckOptions(['--demo']) as { target: string }).target, 'plan'); assert.throws(() => parseJudgeCheckOptions(['--demo', '--target', 'x']), /--target/);
});

test('계획 평가 보고서: 오류 코드는 코드별 개수로 남고, 목록으로 남긴 예전 보고서도 읽고 비교한다', async () => {
  const c = suite.find(c => c.id === 'meeting_summary')!, record = await generateWorkflow(c.input, fixtureProvider(c)), many = structuredClone(record);
  many.outcome = 'failed'; many.error = { code: 'VALIDATION_FAILED', message: 'x' }; many.validation = { passed: false, errors: Array.from({ length: 7291 }, (_, i) => ({ code: i % 3 ? 'UNCONNECTED_INPUT' : 'CYCLE', path: 'p', message: 'm' })) } as unknown as GenerationRecord['validation'];
  const row = score(c, many, 1); assert.deepEqual(row.error_code_counts, { VALIDATION_FAILED: 1, CYCLE: 2431, UNCONNECTED_INPUT: 4860 }); assert.ok(JSON.stringify(row).length < 5000);
  const report = await evaluateSuite([c], { mode: 'demo' }, fixtureProvider, sig(), async () => {}), old = structuredClone(report) as any; for (const x of old.rows) { delete x.error_code_counts; x.error_codes = ['CYCLE', 'CYCLE']; }
  assert.equal(compareReports(old, report).compared, 1);
  const work = await mkdtemp(resolve(tmpdir(), 'kan38-'));
  try { await mkdir(resolve(work, 'meeting_summary-1')); await writeFile(resolve(work, 'meeting_summary-1/record.json'), JSON.stringify(record)); await writeFile(resolve(work, 'report.json'), JSON.stringify(old)); assert.equal((await loadEvaluation(work)).items.length, 1); }
  finally { await rm(work, { recursive: true, force: true }); }
});
test('결과물 보고서: 가장 긴 판정이 가득한 가장 큰 보고서도 읽기 한도 안이다', async () => {
  const long = (n: number) => '\u0001'.repeat(n), bundle = structuredClone(bundleOf('a')); bundle.cases[0]!.criteria = Array.from({ length: MAX_CASE_CRITERIA }, () => long(MAX_CRITERION_CHARS));
  const judge = judgeOf(() => ['unmet', 'part:1']), wordy: Judge = { ...judge, provider: { async generate(q) { const r = await judge.provider.generate(q), a = JSON.parse(r.text); for (const v of Object.values<any>(a.results)) v.reason = `a${long(MAX_REASON_CHARS - 2)}a`; return { ...r, text: JSON.stringify(a) }; } } };
  const r = await evaluate(savedOf([['a', plain]]), { judge: wordy, runner: runnerOf(() => ({ text: `a${long(1000)}` })) }, {}, sig(), undefined, bundle), size = (x: unknown) => Buffer.byteLength(JSON.stringify(x, null, 2));
  assert.equal(r.rows[0]!.content!.status, 'scored'); assert.ok(size(r.rows[0]) > 80_000);
  // 요약에는 미충족 기준의 이름이 한 번 더 들어가고, 단계는 30개까지다. 30개일 때의 몫을 넉넉히 더해 가장 큰 수로 늘린다.
  assert.ok((size(r) + 30 * 1000) * MAX_RUNS <= MAX_REPORT_BYTES, `${size(r)} × ${MAX_RUNS} / ${MAX_REPORT_BYTES}`);
});

test('CLI: 계획 만들기부터 결과물 평가, 비교, 점검까지 고정 응답으로 돌고, 상한 없는 --live는 아무것도 만들지 않는다', async () => {
  const work = await mkdtemp(resolve(tmpdir(), 'kan38-')), env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  const run = (file: string, ...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>(done => {
    const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), resolve(root, 'src/evaluation', file), ...args], { cwd: work, env }); let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; }); child.stderr.on('data', d => { stderr += d; }); child.on('close', status => done({ status, stdout, stderr }));
  });
  try {
    const refused = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve(root, 'src/evaluation/results-cli.ts'), '--live', '--plans', 'x', '--price', '1/2'], { cwd: work, env, encoding: 'utf8' });
    assert.equal(refused.status, 1); assert.match(refused.stderr, /비용 상한이 필요합니다/); assert.deepEqual(await readdir(work), []);
    const plans = await run('cli.ts', '--demo', '--cases', casesFile), folder = /평가 폴더: (.+)/.exec(plans.stdout)![1]!.trim(), args = ['--demo', '--plans', folder, '--cases', casesFile, '--materials', bundleFile];
    const [first, second, check] = await Promise.all([run('results-cli.ts', ...args), run('results-cli.ts', ...args), run('judge-check-cli.ts', '--demo', '--target', 'result')]);
    assert.equal(first.status, 0, first.stderr); assert.equal(second.status, 0, second.stderr); assert.equal(check.status, 0, check.stderr); assert.match(first.stdout, /실제 AI의 것이 아닙니다/); assert.match(check.stdout, /채점 모델 점검: 결과물/);
    const [a, b] = [first, second].map(x => /결과 폴더: (.+)/.exec(x.stdout)![1]!.trim()) as [string, string], report = JSON.parse(await readFile(resolve(a, 'report.json'), 'utf8')) as ResultSummary, done = report.rows.find(r => r.approvals)!;
    assert.ok(done && report.metrics.all.scored > 5 && report.usage.spent_usd === null); assert.ok(report.rows.every(r => r.status === 'completed' || r.status === 'not_run' && r.code && r.detail));
    assert.deepEqual((await readdir(resolve(a, `${done.case_id}-1-1`))).sort(), ['execution-1.json', 'execution-2.json', 'result.md']); assert.ok((await stat(resolve(a, 'materials.json'))).size > 1000); assert.match(await readFile(resolve(a, 'summary.md'), 'utf8'), /# 결과물 평가 \(demo\)/);
    const compared = await run('compare-cli.ts', '--before', resolve(a, 'report.json'), '--after', resolve(b, 'report.json')); assert.equal(compared.status, 0, compared.stderr); assert.match(compared.stdout, /결과물 점수: 100\.0 → 100\.0 \/ 양쪽 다 채점한 실행 \d+개의 변화 0\.0 \/ 완료 (\d+) → \1/); assert.doesNotMatch(compared.stdout, /계획이 다릅니다/);
    const tunedReport = copy(report, r => { r.rows.find(x => x.content)!.plan_fingerprint = '0'.repeat(64); }); await writeFile(resolve(work, 'tuned.json'), JSON.stringify(tunedReport));
    const differ = await run('compare-cli.ts', '--before', resolve(a, 'report.json'), '--after', resolve(work, 'tuned.json')); assert.equal(differ.status, 0, differ.stderr); assert.match(differ.stdout, /^계획이 다릅니다: /);
    const mixed = await run('compare-cli.ts', '--before', resolve(folder, 'report.json'), '--after', resolve(a, 'report.json')); assert.equal(mixed.status, 1); assert.match(mixed.stderr, /계획 평가와는 비교할 수 없습니다/);
  } finally { await rm(work, { recursive: true, force: true }); }
});
test('고정 응답 실행기와 상한 오류: 상한에 걸린 호출은 모델 호출로 세지 않는다', async () => {
  const r = await evaluate(savedOf([['a', plain]]), { mode: 'demo', runner: fixtureRunner(), judge: fixtureJudge(), ledger: new Ledger() }); assert.deepEqual([r.rows[0]!.status, r.rows[0]!.usage.complete, r.usage.spent_usd], ['completed', false, null]);
  const refused = await evaluate(savedOf([['a', plain]]), { runner: runnerOf(() => new BudgetStoppedError()) }); assert.deepEqual([refused.rows[0]!.status, refused.rows[0]!.code, refused.rows[0]!.model_calls], ['stopped', 'BUDGET_STOPPED', 0]);
});

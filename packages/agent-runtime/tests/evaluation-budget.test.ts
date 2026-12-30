import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { evaluateSuite, fixtureProvider, rejudgeSuite, SuiteSchema, summaryMarkdown, type EvaluationSummary, type InterruptedItem, type SavedEvaluation } from '../src/evaluation/generator.js';
import { loadEvaluation } from '../src/evaluation/saved.js';
import { compareReports } from '../src/evaluation/compare.js';
import { BudgetStoppedError, Ledger, maxInputTokens, meteredGenerator, meteredProvider } from '../src/evaluation/budget.js';
import { fixtureJudge, JUDGE_MAX_OUTPUT_TOKENS, type Judge } from '../src/evaluation/judge.js';
import { parseEvaluationOptions, parseJudgeCheckOptions, UsageError } from '../src/evaluation/options.js';
import { generateWorkflow, LimitsSchema } from '../src/generator/generate.js';
import { GenerationError, type GenerationProvider } from '../src/generator/provider.js';
import { ProviderError, type Usage } from '../src/types.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cases = SuiteSchema.parse(JSON.parse(await readFile(resolve(root, 'examples/generator/evaluation-cases.json'), 'utf8')));
const sig = () => new AbortController().signal, noSave = async () => {}, near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ${b}`);
const usage = (input: number, output: number): Usage => ({ input_tokens: input, output_tokens: output, total_tokens: input + output });
const price = { input: 1, output: 10 }, maxOutput = LimitsSchema.parse({}).maxOutputTokens;
/** Fixed plans posing as a live model, with the usage the test wants. No network. */
const live = (use: (input: { system: string; context: string; maxOutputTokens: number }) => Usage | null, before: () => Promise<void> = async () => {}) => (c: typeof cases[number]): GenerationProvider =>
  ({ model: 'fake-live', mode: 'live', async generate(input) { await before(); return { ...await fixtureProvider(c).generate(input), usage: use(input) }; } });
const liveJudge = (use: Usage | null = usage(1000, 100)): Judge => { const j = fixtureJudge(); return { model: 'fake-judge', mode: 'live', provider: { async generate(r) { return { ...await j.provider.generate(r), usage: use }; } } }; };

test('장부: 가장 비싸게 끝나도 상한을 넘지 않을 때만 시작하고, 한 번 거부하면 끝까지 거부한다', () => {
  const ledger = new Ledger({ limitUsd: 0.03, prices: { generator: price } }); // 1,000 입력 + 900 출력 = 0.01달러
  const a = ledger.reserve('generator', 1000, 900), b = ledger.reserve('generator', 1000, 900), c = ledger.reserve('generator', 1000, 900);
  // 진행 중인 호출의 몫까지 더해 상한에 닿았다.
  assert.throws(() => ledger.reserve('generator', 1, 1), BudgetStoppedError); assert.equal(ledger.stopped, true);
  a(usage(100, 10)); b(null); c(usage(1000, 900));
  near(ledger.snapshot().spent_usd!, 0.0002 + 0.01 + 0.01);
  assert.throws(() => ledger.reserve('generator', 1, 1), BudgetStoppedError);
  assert.deepEqual({ ...ledger.snapshot().generator, usd: 0 }, { calls: 3, input_tokens: 1100, output_tokens: 910, unknown_usage_calls: 1, usd: 0 });
});
test('장부: 출력에 드러나지 않은 생각 토큰은 전체에서 입력을 뺀 만큼 출력으로 센다. 단가는 모델마다 따로다', () => {
  const ledger = new Ledger({ limitUsd: 1, prices: { generator: price, judge: { input: 2, output: 20 } } });
  ledger.reserve('generator', 10, 10)({ input_tokens: 100, output_tokens: 50, total_tokens: 400 });
  ledger.reserve('judge', 10, 10)(usage(100, 50));
  near(ledger.snapshot().generator.usd!, (100 + 3000) / 1e6); near(ledger.snapshot().judge.usd!, (200 + 1000) / 1e6);
  assert.equal(ledger.snapshot().generator.output_tokens, 300);
  for (const bad of [0, -1, NaN, Infinity]) { assert.throws(() => new Ledger({ limitUsd: bad, prices: {} })); assert.throws(() => new Ledger({ limitUsd: 1, prices: { judge: { input: 1, output: bad } } })); }
});
test('입력 토큰의 최대치는 보내는 글의 UTF-8 바이트 수보다 작지 않다', () => {
  assert.ok(maxInputTokens('가나다', 'abc') >= 12); assert.ok(maxInputTokens(undefined) > 0);
});

test('재시도와 구조 보정도 호출마다 세고, 사용량을 모르는 호출은 가장 비싼 경우로 센다', async () => {
  const c = cases.find(c => c.id === 'meeting_summary')!, ledger = new Ledger({ limitUsd: 10, prices: { generator: price } }), sent: number[] = [];
  let call = 0;
  const provider: GenerationProvider = { model: 'x', mode: 'live', async generate(input) {
    sent.push(maxInputTokens(input.system, input.context));
    if (call++ === 0) throw new GenerationError('HTTP_503', 'x', true);
    if (call === 2) return { value: {}, usage: usage(1000, 100), response_id: null };
    return { ...await fixtureProvider(c).generate(input), usage: usage(2000, 200) };
  } };
  const record = await generateWorkflow(c.input, meteredGenerator(provider, ledger), { retryDelayMs: 0 });
  assert.equal(record.outcome, 'draft'); assert.equal(record.stats.api_retries, 1); assert.equal(record.stats.repairs, 1);
  const s = ledger.snapshot(); assert.equal(s.generator.calls, 3); assert.equal(s.generator.unknown_usage_calls, 1);
  const known = (3000 + 3000) / 1e6;
  // 첫 호출은 보낸 글과 출력 한도를 다 쓴 것으로 센다(출력 스키마 몫이 더 있다).
  assert.ok(s.spent_usd! > known + (sent[0]! + maxOutput * 10) / 1e6);
});
test('실패한 채점 호출의 사용량도 센다', async () => {
  const ledger = new Ledger({ limitUsd: 10, prices: { judge: price } }), fail = (e: Error) => meteredProvider({ async generate() { throw e; } }, 'judge', ledger).generate({ system: 's', prompt: 'p', maxOutputTokens: 1000 });
  await assert.rejects(fail(new ProviderError('incomplete', 'x', { usage: usage(500, 1000) }))); near(ledger.snapshot().spent_usd!, 10_500 / 1e6);
  await assert.rejects(fail(new ProviderError('network', 'x'))); assert.equal(ledger.snapshot().judge.unknown_usage_calls, 1); assert.ok(ledger.snapshot().spent_usd! > 20_500 / 1e6);
});

test('상한이나 단가 없이 실제 모델 평가를 켜면 모델을 한 번도 부르지 않고 거부한다', async () => {
  let called = 0; const count = (c: typeof cases[number]) => { called++; return live(() => null)(c); };
  const only = { limitUsd: 5, prices: { generator: price } };
  for (const settings of [{}, { ledger: new Ledger() }, { ledger: new Ledger({ limitUsd: 5, prices: { judge: price } }) }, { ledger: new Ledger(only), judge: liveJudge() }])
    await assert.rejects(evaluateSuite(cases, { mode: 'live', ...settings }, count, sig(), noSave), /EVALUATION_BUDGET_REQUIRED/);
  assert.equal(called, 0);
});

for (const concurrency of [1, 3]) test(`상한을 넘길 수 있는 다음 호출을 시작하지 않고 멈추며 그때까지의 결과와 비용이 남는다 (동시 ${concurrency})`, async () => {
  const limitUsd = 0.6, ledger = new Ledger({ limitUsd, prices: { generator: price, judge: price } });
  const saved: EvaluationSummary[] = [], cut: InterruptedItem[] = [];
  // 모든 호출이 실제로 가장 비싸게 끝나도 상한을 넘지 않는다.
  const worst = live(i => usage(maxInputTokens(i.system, i.context), i.maxOutputTokens), () => delay(2));
  const r = await evaluateSuite(cases, { mode: 'live', ledger, judge: liveJudge(usage(20_000, JUDGE_MAX_OUTPUT_TOKENS)), concurrency }, worst, sig(), async (_row, _record, s) => { saved.push(s); }, async item => { cut.push(item); });
  assert.ok(r.usage.spent_usd! <= limitUsd, String(r.usage.spent_usd)); assert.ok(r.usage.spent_usd! > limitUsd / 3);
  assert.equal(r.usage.budget_stopped, true); assert.ok(r.evaluated > 0 && r.evaluated < r.planned); assert.equal(saved.length, r.evaluated); assert.equal(r.cancelled, false);
  assert.ok(saved.at(-1)!.usage.spent_usd! > 0); assert.equal(r.usage.generator.calls + r.usage.judge.calls > 0, true);
  // 멈춘 요청은 모델의 실패로 세지 않는다.
  assert.equal(r.metrics.failed_count, 0); assert.deepEqual(r.interrupted, cut); assert.ok(r.rows.every(x => x.outcome !== 'failed'));
  assert.match(summaryMarkdown(r), /비용 상한 때문에 멈췄습니다/); assert.throws(() => compareReports(r, r), /비용 상한/);
});
test('계획 생성만 하는 평가도 상한에서 멈추고, 구조 보정 도중에 멈춘 요청은 실패로 세지 않는다', async () => {
  const c = cases.find(c => c.id === 'meeting_summary')!, ledger = new Ledger({ limitUsd: 0.25, prices: { generator: price } }), cut: InterruptedItem[] = [];
  let calls = 0;
  // 두 번째 요청의 첫 응답이 구조 검사에 걸려 보정이 필요하지만, 보정 호출은 상한을 넘길 수 있다.
  const provider: GenerationProvider = { model: 'x', mode: 'live', async generate(input) {
    return { ...(++calls === 2 ? { value: {}, response_id: null } : await fixtureProvider(c).generate(input)), usage: usage(10_000, calls === 2 ? 8000 : 5000) };
  } };
  const r = await evaluateSuite([c, { ...c, id: 'second' }, { ...c, id: 'third' }], { mode: 'live', ledger }, () => provider, sig(), noSave, async item => { cut.push(item); });
  assert.equal(calls, 2); assert.equal(r.usage.generator.calls, 2); near(r.usage.spent_usd!, (20_000 + 130_000) / 1e6);
  assert.deepEqual(r.rows.map(x => x.case_id), ['meeting_summary']); assert.deepEqual(cut, [{ case_id: 'second', repetition: 1, code: 'BUDGET_STOPPED' }]); assert.equal(r.metrics.failed_count, 0);
});
test('만든 뒤 채점할 비용이 모자라면 계획은 남고, 다시 채점하면 끝난다', async () => {
  const list = [cases.find(c => c.id === 'meeting_summary')!], items: SavedEvaluation['items'] = [];
  const worstJudge = (JUDGE_MAX_OUTPUT_TOKENS * 1000) / 1e6;
  const r = await evaluateSuite(list, { mode: 'live', ledger: new Ledger({ limitUsd: 1, prices: { generator: price, judge: { input: 1, output: 1000 } } }), judge: liveJudge() }, live(() => usage(5000, 2000)), sig(), async (row, record) => { items.push({ case_id: row.case_id, repetition: row.repetition, record }); });
  assert.ok(worstJudge > 1);
  assert.deepEqual([r.evaluated, r.rows[0]!.outcome, r.rows[0]!.content!.status, r.rows[0]!.content!.code], [1, 'draft', 'not_run', 'BUDGET_STOPPED']);
  assert.throws(() => compareReports(r, r), /채점이 끝나지 않은/);
  const saved: SavedEvaluation = { id: 'x', mode: 'live', max_repairs: 2, planned: 1, repeat: 1, items };
  await assert.rejects(rejudgeSuite(list, saved, { judge: liveJudge() }, sig(), noSave), /BUDGET_REQUIRED/);
  const again = await rejudgeSuite(list, saved, { judge: liveJudge(), ledger: new Ledger({ limitUsd: 1, prices: { judge: price } }) }, sig(), noSave);
  assert.equal(again.rows[0]!.content!.status, 'scored'); near(again.usage.spent_usd!, 2000 / 1e6); assert.equal(compareReports(again, again).content!.all.delta, 0);
});

test('동시 실행: 정한 수까지만 함께 돌고, 결과는 사례 순서이며 저장은 겹치지 않는다', async () => {
  let running = 0, most = 0, writing = 0; const sizes: number[] = [];
  const order = new Map(cases.map((c, i) => [c.id, i]));
  const provider = (c: typeof cases[number]): GenerationProvider => ({ model: 'x', mode: 'demo', async generate(i) { most = Math.max(most, ++running); await delay(order.get(c.id)! % 3 * 5 + 1); running--; return fixtureProvider(c).generate(i); } });
  const r = await evaluateSuite(cases, { mode: 'demo', concurrency: 3 }, provider, sig(), async (_r, _d, s) => { assert.equal(writing++, 0); await delay(1); writing--; sizes.push(s.rows.length); });
  assert.equal(most, 3); assert.deepEqual(r.rows.map(x => x.case_id), cases.map(c => c.id));
  assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b)); assert.equal(sizes.at(-1), cases.length);
  await assert.rejects(evaluateSuite(cases, { mode: 'demo', concurrency: 6 }, fixtureProvider, sig(), noSave));
});
test('동시 실행: 취소하면 새 요청을 시작하지 않고, 하던 요청은 실패로 세지 않는다', async () => {
  const stop = new AbortController(); let started = 0;
  const provider = (c: typeof cases[number]): GenerationProvider => ({ model: 'x', mode: 'demo', async generate(i) {
    if (++started === 4) stop.abort();
    await delay(started <= 1 ? 1 : 20, undefined, { signal: i.signal }).catch(() => { throw new GenerationError('CANCELLED', 'x'); });
    return fixtureProvider(c).generate(i);
  } });
  const r = await evaluateSuite(cases, { mode: 'demo', concurrency: 3 }, provider, stop.signal, noSave);
  assert.equal(r.cancelled, true); assert.equal(started, 4); assert.equal(r.evaluated + r.interrupted.length, 4); assert.equal(r.metrics.failed_count, 0);
  assert.ok(r.interrupted.every(i => i.code === 'CANCELLED'));
});
test('동시 실행: 저장에 실패하면 새 요청을 시작하지 않고 오류를 알린다', async () => {
  let started = 0;
  await assert.rejects(evaluateSuite(cases, { mode: 'demo', concurrency: 3 }, c => { started++; return fixtureProvider(c); }, sig(), async () => { throw new Error('disk'); }), /disk/);
  assert.ok(started <= 6, String(started));
});
test('동시 실행: 두 번째 기록을 저장하지 못해도 보고서에는 저장된 계획만 있어 다시 채점할 수 있다', async () => {
  const work = await mkdtemp(resolve(tmpdir(), 'kan107-')), list = cases.slice(0, 2); let writes = 0, waiting = 0, release = () => {};
  // 두 계획이 모두 만들어진 뒤에 첫 저장이 시작되게 한다.
  const both = new Promise<void>(done => { release = done; });
  const provider = (c: typeof cases[number]): GenerationProvider => ({ model: 'x', mode: 'demo', async generate(i) { if (++waiting === 2) release(); await both; return fixtureProvider(c).generate(i); } });
  try {
    await assert.rejects(evaluateSuite(list, { mode: 'demo', concurrency: 2 }, provider, sig(), async (row, record, summary) => {
      await delay(20);
      if (++writes === 2) throw new Error('disk');
      const folder = resolve(work, `${row.case_id}-${row.repetition}`); await mkdir(folder);
      await writeFile(resolve(folder, 'record.json'), JSON.stringify(record)); await writeFile(resolve(work, 'report.json'), JSON.stringify(summary));
    }), /disk/);
    assert.equal(writes, 2);
    const saved = await loadEvaluation(work); assert.equal(saved.items.length, 1); assert.equal(saved.planned, 2);
    const again = await rejudgeSuite(list, saved, { judge: fixtureJudge() }, sig(), noSave); assert.equal(again.metrics.content!.all.scored, 1);
  } finally { await rm(work, { recursive: true, force: true }); }
});
test('동시 실행: 멈춘 요청도 기록을 저장할 차례가 되어야 보고서에 나온다', async () => {
  const stop = new AbortController(), seen: string[][] = []; let started = 0;
  const provider = (): GenerationProvider => ({ model: 'x', mode: 'demo', async generate() { if (++started === 3) stop.abort(); await delay(5); throw new GenerationError('CANCELLED', 'x'); } });
  const r = await evaluateSuite(cases, { mode: 'demo', concurrency: 3 }, provider, stop.signal, noSave, async (_item, _record, s) => { seen.push(s.interrupted.map(i => i.case_id)); await delay(5); });
  assert.deepEqual(seen.map(s => s.length), [1, 2, 3]); assert.equal(r.interrupted.length, 3);
});

test('명령: 실제 모델 평가는 상한과 단가가 모두 있어야 하고, 잘못된 조합을 거부한다', () => {
  const parse = (...args: string[]) => parseEvaluationOptions(args), full = ['--live', '--budget', '5', '--price', '1.5/6'];
  for (const [args, message] of [
    [['--live'], /--budget/], [['--live', '--price', '1/2'], /--budget/], [['--live', '--budget', '5'], /--price/], [['--live', '--budget', '0', '--price', '1/2'], /--budget/],
    [['--live', '--budget', '5', '--price', '1'], /--price/], [['--live', '--budget', '5', '--price', '1/0'], /--price/], [['--live', '--budget', '5', '--price', '1/2/3'], /--price/],
    [[...full, '--judge-model', 'j'], /--judge-price/], [[...full, '--judge-price', '1/2'], /--judge-model/], [['--demo', '--budget', '5'], /--live에서만/], [[], /--demo 또는 --live/], [['--demo', '--live'], /--demo 또는 --live/],
    [['--demo', '--set', 'all2'], /--set/], [['--demo', '--concurrency', '6'], /--concurrency/], [['--demo', '--repeat', '0'], /--repeat/], [['--demo', '--nope'], /옵션/],
    [['--live', '--budget', '5', '--rejudge', 'x'], /--judge-model/], [['--demo', '--rejudge', 'x', '--set', 'tune'], /--set/],
  ] as [string[], RegExp][]) assert.throws(() => parse(...args), (e: Error) => e instanceof UsageError && message.test(e.message), args.join(' '));
  assert.deepEqual(parse(...full, '--judge-model', 'j', '--judge-price', '2/8'), { mode: 'live', cases: 'examples/generator/evaluation-cases.json', caseId: null, set: 'tune', repeat: 1, maxRepairs: undefined, concurrency: 2, judgeModel: 'j', budget: { limitUsd: 5, prices: { generator: { input: 1.5, output: 6 }, judge: { input: 2, output: 8 } } }, rejudge: null });
  assert.deepEqual((parse('--live', '--budget', '5', '--rejudge', 'x', '--judge-model', 'j', '--judge-price', '2/8') as { budget: unknown }).budget, { limitUsd: 5, prices: { judge: { input: 2, output: 8 } } });
  assert.throws(() => parseJudgeCheckOptions(['--live', '--judge-model', 'j', '--judge-price', '1/2']), /--budget/); assert.throws(() => parseJudgeCheckOptions(['--live', '--budget', '1']), /--judge-model/);
});
test('CLI: 상한 없이 --live를 켜면 평가 폴더도 만들지 않고 끝난다', async () => {
  const work = await mkdtemp(resolve(tmpdir(), 'kan107-'));
  try {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), resolve(root, 'src/evaluation/cli.ts'), '--live', '--price', '1/2'], { cwd: work, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1); assert.match(r.stderr, /비용 상한이 필요합니다/); assert.equal(r.stdout, ''); assert.deepEqual(await readdir(work), []);
  } finally { await rm(work, { recursive: true, force: true }); }
});

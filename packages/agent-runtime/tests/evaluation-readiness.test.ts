import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { SuiteSchema, evaluateSuite, fixtureProvider, metrics, readinessMetrics, score, summaryMarkdown, SCORING_VERSION, MAX_CASES, type EvaluationCase, type EvaluationRow } from '../src/evaluation/generator.js';
import { compareReports, comparisonMarkdown } from '../src/evaluation/compare.js';
import { generateWorkflow } from '../src/generator/generate.js';
import type { GenerationProvider } from '../src/generator/provider.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const raw = JSON.parse(await readFile(resolve(root, 'examples/generator/evaluation-cases.json'), 'utf8'));
const cases = SuiteSchema.parse(raw);
const sig = () => new AbortController().signal;
const byId = (id: string) => cases.find(c => c.id === id)!;
// 첫 응답은 구조 검사에 실패하고, 이후 응답은 고정 fixture를 돌려준다.
const repairing = (c: EvaluationCase): GenerationProvider => {
  const fixture = fixtureProvider(c); let calls = 0;
  return { model: 'fixture-no-model', mode: 'demo', async generate(input) { return calls++ === 0 ? { value: {}, usage: null, response_id: null } : fixture.generate(input); } };
};

test('구조 보정 한도: 0이면 첫 응답만 검증, 지정하지 않으면 기본 2회', async () => {
  const c = byId('clear');
  const zero = await evaluateSuite([c], { mode: 'demo', limits: { maxRepairs: 0 } }, repairing, sig(), async () => {});
  assert.equal(zero.max_repairs, 0);
  assert.equal(zero.rows[0]!.model_calls, 1); assert.equal(zero.rows[0]!.repairs, 0); assert.equal(zero.rows[0]!.outcome, 'failed');
  const one = await evaluateSuite([c], { mode: 'demo', limits: { maxRepairs: 1 } }, repairing, sig(), async () => {});
  assert.equal(one.max_repairs, 1); assert.equal(one.rows[0]!.model_calls, 2); assert.equal(one.rows[0]!.outcome, 'draft');
  const fallback = await evaluateSuite([c], { mode: 'demo' }, fixtureProvider, sig(), async () => {});
  assert.equal(fallback.max_repairs, 2); assert.equal(fallback.scoring_version, SCORING_VERSION);
  assert.match(summaryMarkdown(zero), /구조 보정 최대 0회/);
  await assert.rejects(evaluateSuite([c], { mode: 'demo', limits: { maxRepairs: 6 } }, fixtureProvider, sig(), async () => {}));
});

test('사례 수는 100개까지 받는다', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...raw[0], id: `case-${i}` }));
  assert.equal(SuiteSchema.safeParse(many(MAX_CASES)).success, true);
  assert.equal(SuiteSchema.safeParse(many(MAX_CASES + 1)).success, false);
});

test('준비 검사 필드가 없는 기존 사례는 그대로 동작하고 준비 지표는 미측정', async () => {
  const legacy = cases.map(({ readiness_checks: _, ...c }) => c);
  const r = await evaluateSuite(legacy, { mode: 'demo' }, fixtureProvider, sig(), async () => {});
  assert.ok(r.rows.every(row => row.readiness === null));
  assert.equal(r.metrics.automatic_pass_rate, 1);
  assert.equal(r.metrics.readiness.specified, 0);
  assert.equal(r.metrics.readiness.status_match.rate, null); assert.equal(r.metrics.readiness.over_block.rate, null);
  assert.match(summaryMarkdown(r), /readiness_checks\)을 지정한 사례가 없습니다/);
});

test('예시 사례(Demo): 요청만 채운 상태와 자료까지 채운 상태로 준비 판정을 채점', async () => {
  const r = await evaluateSuite(['clear', 'ambiguous', 'conflict', 'missing_material', 'missing_tool'].map(byId), { mode: 'demo' }, fixtureProvider, sig(), async () => {});
  const row = (id: string) => r.rows.find(x => x.case_id === id)!.readiness!;
  assert.deepEqual(row('clear'), { expected_status: 'ready', expected_codes: [], evaluated: true, actual_status: 'ready', status_matched: true, actual_codes: [] });
  // fill_inputs가 없으면 앱처럼 user_request만 채운다: 따로 요청한 필수 자료가 비어 MISSING_INPUT.
  assert.deepEqual(row('missing_material'), { expected_status: 'blocked', expected_codes: null, evaluated: true, actual_status: 'blocked', status_matched: true, actual_codes: ['MISSING_INPUT'] });
  // fill_inputs는 모든 Input 포트를 채우므로 도구 연결만 남는다.
  assert.deepEqual(row('missing_tool'), { expected_status: 'blocked', expected_codes: ['TOOL_CONNECTION_REQUIRED'], evaluated: true, actual_status: 'blocked', status_matched: true, actual_codes: ['TOOL_CONNECTION_REQUIRED'] });
  assert.equal(r.rows.find(x => x.case_id === 'ambiguous')!.readiness, null);
  const m = r.metrics.readiness;
  assert.equal(m.specified, 3); assert.equal(m.evaluated, 3); assert.equal(m.codes_evaluated, 2);
  assert.deepEqual(m.status_match, { count: 3, denominator: 3, rate: 1 });
  assert.deepEqual(m.over_block, { count: 0, denominator: 1, rate: 0 });
  assert.deepEqual(m.codes.TOOL_CONNECTION_REQUIRED, { precision: { count: 1, denominator: 1, rate: 1 }, recall: { count: 1, denominator: 1, rate: 1 } });
  assert.deepEqual(m.codes.MISSING_INPUT.precision, { count: 0, denominator: 0, rate: null });
  assert.match(summaryMarkdown(r), /판정 일치율: 100\.0% \(3\/3\)/);
});

test('입력을 비우면 과잉 차단으로 잡히고 이유 코드 정밀도가 떨어진다', async () => {
  const c = byId('clear'); const record = await generateWorkflow(c.input, fixtureProvider(c));
  const blocked = score({ ...c, readiness_checks: { expected_status: 'ready', expected_codes: [] } }, record, 1);
  assert.equal(blocked.readiness!.actual_status, 'blocked'); assert.equal(blocked.readiness!.status_matched, false);
  // 준비 판정은 자동 기준 통과에 반영하지 않는다.
  assert.equal(blocked.automatic_passed, true);
  const m = readinessMetrics([blocked]);
  assert.deepEqual(m.over_block, { count: 1, denominator: 1, rate: 1 });
  assert.deepEqual(m.codes.MISSING_INPUT, { precision: { count: 0, denominator: 1, rate: 0 }, recall: { count: 0, denominator: 0, rate: null } });
});

test('이유 코드별 정밀도·재현율은 행 단위 집합으로 센다', () => {
  const row = (expected: string[] | null, actual: string[], status: 'ready' | 'blocked' = 'blocked') => ({ readiness: {
    evaluated: true, expected_status: status, actual_status: actual.length ? 'blocked' : 'ready', status_matched: (actual.length ? 'blocked' : 'ready') === status,
    expected_codes: expected, actual_codes: actual } } as unknown as EvaluationRow);
  const m = readinessMetrics([
    row(['MISSING_INPUT'], ['MISSING_INPUT']),
    row(['MISSING_INPUT', 'HUMAN_ACTION_REQUIRED'], ['MISSING_INPUT']),
    row(['HUMAN_ACTION_REQUIRED'], ['TOOL_CONNECTION_REQUIRED']),
    row(null, ['TOOL_CONNECTION_REQUIRED']),
  ]);
  assert.equal(m.evaluated, 4); assert.equal(m.codes_evaluated, 3);
  assert.deepEqual(m.codes.MISSING_INPUT, { precision: { count: 2, denominator: 2, rate: 1 }, recall: { count: 2, denominator: 2, rate: 1 } });
  assert.deepEqual(m.codes.HUMAN_ACTION_REQUIRED.recall, { count: 0, denominator: 2, rate: 0 });
  assert.deepEqual(m.codes.TOOL_CONNECTION_REQUIRED.precision, { count: 0, denominator: 1, rate: 0 });
  assert.deepEqual(m.status_match, { count: 4, denominator: 4, rate: 1 });
});

test('계획이 없으면 준비 판정을 하지 않고 분모에서 뺀다', async () => {
  const c = byId('clear');
  const failed = await generateWorkflow(c.input, { model: 'fake', mode: 'test', async generate() { throw new Error(); } }, { maxApiRetries: 0 });
  const row = score(c, failed, 1);
  assert.deepEqual(row.readiness, { expected_status: 'ready', expected_codes: [], evaluated: false, actual_status: null, status_matched: null, actual_codes: [] });
  const m = metrics([row]).readiness;
  assert.equal(m.specified, 1); assert.equal(m.not_evaluated, 1); assert.deepEqual(m.status_match, { count: 0, denominator: 0, rate: null });
});

test('준비 검사는 앱처럼 user_request를 요청 문장으로 채우고, 자료를 채울 때 포트 이름을 가리지 않는다', async () => {
  const material = byId('missing_material'), clear = byId('clear'), input = (r: Awaited<ReturnType<typeof generateWorkflow>>) => r.response!.workflow!.nodes.find(n => n.type === 'input')!;
  // 자료도 사람 작업도 요청하지 않은 계획: 앱에서는 막히지 않고 실행된다. 비워 두면 user_request 때문에 막힌 것으로 잘못 보였다.
  const record = await generateWorkflow(material.input, fixtureProvider(material));
  input(record).output_ports = input(record).output_ports.filter(p => p.name === 'user_request');
  assert.deepEqual([score(material, record, 1).readiness!.actual_status, score(material, record, 1).readiness!.status_matched], ['ready', false]);
  // 모델이 자료 포트를 어떤 이름으로 만들어도 판정이 같다.
  const renamed = await generateWorkflow(clear.input, fixtureProvider(clear));
  input(renamed).output_ports = ['proposal_a', 'plans'].map(name => ({ ...input(renamed).output_ports[0]!, name }));
  assert.equal(score(clear, renamed, 1).readiness!.actual_status, 'ready');
});

test('준비 검사 필드 형식 검사', () => {
  const withChecks = (readiness_checks: unknown) => SuiteSchema.safeParse([{ ...raw[0], readiness_checks }]).success;
  assert.equal(withChecks({ expected_status: 'ready' }), true);
  assert.equal(withChecks({ expected_status: 'ready', expected_codes: ['MISSING_INPUT'] }), false);
  assert.equal(withChecks({ expected_status: 'blocked', expected_codes: [] }), false);
  assert.equal(withChecks({ expected_status: 'blocked', expected_codes: ['MISSING_INPUT', 'MISSING_INPUT'] }), false);
  assert.equal(withChecks({ expected_status: 'blocked', expected_codes: ['UNKNOWN_CODE'] }), false);
  assert.equal(withChecks({ expected_status: 'blocked', inputs: { a: 'x' } }), false);
  assert.equal(withChecks({ expected_status: 'maybe' }), false);
  assert.equal(withChecks({ expected_status: 'ready', extra: true }), false);
});

test('비교: 보정 한도가 다르면 조건이 다르다고 표시하고, 채점 버전이 다르면 거부', async () => {
  const base = await evaluateSuite(cases, { mode: 'demo' }, fixtureProvider, sig(), async () => {});
  const zero = await evaluateSuite(cases, { mode: 'demo', limits: { maxRepairs: 0 } }, fixtureProvider, sig(), async () => {});
  const same = compareReports(base, base);
  assert.deepEqual(same.conditions, { before: { max_repairs: 2 }, after: { max_repairs: 2 }, differ: false });
  const diff = compareReports(base, zero);
  assert.deepEqual(diff.conditions, { before: { max_repairs: 2 }, after: { max_repairs: 0 }, differ: true });
  assert.match(comparisonMarkdown(diff), /조건이 다릅니다.*2회 → 0회/);
  assert.throws(() => compareReports({ ...base, scoring_version: '2' }, base), /채점 버전 4/);
  const { max_repairs: _, ...noLimit } = base;
  assert.throws(() => compareReports(noLimit, base));
});

test('CLI: --max-repairs 값 검사와 report.json 기록 (Demo)', async () => {
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/evaluation/cli.ts', '--demo', ...args], { cwd: root, env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 30000 });
  for (const bad of ['6', '-1', '1.5', 'x']) {
    const r = run('--max-repairs', bad);
    assert.equal(r.status, 1); assert.doesNotMatch(r.stdout, /평가 폴더/);
  }
  const ok = run('--max-repairs', '0', '--case', 'clear');
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /구조 보정 최대 0회/);
  const dir = /평가 폴더: (.+)/.exec(ok.stdout)![1]!.trim();
  try {
    const report = JSON.parse(await readFile(resolve(dir, 'report.json'), 'utf8'));
    assert.equal(report.max_repairs, 0); assert.equal(report.scoring_version, SCORING_VERSION);
    assert.match(await readFile(resolve(dir, 'summary.md'), 'utf8'), /구조 보정 최대 0회/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

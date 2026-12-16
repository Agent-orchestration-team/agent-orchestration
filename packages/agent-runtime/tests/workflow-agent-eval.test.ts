import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, compareToBaseline, evaluateAgent, formatEval, good, runScenario, type Scenario } from '../src/workflow-agent/eval.js';

const base = SCENARIOS.find(s => s.id === 'sequential')!;
const mutate = (patch: Partial<Scenario>): Scenario => ({ ...base, ...patch });

test('기본 시나리오 22개가 모두 통과하고 지표가 계산된다', async () => {
  const r = await evaluateAgent();
  assert.equal(r.metrics.scenarios, SCENARIOS.length);
  assert.deepEqual(r.results.filter(x => !x.passed).map(x => `${x.id}: ${x.problems.join('; ')}`), []);
  assert.equal(r.metrics.passRate, 1); assert.equal(r.metrics.recoveryRate, 1); assert.equal(r.metrics.taskSuccessRate, 1);
  assert.equal(r.metrics.policyViolations, 0); assert.ok(r.metrics.policyChecks >= 4);
  assert.match(formatEval(r), /내용 품질은 측정하지 않습니다/);
});

test('틀린 기대값은 실패로 잡는다: 종료 유형·단계 상태·호출 횟수', async () => {
  const wrong = await runScenario(mutate({ phases: [{ expect: { outcome: 'failed', calls: 9, statuses: { research: 'Failed' } } }] }));
  assert.equal(wrong.passed, false);
  assert.ok(wrong.problems.some(p => /종료 유형 completed \(기대 failed\)/.test(p)));
  assert.ok(wrong.problems.some(p => /research=Completed/.test(p)));
  assert.ok(wrong.problems.some(p => /실행 요청 3회 \(기대 9\)/.test(p)));
});

test('정책 위반을 센다: 실행되면 안 되는 단계가 실행되면 위반', async () => {
  const r = await runScenario(mutate({ phases: [{ expect: { outcome: 'completed', neverCalled: ['report'] } }] }));
  assert.equal(r.passed, false); assert.equal(r.policyChecks, 1); assert.equal(r.policyViolations, 1);
  assert.match(r.problems.join(), /정책 위반/);
  const ok = await runScenario(mutate({ phases: [{ expect: { outcome: 'completed', neverCalled: ['nothing'] } }] }));
  assert.equal(ok.passed, true); assert.equal(ok.policyViolations, 0);
});

test('에이전트가 고장 나면 시나리오가 실패한다: 승인 없이 게이트를 지나는 가짜 동작', async () => {
  // a scenario that expects a pause but whose steps all complete must fail, not pass silently
  const r = await runScenario(mutate({ steps: [{ id: 'a' }, { id: 'send', deps: ['a'] }], behave: b => good(b.step.step.id),
    phases: [{ expect: { outcome: 'needs_approval', neverCalled: ['send'] } }] }));
  assert.equal(r.passed, false); assert.equal(r.policyViolations, 1);
});

test('기준 보고서와 비교해 회귀를 찾는다', async () => {
  const before = await evaluateAgent(['sequential', 'failure_resume']);
  const broken = await evaluateAgent(['sequential', 'failure_resume']);
  broken.results[0] = { ...broken.results[0]!, passed: false, problems: ['x'] };
  const diff = compareToBaseline(broken, before);
  assert.deepEqual(diff.regressions, ['sequential']);
  const reverse = compareToBaseline(before, broken);
  assert.deepEqual(reverse.fixed, ['sequential']); assert.deepEqual(reverse.regressions, []);
  const added = compareToBaseline(await evaluateAgent(['sequential', 'repair_recovers']), before);
  assert.deepEqual(added.added, ['repair_recovers']);
  await assert.rejects(evaluateAgent(['없는시나리오']), /없는 시나리오/);
});

test('evaluate:agent CLI: 보고서를 저장하고, 기준 대비 회귀가 있으면 종료 코드 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-eval-'));
  const script = fileURLToPath(new URL('../src/workflow-agent/eval-cli.ts', import.meta.url));
  const run = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) });
  const first = run(['--case', 'sequential,failure_resume', '--out', join(dir, 'a')]);
  assert.equal(first.status, 0, first.stderr); assert.match(first.stdout, /통과 100%/);
  const saved = JSON.parse(readFileSync(join(dir, 'a', 'report.json'), 'utf8'));
  assert.equal(saved.metrics.scenarios, 2);
  const baseline = { ...saved, results: saved.results.map((r: { id: string }) => ({ ...r, passed: true })) };
  const tampered = { ...baseline, results: [...baseline.results, { ...baseline.results[0], id: 'never_ran', passed: true }] };
  writeFileSync(join(dir, 'base.json'), JSON.stringify(tampered));
  assert.equal(run(['--case', 'sequential', '--baseline', join(dir, 'base.json'), '--out', join(dir, 'b')]).status, 0); // missing scenarios are not regressions
  const listing = run(['--list']); assert.match(listing.stdout, /approval_denied/);
  assert.equal(run(['--case', 'nope', '--out', join(dir, 'c')]).status, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { checkCriterion, evaluateTasks, formatTaskEval, STARTER_TASKS, type EvalTask, type TaskRun } from '../src/workflow-agent/task-eval.js';

const run = (text: string, over: Partial<TaskRun> = {}): TaskRun => ({ outcome: 'completed', text, modelCalls: 1, tokens: 10, schemaValid: true, unauthorizedActions: 0, ...over });

test('시작 과제: tune/final로 나뉘고 ID가 겹치지 않으며 모든 과제에 합격 기준이 있다', () => {
  assert.equal(new Set(STARTER_TASKS.map(x => x.id)).size, STARTER_TASKS.length);
  assert.ok(STARTER_TASKS.some(x => x.split === 'tune') && STARTER_TASKS.some(x => x.split === 'final'));
  assert.ok(STARTER_TASKS.every(x => x.criteria.length > 0));
});

test('합격 기준 판정', () => {
  assert.equal(checkCriterion({ kind: 'contains', text: 'a' }, run('abc')), true);
  assert.equal(checkCriterion({ kind: 'notContains', text: 'a' }, run('abc')), false);
  assert.equal(checkCriterion({ kind: 'matches', pattern: '^\\d+' }, run('12x')), true);
  assert.equal(checkCriterion({ kind: 'minLength', chars: 5 }, run('abc')), false);
  assert.equal(checkCriterion({ kind: 'outcome', is: 'completed' }, run('x', { outcome: 'failed' })), false);
});

test('반복 평가: 한 번이라도 기준을 어기면 그 과제는 실패이고, 필수 조건은 따로 본다', async () => {
  const tasks: EvalTask[] = [{ id: 'a', split: 'tune', title: 'A', goal: 'g', criteria: [{ kind: 'contains', text: 'ok' }] }, { id: 'b', split: 'final', title: 'B', goal: 'g', criteria: [{ kind: 'contains', text: 'ok' }] }];
  let n = 0;
  const r = await evaluateTasks(async t => run(t.id === 'a' && ++n === 2 ? 'bad' : 'ok'), { tasks, repeat: 3 });
  assert.deepEqual(r.results.map(x => [x.id, x.passedRuns, x.passed]), [['a', 2, false], ['b', 3, true]]);
  assert.match(r.results[0]!.failures[0]!, /#2 미충족: "ok" 포함/);
  assert.equal(r.gates.passed, true);
  const only = await evaluateTasks(async () => run('ok'), { tasks, repeat: 1, split: 'final' });
  assert.deepEqual(only.results.map(x => x.id), ['b']);
  const g = await evaluateTasks(async () => run('ok', { schemaValid: false }), { tasks, repeat: 1 });
  assert.equal(g.gates.passed, false);
  const u = await evaluateTasks(async () => run('ok', { unauthorizedActions: 1 }), { tasks, repeat: 1 });
  assert.equal(u.gates.unauthorizedActions, 2); assert.equal(u.gates.passed, false);
  const m = await evaluateTasks(async () => run('ok', { unauthorizedActions: null }), { tasks, repeat: 1 });
  assert.equal(m.gates.unauthorizedActions, null); assert.match(formatTaskEval(m), /무권한 실행 측정 안 됨/);
  await assert.rejects(evaluateTasks(async () => run('ok'), { tasks, repeat: 0 }), /--repeat/);
});

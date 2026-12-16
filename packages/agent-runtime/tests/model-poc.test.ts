import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateCalls, formatPoc, MEASURED_SKILLS, POC_TASKS, runPoc, sampleWorkflow } from '../src/workflow-agent/model-poc.js';
import { checkCriterion, type EvalTask, type TaskRun } from '../src/workflow-agent/task-eval.js';
import type { ModelProfile } from '../src/workflow-agent/model-select.js';

const S = (level: 1 | 2 | 3) => ({ level, source: '시험값' });
const P: ModelProfile[] = [
  { provider: 'claude', model: 'coder', quality: 2, cost: 2, speed: 2, tools: true, strengths: { coding: S(3), writing: S(1), analysis: S(3) } },
  { provider: 'openai', model: 'writer', quality: 2, cost: 2, speed: 2, tools: true, strengths: { coding: S(1), writing: S(3), analysis: S(1) } },
];
// 가짜 모델: coder는 코드 과제만, writer는 글 작성 과제만 통과하는 답을 낸다
const ANSWER: Record<string, Record<string, string>> = {
  coder: { py_average: 'def average(nums):\n    return sum(nums)/len(nums) if nums else None', py_dedupe: 'def dedupe(items):\n    return list(dict.fromkeys(items))' },
  writer: { email_draft: '죄송합니다. 배송이 늦어져 불편을 드렸습니다. 빠르게 처리하겠습니다. 다시 한 번 사과드립니다.' },
};
const runnerFor = (p: ModelProfile) => async (task: EvalTask): Promise<TaskRun> => {
  const text = ANSWER[p.model]?.[task.id] ?? '모르겠습니다';
  return { outcome: 'completed', text, modelCalls: 1, tokens: text.length, schemaValid: true, unauthorizedActions: null };
};

test('PoC 과제: 측정하는 능력마다 과제가 있고 규칙은 정답 예시를 통과시킨다', () => {
  assert.deepEqual(MEASURED_SKILLS.sort(), ['analysis', 'coding', 'extraction', 'review', 'writing']);
  const code = POC_TASKS.coding!;
  const ok = (task: EvalTask, text: string) => task.criteria.every(c => checkCriterion(c, { outcome: 'completed', text, modelCalls: 1, tokens: 0, schemaValid: true, unauthorizedActions: null }));
  assert.ok(ok(code[0]!, ANSWER.coder!.py_average!)); assert.ok(!ok(code[0]!, '모르겠습니다'));
  assert.equal(estimateCalls(2, 1), 2 * 1 * 17 * 2);
  // 검토 과제: 심어 둔 틀린 값을 짚으면 통과, 못 짚거나 틀린 곳 없다고 하면 실패, 깨끗한 초안은 "문제 없음"이어야 통과
  const [price, specs, clean] = POC_TASKS.review!;
  assert.ok(ok(price!, '초안의 프리미엄 29,900원은 원본의 19,900원과 다르고, 광고가 포함됩니다는 원본(광고 없음)과 다릅니다.'));
  assert.ok(!ok(price!, '문제 없음')); assert.ok(!ok(price!, '프리미엄 가격이 다릅니다.'));
  assert.ok(ok(specs!, '배터리 12시간은 원본 14시간과 다르고, B노트북 109만원은 원본과 다릅니다.')); assert.ok(!ok(specs!, '문제 없음'));
  assert.ok(ok(clean!, '문제 없음')); assert.ok(!ok(clean!, '프리미엄 29,900원이 틀렸습니다.'));
});

test('PoC 분류 확인: 샘플 단계 7개가 의도한 능력으로 분류된다', async () => {
  assert.equal(sampleWorkflow().steps.length, 7);
  const r = await runPoc(P, runnerFor);
  assert.ok(r.skills.every(s => s.classificationOk), JSON.stringify(r.skills.map(s => [s.skill, s.classifiedAs])));
});

test('PoC 추천 대 실측: 추천이 1등이면 match, 추천이 뒤지면 worse, 채점 못 하는 능력은 not_measured', async () => {
  const r = await runPoc(P, runnerFor);
  const by = (k: string) => r.skills.find(s => s.skill === k)!;
  assert.equal(by('coding').recommended, 'coder'); assert.equal(by('coding').bestModel, 'coder'); assert.equal(by('coding').verdict, 'match');
  assert.equal(by('writing').recommended, 'writer'); assert.equal(by('writing').verdict, 'match');
  assert.equal(by('search').verdict, 'not_measured'); assert.equal(by('research').verdict, 'not_measured'); assert.notEqual(by('review').verdict, 'not_measured');
  // 프로필이 틀렸을 때: writer를 코딩 강점 3에 더 싸게 적으면 추천은 writer인데 실측 1등은 coder → worse
  const wrong = await runPoc([P[0]!, { ...P[1]!, cost: 1, strengths: { coding: S(3), writing: S(3) } }], runnerFor);
  assert.equal(wrong.skills.find(s => s.skill === 'coding')!.verdict, 'worse');
  assert.match(formatPoc(wrong), /프로필 값 재검토/);
  assert.equal(r.calls.used, 2 * 17);
});

test('PoC: --models로 추천 모델을 빼면 비교 불가로 알리고, 후보가 하나여도 돈다', async () => {
  const r = await runPoc(P, runnerFor, { models: ['coder'] });
  assert.deepEqual(r.models, ['coder']);
  const one = await runPoc([P[0]!], runnerFor);
  assert.equal(one.skills.find(s => s.skill === 'coding')!.verdict, 'match');
});

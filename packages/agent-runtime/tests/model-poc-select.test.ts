import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMANDS, commandWorkflow, formatSelectPoc, runSelectPoc } from '../src/workflow-agent/model-poc-select.js';
import { referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';
import { classifyStep, type ModelProfile } from '../src/workflow-agent/model-select.js';

test('명령 8개의 계획이 스키마를 통과한다', () => {
  assert.equal(COMMANDS.length, 8);
  for (const c of COMMANDS) assert.equal(commandWorkflow(c).steps.length, c.steps.length);
});

test('참고 프로필 12종: 분류는 모두 맞고, 필요 수준·도구를 채우며, 모델 하나로 전부 처리하는 것보다 낫다', () => {
  const r = runSelectPoc(referenceProfiles());
  const bad = r.commands.flatMap(c => c.steps.filter(s => !s.classOk).map(s => `${c.id}/${s.stepId}`));
  assert.deepEqual(bad, []);
  assert.equal(r.totals.steps, 27); assert.equal(r.totals.levelOk, 27); assert.equal(r.totals.toolOk, 27);
  const [pick, strongest, cheapest] = r.strategies as [typeof r.strategies[0], typeof r.strategies[0], typeof r.strategies[0]];
  assert.equal(pick.belowNeed, 0); assert.ok(pick.cost < strongest.cost);      // 항상 가장 강한 모델보다 싸고
  assert.ok(cheapest.belowNeed > pick.belowNeed);                               // 항상 가장 싼 모델보다 미달이 적다
  assert.ok(r.unknownStrengthSteps > 0 && r.totals.known > 0);
  assert.equal(r.totals.reviews, 4); assert.equal(r.totals.reviewsIndependent, 4);   // 검토는 모두 작성과 다른 모델
  assert.match(formatSelectPoc(r), /강점 자료가 없어 전체 품질로 고른 단계/);
});

test('선택이 능력에 따라 갈린다: 코딩 강한 모델과 글 강한 모델이 서로 다른 단계에 쓰인다', () => {
  const S = (level: 1 | 2 | 3) => ({ level, source: '시험값' });
  const P: ModelProfile[] = [
    { provider: 'claude', model: 'coder', quality: 2, cost: 2, speed: 2, tools: true, strengths: { coding: S(3), writing: S(1), analysis: S(3) } },
    { provider: 'openai', model: 'writer', quality: 2, cost: 2, speed: 2, tools: true, strengths: { coding: S(1), writing: S(3), analysis: S(1) } },
  ];
  const r = runSelectPoc(P), pick = (cmd: string, step: string) => r.commands.find(c => c.id === cmd)!.steps.find(s => s.stepId === step)!;
  assert.equal(pick('csv_script', 'build').model, 'coder'); assert.equal(pick('csv_script', 'document').model, 'writer');
  assert.equal(pick('complaint_reply', 'draft').model, 'writer');
});

test('프로필이 잘못되면 PoC가 잡아낸다: 모든 모델이 코딩 약함이면 수준 미달로 표시', () => {
  const weak: ModelProfile[] = [{ provider: 'claude', model: 'w', quality: 1, cost: 1, speed: 3, tools: true, strengths: { coding: { level: 1, source: '시험값' } } }];
  const r = runSelectPoc(weak);
  assert.ok(r.totals.levelOk < r.totals.steps);
  assert.match(formatSelectPoc(r), /수준 미달/);
});

test('후보가 하나면 모든 단계가 그 모델이다(검토도 같은 모델이라 독립 0)', () => {
  const r = runSelectPoc([referenceProfiles().find(p => p.model === 'claude-haiku-5-5')!]);
  assert.equal(r.totals.reviewsIndependent, 0);
  assert.ok(r.commands.every(c => c.steps.every(s => s.model === 'claude-haiku-5-5')));
});

test('분류: 스크립트의 설명서를 쓰는 단계는 코딩이 아니라 글 작성이다', () => {
  const wf = commandWorkflow(COMMANDS.find(c => c.id === 'csv_script')!);
  const step = wf.steps.find(s => s.id === 'document')!;
  assert.equal(classifyStep(step, 1), 'writing');
});

test('poc:select 모드 비교: 성능중심이 가장 비싸고 비용중심이 가장 싸다(참고 프로필 18종)', async () => {
  const { compareSelectModes } = await import('../src/workflow-agent/model-poc-select.js');
  const m = compareSelectModes(referenceProfiles())!;
  assert.deepEqual(m.map(x => x.label), ['성능중심', '혼합형', '비용중심']);
  assert.ok(m[0]!.usd! > m[1]!.usd! && m[1]!.usd! > m[2]!.usd!);
  assert.equal(m[1]!.belowNeed, 0); assert.ok(m[2]!.belowNeed > 0);
});

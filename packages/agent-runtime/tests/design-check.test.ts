import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkDesign, formatDesign } from '../src/workflow-agent/design-check.js';
import { WorkflowSchema } from '../src/workflow/schema.js';

const load = (f: string) => WorkflowSchema.parse(JSON.parse(readFileSync(new URL(`../workflows/${f}`, import.meta.url), 'utf8')));
const step = (id: string, deps: string[], provider: 'openai' | 'claude' = 'openai', goal = !deps.length) => ({ id, provider, workStep: { prompt: `${id} 작업`, outputs: [{ name: 'out', type: 'text' }],
  bindings: [...(goal ? [{ port: 'g', from: 'goal' }] : []), ...deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' }))] } });
const wf = (steps: ReturnType<typeof step>[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps });

test('설계 점검: 층과 최대 폭을 계산한다', () => {
  const r = checkDesign(wf([step('plan', []), step('a', ['plan']), step('b', ['plan']), step('merge', ['a', 'b'])]));
  assert.deepEqual(r.levels, [['plan'], ['a', 'b'], ['merge']]); assert.equal(r.width, 2); assert.equal(r.ok, true);
  assert.match(formatDesign(r), /나란히 실행 가능 최대 2개/);
});

test('설계 점검: 병렬을 요청했는데 한 줄이면 주의, 목표가 안 닿으면 오류', () => {
  const chain = wf([step('a', []), step('b', ['a']), step('c', ['b'])]);
  assert.equal(checkDesign(chain).findings.some(f => f.code === 'NOT_PARALLEL'), false);
  assert.equal(checkDesign(chain, { expectParallel: true }).findings.some(f => f.code === 'NOT_PARALLEL'), true);
  const bad = checkDesign(wf([step('a', [], 'openai', false), step('b', ['a'])]));
  assert.equal(bad.ok, false); assert.equal(bad.findings[0]!.code, 'GOAL_UNUSED');
});

test('설계 점검: 공급자 분포와 한 곳만 쓰는 경우를 알려 준다', () => {
  const mixed = checkDesign(wf([step('a', [], 'openai'), step('b', ['a'], 'claude')]));
  assert.deepEqual(mixed.providers, { openai: 1, claude: 1 }); assert.equal(mixed.findings.some(f => f.code === 'SINGLE_PROVIDER'), false);
  assert.equal(checkDesign(wf([step('a', []), step('b', ['a'])])).findings.some(f => f.code === 'SINGLE_PROVIDER'), true);
});

test('설계 점검: 저장소 예제 워크플로를 점검한다', () => {
  assert.equal(checkDesign(load('parallel-compare.json')).width >= 2, true);
  assert.equal(checkDesign(load('work-step-chain.json')).width, 1);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ASSUMED_TOKENS, compareModes, estimateCost, formatRecommendation, formatSelection, parsePriority, parseProfiles, recommendModels, selectModels, type ModelProfile } from '../src/workflow-agent/model-select.js';
import { applyMeasurements, estimatePocUsd, runPoc } from '../src/workflow-agent/model-poc.js';
import { PRICES } from '../src/workflow-agent/model-prices.js';
import { referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';
import { WorkflowSchema, type StepInput, type StepOutput } from '../src/workflow/schema.js';
import { formatReport, runWorkflowAgent } from '../src/workflow-agent/agent.js';
import type { EvalTask, TaskRun } from '../src/workflow-agent/task-eval.js';

const step = (id: string, deps: string[], extra: Record<string, unknown> = {}, ws: Record<string, unknown> = {}) => ({ id, provider: 'claude', ...extra,
  workStep: { prompt: `${id} 작업`, outputs: [{ name: 'out', type: 'text' }], bindings: [...(deps.length ? [] : [{ port: 'g', from: 'goal' }]), ...deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' }))], ...ws } });
const wf = (steps: any[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps });
const code = () => wf([step('build', [], {}, { prompt: '코드를 구현하세요' })]);
const sc = (value: number, ceiling = false) => ({ value, source: '시험값', ...(ceiling && { ceiling: true }) });
const pr = (input: number, output: number) => ({ input, output, source: '시험 단가' });
// 코딩 점수: top 92(비쌈), near 89(중간), cheap 80(쌈). 허용 5점이면 top과 near가 동급.
const M = (model: string, coding: number, price: ReturnType<typeof pr>, extra: Partial<ModelProfile> = {}): ModelProfile =>
  ({ provider: 'claude', model, quality: 2, cost: 2, speed: 2, tools: true, scores: { overall: sc(coding), coding: sc(coding) }, price, ...extra });
const THREE = [M('top', 92, pr(8, 40)), M('near', 89, pr(2, 10)), M('cheap', 80, pr(0.1, 0.5))];

test('예상 비용 = 토큰 × 단가: 실측(입력·출력), 합계만 있는 실측(상한), 다른 모델 실측 평균, 가정 순으로 근거를 밝힌다', () => {
  const m = { passRate: 1, tasks: 4, repeat: 1, source: '시험' };
  const a = M('a', 90, pr(2, 10), { measured: { coding: { ...m, totalTokens: 300, inputTokens: 200, outputTokens: 100 } } });
  const b = M('b', 90, pr(2, 10), { measured: { coding: { ...m, totalTokens: 300 } } });
  const c = M('c', 90, pr(2, 10));
  assert.deepEqual([estimateCost(a, 'coding').basis, estimateCost(a, 'coding').usd], ['measured', (200 * 2 + 100 * 10) / 1e6]);
  assert.equal(estimateCost(b, 'coding').basis, 'measured-total'); assert.equal(estimateCost(b, 'coding').usd, 300 * 10 / 1e6);   // 전부 출력 단가 = 상한
  assert.equal(estimateCost(c, 'coding', [a, c]).basis, 'measured-other'); assert.equal(estimateCost(c, 'coding', [a, c]).inputTokens, 200);
  assert.equal(estimateCost(c, 'coding').basis, 'assumed'); assert.equal(estimateCost(c, 'coding').usd, (ASSUMED_TOKENS.input * 2 + ASSUMED_TOKENS.output * 10) / 1e6);
  const { price: _price, ...unpriced } = c;
  assert.equal(estimateCost(unpriced, 'coding').usd, null);
  // Haiku 5.5: 입력이 10만 토큰을 넘으면 단가 5배
  const haiku = referenceProfiles().find(p => p.model === 'claude-haiku-5-5')!;
  const long = { ...haiku, measured: { coding: { ...m, totalTokens: 120_000, inputTokens: 110_000, outputTokens: 10_000 } } };
  assert.equal(estimateCost(long, 'coding').usd, (110_000 * 0.5 + 10_000 * 2.5) / 1e6);
});

test('세 모드: 성능중심은 점수 1등, 혼합형은 1등과 허용폭(코딩 5점) 이내 중 가장 쌈, 비용중심은 점수와 상관없이 가장 쌈', () => {
  const pick = (priority?: any) => selectModels(code(), { profiles: THREE, ...(priority && { priority }) }).selections[0]!;
  assert.equal(pick().model, 'near'); assert.equal(selectModels(code(), { profiles: THREE }).priority, 'balanced');   // 기본은 혼합형
  assert.match(pick().reason, /혼합형: 후보 1등 92점과 3\.0점 차, 허용 5점 이내 2개 중 단계당 예상 비용이 가장 낮음/);
  assert.match(pick().reason, /예상 \$0\.0080\/단계/);
  assert.equal(pick('strength').model, 'top'); assert.match(pick('strength').reason, /성능중심: 후보 중 점수 1등\(비용 무관\)/);
  assert.equal(pick('cost').model, 'cheap'); assert.match(pick('cost').reason, /비용중심: 후보 3개 중 단계당 예상 비용이 가장 낮음\(1등 92점보다 12\.0점 낮음\)/);
});

test('모드 이름: 영어·한국어 모두 받는다', () => {
  assert.deepEqual(['performance', '성능중심', 'strength', 'balanced', '혼합형', 'cost', '비용중심', 'saving', 'speed', 'x'].map(parsePriority),
    ['strength', 'strength', 'strength', 'balanced', 'balanced', 'cost', 'cost', 'cost', 'speed', undefined]);
});

test('비용중심이 필요 수준에 못 미치는 모델을 고르면 경고한다(더 나은 후보가 있을 때만)', () => {
  const S3 = { coding: { level: 3 as const, source: '시험' } }, S1 = { coding: { level: 1 as const, source: '시험' } };
  const ps = [M('top', 92, pr(8, 40), { strengths: S3 }), M('cheap', 70, pr(0.1, 0.5), { strengths: S1 })];
  const r = selectModels(code(), { profiles: ps, priority: 'cost' });
  assert.equal(r.selections[0]!.model, 'cheap'); assert.equal(r.warnings[0]!.code, 'COST_MODE_BELOW_NEED');
  assert.equal(selectModels(code(), { profiles: ps }).warnings.length, 0);   // 혼합형은 top(70은 허용폭 밖)
});

test('세 모드 비교: 같은 워크플로우의 모드별 예상 비용·미달 단계·모델을 보여 준다', () => {
  const S3 = { coding: { level: 3 as const, source: '시험' } }, S1 = { coding: { level: 1 as const, source: '시험' } };
  const ps = [M('top', 92, pr(8, 40), { strengths: S3 }), M('near', 89, pr(2, 10), { strengths: S3 }), M('cheap', 70, pr(0.1, 0.5), { strengths: S1 })];
  const modes = compareModes(code(), { profiles: ps })!;
  assert.deepEqual(modes.map(m => [m.label, m.models[0], m.belowNeedSteps]), [['성능중심', 'top', 0], ['혼합형', 'near', 0], ['비용중심', 'cheap', 1]]);
  assert.ok(modes[0]!.usd > modes[1]!.usd && modes[1]!.usd > modes[2]!.usd);
  const rec = recommendModels(code(), { profiles: ps });
  assert.equal(rec.modes!.length, 3);
  const text = formatRecommendation(rec);
  assert.match(text, /단계별 추천 모델 — 혼합형/); assert.match(text, /▶ 혼합형: 예상 \$/); assert.match(text, /비용중심: 예상 \$.* 필요 수준 미달 1단계/);
  // 점수 없는 예전 프로필은 비교 없음
  assert.equal(compareModes(code(), { profiles: [{ provider: 'claude', model: 'a', quality: 2, cost: 1, speed: 2, tools: true }] }), undefined);
});

test('후보 하나라도 그 능력 점수가 없으면 모두 종합 점수로 비교한다(표를 섞지 않음)', () => {
  const noCoding = { ...M('x', 0, pr(0.1, 0.5)), scores: { overall: sc(91) } };
  const r = selectModels(code(), { profiles: [THREE[0]!, noCoding] }).selections[0]!;
  assert.equal(r.model, 'x');    // 종합 92 vs 91 → 동급, x가 쌈
  assert.match(r.reason, /종합 점수로 비교/);
});

test('우리 실측 통과율은 과제 5개·반복 3회 이상이고 모든 후보에 있을 때만 점수를 대신한다', () => {
  const meas = (passRate: number, repeat: number) => ({ coding: { passRate, tasks: 5, repeat, totalTokens: 100, inputTokens: 60, outputTokens: 40, source: '시험' } });
  // 벤치마크로는 top이 1등이지만 실측으로는 cheap이 1등
  const big = [M('top', 92, pr(8, 40), { measured: meas(0.6, 3) }), M('cheap', 70, pr(0.1, 0.5), { measured: meas(1, 3) })];
  const r = selectModels(code(), { profiles: big }).selections[0]!;
  assert.equal(r.model, 'cheap'); assert.match(r.reason, /우리 실측 통과율, 과제 5개×3회/);
  const small = [M('top', 92, pr(8, 40), { measured: meas(0.6, 1) }), M('cheap', 70, pr(0.1, 0.5), { measured: meas(1, 1) })];
  assert.equal(selectModels(code(), { profiles: small }).selections[0]!.model, 'top');   // 반복 1회는 토큰에만 쓰임
});

test('워크플로우 예상 비용과 "단계마다 1등 모델" 대비 절감을 보여 준다', () => {
  const w = wf([step('build', [], {}, { prompt: '코드를 구현하세요' }), step('build2', [], {}, { prompt: '스크립트를 구현하세요' })]);
  const r = selectModels(w, { profiles: THREE });
  const one = (2 * ASSUMED_TOKENS.input + 10 * ASSUMED_TOKENS.output) / 1e6, topOne = (8 * ASSUMED_TOKENS.input + 40 * ASSUMED_TOKENS.output) / 1e6;
  assert.ok(Math.abs(r.cost!.estimatedUsd - 2 * one) < 1e-12); assert.ok(Math.abs(r.cost!.topOnlyUsd - 2 * topOne) < 1e-12);
  assert.equal(r.cost!.assumedSteps, 2);
  assert.match(formatSelection(r, THREE), /예상 비용\(단계 2개 합\): 이 선택 \$0\.016 · 단계마다 점수 1등 모델 \$0\.064 → 75% 절감/);
  const rec = recommendModels(w, { profiles: THREE });
  assert.equal(rec.cost!.steps, 2); assert.equal(rec.recommendations[0]!.best!.score, 89); assert.ok(rec.recommendations[0]!.best!.estimatedUsd! > 0);
});

test('점수가 없는 예전 프로필은 이전 규칙 그대로(비용 요약 없음)', () => {
  const old: ModelProfile[] = [{ provider: 'claude', model: 'a', quality: 2, cost: 1, speed: 2, tools: true }, { provider: 'openai', model: 'b', quality: 3, cost: 3, speed: 2, tools: true }];
  const r = selectModels(code(), { profiles: old });
  assert.equal(r.cost, undefined); assert.equal(r.priority, 'balanced');
});

test('프로필 파일: scores·price·measured 검증', () => {
  const base = { provider: 'claude', model: 'x', quality: 1, cost: 1, speed: 1, tools: true };
  const ok = parseProfiles([{ ...base, scores: { overall: { value: 80, source: 's' }, coding: { value: 70, source: 's', ceiling: true } }, price: { input: 1, output: 5, source: 's', long: { above: 1000, input: 2, output: 10 } },
    measured: { coding: { passRate: 0.5, tasks: 5, repeat: 3, totalTokens: 100, inputTokens: 60, outputTokens: 40, source: 's' } } }])[0]!;
  assert.equal(ok.scores!.coding!.ceiling, true); assert.equal(ok.price!.long!.above, 1000); assert.equal(ok.measured!.coding!.repeat, 3);
  assert.throws(() => parseProfiles([{ ...base, scores: { coding: { value: 120, source: 's' } } }]), /점수 coding/);
  assert.throws(() => parseProfiles([{ ...base, scores: { magic: { value: 1, source: 's' } } }]), /알 수 없는 점수/);
  assert.throws(() => parseProfiles([{ ...base, price: { input: 1, output: 5 } }]), /근거/);
  assert.throws(() => parseProfiles([{ ...base, measured: { coding: { passRate: 2, tasks: 1, repeat: 1, totalTokens: 1, source: 's' } } }]), /passRate/);
});

test('참고 프로필: 공식 단가가 있는 모델은 price, 없는 모델(gpt-5-5)은 노트로 밝힌다', () => {
  const ref = referenceProfiles();
  for (const p of ref) assert.equal(!!p.price, !!PRICES[p.model], p.model);
  assert.equal(ref.find(p => p.model === 'gpt-5-5')!.price, undefined); assert.match(ref.find(p => p.model === 'gpt-5-5')!.note!, /단가/);
  assert.ok(ref.filter(p => p.price).length >= 17);
  for (const p of ref) assert.ok(p.scores?.overall, `${p.model} 종합 점수`);
});

test('실측 결과(report.json) 반영: 반복 1회 결과는 토큰만 쓰이고, 합계만 있으면 상한으로 계산한다', () => {
  const report = JSON.parse(readFileSync('examples/model-measurements.sample.json', 'utf8'));
  const three = referenceProfiles().filter(p => ['claude-haiku-5-5', 'gpt-6.2-sol', 'gemini-4-hydrogen'].includes(p.model));
  const applied = applyMeasurements(three, report);
  const haiku = applied.find(p => p.model === 'claude-haiku-5-5')!;
  assert.equal(haiku.measured!.extraction!.tasks, 4); assert.equal(haiku.measured!.extraction!.repeat, 1); assert.equal(haiku.measured!.extraction!.totalTokens, 3997 / 4);
  assert.equal(estimateCost(haiku, 'extraction').basis, 'measured-total');
  // 값 정리: 셋 다 1등과 15점 이내 → 실측 토큰으로 가장 싼 Haiku
  const w = wf([step('table', [], {}, { prompt: '자료에서 값을 정리하세요' })]);
  assert.equal(selectModels(w, { profiles: applied }).selections[0]!.model, 'claude-haiku-5-5');
  assert.throws(() => applyMeasurements(three, { foo: 1 }), /형식/);
});

test('poc:models는 입력·출력 토큰을 나눠 기록한다(보고된 경우만)', async () => {
  const profiles = [M('a', 90, pr(1, 1))];
  const runner = () => async (_t: EvalTask): Promise<TaskRun> => ({ outcome: 'completed', text: '모르겠습니다', modelCalls: 1, tokens: 30, inputTokens: 20, outputTokens: 10, schemaValid: true, unauthorizedActions: null });
  const r = await runPoc(profiles, runner, { skills: ['coding'] });
  const m = r.skills.find(s => s.skill === 'coding')!.measured[0]!;
  assert.deepEqual([m.tasks, m.inputTokens, m.outputTokens], [2, 40, 20]);
  const noSplit = () => async (): Promise<TaskRun> => ({ outcome: 'completed', text: '', modelCalls: 1, tokens: 30, schemaValid: true, unauthorizedActions: null });
  assert.equal((await runPoc(profiles, noSplit, { skills: ['coding'] })).skills.find(s => s.skill === 'coding')!.measured[0]!.inputTokens, undefined);
});

test('PoC 기본은 참고 프로필 전체 18종이고, 실제 실행 전 최대 호출 수와 예상 비용 상한을 알 수 있다', async () => {
  const { estimateCalls } = await import('../src/workflow-agent/model-poc.js');
  const all = referenceProfiles();
  assert.equal(all.length, 18); assert.equal(estimateCalls(all.length, 1), 18 * 17 * 2);
  const e = estimatePocUsd(all, 1);
  assert.deepEqual(e.unpriced, ['gpt-5-5']); assert.ok(e.usd > 0 && e.usd < 20, String(e.usd));
});

test('추론 토큰: 합계가 입력+출력보다 크면(Gemini) 차이를 출력으로 센다', async () => {
  const { billedOutput } = await import('../src/workflow-agent/agent.js');
  // 사용자 실행 기록(2026-12-05): compare-plans gemini-4-neon 1,542 / 374 / 3,828
  assert.equal(billedOutput({ input_tokens: 1542, output_tokens: 374, total_tokens: 3828 }), 374 + 1912);
  assert.equal(billedOutput({ input_tokens: 1227, output_tokens: 216, total_tokens: 1443 }), 216);   // gpt-6.2-sol: 차이 없음
  assert.equal(billedOutput({ input_tokens: 10, output_tokens: 5, total_tokens: 12 }), 5);          // 합계가 더 작게 와도 줄이지 않음
});

test('에이전트 실행 기록의 출력 토큰에 추론 토큰이 들어가 비용 계산까지 이어진다', async () => {
  const { runWorkflowAgent } = await import('../src/workflow-agent/agent.js');
  const w = { schemaVersion: 1, id: 'w', name: 'w', steps: [{ id: 'a', provider: 'gemini', workStep: { prompt: '정리', outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'g', from: 'goal' }] } }] };
  const meta = { provider: 'gemini', model: 'gemini-4-neon', execution: 'Model', modelCalls: 1, toolCalls: [], usage: { input_tokens: 1542, output_tokens: 374, total_tokens: 3828 } };
  const report = await runWorkflowAgent(WorkflowSchema.parse(w), '목표', async () => ({ ok: true, text: '정리한 결과입니다.', outputs: { out: '정리한 결과입니다.' }, metadata: meta } as any));
  assert.equal(report.usage.inputTokens, 1542); assert.equal(report.usage.outputTokens, 2286);
  // 이 기록으로 만든 실측은 neon 단가($3/$15)로 1,542×3 + 2,286×15 = $0.0389 (추론 토큰을 빼면 $0.0102)
  const p = M('gemini-4-neon', 90, pr(3, 15), { measured: { analysis: { passRate: 1, tasks: 1, repeat: 1, totalTokens: 3828, inputTokens: 1542, outputTokens: 2286, source: '시험' } } });
  assert.ok(Math.abs(estimateCost(p, 'analysis').usd! - 0.038916) < 1e-9);
});

test('보고서: 단계마다 입력·출력 토큰과 공식 단가 기준 추정 USD를 남기고, 단가 없는 모델은 null로 두고 합계에서 뺀다', async () => {
  type Usage = { input_tokens: number; output_tokens: number; total_tokens: number };
  const by: Record<string, { model: string; usage: Usage }> = {
    a: { model: 'gemini-4-neon', usage: { input_tokens: 1000, output_tokens: 200, total_tokens: 1500 } },        // 추론 300토큰은 출력으로 센다 → 출력 500
    b: { model: 'claude-haiku-5-5', usage: { input_tokens: 120_000, output_tokens: 1000, total_tokens: 121_000 } }, // 입력 10만 초과 → 긴 입력 단가
    c: { model: 'unpriced-model', usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } },
  };
  const run = (models: Record<string, { model: string; usage: Usage }>) => runWorkflowAgent(wf(Object.keys(models).map(id => step(id, []))), '목표',
    async (input: StepInput): Promise<StepOutput> => {
      const x = models[input.step.id]!;
      return { ok: true, text: '결과를 정리한 내용입니다.', outputs: { out: '결과를 정리한 내용입니다.' },
        metadata: { provider: 'claude', model: x.model, execution: 'Model', modelCalls: 1, toolCalls: [], usage: x.usage } };
    });
  const near = (a: number | null | undefined, b: number) => assert.ok(typeof a === 'number' && Math.abs(a - b) < 1e-12, `${a} != ${b}`);
  const r = await run(by);
  const s = Object.fromEntries(r.steps.map(x => [x.id, x]));
  assert.deepEqual([s.a!.inputTokens, s.a!.outputTokens], [1000, 500]);
  near(s.a!.usd, (1000 * 3 + 500 * 15) / 1e6);
  near(s.b!.usd, (120_000 * 0.5 + 1000 * 2.5) / 1e6);
  assert.equal(s.c!.usd, null);
  near(r.usage.usd, (1000 * 3 + 500 * 15 + 120_000 * 0.5 + 1000 * 2.5) / 1e6);
  assert.equal(r.usage.unpricedSteps, 1);
  assert.match(r.usage.priceBasis!, /2026-12-05/);
  const text = formatReport(r);
  assert.match(text, /추정 \$0\.073 \(금액 미확인 1단계 제외\)/);
  assert.match(text, /비용: 입력 1000·출력 500토큰 · \$0\.01/);
  assert.match(text, /비용: 입력 10·출력 10토큰 · 금액 미확인\(단가 없음\)/);
  // 단가를 아는 단계가 하나도 없으면 합계를 붙이지 않는다
  const none = await run({ c: by.c! });
  assert.equal(none.usage.usd, undefined);
  assert.equal(none.steps[0]!.usd, null);
  assert.doesNotMatch(formatReport(none), /추정 \$/);
});

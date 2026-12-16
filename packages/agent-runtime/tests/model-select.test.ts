import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classifyStep, comparePlan, defaultProfiles, formatSelection, parseProfiles, selectModels, type ModelProfile } from '../src/workflow-agent/model-select.js';
import { WorkflowSchema } from '../src/workflow/schema.js';

const step = (id: string, deps: string[], extra: Record<string, unknown> = {}, ws: Record<string, unknown> = {}) => ({ id, provider: 'claude', ...extra,
  workStep: { prompt: `${id} 작업`, outputs: [{ name: 'out', type: 'text' }], bindings: [...(deps.length ? [] : [{ port: 'g', from: 'goal' }]), ...deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' }))], ...ws } });
const wf = (steps: any[]) => WorkflowSchema.parse({ schemaVersion: 1, id: 'w', name: 'w', steps });
const S = (level: 1 | 2 | 3) => ({ level, source: '시험값' });
// 강점이 서로 다른 세 모델: 검색 전문, 코딩 전문, 글쓰기 전문
const P: ModelProfile[] = [
  { provider: 'claude', model: 'searcher', quality: 2, cost: 2, speed: 2, tools: true, strengths: { search: S(3), research: S(3), writing: S(1), coding: S(1) } },
  { provider: 'openai', model: 'coder', quality: 2, cost: 3, speed: 2, tools: true, strengths: { coding: S(3), search: S(1), writing: S(2) } },
  { provider: 'gemini', model: 'writer', quality: 2, cost: 1, speed: 3, tools: false, strengths: { writing: S(3), extraction: S(3), analysis: S(3), review: S(3) } },
];
const pick = (r: ReturnType<typeof selectModels>, id: string) => r.selections.find(s => s.stepId === id)!;

test('능력 분류: 도구, 의존 관계, 문구로 필요한 능력을 정한다', () => {
  const w = wf([step('s1', [], {}, { tools: ['web_search'] }), step('s2', [], {}, { tools: ['memory_search'] }), step('s3', [], {}, { prompt: '파이썬 스크립트를 구현하세요' }),
    step('s4', [], {}, { prompt: '보고서 초안을 쓰세요' }), step('s6', [], {}, { prompt: '자료에서 값을 정리해 비교표로 만드세요' }), step('s5', ['s6'], {}, { prompt: '두 안을 비교하세요' }),
    step('s7', ['s1', 's2'], {}, { prompt: '조사 결과를 정리하세요' }), step('final_review', ['s6']), step('write', ['s1', 's2'], {}, { prompt: '앞 단계를 종합해 보고서를 작성하세요' })]);
  const deps = (s: (typeof w.steps)[number]) => new Set(s.workStep!.bindings.flatMap(b => b.from === 'step' ? [b.stepId] : [])).size;
  assert.deepEqual(w.steps.map(s => classifyStep(s, deps(s))), ['search', 'research', 'coding', 'writing', 'extraction', 'analysis', 'analysis', 'review', 'writing']);
});

test('순차 계획의 조사 단계: 앞 단계 결과를 받아도 조사를 시키는 지시면 조사, 앞 결과를 가리키기만 하면 조사가 아니다', () => {
  // 실제 계획(.local/generations 2aa0b4b6): ChatGPT 조사 → Claude 조사 순서라 Claude 조사가 앞 단계를 받아 '추출'로 분류되던 문제
  const w = wf([step('research_chatgpt', [], {}, { prompt: '목적: ChatGPT의 요금제와 주요 기능을 공식 자료에서 조사해 항목별 값과 근거를 표로 만든다.' }),
    step('research_claude', ['research_chatgpt'], {}, { prompt: '목적: Claude의 요금제와 주요 기능을 공식 자료에서 조사해 항목별 값과 근거를 표로 만든다.' }),
    step('plans', ['research_chatgpt'], {}, { prompt: '목적: 앞 단계가 정한 범위에서 3사 요금제를 웹 검색으로 찾아 표로 정리한다.' }),
    step('compare', ['research_claude'], {}, { prompt: '목적: 조사된 3사 요금제를 월 요금 기준으로 같은 형식의 비교표로 정리한다.' }),
    step('table', ['research_claude'], {}, { prompt: '목적: 조사 결과 표에서 요금과 데이터량만 뽑아 정리한다.' })]);
  const deps = (s: (typeof w.steps)[number]) => new Set(s.workStep!.bindings.flatMap(b => b.from === 'step' ? [b.stepId] : [])).size;
  assert.deepEqual(w.steps.map(s => classifyStep(s, deps(s))), ['research', 'research', 'research', 'analysis', 'extraction']);
});

test('강점 기준 할당: 웹 검색은 검색에 강한 모델, 코딩은 코딩에 강한 모델, 글 작성은 글에 강한 모델', () => {
  const w = wf([step('find', [], {}, { tools: ['web_search'] }), step('build', [], {}, { prompt: '코드를 구현하세요' }), step('draft', [], {}, { prompt: '보고서를 작성하세요' })]);
  const r = selectModels(w, { profiles: P });
  assert.equal(r.priority, 'strength'); assert.equal(r.strengthsKnown, true);
  assert.equal(pick(r, 'find').model, 'searcher');
  assert.equal(pick(r, 'build').model, 'coder');
  assert.equal(pick(r, 'draft').model, 'writer');
  assert.equal(r.workflow.steps[0]!.provider, 'claude'); assert.equal(r.workflow.steps[1]!.provider, 'openai'); assert.equal(r.workflow.steps[2]!.provider, 'gemini');
  assert.match(pick(r, 'find').reason, /웹 검색 강점 3\(근거: 시험값\)/);
  assert.equal(pick(r, 'find').strength?.source, '시험값');
});

test('강점 기준 할당: 도구가 필요한 단계는 도구를 쓸 수 없는 모델을 고르지 않는다', () => {
  // writer는 모든 면에서 강하지만 tools:false 이므로 도구가 필요한 분석 단계에서 제외된다
  const w = wf([step('a', [], {}, { prompt: '비교하세요', tools: ['memory_search'] })]);
  const r = selectModels(w, { profiles: P });
  assert.notEqual(pick(r, 'a').model, 'writer');
});

test('강점 정보가 없으면 지어내지 않고 전체 품질을 쓰며 그렇게 설명한다', () => {
  const noStrength = P.map(({ strengths: _s, ...p }) => p);
  const r = selectModels(wf([step('a', [])]), { profiles: noStrength });
  assert.equal(r.strengthsKnown, false); assert.equal(r.priority, 'balanced');
  assert.equal(pick(r, 'a').strength, null); assert.match(pick(r, 'a').reason, /강점 정보가 없어 전체 품질/);
  assert.match(formatSelection(r, noStrength), /강점 정보가 없어 전체 품질로 골랐습니다/);
  const d = selectModels(wf([step('a', [])]), {}, { CLAUDE_MODEL: 'c1', OPENAI_MODEL: 'o1' });
  assert.equal(d.strengthsKnown, false); assert.equal(d.assumedProfiles, true);
});

test('직접 지정한 모델은 그대로 두고 원본 워크플로우는 바꾸지 않는다', () => {
  const w = wf([step('a', [], {}, { model: 'my-pick' }), step('b', ['a'])]);
  const before = JSON.stringify(w);
  const r = selectModels(w, { profiles: P });
  assert.equal(pick(r, 'a').how, 'pinned'); assert.equal(r.workflow.steps[0]!.workStep!.model, 'my-pick');
  assert.equal(JSON.stringify(w), before);
});

test('필요 수준을 채우는 모델이 없으면 최선을 고르고 경고, 도구 모델이 없으면 바꾸지 않고 경고', () => {
  const weak: ModelProfile[] = [{ provider: 'claude', model: 'w', quality: 1, cost: 1, speed: 3, tools: true, strengths: { coding: S(1) } }];
  const r = selectModels(wf([step('build', [], {}, { prompt: '코드를 구현하세요' })]), { profiles: weak });
  assert.equal(pick(r, 'build').model, 'w'); assert.equal(r.warnings[0]!.code, 'QUALITY_BELOW_NEED');
  const none = selectModels(wf([step('find', [], {}, { tools: ['web_search'] })]), { profiles: [P[2]!] });
  assert.equal(pick(none, 'find').how, 'kept'); assert.equal(none.warnings[0]!.code, 'NO_CAPABLE_MODEL'); assert.equal(none.workflow.steps[0]!.workStep!.model, undefined);
});

test('우선순위: balanced는 필요 수준을 채우는 가장 싼 모델, strength는 가장 강한 모델', () => {
  const w = wf([step('draft', [], {}, { prompt: '보고서를 작성하세요' })]);   // 글 작성 필요 수준 2
  assert.equal(pick(selectModels(w, { profiles: P, priority: 'strength' }), 'draft').model, 'writer');
  assert.equal(pick(selectModels(w, { profiles: P, priority: 'balanced' }), 'draft').model, 'writer'); // 수준 2 이상은 coder(2, 비용 3), writer(3, 비용 1) → 더 싼 writer
  assert.equal(pick(selectModels(w, { profiles: P, priority: 'speed' }), 'draft').model, 'writer'); // writer가 가장 빠름
});

test('비용 비교는 프로필 기준 상대값이고 항상 가장 가벼운 모델보다 미달이 적다', () => {
  const w = wf([step('find', [], {}, { tools: ['web_search'] }), step('build', [], {}, { prompt: '코드를 구현하세요' })]);
  const r = selectModels(w, { profiles: P }), c = comparePlan(r, P);
  assert.equal(c.selected.belowNeed, 0); assert.ok(c.alwaysLightest.belowNeed >= 1);
  assert.match(formatSelection(r, P), /측정값이 아닌 프로필 기준/);
});

test('프로필 검증: 형식 오류, 근거 없는 강점, 알 수 없는 능력, 중복을 거부한다', () => {
  const base = { provider: 'claude', model: 'm', quality: 1, cost: 1, speed: 1, tools: true };
  assert.throws(() => parseProfiles([]), /비어 있지 않은/);
  assert.throws(() => parseProfiles([{ ...base, provider: 'x' }]), /provider/);
  assert.throws(() => parseProfiles([{ ...base, quality: 4 }]), /quality/);
  assert.throws(() => parseProfiles([{ ...base, extra: 1 }]), /알 수 없는 키/);
  assert.throws(() => parseProfiles([{ ...base, strengths: { coding: { level: 3 } } }]), /근거\(source\)/);
  assert.throws(() => parseProfiles([{ ...base, strengths: { cooking: { level: 3, source: 'x' } } }]), /알 수 없는 강점/);
  assert.throws(() => parseProfiles([{ ...base, strengths: { coding: { level: 5, source: 'x' } } }]), /level/);
  assert.throws(() => parseProfiles([base, base]), /중복/);
  assert.equal(parseProfiles([{ ...base, strengths: { coding: { level: 3, source: '측정' } } }])[0]!.strengths!.coding!.level, 3);
});

test('예시 프로필 파일이 검증을 통과하고 기본 프로필에는 지어낸 강점이 없다', () => {
  const ex = parseProfiles(JSON.parse(readFileSync(new URL('../examples/model-profiles.example.json', import.meta.url), 'utf8')));
  assert.equal(ex.length, 2); assert.ok(ex.every(p => Object.values(p.strengths ?? {}).every(s => s.source.includes('예시'))));
  assert.ok(defaultProfiles({}).every(p => p.strengths === undefined));
});

// ---- 단계별 추천(비기너)과 참고 프로필 ----
import { formatRecommendation, recommendModels } from '../src/workflow-agent/model-select.js';
import { LEVEL_RULES, referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';

test('추천: 단계마다 최선 1개와 다른 후보를 이유와 함께 주고 워크플로우는 바꾸지 않는다', () => {
  const w = wf([step('find', [], {}, { tools: ['web_search'] }), step('build', [], {}, { prompt: '코드를 구현하세요' }), step('draft', [], {}, { prompt: '보고서를 작성하세요' }), step('keep', [], {}, { model: 'my-pick' })]);
  const before = JSON.stringify(w);
  const r = recommendModels(w, { profiles: P });
  assert.equal(JSON.stringify(w), before);
  const find = r.recommendations.find(x => x.stepId === 'find')!, build = r.recommendations.find(x => x.stepId === 'build')!;
  assert.equal(find.best?.model, 'searcher'); assert.equal(build.best?.model, 'coder');
  assert.match(find.best!.reason, /웹 검색 강점 3\(근거: 시험값\)/);
  assert.equal(find.alternatives.length, 0);   // 필요 수준을 채우는 모델이 하나뿐이면 다른 후보가 없다
  const draft = r.recommendations.find(x => x.stepId === 'draft')!;
  assert.equal(draft.best?.model, 'writer'); assert.deepEqual(draft.alternatives.map(a => a.model), ['coder']);
  assert.equal(r.recommendations.find(x => x.stepId === 'keep')!.status, 'pinned');
  assert.match(formatRecommendation(r), /다른 후보/);
});

test('추천은 선택(selectModels)과 같은 모델을 1순위로 낸다', () => {
  const w = wf([step('find', [], {}, { tools: ['web_search'] }), step('build', [], {}, { prompt: '코드를 구현하세요' }), step('draft', [], {}, { prompt: '보고서를 작성하세요' })]);
  const rec = recommendModels(w, { profiles: P }), sel = selectModels(w, { profiles: P });
  for (const s of sel.selections) assert.equal(rec.recommendations.find(x => x.stepId === s.stepId)!.best?.model, s.model);
});

test('추천: 어떤 모델도 그 능력의 강점 자료가 없으면 비용으로 고르고 그렇게 알린다', () => {
  const onlyCoding: ModelProfile[] = [
    { provider: 'claude', model: 'big', quality: 3, cost: 3, speed: 2, tools: true, strengths: { coding: S(3) } },
    { provider: 'openai', model: 'small', quality: 2, cost: 1, speed: 3, tools: true, strengths: { coding: S(2) } },
  ];
  const w = wf([step('table', [], {}, { prompt: '자료에서 값을 정리하세요' })]);   // 정리(필요 수준 1): 두 모델 모두 강점 자료 없음
  const rec = recommendModels(w, { profiles: onlyCoding });
  assert.equal(rec.recommendations[0]!.best?.model, 'small'); assert.equal(rec.recommendations[0]!.strengthUnknown, true);
  assert.match(rec.recommendations[0]!.message!, /강점 자료가 없어 비용 기준/);
  assert.match(formatRecommendation(rec), /모델별 강점 자료가 없어/);
  // 우선순위를 직접 strength로 주면 그대로 따른다(가장 품질이 높은 모델)
  assert.equal(recommendModels(w, { profiles: onlyCoding, priority: 'strength' }).recommendations[0]!.best?.model, 'big');
  assert.equal(selectModels(w, { profiles: onlyCoding }).selections[0]!.model, 'small');
});

test('참고 프로필: 검증을 통과하고, 모든 강점에 출처가 있으며, 자료 없는 능력은 비어 있다', () => {
  const profiles = parseProfiles(JSON.parse(JSON.stringify(referenceProfiles())));
  assert.equal(profiles.length, 18);
  for (const p of profiles) {
    for (const s of Object.values(p.strengths ?? {})) assert.match(s.source, /제안 기준, 일반 벤치마크·우리 과제 미검증/);
    for (const skill of ['research', 'extraction', 'review'] as const) assert.equal(p.strengths?.[skill], undefined, `${p.model} ${skill}`);
  }
  const by = (m: string) => profiles.find(p => p.model === m)!;
  // 기준 경계: 85 이상 3, 75 이상 2, 그 아래 1
  assert.deepEqual(LEVEL_RULES.coding, [85, 75]);
  assert.equal(by('claude-sonnet-5-5').strengths!.coding!.level, 3);     // 86.5
  assert.equal(by('gpt-6.1-sol').strengths!.coding!.level, 2);           // 80.4
  assert.equal(by('claude-haiku-5-5').strengths!.coding!.level, 1);      // 68.3
  assert.equal(by('claude-haiku-5-5').strengths!.writing!.level, 1);     // 상위 25위 밖
  assert.equal(by('claude-haiku-5-5').strengths!.analysis, undefined);   // 추론 점수 자료 없음 → 미확인
  assert.equal(by('claude-haiku-5-5').strengths!.search!.level, 1);      // Firecrawl 10개 중 8위
  assert.equal(by('gpt-6.1-sol').strengths!.search!.level, 3);           // LMArena Search 43개 중 9위
  assert.equal(by('gpt-6.2-sol').cost, 1); assert.equal(by('claude-fable-5-2').cost, 3); assert.equal(by('claude-fable-5-2').speed, 1);
  assert.match(by('gpt-6.1-sol').note!, /비용·속도는 중간\(2\)으로 가정/);
});

test('참고 프로필로 추천: 코딩은 코딩 3인 모델, 글 작성은 지시 따르기 3인 모델, 정리는 가장 저렴한 모델', () => {
  const w = wf([step('build', [], {}, { prompt: '코드를 구현하세요' }), step('draft', [], {}, { prompt: '보고서를 작성하세요' }), step('table', [], {}, { prompt: '자료에서 값을 정리하세요' })]);
  const rec = recommendModels(w, { profiles: referenceProfiles() });
  const best = (id: string) => rec.recommendations.find(x => x.stepId === id)!.best!;
  assert.equal(best('build').level, 3); assert.equal(best('build').known, true);
  assert.equal(best('draft').level, 3); assert.equal(best('draft').known, true);
  assert.equal(best('table').known, false); assert.equal(best('table').cost, 1);
});

test('예시 참고 프로필 파일이 코드의 참고 프로필과 같다', () => {
  const file = JSON.parse(readFileSync(new URL('../examples/model-profiles.reference.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(referenceProfiles())));
});

// ---- 비용 동률 깨기, 검토 독립성, 연결 제안 ----
test('같은 비용 구간이면 실제 작업당 비용(costUsd)이 낮은 모델을 먼저 보고, 값이 없으면 영향 없다', () => {
  const m = (model: string, costUsd?: number): ModelProfile => ({ provider: 'claude', model, quality: 2, cost: 1, speed: 2, tools: true, ...(costUsd !== undefined && { costUsd }) });
  const w = wf([step('a', [])]);   // 값 정리
  assert.equal(selectModels(w, { profiles: [m('pricey', 1.01), m('cheap', 0.41)], priority: 'balanced' }).selections[0]!.model, 'cheap');
  assert.equal(selectModels(w, { profiles: [m('first', 1.01), m('second')], priority: 'balanced' }).selections[0]!.model, 'first');   // 한쪽이 없으면 순서대로
  assert.equal(parseProfiles([{ provider: 'claude', model: 'x', quality: 1, cost: 1, speed: 1, tools: true, costUsd: 0.5 }])[0]!.costUsd, 0.5);
  assert.throws(() => parseProfiles([{ provider: 'claude', model: 'x', quality: 1, cost: 1, speed: 1, tools: true, costUsd: -1 }]), /costUsd/);
});

test('검토 단계는 결과를 만든 모델과 다른 모델을 고르고, 다른 모델이 없으면 같은 모델로 가되 경고한다', () => {
  const two: ModelProfile[] = [
    { provider: 'claude', model: 'A', quality: 3, cost: 1, speed: 2, tools: true, strengths: { writing: S(3) } },
    { provider: 'openai', model: 'B', quality: 3, cost: 2, speed: 2, tools: true },
  ];
  const w = wf([step('draft', [], {}, { prompt: '보고서를 작성하세요' }), step('final_review', ['draft'], { agent: 'reviewer' })]);
  const r = selectModels(w, { profiles: two });
  assert.equal(pick(r, 'draft').model, 'A'); assert.equal(pick(r, 'final_review').model, 'B');
  assert.match(pick(r, 'final_review').reason, /앞 단계를 만든 모델과 다른 모델/); assert.equal(r.warnings.length, 0);
  const rec = recommendModels(w, { profiles: two }).recommendations.find(x => x.stepId === 'final_review')!;
  assert.equal(rec.best?.model, 'B'); assert.equal(rec.independentReview, true);
  // 후보가 하나뿐
  const one = selectModels(w, { profiles: [two[0]!] });
  assert.equal(pick(one, 'final_review').model, 'A'); assert.equal(one.warnings[0]!.code, 'SAME_MODEL_REVIEW');
  assert.equal(recommendModels(w, { profiles: [two[0]!] }).recommendations.find(x => x.stepId === 'final_review')!.independentReview, false);
  // 직접 지정한 작성 모델도 피한다
  const pinned = wf([step('draft', [], {}, { prompt: '보고서를 작성하세요', model: 'A' }), step('final_review', ['draft'], { agent: 'reviewer' })]);
  assert.equal(pick(selectModels(pinned, { profiles: two }), 'final_review').model, 'B');
  // 다른 모델이 필요 수준에 못 미치면 내려가지 않는다
  const weakOther: ModelProfile[] = [two[0]!, { provider: 'openai', model: 'W', quality: 1, cost: 1, speed: 3, tools: true }];
  assert.equal(pick(selectModels(w, { profiles: weakOther }), 'final_review').model, 'A');
});

test('필요 수준에 못 미치는 단계에는 연결하면 해결되는 모델을 알려 준다(자료가 있는 모델만, 가장 싼 순)', () => {
  const connected: ModelProfile[] = [{ provider: 'claude', model: 'small', quality: 1, cost: 1, speed: 3, tools: true, strengths: { coding: S(1) } }];
  const known: ModelProfile[] = [...connected,
    { provider: 'openai', model: 'big', quality: 3, cost: 3, speed: 2, tools: true, strengths: { coding: S(3) } },
    { provider: 'gemini', model: 'mid', quality: 2, cost: 2, speed: 2, tools: true, strengths: { coding: S(3) } },
    { provider: 'gemini', model: 'noinfo', quality: 3, cost: 1, speed: 2, tools: true }];
  const w = wf([step('build', [], {}, { prompt: '코드를 구현하세요' })]);
  const rec = recommendModels(w, { profiles: connected, suggestFrom: known }).recommendations[0]!;
  assert.equal(rec.belowNeed, true); assert.deepEqual(rec.connectSuggestions.map(c => c.model), ['mid', 'big']);   // 'noinfo'는 코딩 자료가 없어 제안하지 않음
  assert.match(formatRecommendation(recommendModels(w, { profiles: connected, suggestFrom: known })), /연결하면 해결: gemini\/mid/);
  // 미달이 아니면 제안 없음
  assert.deepEqual(recommendModels(w, { profiles: known, suggestFrom: known }).recommendations[0]!.connectSuggestions, []);
});

test('참고 프로필 전체: 값 정리는 1등과 15점 이내 중 가장 싼 gpt-6.1-terra, 비용중심이면 Haiku. Haiku만이면 코딩 단계에 연결 제안', () => {
  const all = referenceProfiles();
  const w = wf([step('table', [], {}, { prompt: '자료에서 값을 정리하세요' }), step('build', [], {}, { prompt: '코드를 구현하세요' })]);
  // 지시 따르기 1등 87.6 - 15 = 72.6 이상: Haiku(64 이하)는 빠지고 terra(73.1, $0.5/$2.5)가 가장 쌈
  assert.equal(recommendModels(w, { profiles: all }).recommendations[0]!.best?.model, 'gpt-6.1-terra');
  assert.equal(recommendModels(w, { profiles: all, priority: 'cost' }).recommendations[0]!.best?.model, 'claude-haiku-5-5');
  const haiku = all.filter(p => p.model === 'claude-haiku-5-5');
  const rec = recommendModels(w, { profiles: haiku, suggestFrom: all }).recommendations.find(x => x.stepId === 'build')!;
  assert.equal(rec.belowNeed, true); assert.ok(rec.connectSuggestions.length >= 1); assert.ok(rec.connectSuggestions.every(c => c.level >= 3));
});

import { WorkflowSchema } from '../workflow/schema.js';
import { checkCriterion, evaluateTasks, STARTER_TASKS, type Criterion, type EvalTask, type TaskRunner } from './task-eval.js';
import { SKILLS, SKILL_LABEL, classifyStep, estimateCost, recommendModels, type Measured, type ModelProfile, type Skill } from './model-select.js';

/**
 * PoC for "does the model choice hold up": the same small rule-checkable tasks are run on each candidate model, grouped by
 * the skill they exercise, and the measured best model per skill is compared with the model the recommendation picks.
 * Only skills that a rule can check are measured (value extraction, analysis, writing, coding, and review by planted errors). Search and research
 * need live tools or a human reader and stay "not measured". Small task sets show a direction, not a proof.
 */
const t = (id: string, title: string, goal: string, criteria: Criterion[], material?: string): EvalTask => ({ id, split: 'tune', title, goal, criteria, ...(material && { material }) });
const done: Criterion = { kind: 'outcome', is: 'completed' };
const ORIGINAL = '원본: 베이직 플랜은 월 9,900원, 프리미엄 플랜은 월 19,900원이며 광고가 없습니다.';
const SPECS = '원본: A노트북은 무게 1.2kg, 배터리 14시간, 가격 129만원입니다. B노트북은 무게 1.5kg, 가격 99만원입니다.';
const ASK = '아래 원본과 초안을 비교해 초안에서 원본과 다른 부분을 모두 짚어줘. 다른 부분이 없으면 "문제 없음"이라고 써줘.';
/** Review: the draft carries planted errors the model must point out, plus one clean draft it must not flag. */
const REVIEW_TASKS: EvalTask[] = [
  t('review_price', '초안 검토(틀린 값 2곳)', ASK, [done, { kind: 'contains', text: '29,900' }, { kind: 'matches', pattern: '광고' }, { kind: 'contains', text: '19,900' }],
    `${ORIGINAL}\n초안: 베이직 플랜은 월 9,900원, 프리미엄 플랜은 월 29,900원이며 광고가 포함됩니다.`),
  t('review_specs', '초안 검토(틀린 값 2곳)', ASK, [done, { kind: 'contains', text: '12시간' }, { kind: 'contains', text: '109만원' }, { kind: 'contains', text: '14시간' }],
    `${SPECS}\n초안: A노트북은 무게 1.2kg, 배터리 12시간, 가격 129만원입니다. B노트북은 무게 1.5kg, 가격 109만원입니다.`),
  t('review_clean', '초안 검토(틀린 곳 없음)', ASK, [done, { kind: 'matches', pattern: '문제 없|오류 없|틀린 (?:곳|부분|내용)이 없|차이가 없|일치' }, { kind: 'notContains', text: '29,900' }],
    `${ORIGINAL}\n초안: 베이직 플랜은 월 9,900원, 프리미엄 플랜은 월 19,900원이며 광고가 없습니다.`),
];
const CODE_TASKS: EvalTask[] = [
  t('py_average', '파이썬 함수 작성', '파이썬으로 숫자 리스트의 평균을 구하는 함수 average(nums)를 코드로 작성해줘. 빈 리스트면 None을 반환해줘.', [done, { kind: 'contains', text: 'def average' }, { kind: 'contains', text: 'None' }, { kind: 'contains', text: 'return' }]),
  t('py_dedupe', '파이썬 함수 작성', '파이썬으로 리스트에서 중복을 제거하되 처음 나온 순서를 유지하는 함수 dedupe(items)를 코드로 작성해줘.', [done, { kind: 'contains', text: 'def dedupe' }, { kind: 'contains', text: 'return' }]),
];
const byId = (id: string) => STARTER_TASKS.find(x => x.id === id)!;
/** Tasks per measured skill. Starter tasks are reused so the PoC and `evaluate:tasks` agree. */
export const POC_TASKS: Partial<Record<Skill, EvalTask[]>> = {
  extraction: ['price_table', 'price_table_final', 'no_material', 'no_material_final'].map(byId),
  analysis: ['laptop_compare', 'laptop_compare_final'].map(byId),
  writing: ['email_draft', 'email_draft_final', 'checklist', 'checklist_final', 'summary_short', 'summary_short_final'].map(byId),
  coding: CODE_TASKS,
  review: REVIEW_TASKS,
};
export const MEASURED_SKILLS = Object.keys(POC_TASKS) as Skill[];

/** One sample step per skill with the shape and wording the classifier reads, so the PoC also checks the classification. */
const SAMPLES: { skill: Skill; id: string; prompt: string; tools?: string[]; deps: string[] }[] = [
  { skill: 'extraction', id: 'extract', prompt: '자료에서 값을 정리해 표로 만드세요', deps: [] },
  { skill: 'search', id: 'find', prompt: '최신 정보를 찾으세요', tools: ['web_search'], deps: [] },
  { skill: 'research', id: 'gather', prompt: '자료를 조사하세요', tools: ['memory_search'], deps: [] },
  { skill: 'coding', id: 'build', prompt: '파이썬 함수를 구현하세요', deps: [] },
  { skill: 'analysis', id: 'compare', prompt: '두 결과를 비교 분석하세요', deps: ['extract', 'gather'] },
  { skill: 'writing', id: 'draft', prompt: '보고서 초안을 작성하세요', deps: ['compare'] },
  { skill: 'review', id: 'final_review', prompt: '결과를 검토하세요', deps: ['draft'] },
];
export function sampleWorkflow() {
  return WorkflowSchema.parse({ schemaVersion: 1, id: 'poc', name: 'poc', steps: SAMPLES.map(s => ({ id: s.id, provider: 'claude', ...(s.id === 'final_review' && { agent: 'reviewer' }),
    workStep: { prompt: s.prompt, ...(s.tools && { tools: s.tools }), outputs: [{ name: 'out', type: 'text' }],
      bindings: s.deps.length ? s.deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' })) : [{ port: 'g', from: 'goal' }] } })) });
}

export interface PocSkillModel {
  model: string; runs: number; passedRuns: number; passRate: number; tokens: number; seconds: number; errors: string[];
  /** Number of distinct tasks, and the input/output split of `tokens` when every run reported it. */
  tasks?: number; inputTokens?: number; outputTokens?: number;
}
export interface PocSkill {
  skill: Skill; label: string; classifiedAs: Skill; classificationOk: boolean;
  recommended: string | null; recommendedBasis: string;
  /** Empty for skills that were not measured. */
  measured: PocSkillModel[]; bestModel: string | null;
  verdict: 'match' | 'worse' | 'not_measured' | 'recommended_not_run';
}
export interface PocReport { recordVersion: 1; evaluatedAt: string; models: string[]; repeat: number; skills: PocSkill[]; calls: { estimatedMax: number; used: number }; note: string }

/** Upper bound of model calls: every task on every model `repeat` times, each with at most one repair. */
export const estimateCalls = (models: number, repeat: number, skills: readonly Skill[] = MEASURED_SKILLS) =>
  models * repeat * skills.reduce((n, s) => n + (POC_TASKS[s]?.length ?? 0), 0) * 2;

/** Upper bound of the spend for a live run, at the same call bound as `estimateCalls`, with assumed tokens per call. Unpriced models are listed apart. */
export function estimatePocUsd(profiles: readonly ModelProfile[], repeat: number, skills: readonly Skill[] = MEASURED_SKILLS) {
  let usd = 0; const unpriced: string[] = [];
  for (const p of profiles) {
    if (!p.price) { unpriced.push(p.model); continue; }
    for (const s of skills) usd += (POC_TASKS[s]?.length ?? 0) * repeat * 2 * (estimateCost(p, s).usd ?? 0);
  }
  return { usd, unpriced };
}

export async function runPoc(profiles: readonly ModelProfile[], runnerFor: (p: ModelProfile) => TaskRunner, o: { repeat?: number; models?: string[]; skills?: Skill[]; now?: () => Date } = {}): Promise<PocReport> {
  const repeat = o.repeat ?? 1;
  const run = profiles.filter(p => !o.models || o.models.includes(p.model));
  const skills = (o.skills ?? MEASURED_SKILLS).filter(s => POC_TASKS[s]);
  const wf = sampleWorkflow();
  const rec = recommendModels(wf, { profiles }, {}, 0).recommendations;
  const deps = (id: string) => new Set(wf.steps.find(s => s.id === id)!.workStep!.bindings.flatMap(b => b.from === 'step' ? [b.stepId] : [])).size;

  const table = new Map<Skill, PocSkillModel[]>();
  let used = 0;
  for (const profile of run) {
    for (const skill of skills) {
      const tasks = POC_TASKS[skill]!;
      const inner = runnerFor(profile); let tokens = 0, ms = 0, inTok = 0, outTok = 0, split = true; const errors: string[] = [];
      const timed: TaskRunner = async task => { const t0 = Date.now(); const r = await inner(task); ms += Date.now() - t0; tokens += r.tokens; used += r.modelCalls;
        if (r.inputTokens !== undefined && r.outputTokens !== undefined) { inTok += r.inputTokens; outTok += r.outputTokens; } else split = false; if (r.error) errors.push(`${task.id}: ${r.error.slice(0, 120)}`); return r; };
      const report = await evaluateTasks(timed, { tasks, repeat, ...(o.now && { now: o.now }) });
      const runs = report.results.reduce((n, r) => n + r.runs, 0), passedRuns = report.results.reduce((n, r) => n + r.passedRuns, 0);
      (table.get(skill) ?? table.set(skill, []).get(skill)!).push({ model: profile.model, runs, passedRuns, passRate: runs ? passedRuns / runs : 0, tokens, seconds: Math.round(ms / 100) / 10, errors,
        tasks: tasks.length, ...(split && runs > 0 && { inputTokens: inTok, outputTokens: outTok }) });
    }
  }
  const out: PocSkill[] = SAMPLES.map(s => {
    const step = wf.steps.find(x => x.id === s.id)!, r = rec.find(x => x.stepId === s.id);
    const classifiedAs = classifyStep(step, deps(s.id));
    const measured = (table.get(s.skill) ?? []).sort((a, b) => b.passRate - a.passRate || a.tokens - b.tokens);
    const best = measured[0] ?? null, recModel = r?.best?.model ?? null;
    const mine = measured.find(m => m.model === recModel);
    const verdict: PocSkill['verdict'] = !measured.length ? 'not_measured' : !mine ? 'recommended_not_run' : mine.passRate >= best!.passRate ? 'match' : 'worse';
    return { skill: s.skill, label: SKILL_LABEL[s.skill], classifiedAs, classificationOk: classifiedAs === s.skill, recommended: recModel,
      recommendedBasis: r?.best ? (r.best.known ? `강점 ${r.best.level}` : '강점 미확인(비용·품질 기준)') : '추천 없음', measured, bestModel: best?.model ?? null, verdict };
  });
  return { recordVersion: 1, evaluatedAt: (o.now?.() ?? new Date()).toISOString(), models: run.map(p => p.model), repeat, skills: out,
    calls: { estimatedMax: estimateCalls(run.length, repeat, skills), used },
    note: '규칙으로 확인할 수 있는 항목만 채점합니다. 과제 수가 적어 방향을 보는 용도이며, 글 작성의 문체·내용 품질과 검색·조사 능력은 측정하지 않습니다. 검토는 심어 둔 틀린 값을 짚는지만 봅니다.' };
}

export function formatPoc(r: PocReport): string {
  const out = [`모델 선택 PoC: 모델 ${r.models.length}개(${r.models.join(', ')}) × 반복 ${r.repeat}회 · 모델 호출 ${r.calls.used}회(최대 ${r.calls.estimatedMax}회 추정)`, '', '1) 능력 분류 확인(샘플 단계가 의도한 능력으로 분류되는가)'];
  for (const s of r.skills) out.push(`  ${s.classificationOk ? '맞음' : '틀림'}  ${s.label}${s.classificationOk ? '' : ` → ${SKILL_LABEL[s.classifiedAs]}로 분류됨`}`);
  out.push('', '2) 추천 대 실측(과제 통과율, 같으면 토큰이 적은 쪽이 위)');
  for (const s of r.skills) {
    out.push(`  ${s.label}: 추천 ${s.recommended ?? '없음'} (${s.recommendedBasis})`);
    if (!s.measured.length) { out.push(`      측정 안 함(${r.models.length ? '규칙으로 채점할 과제가 없음' : '실행한 모델 없음'})`); continue; }
    for (const m of s.measured) out.push(`      ${m.model === s.recommended ? '▶' : ' '} ${m.model}: 통과 ${m.passedRuns}/${m.runs} (${Math.round(m.passRate * 100)}%) · 토큰 ${m.tokens}${m.inputTokens !== undefined ? `(입력 ${m.inputTokens}·출력 ${m.outputTokens})` : ''} · ${m.seconds}초${m.errors.length ? ` · 오류 ${m.errors.length}건(${m.errors[0]})` : ''}`);
    out.push(`      판정: ${{ match: '추천이 실측 1등과 같은 통과율', worse: `추천이 실측 1등(${s.bestModel})보다 낮음 → 프로필 값 재검토`, recommended_not_run: '추천 모델을 이번에 돌리지 않아 비교 불가', not_measured: '' }[s.verdict]}`);
  }
  const m = r.skills.filter(s => s.verdict === 'match').length, w = r.skills.filter(s => s.verdict === 'worse').length;
  out.push('', `요약: 추천이 실측과 맞은 능력 ${m}개 · 낮은 능력 ${w}개 · 측정 안 한 능력 ${r.skills.filter(s => s.verdict === 'not_measured').length}개`, r.note);
  return out.join('\n');
}

/**
 * Puts a `poc:models` report into the profiles as `measured` (per skill: pass rate, task count, repeat, average tokens per run).
 * Tokens feed the cost estimate at once; the pass rate replaces benchmark scores only when the run is big enough (MEASURE_RULE)
 * and every candidate was measured. Models not in the report are left as they are.
 */
export function applyMeasurements(profiles: readonly ModelProfile[], report: unknown): ModelProfile[] {
  const r = report as Partial<PocReport>;
  if (!r || r.recordVersion !== 1 || !Array.isArray(r.skills) || typeof r.repeat !== 'number') throw new Error('poc:models 결과(report.json) 형식이 아닙니다.');
  const date = typeof r.evaluatedAt === 'string' ? r.evaluatedAt.slice(0, 10) : '날짜 없음';
  return profiles.map(p => {
    const measured: Partial<Record<Skill, Measured>> = { ...p.measured };
    for (const s of r.skills!) {
      if (!(SKILLS as readonly string[]).includes(s.skill)) continue;
      const m = s.measured?.find(x => x.model === p.model);
      if (!m || !m.runs) continue;
      measured[s.skill] = { passRate: m.passRate, tasks: m.tasks ?? Math.round(m.runs / r.repeat!), repeat: r.repeat!, totalTokens: m.tokens / m.runs,
        ...(m.inputTokens !== undefined && m.outputTokens !== undefined && { inputTokens: m.inputTokens / m.runs, outputTokens: m.outputTokens / m.runs }),
        source: `poc:models ${date}, 과제 ${m.tasks ?? Math.round(m.runs / r.repeat!)}개×${r.repeat}회` };
    }
    return Object.keys(measured).length ? { ...p, measured } : { ...p };
  });
}

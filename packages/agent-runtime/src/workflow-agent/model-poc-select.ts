import { WorkflowSchema } from '../workflow/schema.js';
import { MODES, MODE_LABEL, NEED, SKILL_LABEL, classifyStep, estimateCost, formatCost, levelFor, selectModels, type CostSummary, type ModelProfile, type Priority, type Skill, type Tier } from './model-select.js';

/**
 * "Given a command, does each step get a fitting model?" Offline: eight typical commands, each with the plan the generator would
 * make (steps, tools, who reads whom) and the skill a person says every step mostly needs. The selection is then judged on:
 *   분류 — the step was classified as the skill the person labelled
 *   수준 — the chosen model reaches the level that skill needs (its own strength, or overall quality when unknown)
 *   도구 — a step that needs tools got a model that can use them
 *   비용 — no cheaper model reaches the same level (when strength decides)
 * and compared with using one model for every step. The labels are the team's judgment and can be edited here.
 */
export interface PocStep { id: string; prompt: string; skill: Skill; deps?: string[]; tools?: string[] }
export interface PocCommand { id: string; command: string; steps: PocStep[] }
const st = (id: string, skill: Skill, prompt: string, deps: string[] = [], tools?: string[]): PocStep => ({ id, skill, prompt, deps, ...(tools && { tools }) });

export const COMMANDS: PocCommand[] = [
  { id: 'competitor_prices', command: '경쟁사 세 곳의 최신 요금제를 웹에서 찾아 비교표와 보고서로 만들어줘', steps: [
    st('find_a', 'search', 'A사의 최신 요금제를 웹에서 찾으세요', [], ['web_search']), st('find_b', 'search', 'B사의 최신 요금제를 웹에서 찾으세요', [], ['web_search']), st('find_c', 'search', 'C사의 최신 요금제를 웹에서 찾으세요', [], ['web_search']),
    st('compare', 'analysis', '세 회사의 요금제를 비교 분석하세요', ['find_a', 'find_b', 'find_c']), st('write', 'writing', '비교 결과로 보고서를 작성하세요', ['compare']), st('final_review', 'review', '보고서를 검토하세요', ['write'])] },
  { id: 'meeting_minutes', command: '첨부한 회의록에서 결정사항과 담당자를 표로 정리해줘', steps: [
    st('extract', 'extraction', '회의록에서 결정사항과 담당자를 표로 정리하세요'), st('final_review', 'review', '표가 회의록과 맞는지 검토하세요', ['extract'])] },
  { id: 'csv_script', command: '파이썬으로 CSV 정리 스크립트를 짜고 사용 설명서도 써줘', steps: [
    st('build', 'coding', '파이썬 스크립트를 구현하세요'), st('document', 'writing', '스크립트의 사용 설명서를 작성하세요', ['build']), st('final_review', 'review', '코드와 설명서를 검토하세요', ['build', 'document'])] },
  { id: 'paper_survey', command: '논문 세 편을 조사해 핵심을 요약하고 서로 비교해줘', steps: [
    st('gather_1', 'research', '첫 번째 논문 자료를 조사하세요', [], ['memory_search']), st('gather_2', 'research', '두 번째 논문 자료를 조사하세요', [], ['memory_search']), st('gather_3', 'research', '세 번째 논문 자료를 조사하세요', [], ['memory_search']),
    st('compare', 'analysis', '세 논문의 핵심을 비교하세요', ['gather_1', 'gather_2', 'gather_3']), st('write', 'writing', '비교 결과를 요약 보고서로 작성하세요', ['compare'])] },
  { id: 'complaint_reply', command: '고객 불만 메일에 정중한 답장 초안을 써줘', steps: [
    st('draft', 'writing', '고객 불만 메일에 대한 답장 초안을 작성하세요'), st('final_review', 'review', '답장 초안이 정중한지 검토하세요', ['draft'])] },
  { id: 'proposal_choice', command: '기획안 두 개를 비교해서 하나를 추천하는 보고서를 만들어줘', steps: [
    st('extract', 'extraction', '두 기획안에서 핵심 항목을 표로 정리하세요'), st('compare', 'analysis', '두 기획안을 기준별로 비교 분석하세요', ['extract']),
    st('recommend', 'analysis', '비교 결과를 종합해 하나를 추천하세요', ['compare', 'extract']), st('write', 'writing', '추천 보고서를 작성하세요', ['recommend'])] },
  { id: 'market_chart', command: '웹에서 시장 규모를 조사하고 차트용 데이터를 만드는 코드도 짜줘', steps: [
    st('find', 'search', '시장 규모를 웹에서 찾으세요', [], ['web_search']), st('build', 'coding', '찾은 수치로 차트용 데이터를 만드는 스크립트를 구현하세요', ['find']), st('write', 'writing', '결과를 보고서로 작성하세요', ['find', 'build'])] },
  { id: 'proposal_review', command: '제안서 초안을 검토하고 고칠 점을 정리해줘', steps: [
    st('review', 'review', '제안서 초안을 검토하세요'), st('write', 'writing', '고칠 점을 보고서로 작성하세요', ['review'])] },
];

export const commandWorkflow = (c: PocCommand) => WorkflowSchema.parse({ schemaVersion: 1, id: `poc-${c.id}`.replace(/_/g, '-'), name: c.command.slice(0, 100), steps: c.steps.map(s => ({
  id: s.id, provider: 'claude', ...(s.skill === 'review' && s.id === 'final_review' && { agent: 'reviewer' }),
  workStep: { prompt: s.prompt, ...(s.tools && { tools: s.tools }), outputs: [{ name: 'out', type: 'text' }],
    bindings: s.deps?.length ? s.deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' })) : [{ port: 'g', from: 'goal' }] } })) });

export interface StepJudgement {
  stepId: string; expected: Skill; classified: Skill; classOk: boolean; model: string; provider: string;
  level: Tier; known: boolean; need: Tier; levelOk: boolean; toolOk: boolean; costOk: boolean; reason: string;
  /** Review steps only: the model differs from the model(s) that made the work it reads. */
  reviewIndependent?: boolean;
  /** Estimated USD for this step (score mode). */
  usd?: number | null;
}
export interface CommandResult { id: string; command: string; steps: StepJudgement[] }
export interface StrategyScore { name: string; belowNeed: number; cost: number; steps: number; /** Estimated USD over all steps (every model priced), else undefined. */ usd?: number }
export interface SelectPocReport { profiles: string[]; commands: CommandResult[]; totals: { steps: number; classOk: number; levelOk: number; toolOk: number; costOk: number; known: number; knownLevelOk: number; reviews: number; reviewsIndependent: number }; strategies: StrategyScore[]; unknownStrengthSteps: number; note: string; priority?: Priority; cost?: CostSummary }

export function runSelectPoc(profiles: readonly ModelProfile[], commands: readonly PocCommand[] = COMMANDS, priority?: Priority): SelectPocReport {
  const byModel = new Map(profiles.map(p => [`${p.provider}/${p.model}`, p]));
  const results: CommandResult[] = [];
  const flat: { expected: Skill; needsTools: boolean }[] = [];
  const costItems: CostSummary[] = [];
  let usedPriority: Priority | undefined;
  for (const c of commands) {
    const sel = selectModels(commandWorkflow(c), { profiles, ...(priority && { priority }) });
    usedPriority = sel.priority; if (sel.cost) costItems.push(sel.cost);
    const steps: StepJudgement[] = c.steps.map(s => {
      const pick = sel.selections.find(x => x.stepId === s.id)!;
      const wfStep = sel.workflow.steps.find(x => x.id === s.id)!;
      const depCount = new Set(wfStep.workStep!.bindings.flatMap(b => b.from === 'step' ? [b.stepId] : [])).size;
      const classified = classifyStep(wfStep, depCount), p = byModel.get(`${pick.provider}/${pick.model}`);
      const need = NEED[s.skill], lv = p ? levelFor(p, s.skill) : { level: 1 as Tier, known: false };
      const needsTools = !!s.tools?.length;
      const usable = profiles.filter(q => !needsTools || q.tools);
      // cheaper alternative with at least the same level for this skill: then the pick was not the economical one
      const producersEarly = s.skill === 'review' ? new Set((s.deps ?? []).map(d => sel.selections.find(x => x.stepId === d)?.model)) : new Set<string | undefined>();
      // score mode: a model with at least the same score that costs less per step means the pick was not the economical one
      // same table as the choice: the skill score only when every usable model has one, else the overall score
      const allSkill = usable.every(q => q.scores?.[s.skill]);
      const sv = (q: ModelProfile) => allSkill ? q.scores?.[s.skill]?.value : q.scores?.overall?.value;
      const myUsd = p ? estimateCost(p, s.skill, usable).usd : null;
      const costOk = !p ? true : pick.estimatedUsd !== undefined && myUsd !== null && sv(p) !== undefined
        ? !usable.some(q => { if (producersEarly.has(q.model)) return false; const u = estimateCost(q, s.skill, usable).usd; return (sv(q) ?? -1) >= sv(p)! && u !== null && u < myUsd - 1e-12; })
        : !usable.some(q => levelFor(q, s.skill).level >= Math.max(lv.level, need) && q.cost < p.cost);
      flat.push({ expected: s.skill, needsTools });
      const producers = (s.deps ?? []).map(d => sel.selections.find(x => x.stepId === d)?.model).filter(Boolean);
      // a review with no earlier step to read (it reviews an attached document) has no producer to differ from
      const reviewIndependent = s.skill === 'review' && producers.length ? !producers.includes(pick.model) : undefined;
      return { ...(reviewIndependent !== undefined && { reviewIndependent }), stepId: s.id, expected: s.skill, classified, classOk: classified === s.skill, model: pick.model ?? '(없음)', provider: pick.provider, level: lv.level, known: lv.known, need,
        levelOk: !!p && lv.level >= need, toolOk: !needsTools || !!p?.tools, costOk, reason: pick.reason, ...(pick.estimatedUsd !== undefined && { usd: pick.estimatedUsd }) };
    });
    results.push({ id: c.id, command: c.command, steps });
  }
  const all = results.flatMap(r => r.steps), n = all.length;
  const usdOf = (p: ModelProfile) => { let t = 0; for (const f of flat) { const u = estimateCost(p, f.expected, profiles).usd; if (u === null) return undefined; t += u; } return t; };
  const strategy = (name: string, p: ModelProfile): StrategyScore => { const usd = usdOf(p); return { name, steps: n, cost: n * p.cost, ...(usd !== undefined && { usd }),
    belowNeed: flat.filter(f => levelFor(p, f.expected).level < NEED[f.expected] || (f.needsTools && !p.tools)).length }; };
  // With scores and prices: strongest by overall score, cheapest by estimated USD over the steps. Otherwise by levels.
  const scored = profiles.every(p => p.scores?.overall), priced = profiles.every(p => usdOf(p) !== undefined);
  const strongest = [...profiles].sort((a, b) => scored ? b.scores!.overall!.value - a.scores!.overall!.value : b.quality - a.quality || a.cost - b.cost)[0]!;
  const cheapest = [...profiles].sort((a, b) => priced ? usdOf(a)! - usdOf(b)! : a.cost - b.cost || b.quality - a.quality)[0]!;
  const strategies: StrategyScore[] = [
    { name: '추천대로(단계마다 선택)', steps: n, cost: all.reduce((a, s) => a + (byModel.get(`${s.provider}/${s.model}`)?.cost ?? 2), 0), belowNeed: all.filter(s => !s.levelOk || !s.toolOk).length,
      ...(all.every(s => typeof s.usd === 'number') && { usd: all.reduce((a, s) => a + (s.usd ?? 0), 0) }) },
    strategy(`항상 ${strongest.model}(가장 강함)`, strongest), strategy(`항상 ${cheapest.model}(가장 저렴)`, cheapest),
  ];
  const cost: CostSummary | undefined = costItems.length ? costItems.reduce((a, c) => ({ estimatedUsd: a.estimatedUsd + c.estimatedUsd, topOnlyUsd: a.topOnlyUsd + c.topOnlyUsd, steps: a.steps + c.steps,
    unpriced: a.unpriced + c.unpriced, measuredSteps: a.measuredSteps + c.measuredSteps, assumedSteps: a.assumedSteps + c.assumedSteps })) : undefined;
  return { profiles: profiles.map(p => p.model), ...(usedPriority && { priority: usedPriority }), ...(cost && { cost }), commands: results,
    totals: { steps: n, classOk: all.filter(s => s.classOk).length, levelOk: all.filter(s => s.levelOk).length, toolOk: all.filter(s => s.toolOk).length, costOk: all.filter(s => s.costOk).length, known: all.filter(s => s.known).length, knownLevelOk: all.filter(s => s.known && s.levelOk).length,
      reviews: all.filter(s => s.reviewIndependent !== undefined).length, reviewsIndependent: all.filter(s => s.reviewIndependent).length },
    strategies, unknownStrengthSteps: all.filter(s => !s.known).length,
    note: '명령마다의 단계 구성과 "단계가 필요로 하는 능력" 정답은 사람이 정한 값입니다. 모델을 호출하지 않았으므로 실제 답변 품질이 아니라 선택 규칙의 타당성을 봅니다.' };
}

export function formatSelectPoc(r: SelectPocReport): string {
  const out = [`명령별 모델 선택 PoC — 후보 ${r.profiles.length}개: ${r.profiles.join(', ')}`];
  for (const c of r.commands) {
    out.push('', `■ "${c.command}"`);
    for (const s of c.steps) {
      const flags = [s.classOk ? '' : `분류 틀림(${SKILL_LABEL[s.classified]})`, s.levelOk ? '' : `수준 미달(${s.level}<${s.need})`, s.toolOk ? '' : '도구 불가', s.costOk ? '' : '더 싼 동급 있음', s.reviewIndependent === false ? '작성한 모델이 검토' : ''].filter(Boolean);
      out.push(`  ${flags.length ? '✗' : '✓'} ${s.stepId} [${SKILL_LABEL[s.expected]}] → ${s.provider}/${s.model} · ${SKILL_LABEL[s.expected]} ${s.known ? `강점 ${s.level}` : `강점 미확인(품질 ${s.level})`}${typeof s.usd === 'number' ? ` · 예상 $${s.usd < 0.01 ? s.usd.toPrecision(2) : s.usd.toFixed(3)}` : ''}${flags.length ? ` · ${flags.join(', ')}` : ''}`);
    }
  }
  const t = r.totals, pct = (x: number) => `${x}/${t.steps}(${Math.round((x / t.steps) * 100)}%)`;
  out.push('', `집계(단계 ${t.steps}개): 능력 분류 일치 ${pct(t.classOk)} · 필요 수준 충족 ${pct(t.levelOk)} · 도구 가능 모델 ${pct(t.toolOk)} · 비용 합리 ${pct(t.costOk)}`,
    `검토 단계 ${t.reviews}개 중 작성 모델과 다른 모델이 검토 ${t.reviewsIndependent}개`, `강점 자료로 고른 단계 ${t.known}개 중 필요 수준 충족 ${t.knownLevelOk}개 · 강점 자료가 없어 전체 품질로 고른 단계 ${r.unknownStrengthSteps}개(이 단계의 "충족"은 전체 품질 기준이라 근거가 약함)`, '', '모델 하나로 전부 처리하는 경우와 비교(상대 비용은 단계당 1~3의 합, 측정값 아님):');
  for (const s of r.strategies) out.push(`  ${s.name}: 필요 수준 미달 ${s.belowNeed}/${s.steps}단계 · 상대 비용 ${s.cost}${s.usd !== undefined ? ` · 예상 $${s.usd.toFixed(3)}` : ''}`);
  if (r.cost) out.push('', ...formatCost(r.cost).map(x => x.trimStart()));
  out.push('', r.note);
  return out.join('\n');
}

export interface SelectModeOutcome { mode: Priority; label: string; usd?: number; belowNeed: number; steps: number; models: Record<string, number> }
/** The 8 commands under each of the three modes (성능중심, 혼합형, 비용중심): total estimated USD, steps below the needed level, models used. */
export function compareSelectModes(profiles: readonly ModelProfile[], commands: readonly PocCommand[] = COMMANDS): SelectModeOutcome[] | undefined {
  if (!profiles.every(p => p.scores?.overall)) return undefined;
  return MODES.map(mode => {
    const r = runSelectPoc(profiles, commands, mode), all = r.commands.flatMap(c => c.steps), mine = r.strategies[0]!;
    const models: Record<string, number> = {};
    for (const s of all) models[s.model] = (models[s.model] ?? 0) + 1;
    return { mode, label: MODE_LABEL[mode], ...(mine.usd !== undefined && { usd: mine.usd }), belowNeed: mine.belowNeed, steps: mine.steps, models };
  });
}
export function formatSelectModes(modes: SelectModeOutcome[], current: Priority): string {
  const out = ['모드별 비교(명령 ' + COMMANDS.length + '개 전체, 사용자가 고르는 세 가지):'];
  for (const m of modes) out.push(`  ${m.mode === current ? '▶' : ' '} ${m.label}: 예상 ${m.usd !== undefined ? `$${m.usd.toFixed(3)}` : '단가 미확인 포함'} · 필요 수준 미달 ${m.belowNeed}/${m.steps}단계 · ${Object.entries(m.models).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  return out.join('\n');
}

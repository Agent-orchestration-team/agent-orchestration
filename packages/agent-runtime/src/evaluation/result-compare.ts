import { z } from 'zod';
import { byCase, cell, points } from './content.js';
import { ComparisonError } from './compare.js';
import { MAX_REPEAT } from './generator.js';
import { KINDS, keys } from './labels.js';
import { MAX_RUNS, RESULT_SCORING_VERSION, spread, type ScoreSpread } from './results.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), number = z.number().int().min(1).max(MAX_REPEAT);
const rowSchema = z.object({
  case_id: z.string(), repetition: number, run: number, kind: z.enum(keys(KINDS)).nullable(),
  request_fingerprint: hash, plan_fingerprint: hash, materials_fingerprint: hash, inputs_fingerprint: hash, criteria_fingerprint: hash,
  inputs: z.array(z.object({ materials: z.array(z.string()) })),
  status: z.enum(['completed', 'needs_review', 'failed', 'not_run', 'stopped']), code: z.string().nullable(),
  content: z.object({ status: z.enum(['scored', 'judge_failed', 'not_run']), code: z.string().nullable(), score: z.number().min(0).max(1).nullable() }).refine(c => (c.status === 'scored') === (c.score !== null)).transform(c => ({ ...c, verdicts: [] })).nullable(),
});
const reportSchema = z.object({
  report: z.literal('result'), scoring_version: z.literal(RESULT_SCORING_VERSION), mode: z.enum(['demo', 'live']), plans_from: z.string(), cancelled: z.boolean(), planned: z.number().int().min(1).max(MAX_RUNS), run_concurrency: z.number().int(),
  runner: z.object({ model: z.string() }), judge: z.object({ model: z.string(), prompt_version: z.string(), rubric: z.string() }), rows: z.array(rowSchema).min(1).max(MAX_RUNS),
});
type Report = z.infer<typeof reportSchema>;
type Row = Report['rows'][number];
const keyOf = (r: Row) => `${r.case_id}:${r.repetition}:${r.run}`;
export const isResultReport = (x: unknown): boolean => !!x && typeof x === 'object' && (x as { report?: unknown }).report === 'result';

/**
 * delta: over what is scored on both sides only. A side that failed on the hard ones would otherwise look better.
 * both: how many runs that is, or how many requests when the plans differ.
 */
interface Change { before: ScoreSpread; after: ScoreSpread; both: number; delta: number | null }
interface Case { id: string; before: Row[]; after: Row[] }
const average = (v: number[]) => v.length ? v.reduce((x, y) => x + y, 0) / v.length : null;
/** The same plans: each run against the same run of the same plan. */
function runDeltas({ before, after }: Case): number[] {
  const old = new Map(before.map(r => [keyOf(r), r.content?.score ?? null]));
  return after.flatMap(r => { const x = old.get(keyOf(r)) ?? null, y = r.content?.score ?? null; return x === null || y === null ? [] : [y - x]; });
}
/** Different plans: plan 1 of one side has nothing to do with plan 1 of the other, so a request counts once, with its averages. */
function requestDelta({ before, after }: Case): number[] {
  const x = spread(before).mean, y = spread(after).mean;
  return x === null || y === null ? [] : [y - x];
}
/** Compares two evaluations of the same requests with the same materials, scored the same way. The plans may differ, and then the report says so. Anything else is refused. */
export function compareResults(before: unknown, after: unknown) {
  if (!isResultReport(before) || !isResultReport(after)) throw new ComparisonError('결과물 평가의 report.json끼리만 비교할 수 있습니다. 계획 평가와는 비교할 수 없습니다.');
  const read = [before, after].map(x => reportSchema.safeParse(x)), [a, b] = read.map(r => r.data);
  if (!a || !b) throw new ComparisonError(`결과물 채점 버전 ${RESULT_SCORING_VERSION}의 온전한 report.json 두 개가 필요합니다.`);
  if (a.mode !== b.mode) throw new ComparisonError('고정 응답 결과와 실제 모델 결과는 비교할 수 없습니다.');
  if ([a, b].some(r => r.cancelled || r.rows.length !== r.planned || r.rows.some(x => x.status === 'stopped' || x.content?.status === 'not_run'))) throw new ComparisonError('취소나 비용 상한으로 끝나지 않은 실행이 있어 비교할 수 없습니다.');
  if (a.judge.model !== b.judge.model) throw new ComparisonError(`채점 모델이 달라 비교할 수 없습니다(이전 ${a.judge.model}, 이후 ${b.judge.model}).`);
  if (a.judge.prompt_version !== b.judge.prompt_version || a.judge.rubric !== b.judge.rubric) throw new ComparisonError('채점 지시문이나 공통 채점 기준이 달라 비교할 수 없습니다.');
  if ([a, b].some(r => new Set(r.rows.map(keyOf)).size !== r.rows.length)) throw new ComparisonError('같은 실행이 두 번 들어 있는 보고서는 비교할 수 없습니다.');
  const old = byCase(a.rows), now = byCase(b.rows);
  if (old.size !== now.size || [...now].some(([id, rows]) => old.get(id)?.length !== rows.length)) throw new ComparisonError('고른 사례나 사례마다의 실행 횟수가 달라 비교할 수 없습니다. 같은 수로 골라 실행하세요.');
  const cases: Case[] = [...now].map(([id, after]) => ({ id, before: old.get(id)!, after }));
  type Print = 'request_fingerprint' | 'materials_fingerprint' | 'criteria_fingerprint';
  for (const [key, what] of [['request_fingerprint', '요청이'], ['materials_fingerprint', '자료가'], ['criteria_fingerprint', '요청별 채점 기준이']] as [Print, string][]) {
    const differ = cases.filter(c => new Set([...c.before, ...c.after].map(r => r[key])).size > 1).map(c => c.id);
    if (differ.length) throw new ComparisonError(`${what} 달라 비교할 수 없습니다: ${differ.join(', ')}`);
  }
  // One plan that differs makes all of them different: two ways of counting in one average would mean nothing.
  const prints = (rows: Row[], key: 'plan_fingerprint' | 'inputs_fingerprint') => rows.map(r => `${keyOf(r)} ${r[key]}`).sort().join('\n');
  const plansDiffer = cases.filter(c => prints(c.before, 'plan_fingerprint') !== prints(c.after, 'plan_fingerprint')).map(c => c.id), same = !plansDiffer.length;
  const placed = same ? cases.filter(c => prints(c.before, 'inputs_fingerprint') !== prints(c.after, 'inputs_fingerprint')).map(c => c.id) : [];
  if (placed.length) throw new ComparisonError(`같은 계획에 넣은 자료가 달라 비교할 수 없습니다: ${placed.join(', ')}`);
  const change = (group: Case[]): Change => { const deltas = group.flatMap(same ? runDeltas : requestDelta); return { before: spread(group.flatMap(c => c.before)), after: spread(group.flatMap(c => c.after)), both: deltas.length, delta: average(deltas) }; };
  const each = cases.map(c => ({ case_id: c.id, ...change([c]) }));
  return { mode: a.mode, plans_differ: plansDiffer, compared: b.rows.length, plans: { before: a.plans_from, after: b.plans_from }, runner: { before: a.runner.model, after: b.runner.model }, run_concurrency: { before: a.run_concurrency, after: b.run_concurrency }, judge: b.judge,
    all: change(cases), one_sided: { before: each.filter(c => c.before.scored && !c.after.scored).map(c => c.case_id), after: each.filter(c => !c.before.scored && c.after.scored).map(c => c.case_id) },
    // Plans that ask for different materials get different ones. That is a difference of the plans, but the reader has to know.
    materials_vary: same ? [] : cases.filter(c => new Set([...c.before, ...c.after].filter(r => r.status === 'completed').map(r => r.inputs.flatMap(i => i.materials).sort().join())).size > 1).map(c => c.id),
    kinds: keys(KINDS).flatMap(kind => { const group = cases.filter(c => c.after[0]!.kind === kind); return group.length ? [{ kind, ...change(group) }] : []; }), cases: each };
}
export function resultComparisonMarkdown(r: ReturnType<typeof compareResults>): string {
  const differ = r.plans_differ.length > 0, signed = (v: number | null) => v === null ? '없음' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}`, range = (s: ScoreSpread) => s.scored > 1 ? `${points(s.min)}~${points(s.max)}` : s.scored ? `${points(s.min)} (1개)` : '없음';
  const cells = (c: Change) => `${points(c.before.mean)} → ${points(c.after.mean)} | ${signed(c.delta)} | ${c.both} | ${range(c.before)} | ${range(c.after)} | ${c.before.runs} | ${c.before.completed} → ${c.after.completed} | ${c.before.scored} → ${c.after.scored} |`;
  const head = `평균 | 변화 | 양쪽 다 채점한 ${differ ? '요청' : '실행'} | 이전 범위 | 이후 범위 | 고른 실행 | 완료 | 채점 |`, line = '---|---:|---:|---|---|---:|---|---|';
  const { before: lost, after: gained } = r.one_sided, names = (ids: string[]) => ids.join(', ');
  return [
    `# 결과물 평가 비교 (${r.mode})`,
    ...(differ ? [`**계획이 다릅니다.** 요청, 자료, 채점 기준은 같습니다. 계획이 다른 요청: ${names(r.plans_differ)}`] : []),
    ...(r.mode === 'demo' ? ['고정 응답 비교이며 실제 모델의 비교가 아닙니다.'] : []),
    (differ ? `요청 ${r.cases.length}개(한쪽에 실행 ${r.compared}번)를 비교했습니다. 요청마다 채점한 실행의 평균을 내고, 변화(이후−이전)는 양쪽 다 채점한 요청의 변화를 평균한 값입니다.` : `같은 계획과 같은 자료로 실행한 ${r.compared}번을 비교했습니다. 변화(이후−이전)는 양쪽 다 채점한 실행만으로 계산합니다.`)
      + ' 평균은 그쪽에서 채점한 실행 모두의 평균이라, 두 평균의 차이가 변화와 다를 수 있습니다. 얼마나 달라져야 나아진 것인지는 이 표가 정하지 않습니다.',
    `계획 ${cell(r.plans.before)} → ${cell(r.plans.after)} · 실행 모델 ${cell(r.runner.before)} → ${cell(r.runner.after)} · 함께 실행한 단계 수 ${r.run_concurrency.before} → ${r.run_concurrency.after} · 채점 모델 ${cell(r.judge.model)}`,
    `| ${head}\n|${line}\n| ${cells(r.all)}`,
    ...(lost.length || gained.length ? [`한쪽만 채점되어 변화에 넣지 않은 요청\n\n- 이전만 채점됨: ${names(lost) || '없음'}\n- 이후만 채점됨: ${names(gained) || '없음'}`] : []),
    ...(r.materials_vary.length ? [`계획이 요청한 자료가 달라 실행마다 넣은 자료가 다른 요청: ${names(r.materials_vary)}`] : []),
    `## 업무 종류별\n\n| 종류 | ${head}\n|---|${line}\n${r.kinds.map(k => `| ${KINDS[k.kind]} | ${cells(k)}`).join('\n')}`,
    `## 요청별\n\n| 요청 | ${head}\n|---|${line}\n${r.cases.map(c => `| ${c.case_id} | ${cells(c)}`).join('\n')}`,
  ].join('\n\n') + '\n';
}

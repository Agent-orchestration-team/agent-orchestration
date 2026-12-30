import { z } from 'zod';
import { byCase, cell, points } from './content.js';
import { ComparisonError } from './compare.js';
import { MAX_REPEAT } from './generator.js';
import { KINDS, keys } from './labels.js';
import { MAX_RUNS, RESULT_SCORING_VERSION, spread, type ScoreSpread } from './results.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/), number = z.number().int().min(1).max(MAX_REPEAT);
const rowSchema = z.object({
  case_id: z.string(), repetition: number, run: number, kind: z.enum(keys(KINDS)).nullable(),
  plan_fingerprint: hash, materials_fingerprint: hash, criteria_fingerprint: hash,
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

/** delta: over the runs scored on both sides only. A side that failed on the hard ones would otherwise look better. */
interface Change { before: ScoreSpread; after: ScoreSpread; both: number; delta: number | null }
const scoreOf = (r: Row) => r.content?.score ?? null;
function change(pairs: [Row, Row][]): Change {
  const both = pairs.flatMap(([a, b]) => scoreOf(a) === null || scoreOf(b) === null ? [] : [scoreOf(b)! - scoreOf(a)!]);
  return { before: spread(pairs.map(p => p[0])), after: spread(pairs.map(p => p[1])), both: both.length, delta: both.length ? both.reduce((x, y) => x + y, 0) / both.length : null };
}
/** Compares two evaluations of the same saved plans with the same materials, scored the same way. Anything else is refused. */
export function compareResults(before: unknown, after: unknown) {
  if (!isResultReport(before) || !isResultReport(after)) throw new ComparisonError('결과물 평가의 report.json끼리만 비교할 수 있습니다. 계획 평가와는 비교할 수 없습니다.');
  const read = [before, after].map(x => reportSchema.safeParse(x)), [a, b] = read.map(r => r.data);
  if (!a || !b) throw new ComparisonError(`결과물 채점 버전 ${RESULT_SCORING_VERSION}의 온전한 report.json 두 개가 필요합니다.`);
  if (a.mode !== b.mode) throw new ComparisonError('고정 응답 결과와 실제 모델 결과는 비교할 수 없습니다.');
  if ([a, b].some(r => r.cancelled || r.rows.length !== r.planned || r.rows.some(x => x.status === 'stopped' || x.content?.status === 'not_run'))) throw new ComparisonError('취소나 비용 상한으로 끝나지 않은 실행이 있어 비교할 수 없습니다.');
  if (a.judge.model !== b.judge.model) throw new ComparisonError(`채점 모델이 달라 비교할 수 없습니다(이전 ${a.judge.model}, 이후 ${b.judge.model}).`);
  if (a.judge.prompt_version !== b.judge.prompt_version || a.judge.rubric !== b.judge.rubric) throw new ComparisonError('채점 지시문이나 공통 채점 기준이 달라 비교할 수 없습니다.');
  const old = new Map(a.rows.map(r => [keyOf(r), r]));
  if (old.size !== a.rows.length || new Set(b.rows.map(keyOf)).size !== b.rows.length || old.size !== b.rows.length || b.rows.some(r => !old.has(keyOf(r)))) throw new ComparisonError('사례, 계획 번호, 실행 횟수가 달라 비교할 수 없습니다. 같은 것을 골라 실행하세요.');
  const pairs = b.rows.map((r): [Row, Row] => [old.get(keyOf(r))!, r]);
  const differ = (key: 'plan_fingerprint' | 'materials_fingerprint' | 'criteria_fingerprint') => [...new Set(pairs.filter(([x, y]) => x[key] !== y[key]).map(([x]) => x.case_id))].join(', ');
  for (const [key, what] of [['plan_fingerprint', '계획이'], ['materials_fingerprint', '넣은 자료가'], ['criteria_fingerprint', '요청별 채점 기준이']] as const) if (differ(key)) throw new ComparisonError(`${what} 달라 비교할 수 없습니다: ${differ(key)}`);
  const grouped = byCase(pairs.map(p => ({ case_id: p[0].case_id, pair: p })));
  return { mode: a.mode, compared: pairs.length, plans: { before: a.plans_from, after: b.plans_from }, runner: { before: a.runner.model, after: b.runner.model }, run_concurrency: { before: a.run_concurrency, after: b.run_concurrency }, judge: b.judge,
    all: change(pairs), kinds: keys(KINDS).flatMap(kind => { const group = pairs.filter(p => p[1].kind === kind); return group.length ? [{ kind, ...change(group) }] : []; }),
    cases: [...grouped].map(([case_id, group]) => ({ case_id, ...change(group.map(g => g.pair)) })) };
}
export function resultComparisonMarkdown(r: ReturnType<typeof compareResults>): string {
  const signed = (v: number | null) => v === null ? '없음' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}`, range = (s: ScoreSpread) => s.scored > 1 ? `${points(s.min)}~${points(s.max)}` : s.scored ? `${points(s.min)} (1개)` : '없음';
  const cells = (c: Change) => `${points(c.before.mean)} → ${points(c.after.mean)} | ${signed(c.delta)} | ${c.both} | ${range(c.before)} | ${range(c.after)} | ${c.before.scored}/${c.before.runs} → ${c.after.scored}/${c.after.runs} |`;
  const head = '평균 | 변화 | 양쪽 다 채점 | 이전 범위 | 이후 범위 | 채점/고른 실행 |', line = '---|---:|---:|---|---|---|';
  return `# 결과물 평가 비교 (${r.mode})\n\n${r.mode === 'demo' ? '고정 응답 비교이며 실제 모델의 비교가 아닙니다.\n\n' : ''}같은 계획과 같은 자료로 실행한 ${r.compared}번을 비교했습니다. 변화(이후−이전)는 양쪽 모두 채점한 실행만으로 계산합니다. 얼마나 달라져야 나아진 것인지는 이 표가 정하지 않습니다.\n\n실행 모델 ${cell(r.runner.before)} → ${cell(r.runner.after)} · 함께 실행한 단계 수 ${r.run_concurrency.before} → ${r.run_concurrency.after} · 채점 모델 ${cell(r.judge.model)}\n\n| ${head}\n|${line}\n| ${cells(r.all)}\n\n## 업무 종류별\n\n| 종류 | ${head}\n|---|${line}\n${r.kinds.map(k => `| ${KINDS[k.kind]} | ${cells(k)}`).join('\n')}\n\n## 요청별\n\n| 요청 | ${head}\n|---|${line}\n${r.cases.map(c => `| ${c.case_id} | ${cells(c)}`).join('\n')}\n`;
}

import { z } from 'zod';
import { averages, byCase, caseScores, cell, points, type CaseScores, type ContentAverage, type ScoredRow } from './content.js';
import { MAX_CASES, MAX_REPEAT, SCORING_VERSION } from './generator.js';
import { KINDS, keys, TRAITS } from './labels.js';
const contentSchema = z.object({ status: z.enum(['scored','no_result','judge_failed','not_run']), code: z.string().nullable(), score: z.number().min(0).max(1).nullable() })
  .refine(c => (c.status === 'scored') === (c.score !== null)).transform(c => ({ ...c, verdicts: [] }));
const rowSchema = z.object({
  case_id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), repetition: z.number().int().min(1).max(MAX_REPEAT),
  case_fingerprint: z.string().regex(/^[a-f0-9]{64}$/), automatic_passed: z.boolean(),
  duration_ms: z.number().finite().nonnegative(), model_calls: z.number().int().nonnegative(),
  repairs: z.number().int().nonnegative(), model: z.string(), prompt_version: z.string(),
  kind: z.enum(keys(KINDS)).nullable(), traits: z.array(z.enum(keys(TRAITS))), content: contentSchema.nullable(),
});
const MAX_ROWS = MAX_CASES * MAX_REPEAT;
const judgeSchema = z.object({ model: z.string(), prompt_version: z.string(), rubric: z.string(), mode: z.string() });
const reportSchema = z.object({
  scoring_version: z.literal(SCORING_VERSION), mode: z.enum(['demo','live']), cancelled: z.literal(false), max_repairs: z.number().int().min(0).max(5),
  planned: z.number().int().min(1).max(MAX_ROWS), evaluated: z.number().int().min(1).max(MAX_ROWS), judge: judgeSchema.nullable(),
  rows: z.array(rowSchema).min(1).max(MAX_ROWS),
}).superRefine((r,ctx)=>{
  const keys = r.rows.map(x=>`${x.case_id}:${x.repetition}`);
  if(r.planned!==r.evaluated || r.evaluated!==r.rows.length || new Set(keys).size!==keys.length)
    ctx.addIssue({code:'custom',message:'완료된 평가와 고유한 사례·반복 번호가 필요합니다.'});
});
type Report = z.infer<typeof reportSchema>;
export class ComparisonError extends Error {}

const minus = (after: number | null, before: number | null) => after === null || before === null ? null : after - before;
interface Change<T> { before: T; after: T; delta: number | null; delta_with_failures: number | null }
const change = <T extends ContentAverage>(before: T, after: T): Change<T> =>
  ({ before, after, delta: minus(after.mean_scored, before.mean_scored), delta_with_failures: minus(after.mean_with_failures, before.mean_with_failures) });
/** Whether the two score ranges of a request share a value. A fact about the measurements, not a verdict on the change. */
const overlap = (a: CaseScores, b: CaseScores) => a.min === null || b.min === null ? null : a.min <= b.max! && b.min <= a.max!;
function compareContent(before: Report, after: Report) {
  const { judge } = after;
  if (!before.judge && !judge) return null;
  if (!before.judge || !judge) throw new ComparisonError('한쪽만 내용을 채점한 평가는 비교할 수 없습니다. 채점하지 않은 쪽을 --rejudge로 채점한 뒤 비교하세요.');
  if (before.judge.model !== judge.model) throw new ComparisonError(`채점 모델이 달라 비교할 수 없습니다(이전 ${before.judge.model}, 이후 ${judge.model}). 같은 채점 모델로 다시 채점하세요.`);
  if (before.judge.prompt_version !== judge.prompt_version || before.judge.rubric !== judge.rubric) throw new ComparisonError('채점 지시문이나 채점 기준이 달라 비교할 수 없습니다. 두 평가를 같은 기준으로 다시 채점하세요(--rejudge).');
  if ([...before.rows, ...after.rows].some(r => !r.content || r.content.status === 'not_run')) throw new ComparisonError('채점이 끝나지 않은 결과가 있어 비교할 수 없습니다. --rejudge로 마저 채점하세요.');
  const old = byCase(before.rows), groups = byCase(after.rows);
  const pick = (test: (r: ScoredRow) => boolean) => change(averages(before.rows.filter(test)), averages(after.rows.filter(test)));
  return {
    judge, all: pick(() => true),
    kinds: keys(KINDS).filter(k => after.rows.some(r => r.kind === k)).map(kind => ({ kind, ...pick(r => r.kind === kind) })),
    cases: [...groups].map(([case_id, rows]) => {
      const a = caseScores(old.get(case_id)!), b = caseScores(rows);
      return { case_id, kind: rows[0]!.kind, ...change(a, b), ranges_overlap: overlap(a, b) };
    }),
  };
}
export function compareReports(before: unknown, after: unknown) {
  const version=(x:unknown)=>x!==null&&typeof x==='object'?(x as Record<string,unknown>).scoring_version:undefined;
  if(version(before)!==SCORING_VERSION||version(after)!==SCORING_VERSION) throw new ComparisonError(`채점 버전 ${SCORING_VERSION}의 report.json끼리만 비교할 수 있습니다(이전 ${String(version(before)??'없음')}, 이후 ${String(version(after)??'없음')}). 채점 방식이 달라 같은 버전으로 다시 평가하세요.`);
  const a=reportSchema.safeParse(before), b=reportSchema.safeParse(after);
  if(!a.success || !b.success) throw new ComparisonError('취소나 비용 상한으로 멈추지 않은 전체 report.json 두 개가 필요합니다. 누락·중복 기록은 비교할 수 없습니다.');
  if(a.data.mode!==b.data.mode) throw new ComparisonError('DEMO와 LIVE 결과는 직접 비교할 수 없습니다.');
  const old=new Map(a.data.rows.map(r=>[`${r.case_id}:${r.repetition}`,r]));
  if(old.size!==b.data.rows.length) throw new ComparisonError('사례 구성과 반복 횟수가 다릅니다. 같은 조건으로 평가하세요.');
  const rows=b.data.rows.map(next=>{
    const prior=old.get(`${next.case_id}:${next.repetition}`);
    if(!prior || prior.case_fingerprint!==next.case_fingerprint) throw new ComparisonError('요청·평가 기준 또는 사례 구성이 달라 직접 비교할 수 없습니다.');
    return {case_id:next.case_id,repetition:next.repetition,
      change:prior.automatic_passed===next.automatic_passed?'unchanged':next.automatic_passed?'improved':'regressed',
      before_passed:prior.automatic_passed,after_passed:next.automatic_passed,
      duration_delta_ms:next.duration_ms-prior.duration_ms,model_calls_delta:next.model_calls-prior.model_calls,repairs_delta:next.repairs-prior.repairs,
      before_model:prior.model,after_model:next.model,before_prompt:prior.prompt_version,after_prompt:next.prompt_version};
  });
  const rate=(data:Report)=>data.rows.filter(r=>r.automatic_passed).length/data.rows.length;
  const conditions={before:{max_repairs:a.data.max_repairs},after:{max_repairs:b.data.max_repairs},differ:a.data.max_repairs!==b.data.max_repairs};
  return {mode:a.data.mode,conditions,compared:rows.length,before_pass_rate:rate(a.data),after_pass_rate:rate(b.data),
    delta_percentage_points:(rate(b.data)-rate(a.data))*100,
    improved:rows.filter(r=>r.change==='improved').length,regressed:rows.filter(r=>r.change==='regressed').length,rows,content:compareContent(a.data,b.data)};
}
const signed = (v: number | null) => v === null ? '없음' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(1)}`;
function contentComparison(c: ReturnType<typeof compareContent>): string {
  if (!c) return '## 내용 점수\n\n두 평가 모두 내용을 채점하지 않았습니다.\n';
  const pair = (x: Change<ContentAverage>, key: 'mean_scored' | 'mean_with_failures') => `${points(x.before[key])} → ${points(x.after[key])}`;
  const failures = (x: ContentAverage) => `${x.no_result} / ${x.judge_failed}`;
  const spread = (s: CaseScores) => s.min === null ? '없음' : s.scored < 2 ? `${points(s.min)} (1회)` : `${points(s.min)}~${points(s.max)}`;
  const sums = (x: Change<ContentAverage>) => `${pair(x, 'mean_scored')} | ${signed(x.delta)} | ${pair(x, 'mean_with_failures')} | ${signed(x.delta_with_failures)} | ${failures(x.before)} → ${failures(x.after)} |`;
  const head = '채점한 것만 평균 | 변화 | 실패를 0점으로 넣은 평균 | 변화 | 결과 없음 / 채점 실패 |', line = '---|---:|---|---:|---|';
  return `## 내용 점수\n\n채점 모델 ${cell(c.judge.model)} · 채점 지시문 ${c.judge.prompt_version}. 점수는 채점 모델이 매긴 것이며 100점 만점입니다. 얼마나 달라져야 나아진 것인지는 이 표가 정하지 않습니다. 변화를 반복 사이의 범위와 함께 보세요.\n\n`
    + `| ${head}\n|${line}\n| ${sums(c.all)}\n\n### 업무 종류별\n\n| 종류 | ${head}\n|---|${line}\n` + c.kinds.map(k => `| ${KINDS[k.kind]} | ${sums(k)}`).join('\n')
    + `\n\n### 요청별\n\n범위는 반복 사이의 최저점과 최고점입니다. 두 범위가 겹치면 변화가 반복 사이의 흔들림 안에 있을 수 있습니다.\n\n| 요청 | ${head} 이전 범위 | 이후 범위 | 범위가 겹침 |\n|---|${line}---|---|---|\n`
    + c.cases.map(x => `| ${x.case_id} | ${sums(x)} ${spread(x.before)} | ${spread(x.after)} | ${x.ranges_overlap === null ? '알 수 없음' : x.ranges_overlap ? '예' : '아니오'} |`).join('\n') + '\n';
}
export function comparisonMarkdown(r:ReturnType<typeof compareReports>):string {
  const labels={improved:'개선',regressed:'악화',unchanged:'동일'};
  return `# 생성 평가 비교 (${r.mode})\n\n같은 요청·평가 기준·반복 번호의 ${r.compared}건을 비교했습니다. 통계적 유의성을 판정하지 않습니다. 모델·프롬프트 변경과 실행 환경 차이도 확인하세요.\n\n${r.mode==='demo'?'고정 fixture 비교이며 실제 모델 성능 비교가 아닙니다.\n\n':''}${r.conditions.differ?`**조건이 다릅니다:** 구조 보정 최대 횟수 ${r.conditions.before.max_repairs}회 → ${r.conditions.after.max_repairs}회. 결과 차이에는 이 조건 변화가 포함됩니다.\n\n`:`구조 보정 최대 횟수: ${r.conditions.after.max_repairs}회(양쪽 같음)\n\n`}자동 통과율: ${(r.before_pass_rate*100).toFixed(1)}% → ${(r.after_pass_rate*100).toFixed(1)}% (${r.delta_percentage_points.toFixed(1)}%p)\n개선 ${r.improved}건 / 악화 ${r.regressed}건\n\n${contentComparison(r.content)}\n## 자동 기준\n\n| 사례 | 반복 | 이전 | 이후 | 변화 | 시간 차이(ms) | 호출 차이 | 보정 차이 |\n|---|---:|---|---|---|---:|---:|---:|\n`+r.rows.map(x=>`| ${x.case_id} | ${x.repetition} | ${x.before_passed?'통과':'미통과'} | ${x.after_passed?'통과':'미통과'} | ${labels[x.change as keyof typeof labels]} | ${x.duration_delta_ms} | ${x.model_calls_delta} | ${x.repairs_delta} |`).join('\n')+'\n\n모델·프롬프트 정보는 comparison.json에 저장됩니다. 차이는 모두 이후−이전입니다.\n';
}

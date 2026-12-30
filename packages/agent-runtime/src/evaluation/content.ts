import { VERDICT_LABELS, VERDICTS, type CriterionVerdict, type Verdict } from './judge.js';
import { KINDS, keys, TRAITS, type Kind, type Trait } from './labels.js';

/**
 * Content score of one request.
 *   scored        the judge answered every criterion
 *   no_result     there was nothing to score: generation failed, or it asked where a plan was expected (or the reverse)
 *   judge_failed  the judge's answer was cut, malformed or never came; says nothing about the plan
 *   not_run       scoring did not start (cost limit or cancel); it can be scored later from the saved plan
 */
export type ContentStatus = 'scored' | 'no_result' | 'judge_failed' | 'not_run';
export interface ContentRow { status: ContentStatus; code: string | null; score: number | null; verdicts: CriterionVerdict[] }
/** What the averages need from a row, in a report being made or read back for comparison. */
export interface ScoredRow { case_id: string; repetition: number; kind: Kind | null; traits: Trait[]; content: ContentRow | null }

const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
export interface ContentAverage { scored: number; no_result: number; judge_failed: number; not_run: number; mean_scored: number | null; mean_with_failures: number | null }
/** Two averages: of the scored plans only, and with every request that produced nothing to score counted as 0. */
export function averages(rows: ScoredRow[]): ContentAverage {
  const content = rows.flatMap(r => r.content ? [r.content] : []);
  const count = (s: ContentStatus) => content.filter(c => c.status === s).length;
  const scores = content.flatMap(c => c.status === 'scored' ? [c.score!] : []), missing = count('no_result');
  return { scored: scores.length, no_result: missing, judge_failed: count('judge_failed'), not_run: count('not_run'), mean_scored: mean(scores), mean_with_failures: mean([...scores, ...Array<number>(missing).fill(0)]) };
}
/** Scores of one request over its repetitions. The range is the spread that a change has to be read against. */
export interface CaseScores extends ContentAverage { min: number | null; max: number | null; range: number | null }
export function caseScores(rows: ScoredRow[]): CaseScores {
  const scores = rows.flatMap(r => r.content?.status === 'scored' ? [r.content.score!] : []);
  const min = scores.length ? Math.min(...scores) : null, max = scores.length ? Math.max(...scores) : null;
  return { ...averages(rows), min, max, range: scores.length > 1 ? max! - min! : null };
}
export function byCase<T extends { case_id: string }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(r.case_id, [...(groups.get(r.case_id) ?? []), r]);
  return groups;
}

/** How often each shared criterion got each verdict. */
export function byCriterion(rows: { content: ContentRow | null }[]) {
  const criteria: Record<string, { title: string } & Record<Verdict, number>> = {};
  for (const v of rows.flatMap(r => r.content?.verdicts ?? [])) {
    if (v.criterion.startsWith('case_')) continue; // a different sentence in every request
    (criteria[v.criterion] ??= { title: v.title, met: 0, partial: 0, unmet: 0 })[v.verdict]++;
  }
  return criteria;
}
export function contentMetrics(rows: ScoredRow[]) {
  if (!rows.some(r => r.content)) return null;
  const groups = <K extends string>(names: K[], pick: (r: ScoredRow, k: K) => boolean) => Object.fromEntries(names.flatMap(k => {
    const group = rows.filter(r => pick(r, k));
    return group.length ? [[k, averages(group)]] : [];
  })) as Partial<Record<K, ContentAverage>>;
  return {
    all: averages(rows), by_kind: groups(keys(KINDS), (r, k) => r.kind === k), by_trait: groups(keys(TRAITS), (r, k) => r.traits.includes(k)),
    by_case: Object.fromEntries([...byCase(rows)].map(([id, group]) => [id, caseScores(group)])), by_criterion: byCriterion(rows),
  };
}

export const points = (v: number | null) => v === null ? '없음' : (v * 100).toFixed(1);
/** Model text goes into a table cell: no line breaks, cell borders or markup of its own. */
export const cell = (s: string) => s.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|]/g, '\\$&');
const STATUS_LABELS: Record<ContentStatus, string> = { scored: '채점함', no_result: '채점할 결과 없음', judge_failed: '채점 실패', not_run: '채점 안 함' };
const averageCells = (a: ContentAverage) => `${points(a.mean_scored)} | ${points(a.mean_with_failures)} | ${a.scored} | ${a.no_result} | ${a.judge_failed} | ${a.not_run}`;
export function contentMarkdown(rows: ScoredRow[], judge: { model: string; mode: string; prompt_version: string } | null): string {
  const m = contentMetrics(rows);
  if (!m || !judge) return '## 내용 채점\n\n채점하지 않았습니다.\n\n';
  const head = '| 채점한 것만 평균 | 실패를 0점으로 넣은 평균 | 채점 | 결과 없음 | 채점 실패 | 채점 안 함 |', line = '|---:|---:|---:|---:|---:|---:|';
  const lines = [
    '## 내용 채점', `채점 모델 ${cell(judge.model)} · 채점 지시문 ${judge.prompt_version}${judge.mode === 'live' ? '' : ' · **고정 응답이며 실제 채점이 아닙니다**'}`,
    '점수는 기준별 판정(충족 1, 일부 충족 0.5, 미충족 0)의 평균에 100을 곱한 값입니다. 채점 모델이 매긴 것이며 사람의 평가가 아닙니다. "결과 없음"은 계획을 만들지 못했거나 계획과 질문을 반대로 낸 요청입니다. "채점 실패"와 "채점 안 함"은 두 평균에서 모두 뺍니다.',
    `${head}\n${line}\n| ${averageCells(m.all)} |`,
    `### 업무 종류별\n\n| 종류 ${head}\n|---${line}\n` + Object.entries(m.by_kind).map(([k, a]) => `| ${KINDS[k as Kind]} | ${averageCells(a)} |`).join('\n'),
    `### 어려운 점별\n\n한 요청이 여러 줄에 들어갈 수 있습니다.\n\n| 어려운 점 ${head}\n|---${line}\n` + Object.entries(m.by_trait).map(([k, a]) => `| ${TRAITS[k as Trait]} | ${averageCells(a)} |`).join('\n'),
    '### 공통 기준별\n\n| 기준 | ' + VERDICTS.map(v => VERDICT_LABELS[v]).join(' | ') + ' |\n|---|---:|---:|---:|\n' + Object.values(m.by_criterion).map(x => `| ${cell(x.title)} | ${VERDICTS.map(v => x[v]).join(' | ')} |`).join('\n'),
    '### 요청별\n\n흔들림은 반복 사이의 최고점과 최저점의 차이입니다. 반복이 하나면 알 수 없습니다.\n\n| 요청 | 평균 | 최저 | 최고 | 흔들림 | 결과 없음 | 채점 실패 |\n|---|---:|---:|---:|---:|---:|---:|\n'
      + Object.entries(m.by_case).map(([id, s]) => `| ${id} | ${points(s.mean_scored)} | ${points(s.min)} | ${points(s.max)} | ${points(s.range)} | ${s.no_result} | ${s.judge_failed} |`).join('\n'),
    '### 계획별 점수와 충족하지 못한 기준\n\n' + rows.filter(r => r.content).map(r => {
      const x = r.content!, low = x.verdicts.filter(v => v.verdict !== 'met');
      return `#### ${r.case_id} / ${r.repetition}: ${x.status === 'scored' ? points(x.score) : `${STATUS_LABELS[x.status]} (${x.code})`}\n\n`
        + (x.status !== 'scored' ? '점수 없음' : low.length ? low.map(v => `- ${VERDICT_LABELS[v.verdict]}: ${cell(v.title)} (${v.location}) — ${cell(v.reason)}`).join('\n') : '모든 기준 충족');
    }).join('\n\n'),
  ];
  return lines.join('\n\n') + '\n\n';
}

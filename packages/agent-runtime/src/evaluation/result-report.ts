import { cell, points } from './content.js';
import { VERDICT_LABELS, VERDICTS } from './judge.js';
import { KINDS, type Kind } from './labels.js';
import type { ResultRow, ResultSummary, RunStatus, ScoreSpread } from './results.js';

export const RUN_STATUS_LABELS: Record<RunStatus, string> = { completed: '완료', needs_review: '확인 필요로 끝남', failed: '실패', not_run: '실행하지 않음', stopped: '돌리지 못함' };
const name = (r: Pick<ResultRow, 'case_id' | 'repetition' | 'run'>) => `${r.case_id} / 계획 ${r.repetition} / 실행 ${r.run}`;
/** The score of a row, or in words why it has none. */
export function scoreText(r: ResultRow): string {
  if (!r.content) return '점수 없음';
  return r.content.status === 'scored' ? points(r.content.score) : `${r.content.status === 'judge_failed' ? '채점 실패' : '채점 안 함'}(${r.content.code})`;
}
const spreadCells = (s: ScoreSpread) => `${points(s.mean)} | ${points(s.min)} | ${points(s.max)} | ${s.runs} | ${s.completed} | ${s.scored} | ${s.judge_failed} |`;
const SPREAD_HEAD = '평균 | 최저 | 최고 | 고른 실행 | 완료 | 채점 | 채점 실패 |', SPREAD_LINE = '---:|---:|---:|---:|---:|---:|---:|';

function details(r: ResultRow): string {
  const lines = [`- 상태: ${RUN_STATUS_LABELS[r.status]}${r.code ? ` (${r.code})` : ''}${r.detail ? ` — ${cell(r.detail)}` : ''}`];
  if (r.inputs.length) lines.push(`- 넣은 자료: ${r.inputs.map(i => `${i.port} ← ${i.materials.join(', ')}`).join(' / ')}`);
  if (r.unplaced_materials.length) lines.push(`- 준비했지만 계획이 요청하지 않아 넣지 않은 자료: ${r.unplaced_materials.join(', ')}`);
  if (r.steps.length) lines.push(`- 단계: ${r.steps.map(s => `${cell(s.name)} ${s.status}${s.attempts > 1 ? `(${s.attempts}번)` : ''}`).join(' → ')}`,
    `- 모델 호출 ${r.model_calls} · 입력 ${r.usage.input_tokens} / 출력 ${r.usage.output_tokens}토큰${r.usage.complete ? '' : ' 이상(일부 모름)'} · 승인 ${r.approvals} · 자동 수정 ${r.revisions} · ${(r.duration_ms / 1000).toFixed(1)}초`);
  if (r.output_from) lines.push(`- 최종 결과: ${r.output_from.kind === 'drafts' ? '검토의 답 대신 초안을 씀' : '검토의 답 뒤에 빠진 단계의 글을 덧붙임'} (${r.output_from.nodes.join(', ')})`);
  if (r.content?.status === 'scored') {
    const low = r.content.verdicts.filter(v => v.verdict !== 'met');
    lines.push(...low.map(v => `- ${VERDICT_LABELS[v.verdict]}: ${cell(v.title)} (${v.location}) — ${cell(v.reason)}${v.evidence ? `\n  - 근거가 된 글: ${cell(v.evidence)}` : ''}`));
    if (!low.length) lines.push('- 모든 기준 충족');
  }
  return `#### ${name(r)}: ${scoreText(r)}\n\n${lines.join('\n')}`;
}

export function resultMarkdown(r: ResultSummary): string {
  const m = r.metrics, u = r.usage, usd = (v: number | null) => v === null ? '계산 안 함' : `$${v.toFixed(4)}`;
  const cost = (label: string, role: 'runner' | 'judge') => `| ${label} | ${u[role].calls} | ${u[role].input_tokens} | ${u[role].output_tokens} | ${u[role].unknown_usage_calls} | ${u.prices[role] ? `$${u.prices[role].input} / $${u.prices[role].output}` : '-'} | ${usd(u[role].usd)} |`;
  const missing = r.rows.filter(x => x.status !== 'completed'), review = m.final_review;
  const changed = (rows: typeof m.final_output.drafts) => `${rows.length}번${rows.length ? `: ${rows.map(x => `${name(x)} (${x.nodes.join(', ')})`).join(', ')}` : ''}`;
  return [
    `# 결과물 평가 (${r.mode})`,
    r.mode === 'demo' ? '**고정 응답으로 평가 도구를 검사했습니다. 결과물도 점수도 실제 AI의 것이 아닙니다.**' : '저장한 계획을 앱과 같은 실행 함수로 끝까지 실행하고, 사용자가 받을 최종 결과를 채점 모델이 채점했습니다. 사람의 평가가 아닙니다.',
    `계획: 평가 ${cell(r.plans_from)} · 실행 모델 ${cell(r.runner.model)} · 채점 모델 ${cell(r.judge.model)} · 채점 지시문 ${r.judge.prompt_version} · 결과물 채점 버전 ${r.scoring_version} · 자료 묶음 ${cell(r.materials.version)} (${r.materials.fingerprint.slice(0, 12)})`,
    ...(r.cancelled ? ['**도중에 취소했습니다.**'] : []), ...(u.budget_stopped ? ['**비용 상한 때문에 멈췄습니다.** 멈춘 실행과 시작하지 못한 실행은 실패가 아니라 "돌리지 못함"으로 적습니다.'] : []),
    `## 실행\n\n고른 실행 ${r.planned}번 · 계획마다 ${r.repeat}번 · 승인 ${m.approvals}번(모두 승인으로 답함) · 자동 수정 ${m.revisions}번\n\n| 끝난 모양 | 수 |\n|---|---:|\n`
      + (Object.keys(RUN_STATUS_LABELS) as RunStatus[]).map(s => `| ${RUN_STATUS_LABELS[s]} | ${m.statuses[s] ?? 0} |`).join('\n'),
    ...(missing.length ? [`### 결과가 없는 실행과 이유\n\n아래 실행은 점수가 없으며 평균에 넣지 않습니다.\n\n| 실행 | 끝난 모양 | 이유 | 설명 |\n|---|---|---|---|\n` + missing.map(x => `| ${name(x)} | ${RUN_STATUS_LABELS[x.status]} | ${x.code} | ${x.detail ? cell(x.detail) : ''} |`).join('\n')] : []),
    `## 점수\n\n점수는 기준별 판정(충족 1, 일부 충족 0.5, 미충족 0)의 평균에 100을 곱한 값입니다. 채점한 결과만 평균합니다. 결과가 없거나 채점하지 못한 실행은 0점으로 넣지 않으므로, 평균은 완료와 채점 수를 함께 보고 읽으세요.\n\n| ${SPREAD_HEAD}\n|${SPREAD_LINE}\n| ${spreadCells(m.all)}`,
    `### 업무 종류별\n\n| 종류 | ${SPREAD_HEAD}\n|---|${SPREAD_LINE}\n` + Object.entries(m.by_kind).map(([k, s]) => `| ${KINDS[k as Kind]} | ${spreadCells(s)}`).join('\n'),
    `### 요청별\n\n| 요청 | ${SPREAD_HEAD}\n|---|${SPREAD_LINE}\n` + Object.entries(m.by_case).map(([id, s]) => `| ${id} | ${spreadCells(s)}`).join('\n'),
    `### 공통 기준별\n\n| 기준 | ${VERDICTS.map(v => VERDICT_LABELS[v]).join(' | ')} |\n|---|---:|---:|---:|\n` + Object.values(m.by_criterion).map(x => `| ${cell(x.title)} | ${VERDICTS.map(v => x[v]).join(' | ')} |`).join('\n'),
    `## 앱의 최종 검토와 비교\n\n앱의 최종 검토가 통과시킨 결과 ${review.passed}개 가운데 ${review.scored}개를 채점했습니다. 그중 미충족 판정이 하나라도 있는 결과가 ${review.with_unmet.length}개, 미충족은 없고 일부 충족만 있는 결과가 ${review.partial_only}개입니다.`
      + (review.with_unmet.length ? `\n\n| 통과했지만 미충족이 있는 결과 | 미충족 기준 |\n|---|---|\n` + review.with_unmet.map(x => `| ${name(x)} | ${x.criteria.map(cell).join('<br>')} |`).join('\n') : ''),
    `## 최종 결과 고르기\n\n- 검토의 답 대신 초안을 쓴 실행 ${changed(m.final_output.drafts)}\n- 검토의 답 뒤에 끝 단계의 글을 덧붙인 실행 ${changed(m.final_output.review_and_drafts)}`,
    `## 쓴 토큰과 비용\n\n상한 ${usd(u.limit_usd)} · 쓴 비용 ${usd(u.spent_usd)}. 사용량을 알 수 없는 호출은 가장 비싼 경우로 계산합니다. 계획을 만드는 데 든 비용은 들어 있지 않습니다.\n\n| 모델 | 호출 | 입력 토큰 | 출력 토큰 | 사용량 모름 | 100만 토큰당 입력 / 출력 | 비용 |\n|---|---:|---:|---:|---:|---|---:|\n${cost('실행 모델', 'runner')}\n${cost('채점 모델', 'judge')}`,
    `## 실행별 내용\n\n최종 결과의 전문은 실행 폴더의 \`result.md\`에, 단계별 출력은 \`execution-번호.json\`에 있습니다.\n\n` + r.rows.map(details).join('\n\n'),
  ].join('\n\n') + '\n';
}

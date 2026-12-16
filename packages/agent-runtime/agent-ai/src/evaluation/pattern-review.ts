import { z } from 'zod';
import { type PatternCase, type PatternRow } from './pattern.js';

const verdict = z.enum(['baseline', 'pattern', 'tie', 'insufficient']);
const reviewSchema = z.object({
  case_id: z.string(), baseline_run: z.string().uuid(), pattern_run: z.string().uuid(),
  items: z.array(z.object({ criterion: z.string(), verdict: verdict.nullable(), reason: z.string().trim().max(2000) }).strict()),
}).strict();

export function reviewTemplate(c: PatternCase, rows: Pick<PatternRow, 'case_id'|'id'|'variant'|'final_passed'>[]) {
  const successful = rows.filter(r => r.case_id === c.id && r.final_passed);
  const baseline = successful.find(r => r.variant === 'baseline');
  const pattern = successful.find(r => r.variant === 'pattern');
  if (!baseline || !pattern) return null;
  return {
    case_id: c.id, baseline_run: baseline.id, pattern_run: pattern.id,
    items: c.criteria.map(criterion => ({ criterion, verdict: null, reason: '' })),
  };
}

export function readReview(raw: unknown, template: NonNullable<ReturnType<typeof reviewTemplate>>) {
  const review = reviewSchema.parse(raw);
  if (review.case_id !== template.case_id || review.baseline_run !== template.baseline_run ||
      review.pattern_run !== template.pattern_run || review.items.length !== template.items.length ||
      review.items.some((item,i) => item.criterion !== template.items[i]?.criterion))
    throw new Error('평가 사례, 생성 ID 또는 검토 항목이 원본 기록과 다릅니다.');
  for (const item of review.items) {
    if (item.verdict && !item.reason) throw new Error('판정한 항목에 이유를 작성하세요.');
  }
  return review;
}

export function reviewMarkdown(reviews: ReturnType<typeof readReview>[], mode: string) {
  const labels = { baseline: '기본 계획 우세', pattern: '패턴 계획 우세', tie: '동등', insufficient: '판단 유보' };
  const items = reviews.flatMap(r => r.items);
  const lines = ['# 두 계획에 대한 사람 검토', '', `평가 모드 ${mode} · 판정 ${items.filter(i => i.verdict).length}/${items.length}개 항목`];
  for (const review of reviews) {
    lines.push('', '## ' + review.case_id, '');
    for (const item of review.items) {
      lines.push('- ' + item.criterion + ' — ' + (item.verdict ? labels[item.verdict] : '미평가'));
      if (item.reason) lines.push(...item.reason.split(/\r?\n/).map(line => '    ' + line.replace(/[&<>`*_\[\]\\]/g, char => '\\' + char)), '');
    }
  }
  return lines.join('\n') + '\n';
}

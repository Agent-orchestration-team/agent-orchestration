import { DEMO_REQUEST, sampleDraft } from '../generator/demo.js';
import { generateWorkflow, type GenerationRecord, type Limits } from '../generator/generate.js';
import { decisionPattern, patternReference, patternSelection } from '../generator/pattern.js';
import type { GenerationProvider } from '../generator/provider.js';
import { GeneratorRequestSchema } from '../generator/schema.js';

const criteria = ['사용자가 지정한 비교 기준을 유지하는가?', '판단을 자료와 연결하고 근거 부족을 처리하는가?', '각 단계로 요청한 산출물을 만들 수 있는가?'];
export const patternCases = [
  { id: 'decision_clear', input: DEMO_REQUEST, expected: 'draft', criteria },
  { id: 'decision_missing', expected: 'draft', criteria, input: GeneratorRequestSchema.parse({
    ...DEMO_REQUEST, request: '기획안 A·B·C를 비교해 추천하는 계획을 만들어 줘. 기획안 C는 나중에 제공할게. 자료가 부족하면 추천을 유보해.',
    confirmed_requirements: ['자료가 부족하면 추천을 유보한다'],
  }) },
  { id: 'decision_conflict', expected: 'needs_clarification', criteria: ['서로 충돌하는 조건을 질문에서 특정하는가?', '사용자가 선택해야 할 사항이 분명한가?'], input: GeneratorRequestSchema.parse({
    request: '기획안 A·B·C 중 개발 비용이 가장 낮은 안을 추천해. 비용은 절대 비교하거나 판단에 사용하지 마.',
  }) },
] as const;
export type PatternCase = typeof patternCases[number];
export const variants = ['baseline', 'pattern'] as const;
export type Variant = typeof variants[number];

export function patternDemo(c: PatternCase): GenerationProvider {
  return { model: 'fixture-no-model', mode: 'demo', async generate({context}) {
    const value = sampleDraft(c.input);
    if (c.expected === 'needs_clarification') {
      value.status = 'needs_clarification';
      value.intent = { goal: '', deliverable: '', requirements: [], assumptions: [] };
      value.questions = ['비용을 비교해 추천할까요, 비용을 제외하고 다른 기준으로 비교할까요?'];
      value.workflow = null;
    } else if (JSON.parse(context).selected_pattern) {
      const stages = ['summarize','compare','recommend','review'];
      for (const [i,stage] of decisionPattern.stages.entries()) {
        const task = value.workflow!.nodes.find(n => n.id === stages[i])!.task!;
        task.rationale = { kind: 'reference_adapted', reference_id: patternReference, location: stage.location, reason: stage.content };
        task.instructions += ' ' + stage.content;
      }
    }
    return { value, response_id: null, usage: null };
  }};
}

function describeRun(record: GenerationRecord, expected: PatternCase['expected']) {
  const first = record.attempts[0]?.validation;
  const commonPassed = first ? first.errors.every(e => e.code.startsWith('PATTERN_')) : null;
  const firstStatus = (record.attempts[0]?.candidate as {status?:string} | null)?.status;
  return {
    id: record.run_id, outcome: record.outcome, expected, matched: record.outcome === expected,
    model: record.model, prompt_version: record.prompt_version,
    first_common_passed: commonPassed,
    first_pattern_passed: record.request.pattern && commonPassed && firstStatus === 'draft' ? first!.passed : null,
    final_passed: record.validation?.passed === true && record.outcome !== 'failed',
    error: record.error?.code ?? null, ...record.stats,
  };
}
export type PatternRow = ReturnType<typeof describeRun> & { case_id: string; variant: Variant };
export async function evaluatePair(c: PatternCase, provider: GenerationProvider, limits: Partial<Limits>, signal: AbortSignal,
  save: (row: PatternRow, record: GenerationRecord) => Promise<void>) {
  for (const variant of variants) {
    if (signal.aborted) break;
    const request = variant === 'pattern' ? { ...c.input, pattern: patternSelection } : c.input;
    const record = await generateWorkflow(request, provider, limits, signal);
    await save({ case_id: c.id, variant, ...describeRun(record, c.expected) }, record);
  }
}

export function comparisonMarkdown(rows: PatternRow[], mode: string, planned: number, cancelled: boolean) {
  const display = (value: boolean | null) => value === null ? '해당 없음' : value ? '통과' : '미통과';
  const lines = ['# 계획 생성 비교', '', mode === 'demo' ? '고정 응답으로 실행한 데모입니다.' : '설정된 모델로 실행한 비교입니다.',
    '', `생성 시도 ${rows.length}/${planned}건 · ${cancelled ? '취소됨' : rows.length === planned ? '평가 종료' : '진행 중'}`, '',
    '| 사례 | 방식 | 첫 응답 공통 검사 | 첫 응답 패턴 검사 | 최종 구조 | 예상 상태 | 생성 결과 | 호출 | 보정 |',
    '|---|---|---|---|---|---|---|---:|---:|'];
  for (const row of rows) {
    const result = row.error ?? row.outcome;
    lines.push(`| ${row.case_id} | ${row.variant} | ${display(row.first_common_passed)} | ${display(row.first_pattern_passed)} | ${display(row.final_passed)} | ${row.expected} | ${row.final_passed ? '[' + result + '](' + row.case_id + '/' + row.variant + '/plan.md)' : result} | ${row.model_calls} | ${row.repairs} |`);
  }
  lines.push('', '첫 응답 공통 검사는 양쪽에 같은 그래프·명시 정책 규칙을 적용합니다. 패턴 검사는 공통 검사를 통과한 패턴 초안에서 단계 대응과 순서를 확인합니다.',
    '', '두 방식 모두 계획 또는 확인 질문을 생성한 사례는 사례 폴더의 review.json에 사람 판정과 이유를 입력할 수 있습니다.');
  return lines.join('\n') + '\n';
}

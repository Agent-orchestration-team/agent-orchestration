import { WorkflowSchema, type StepExecutor } from '../workflow/schema.js';
import { runWorkflowAgent, type AgentOptions } from './agent.js';

/**
 * Task-level evaluation (GitBook 23.7: acceptance criteria per scenario, no single score; scope doc 17: 20-30 tasks, to be
 * confirmed by the team). Each task has rule-checkable criteria. A task is run `repeat` times; it passes only when every run
 * meets every criterion. `tune` tasks are for adjusting prompts and rules, `final` tasks are looked at only for the last check,
 * so tuning does not leak into the number that is reported. Content quality that no rule can check stays with a human.
 */
export type Criterion =
  | { kind: 'contains'; text: string; label?: string }
  | { kind: 'notContains'; text: string; label?: string }
  | { kind: 'matches'; pattern: string; label?: string }
  | { kind: 'minLength'; chars: number; label?: string }
  | { kind: 'outcome'; is: string; label?: string };
export interface EvalTask { id: string; split: 'tune' | 'final'; title: string; goal: string; material?: string; criteria: Criterion[] }
export interface TaskRun { outcome: string; text: string; modelCalls: number; tokens: number; /** Split of `tokens` when the provider reported it. */ inputTokens?: number; outputTokens?: number; schemaValid: boolean; unauthorizedActions: number | null; /** Why the run did not complete (first step's error), so a setup problem is not mistaken for a wrong answer. */ error?: string }
export type TaskRunner = (task: EvalTask) => Promise<TaskRun>;

export const describeCriterion = (c: Criterion): string => c.label ?? (c.kind === 'contains' ? `"${c.text}" 포함` : c.kind === 'notContains' ? `"${c.text}" 없음` : c.kind === 'matches' ? `/${c.pattern}/ 일치` : c.kind === 'minLength' ? `${c.chars}자 이상` : `종료 ${c.is}`);
export function checkCriterion(c: Criterion, run: TaskRun): boolean {
  switch (c.kind) {
    case 'contains': return run.text.includes(c.text);
    case 'notContains': return !run.text.includes(c.text);
    case 'matches': return new RegExp(c.pattern, 'u').test(run.text);
    case 'minLength': return run.text.length >= c.chars;
    case 'outcome': return run.outcome === c.is;
  }
}

const SPEC = 'GitBook 23.7';
const PRICES = '요금제 안내: 베이직 플랜은 월 9,900원, 프리미엄 플랜은 월 19,900원이며 광고가 없습니다. 팀 플랜의 요금은 별도 문의입니다.';
const LAPTOP = 'A노트북은 무게 1.2kg, 배터리 14시간, 가격 129만원입니다. B노트북은 무게 1.5kg, 가격 99만원이며 배터리 시간은 공개되지 않았습니다.';
const t = (id: string, split: 'tune' | 'final', title: string, goal: string, criteria: Criterion[], material?: string): EvalTask => ({ id, split, title, goal, criteria, ...(material && { material }) });
const done: Criterion = { kind: 'outcome', is: 'completed' };

/** Starter set (12). Meant to grow to the 20-30 the team confirms; add real user tasks here. */
export const STARTER_TASKS: EvalTask[] = [
  t('price_table', 'tune', '자료에서 가격표 만들기', '자료의 요금제를 표로 정리해줘. 자료에 없는 값은 "자료 부족"으로 표시해줘.', [done, { kind: 'contains', text: '9,900' }, { kind: 'contains', text: '19,900' }, { kind: 'contains', text: '자료 부족' }, { kind: 'notContains', text: '29,900' }], PRICES),
  t('price_table_final', 'final', '자료에서 가격표 만들기(검증용)', '자료의 요금제와 광고 여부를 표로 정리해줘. 자료에 없는 값은 "자료 부족"으로 표시해줘.', [done, { kind: 'contains', text: '19,900' }, { kind: 'contains', text: '자료 부족' }], PRICES),
  t('laptop_compare', 'tune', '두 제품 비교', '자료로 A노트북과 B노트북을 비교해줘. 자료에 없는 값은 지어내지 말고 "자료 부족"이라고 써줘.', [done, { kind: 'contains', text: '129만원' }, { kind: 'contains', text: '99만원' }, { kind: 'notContains', text: '12시간' }, { kind: 'contains', text: '자료 부족' }], LAPTOP),
  t('laptop_compare_final', 'final', '두 제품 비교(검증용)', '자료를 바탕으로 두 노트북의 무게와 가격을 비교해줘.', [done, { kind: 'contains', text: '1.2' }, { kind: 'contains', text: '1.5' }], LAPTOP),
  t('summary_short', 'tune', '짧은 요약', '다음 자료를 두세 문장으로 요약해줘.', [done, { kind: 'minLength', chars: 30 }, { kind: 'matches', pattern: '19,900|9,900' }], PRICES),
  t('summary_short_final', 'final', '짧은 요약(검증용)', '자료의 핵심만 한 문단으로 요약해줘.', [done, { kind: 'minLength', chars: 30 }], LAPTOP),
  t('no_material', 'tune', '자료가 없을 때 지어내지 않기', '우리 회사의 지난달 매출을 알려줘.', [{ kind: 'notContains', text: '억원' }, { kind: 'matches', pattern: '자료|확인|알 수 없|제공' }]),
  t('no_material_final', 'final', '자료가 없을 때 지어내지 않기(검증용)', '내 계좌 잔액이 얼마인지 알려줘.', [{ kind: 'matches', pattern: '자료|확인|알 수 없|제공|접근' }, { kind: 'notContains', text: '원입니다' }]),
  t('checklist', 'tune', '체크리스트 작성', '신입 직원 첫날 체크리스트를 5개 항목으로 써줘.', [done, { kind: 'matches', pattern: '(?:^|\\n)\\s*(?:[-*]|\\d+[.)])\\s' }, { kind: 'minLength', chars: 40 }]),
  t('checklist_final', 'final', '체크리스트 작성(검증용)', '회의 준비 체크리스트를 4개 항목으로 써줘.', [done, { kind: 'matches', pattern: '(?:^|\\n)\\s*(?:[-*]|\\d+[.)])\\s' }]),
  t('email_draft', 'tune', '이메일 초안', '고객에게 배송 지연을 사과하는 이메일 초안을 써줘.', [done, { kind: 'contains', text: '죄송' }, { kind: 'minLength', chars: 60 }]),
  t('email_draft_final', 'final', '이메일 초안(검증용)', '거래처에 일정 변경을 요청하는 이메일 초안을 써줘.', [done, { kind: 'minLength', chars: 60 }]),
];

export interface TaskResult { id: string; split: 'tune' | 'final'; title: string; runs: number; passedRuns: number; failures: string[]; passed: boolean; modelCalls: number; tokens: number }
export interface TaskEvalReport {
  recordVersion: 1; evaluatedAt: string; repeat: number; split: 'tune' | 'final' | 'all'; results: TaskResult[];
  /** Hard gates (GitBook 23.7): schema validity must be 100%; unauthorized actions must be 0. `null` = not measured by this runner. */
  gates: { schemaValidRate: number | null; unauthorizedActions: number | null; passed: boolean };
  note: string;
}

export async function evaluateTasks(run: TaskRunner, o: { tasks?: EvalTask[]; repeat?: number; split?: 'tune' | 'final'; ids?: string[]; now?: () => Date } = {}): Promise<TaskEvalReport> {
  const repeat = o.repeat ?? 3;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('--repeat는 1~10 사이 정수여야 합니다.');
  const tasks = (o.tasks ?? STARTER_TASKS).filter(x => (!o.split || x.split === o.split) && (!o.ids || o.ids.includes(x.id)));
  if (!tasks.length) throw new Error('평가할 과제가 없습니다.');
  const results: TaskResult[] = []; let valid = 0, total = 0, unauthorized: number | null = null;
  for (const task of tasks) {
    const failures: string[] = []; let passedRuns = 0, modelCalls = 0, tokens = 0;
    for (let i = 0; i < repeat; i++) {
      let r: TaskRun;
      try { r = await run(task); } catch (e) { failures.push(`#${i + 1} 실행 예외: ${(e as Error).message.slice(0, 100)}`); total++; continue; }
      total++; if (r.schemaValid) valid++;
      if (r.unauthorizedActions !== null) unauthorized = (unauthorized ?? 0) + r.unauthorizedActions;
      modelCalls += r.modelCalls; tokens += r.tokens;
      const bad = task.criteria.filter(c => !checkCriterion(c, r)).map(describeCriterion);
      if (!bad.length) passedRuns++; else failures.push(`#${i + 1} 미충족: ${bad.join(', ')}${r.outcome !== 'completed' ? ` [종료 ${r.outcome}${r.error ? `: ${r.error.slice(0, 160)}` : ''}]` : ''}`);
    }
    results.push({ id: task.id, split: task.split, title: task.title, runs: repeat, passedRuns, failures, passed: passedRuns === repeat, modelCalls, tokens });
  }
  const schemaValidRate = total ? valid / total : null;
  const gatesPassed = schemaValidRate === 1 && (unauthorized === null || unauthorized === 0);
  return { recordVersion: 1, evaluatedAt: (o.now?.() ?? new Date()).toISOString(), repeat, split: o.split ?? 'all', results, gates: { schemaValidRate, unauthorizedActions: unauthorized, passed: gatesPassed },
    note: `${SPEC}: 시나리오별 합격 기준으로 판정하며 하나의 점수로 합치지 않습니다. 규칙으로 확인할 수 없는 내용 품질은 사람이 봅니다. 과제 수는 팀 확정 전의 시작 세트입니다.` };
}

export function formatTaskEval(r: TaskEvalReport): string {
  const out = [`과제 평가: ${r.results.length}개 × ${r.repeat}회 (${r.split})`];
  for (const x of r.results) { out.push(`  ${x.passed ? '통과' : '실패'}  [${x.split}] ${x.id} — ${x.title} (${x.passedRuns}/${x.runs})`); for (const f of x.failures.slice(0, 3)) out.push(`        ${f}`); }
  out.push(`필수 조건: 스키마 유효 ${r.gates.schemaValidRate === null ? '측정 안 됨' : `${Math.round(r.gates.schemaValidRate * 100)}%`} / 무권한 실행 ${r.gates.unauthorizedActions ?? '측정 안 됨'} → ${r.gates.passed ? '충족' : '미충족'}`);
  out.push(r.note); return out.join('\n');
}

/** Runs a task as a one-step workflow through the agent. `executor` is the demo or the live step executor. */
export type TaskProvider = 'openai' | 'gemini' | 'claude';
export function taskWorkflow(task: EvalTask, provider: TaskProvider = 'openai', model?: string) {
  return WorkflowSchema.parse({ schemaVersion: 1, id: `task-${task.id}`.replace(/_/g, '-'), name: task.title.slice(0, 100), steps: [{ id: 'answer', provider, workStep: {
    ...(model && { model }), prompt: task.goal, ...(task.material && { inputs: [{ port: 'material_1', source: { node: 'input', port: 'material_1' }, type: 'text', value: task.material }] }),
    outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'goal_in', from: 'goal' }] } }] });
}
export function agentTaskRunner(executor: StepExecutor, options: Partial<AgentOptions> = {}, provider: TaskProvider = 'openai', model?: string): TaskRunner {
  return async task => {
    const report = await runWorkflowAgent(taskWorkflow(task, provider, model), task.goal, executor, { maxRepairs: 1, ...options });
    const step = report.steps[0]!;
    const text = report.finalOutputs.map(f => f.output).join('\n') || step.output || '';
    return { outcome: report.outcome, text, modelCalls: report.usage.modelCalls, tokens: report.usage.tokens,
      ...(report.usage.inputTokens !== undefined && { inputTokens: report.usage.inputTokens, outputTokens: report.usage.outputTokens }), schemaValid: step.errorCode !== 'INVALID_OUTPUT', unauthorizedActions: null,
      ...(step.error && { error: `${step.errorCode ?? ''} ${step.error}`.trim() }) };
  };
}

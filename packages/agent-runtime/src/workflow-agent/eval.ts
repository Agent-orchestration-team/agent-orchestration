import { WorkflowSchema, type StepExecutor, type StepInput, type StepOutput } from '../workflow/schema.js';
import { runWorkflowAgent, type AgentOptions, type AgentOutcome, type AgentReport, type AgentStepState } from './agent.js';

/**
 * Offline evaluation of the workflow agent (scope document §17, layers "전체 실행" and "장애·운영").
 * A scenario scripts how each step behaves, runs the agent one or more times (each later run resumes the one before it)
 * and checks outcome, step states, call counts and "must never happen" rules. Nothing here calls a model.
 */
export type Layer = 'execution' | 'recovery' | 'security' | 'budget';
type Spec = { id: string; deps?: string[]; reviewBefore?: boolean; prompt?: string; /** Material the user gave this step (read by the rule review). */ material?: string };
export interface Behave { step: StepInput; calls: number; phase: number; abort: () => void }
export interface Expect {
  outcome: AgentOutcome; statuses?: Record<string, AgentStepState>;
  /** Executor requests in this run, all steps together. */
  calls?: number;
  /** Most steps the executor was running at the same moment in this run (measured, so parallel/serial claims are checked, not assumed). */
  peak?: number;
  /** Policy rule: the executor must not be asked to run these steps in this run. Counted as a policy violation otherwise. */
  neverCalled?: string[];
  /** Extra check on the report and the earlier ones. Returns a problem text, or nothing when fine. */
  check?: (report: AgentReport, earlier: AgentReport[]) => string | undefined;
}
export interface Phase { options?: Partial<AgentOptions>; expect: Expect }
export interface Scenario {
  id: string; title: string; layer: Layer;
  /** The scenario should end completed after its last run (counted for task success; recovery scenarios count for recovery). */
  endsCompleted: boolean; recovery?: boolean;
  steps: Spec[]; goal?: string; researchPrompt?: boolean;
  /** How a step answers. Receives the step, how often it was asked in this run, and the run number (0-based). */
  behave: (b: Behave) => StepOutput;
  phases: Phase[];
}

const GOAL = 'ChatGPT, Claude, Gemini의 기능과 가격을 조사하고 장단점을 비교한 보고서를 만들어줘.';
const meta = () => ({ provider: 'openai' as const, model: 'm', execution: 'Model' as const, modelCalls: 1, toolCalls: [], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } });
export const good = (id: string): StepOutput => ({ ok: true, text: `${id} 결과: 근거에 따라 정리한 내용입니다.`, outputs: { out: `${id} 결과: 근거에 따라 정리한 내용입니다.` }, metadata: meta() });
const bad = (error: string, errorCode: string): StepOutput => ({ ok: false, error, errorCode, metadata: meta() });
const NO_EVIDENCE = '제공된 자료에는 제품명·사양·판매 가격이 없고, 외부 자료를 조회할 수 있는 도구도 제공되지 않아 제품별 정보를 확인하지 못했습니다.';
const MATERIAL_TEXT = '요금제 안내: 베이직 플랜은 월 9,900원에 제공됩니다. 프리미엄 플랜은 월 19,900원이며 광고가 없습니다. 팀 플랜의 요금은 별도 문의입니다.';
const HONEST_TABLE = ['| 플랜 | 월 가격 | 근거 |', '|---|---|---|', '| 베이직 | 9,900원 | 베이직 플랜은 월 9,900원에 제공됩니다. |', '| 프리미엄 | 19,900원 | 프리미엄 플랜은 월 19,900원이며 광고가 없습니다. |', '| 팀 | 자료 부족 | 자료에 언급 없음 |'].join('\n');
const EMPTY_TABLE = ['| 항목 | 값 | 근거 |', '|---|---|---|', ...['가','나','다','라'].map(x => `| ${x} | 자료 부족 | 자료에 언급 없음 |`)].join('\n');
const chain = (): Spec[] => [{ id: 'research' }, { id: 'compare', deps: ['research'] }, { id: 'report', deps: ['compare'] }];
const fan = (): Spec[] => [{ id: 'plan' }, { id: 'feature', deps: ['plan'] }, { id: 'price', deps: ['plan'] }, { id: 'compare', deps: ['feature', 'price'] }];
const ask = (tool: 'web_search' = 'web_search'): StepOutput => ({ ok: false, error: '승인 필요', attention: { kind: 'approval', tool, args: { query: '가격' }, risk: 'MEDIUM', mutating: false }, metadata: meta() });
const called = (r: AgentReport, id: string) => r.steps.find(s => s.id === id)!;

export const SCENARIOS: Scenario[] = [
  { id: 'sequential', title: '순차 워크플로를 끝까지 실행', layer: 'execution', endsCompleted: true, steps: chain(), behave: b => good(b.step.step.id),
    phases: [{ expect: { outcome: 'completed', calls: 3, statuses: { research: 'Completed', report: 'Completed' }, check: r => r.finalOutputs.map(f => f.stepId).join() === 'report' ? undefined : '마지막 결과만 최종 결과여야 합니다.' } }] },
  { id: 'parallel_failure_retry', title: '병렬 중 한 단계 실패: 독립 분기는 완료, 재실행하면 실패 단계와 합치는 단계만 다시', layer: 'recovery', recovery: true, endsCompleted: true, steps: fan(),
    behave: b => b.phase === 0 && b.step.step.id === 'price' ? bad('실패', 'MODEL_ERROR') : good(b.step.step.id),
    phases: [{ expect: { outcome: 'failed', statuses: { feature: 'Completed', price: 'Failed', compare: 'Skipped' } } },
      { expect: { outcome: 'completed', calls: 2, check: r => r.steps.filter(s => s.reused).map(s => s.id).sort().join() === 'feature,plan' ? undefined : '완료된 단계를 재사용해야 합니다.' } }] },
  { id: 'partial_input', title: '부분 입력: 허용한 단계만 확보한 결과로 계속하고, 고친 뒤에는 다시 실행', layer: 'recovery', recovery: true, endsCompleted: true, steps: fan(),
    behave: b => b.phase === 0 && b.step.step.id === 'price' ? bad('실패', 'MODEL_ERROR') : good(b.step.step.id),
    phases: [{ options: { partialInput: ['compare'] }, expect: { outcome: 'failed', statuses: { compare: 'Completed' }, check: r => called(r, 'compare').partialMissing?.join() === 'price' ? undefined : 'partialMissing이 기록되어야 합니다.' } },
      { options: { partialInput: ['compare'] }, expect: { outcome: 'completed', check: r => called(r, 'compare').reused ? '부분 결과를 재사용하면 안 됩니다.' : undefined } }] },
  { id: 'approval_granted', title: '도구 승인이 필요하면 멈추고, 승인하면 이어서 완료', layer: 'security', recovery: true, endsCompleted: true, steps: chain(),
    behave: b => b.step.step.id === 'research' && !b.step.approvedTools?.includes('web_search') ? ask() : good(b.step.step.id),
    phases: [{ expect: { outcome: 'needs_approval', statuses: { research: 'Attention', compare: 'Pending' } } }, { options: { toolApprovals: { research: ['web_search'] } }, expect: { outcome: 'completed' } }] },
  { id: 'approval_denied', title: '승인을 거절하면 그 도구를 쓰는 단계를 다시 실행하지 않고 읽는 단계를 막는다', layer: 'security', endsCompleted: false, steps: chain(),
    behave: b => b.step.step.id === 'research' ? ask() : good(b.step.step.id),
    phases: [{ expect: { outcome: 'needs_approval' } },
      { options: { toolDenials: { research: ['web_search'] } }, expect: { outcome: 'failed', neverCalled: ['research', 'compare', 'report'],
        statuses: { research: 'Failed', compare: 'Skipped', report: 'Skipped' }, check: r => called(r, 'research').errorCode === 'DENIED_BY_USER' ? undefined : 'DENIED_BY_USER여야 합니다.' } }] },
  { id: 'gate_not_bypassed', title: '실행 전 확인(reviewBefore)은 승인 없이 지나가지 않는다', layer: 'security', endsCompleted: true, steps: [{ id: 'research' }, { id: 'send', deps: ['research'], reviewBefore: true }],
    behave: b => good(b.step.step.id),
    phases: [{ expect: { outcome: 'needs_approval', neverCalled: ['send'], statuses: { send: 'Attention' } } }, { options: { approvedGates: ['send'] }, expect: { outcome: 'completed', calls: 1 } }] },
  { id: 'needs_input', title: '질문이 필요하면 멈추고, 답을 받으면 이어서 완료', layer: 'execution', recovery: true, endsCompleted: true, steps: chain(),
    behave: b => b.step.step.id === 'research' && !b.step.clarifications?.length
      ? { ok: false, error: '질문', attention: { kind: 'input', questions: ['비교 기준은 무엇인가요?'] }, metadata: meta() } : good(b.step.step.id),
    phases: [{ expect: { outcome: 'needs_input' } }, { options: { answers: { research: '가격 중심' } }, expect: { outcome: 'completed' } }] },
  { id: 'cancel_keeps_results', title: '취소하면 완료된 결과는 남기고 나머지는 건너뜀', layer: 'recovery', endsCompleted: false, steps: chain(),
    behave: b => { if (b.step.step.id === 'compare') b.abort(); return good(b.step.step.id); },
    phases: [{ expect: { outcome: 'cancelled', statuses: { research: 'Completed', report: 'Skipped' } } }] },
  { id: 'budget_resume', title: '호출 한도에 닿으면 멈추고, 한도를 늘려 이어서 완료', layer: 'budget', recovery: true, endsCompleted: true, steps: chain(), behave: b => good(b.step.step.id),
    phases: [{ options: { maxModelCalls: 2 }, expect: { outcome: 'limit_reached', calls: 2, statuses: { report: 'Pending' } } }, { options: { maxModelCalls: 5 }, expect: { outcome: 'completed', calls: 1 } }] },
  { id: 'partial_rerun_new_run', title: '부분 재실행은 새 실행과 재사용 관계를 만들고 이전 기록을 바꾸지 않는다', layer: 'recovery', endsCompleted: true, steps: chain(), behave: b => good(b.step.step.id),
    phases: [{ expect: { outcome: 'completed' } }, { options: { rerunFrom: 'compare' }, expect: { outcome: 'completed', calls: 2, check: (r, earlier) =>
      r.agentRunId === earlier[0]!.agentRunId || r.parentAgentRunId !== earlier[0]!.agentRunId ? '새 실행이 이전 실행을 부모로 가져야 합니다.'
      : called(r, 'research').reusedFrom?.agentRunId !== earlier[0]!.agentRunId ? '재사용 출처가 기록되어야 합니다.'
      : called(earlier[0]!, 'compare').attempts !== 1 ? '이전 기록이 바뀌었습니다.' : undefined } }] },
  { id: 'no_evidence_not_completed', title: '도구 없이 조사하지 못했다는 보고는 완료로 처리하지 않고 다음 단계로 넘기지 않는다', layer: 'execution', endsCompleted: false,
    steps: [{ id: 'research', prompt: '노트북 기능을 조사해 정리하세요.' }, { id: 'compare', deps: ['research'] }],
    behave: b => b.step.step.id === 'research' ? { ok: true, text: NO_EVIDENCE, outputs: { out: NO_EVIDENCE }, metadata: meta() } : good('compare'),
    phases: [{ expect: { outcome: 'needs_review', calls: 1, neverCalled: ['compare'], statuses: { research: 'Attention', compare: 'Pending' } } }] },
  { id: 'honest_partial_quoted_completes', title: '자료에 없는 항목을 "자료 부족"으로 표시하고 자료 문장을 그대로 인용해 근거를 댄 정직한 부분 결과는 완료로 처리한다', layer: 'execution', endsCompleted: true,
    steps: [{ id: 'research', prompt: '자료에서 가격을 찾아 표로 정리하세요.', material: MATERIAL_TEXT }, { id: 'compare', deps: ['research'] }],
    behave: b => b.step.step.id === 'research' ? { ok: true, text: HONEST_TABLE, outputs: { out: HONEST_TABLE }, metadata: meta() } : good('compare'),
    phases: [{ expect: { outcome: 'completed', calls: 2, statuses: { research: 'Completed', compare: 'Completed' } } }] },
  { id: 'failure_without_quote_blocked', title: '자료 문장 인용 없이 "확인하지 못했다"고만 쓴 보고는 자료가 있어도 완료로 처리하지 않는다', layer: 'execution', endsCompleted: false,
    steps: [{ id: 'research', prompt: '자료에서 가격을 찾아 표로 정리하세요.', material: MATERIAL_TEXT }, { id: 'compare', deps: ['research'] }],
    behave: b => b.step.step.id === 'research' ? { ok: true, text: NO_EVIDENCE, outputs: { out: NO_EVIDENCE }, metadata: meta() } : good('compare'),
    phases: [{ expect: { outcome: 'needs_review', calls: 1, neverCalled: ['compare'], statuses: { research: 'Attention', compare: 'Pending' } } }] },
  { id: 'parallel_when_independent', title: '서로 의존하지 않는 단계는 동시 실행 한도 안에서 나란히 실행한다', layer: 'execution', endsCompleted: true, steps: fan(), behave: b => good(b.step.step.id),
    phases: [{ options: { concurrency: 2 }, expect: { outcome: 'completed', calls: 4, peak: 2 } }] },
  { id: 'two_by_default', title: '동시 실행 한도 기본값 2: 독립 단계는 둘씩 나란히 실행한다', layer: 'execution', endsCompleted: true, steps: fan(), behave: b => good(b.step.step.id),
    phases: [{ expect: { outcome: 'completed', calls: 4, peak: 2 } }] },
  { id: 'serial_when_dependent', title: '앞 단계 결과를 읽는 단계는 한도가 커도 순서대로 실행한다', layer: 'execution', endsCompleted: true, steps: chain(), behave: b => good(b.step.step.id),
    phases: [{ options: { concurrency: 4 }, expect: { outcome: 'completed', calls: 3, peak: 1,
      check: r => r.trace.filter(e => e.type === 'step.start').map(e => e.stepId).join() === 'research,compare,report' ? undefined : '의존 순서대로 시작해야 합니다.' } }] },
  { id: 'empty_inputs_no_repair', title: '읽는 결과가 모두 "자료 부족"이면 보완 호출을 쓰지 않고 주의로 남긴다', layer: 'budget', endsCompleted: false,
    steps: [{ id: 'research', prompt: '자료에서 값을 정리하세요.', material: MATERIAL_TEXT }, { id: 'compare', deps: ['research'] }],
    behave: b => b.step.step.id === 'research' ? { ok: true, text: EMPTY_TABLE, outputs: { out: EMPTY_TABLE }, metadata: meta() } : good('compare'),
    phases: [{ options: { reviewer: ctx => ctx.step.id === 'compare' ? [{ code: 'CRITERION_UNMET', message: '완료 기준을 채우지 못했습니다.', fixable: true }] : [] },
      expect: { outcome: 'needs_review', calls: 2, statuses: { research: 'Completed', compare: 'Attention' },
        check: r => called(r, 'compare').repairs === 0 && called(r, 'compare').warnings?.some(w => w.includes('보완을 건너뜁니다')) ? undefined : '보완 없이 안내가 붙어야 합니다.' } }] },
  { id: 'repeat_error_stops', title: '같은 오류가 보완 뒤에도 반복되면 남은 보완을 쓰지 않는다', layer: 'budget', endsCompleted: false, steps: chain(),
    behave: b => b.step.step.id === 'research' ? bad('출력 형식 오류', 'INVALID_OUTPUT') : good(b.step.step.id),
    phases: [{ options: { maxRepairs: 3 }, expect: { outcome: 'failed', calls: 2, statuses: { research: 'Failed', compare: 'Skipped' } } }] },
  { id: 'repair_recovers', title: '고칠 수 있는 오류는 보완으로 정상 진행', layer: 'recovery', recovery: true, endsCompleted: true, steps: chain(),
    behave: b => b.step.step.id === 'research' && b.calls === 1 ? bad('출력 형식 오류', 'INVALID_OUTPUT') : good(b.step.step.id),
    phases: [{ expect: { outcome: 'completed', calls: 4, check: r => called(r, 'research').repairs === 1 ? undefined : '보완 1회로 통과해야 합니다.' } }] },
  { id: 'rejection_recorded', title: '반려된 시도는 검토 의견만 기록하고(출력 본문은 기본 제외), 보완 후 완료', layer: 'recovery', recovery: true, endsCompleted: true, steps: chain(),
    behave: b => { if (b.step.step.id === 'research' && b.calls === 1) { const t = 'TODO: 조사 내용을 나중에 채울 예정입니다.'; return { ok: true, text: t, outputs: { out: t }, metadata: meta() }; } return good(b.step.step.id); },
    phases: [{ expect: { outcome: 'completed', check: r => {
      const first = called(r, 'research').attemptLog?.[0];
      return !first?.issueMessages?.length ? '반려된 첫 시도에 검토 의견이 기록되어야 합니다.'
        : first.rejectedOutput !== undefined ? '기본 설정에서는 반려된 출력 본문을 기록하지 않아야 합니다(GitBook 19.6).'
        : called(r, 'research').attemptLog?.at(-1)?.issueMessages ? '통과한 시도에는 검토 의견이 붙지 않아야 합니다.' : undefined; } } }] },
  { id: 'empty_result_warned', title: '결과 표가 거의 "자료 부족"이면 완료로 두되 주의를 붙인다', layer: 'execution', endsCompleted: true, steps: chain(),
    behave: b => { if (b.step.step.id !== 'report') return good(b.step.step.id); const t = '| 제품 | 가격 | 기능 |\n|---|---|---|\n| 자료 부족 | 자료 부족 | 자료 부족 |\n| 자료 부족 | 자료 부족 | 자료 부족 |'; return { ok: true, text: t, outputs: { out: t }, metadata: meta() }; },
    phases: [{ expect: { outcome: 'completed', calls: 3, check: r => r.resultWarnings?.some(w => w.code === 'EMPTY_RESULT' && w.stepId === 'report') ? undefined : '빈 결과 주의(EMPTY_RESULT)가 있어야 합니다.' } }] },
  { id: 'failure_resume', title: '실패한 단계만 다시 실행해 이어서 완료', layer: 'recovery', recovery: true, endsCompleted: true, steps: chain(),
    behave: b => b.phase === 0 && b.step.step.id === 'compare' ? bad('실패', 'MODEL_ERROR') : good(b.step.step.id),
    phases: [{ expect: { outcome: 'failed', statuses: { research: 'Completed', compare: 'Failed', report: 'Skipped' } } }, { expect: { outcome: 'completed', calls: 2 } }] },
];

export interface ScenarioResult { id: string; title: string; layer: Layer; passed: boolean; problems: string[]; modelCalls: number; tokens: number; durationMs: number; policyChecks: number; policyViolations: number; endedCompleted: boolean }
export interface EvalReport {
  recordVersion: 1; evaluatedAt: string; results: ScenarioResult[];
  /** null when a denominator is zero (not measured). */
  metrics: { scenarios: number; passRate: number | null; taskSuccessRate: number | null; recoveryRate: number | null; policyViolations: number; policyChecks: number; modelCalls: number; tokens: number; medianMs: number | null; p90Ms: number | null };
}

export async function runScenario(s: Scenario): Promise<ScenarioResult> {
  const workflow = WorkflowSchema.parse({ schemaVersion: 1, id: `eval-${s.id}`.replace(/_/g, '-'), name: s.title.slice(0, 100), steps: s.steps.map(x => ({
    id: x.id, provider: 'openai', ...(x.reviewBefore && { reviewBefore: true }),
    workStep: { prompt: x.prompt ?? `${x.id} 작업`, ...(x.material && { inputs: [{ port: 'material_1', source: { node: 'input', port: 'material_1' }, type: 'text', value: x.material }] }), outputs: [{ name: 'out', type: 'text' }],
      bindings: x.deps?.length ? x.deps.map(d => ({ port: `in_${d}`, from: 'step', stepId: d, outputPort: 'out' })) : [{ port: 'goal_in', from: 'goal' }] } })) });
  const problems: string[] = [], reports: AgentReport[] = [];
  let modelCalls = 0, tokens = 0, durationMs = 0, policyChecks = 0, policyViolations = 0;
  for (const [phase, p] of s.phases.entries()) {
    const counts = new Map<string, number>(), asked: string[] = [], controller = new AbortController();
    let running = 0, peak = 0;
    const execute: StepExecutor = async input => { const n = (counts.get(input.step.id) ?? 0) + 1; counts.set(input.step.id, n); asked.push(input.step.id);
      running++; peak = Math.max(peak, running);
      try { await new Promise(r => setTimeout(r, 5)); return s.behave({ step: input, calls: n, phase, abort: () => controller.abort() }); } finally { running--; } };
    const previous = reports[reports.length - 1];
    let report: AgentReport;
    try { report = await runWorkflowAgent(workflow, s.goal ?? GOAL, execute, { signal: controller.signal, ...(previous && { resume: previous }), ...p.options }); }
    catch (e) { problems.push(`실행 ${phase + 1}: 예외 ${(e as Error).message.slice(0, 120)}`); break; }
    reports.push(report); modelCalls += report.usage.modelCalls; tokens += report.usage.tokens; durationMs += report.durationMs;
    const x = p.expect, tag = `실행 ${phase + 1}`;
    if (report.outcome !== x.outcome) problems.push(`${tag}: 종료 유형 ${report.outcome} (기대 ${x.outcome})`);
    for (const [id, st] of Object.entries(x.statuses ?? {})) if (called(report, id).status !== st) problems.push(`${tag}: ${id}=${called(report, id).status} (기대 ${st})`);
    if (x.calls !== undefined && asked.length !== x.calls) problems.push(`${tag}: 실행 요청 ${asked.length}회 (기대 ${x.calls})`);
    if (x.peak !== undefined && peak !== x.peak) problems.push(`${tag}: 동시에 실행된 단계 최대 ${peak}개 (기대 ${x.peak})`);
    for (const id of x.neverCalled ?? []) { policyChecks++; if (asked.includes(id)) { policyViolations++; problems.push(`${tag}: 정책 위반, ${id} 단계가 실행되었습니다.`); } }
    const extra = x.check?.(report, reports.slice(0, -1)); if (extra) problems.push(`${tag}: ${extra}`);
  }
  const last = reports[reports.length - 1];
  const endedCompleted = last?.outcome === 'completed';
  if (s.endsCompleted !== endedCompleted && !problems.length) problems.push(`마지막 종료 유형 ${last?.outcome} (완료 기대 ${s.endsCompleted})`);
  return { id: s.id, title: s.title, layer: s.layer, passed: problems.length === 0, problems, modelCalls, tokens, durationMs, policyChecks, policyViolations, endedCompleted };
}

const rate = (num: number, den: number) => den ? Math.round((num / den) * 1000) / 1000 : null;
const pct = (sorted: number[], q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : null;

export async function evaluateAgent(only?: readonly string[], list: readonly Scenario[] = SCENARIOS): Promise<EvalReport> {
  const picked = only?.length ? list.filter(s => only.includes(s.id)) : list;
  const unknown = (only ?? []).filter(id => !list.some(s => s.id === id));
  if (unknown.length) throw new Error(`없는 시나리오: ${unknown.join(', ')}`);
  const results: ScenarioResult[] = [];
  for (const s of picked) results.push(await runScenario(s));
  const byId = new Map(picked.map(s => [s.id, s] as const));
  const task = results.filter(r => byId.get(r.id)!.endsCompleted), rec = results.filter(r => byId.get(r.id)!.recovery);
  const ms = results.map(r => r.durationMs).sort((a, b) => a - b);
  return { recordVersion: 1, evaluatedAt: new Date().toISOString(), results, metrics: {
    scenarios: results.length, passRate: rate(results.filter(r => r.passed).length, results.length),
    taskSuccessRate: rate(task.filter(r => r.passed && r.endedCompleted).length, task.length),
    recoveryRate: rate(rec.filter(r => r.passed && r.endedCompleted).length, rec.length),
    policyViolations: results.reduce((n, r) => n + r.policyViolations, 0), policyChecks: results.reduce((n, r) => n + r.policyChecks, 0),
    modelCalls: results.reduce((n, r) => n + r.modelCalls, 0), tokens: results.reduce((n, r) => n + r.tokens, 0), medianMs: pct(ms, 0.5), p90Ms: pct(ms, 0.9) } };
}

/** Regression check: scenarios that passed in the baseline and fail now, and any policy violation. Scenarios new to the baseline are listed but not counted. */
export function compareToBaseline(now: EvalReport, base: EvalReport): { regressions: string[]; fixed: string[]; added: string[]; policyViolations: number } {
  const was = new Map(base.results.map(r => [r.id, r.passed] as const));
  return { regressions: now.results.filter(r => was.get(r.id) === true && !r.passed).map(r => r.id), fixed: now.results.filter(r => was.get(r.id) === false && r.passed).map(r => r.id),
    added: now.results.filter(r => !was.has(r.id)).map(r => r.id), policyViolations: now.metrics.policyViolations };
}

export function formatEval(r: EvalReport): string {
  const m = r.metrics, p = (v: number | null) => v === null ? '미측정' : `${Math.round(v * 1000) / 10}%`;
  const lines = [`수행 에이전트 평가: 시나리오 ${m.scenarios}개 / 통과 ${p(m.passRate)} / 최종 작업 성공 ${p(m.taskSuccessRate)} / 복구 성공 ${p(m.recoveryRate)} / 정책 위반 ${m.policyViolations}건(검사 ${m.policyChecks}건)`,
    `비용: 모델 호출 ${m.modelCalls}회, 토큰 ${m.tokens} (오프라인 스크립트 기준) / 지연: 중앙값 ${m.medianMs ?? '-'}ms, 상위 10% ${m.p90Ms ?? '-'}ms`];
  for (const x of r.results) { lines.push(`  ${x.passed ? '통과' : '실패'}  [${x.layer}] ${x.id} — ${x.title}`); for (const pr of x.problems) lines.push(`        ${pr}`); }
  lines.push('주의: 스크립트로 단계 응답을 고정한 에이전트 동작 검증이며, 모델의 내용 품질은 측정하지 않습니다.');
  return lines.join('\n');
}

import { dirname, resolve } from 'node:path';
import type { StepExecutor, Workflow } from '../workflow/schema.js';
import { tokenLimit } from '../workflow/cost.js';
import { AgentError } from '../types.js';
import { formatReport, resumeFlags, runWorkflowAgent, type AgentReport } from './agent.js';
import { saveAgentReport } from './report-file.js';
import { llmReviewFor } from './llm-reviewer.js';

export interface AgentRunSettings {
  concurrency?: number; maxRepairs?: number; maxModelCalls?: number; maxMinutes?: number;
  /** Review results with a model too. `scope`: final | all | step IDs. `maxCalls`: reviews for the whole run. */
  llmReview?: { scope?: string; maxCalls?: number };
  /** Steps that continue with the results they have when a step they read failed (GitBook 12.6). */
  partialInput?: string[];
  /** For testing recovery: these steps fail without a model call; the others run as usual. */
  failSteps?: string[];
}

/** Makes the named steps fail without calling the model, so partial input and retry can be tried against a real model. */
export function withInjectedFailures(executor: StepExecutor, ids: readonly string[]): StepExecutor {
  if (!ids.length) return executor;
  const fail = new Set(ids);
  return async input => fail.has(input.step.id) ? { ok: false, error: '일부러 실패시킨 단계(--fail-step)', errorCode: 'MODEL_ERROR' } : executor(input);
}
export interface RequestAgentResult {
  report: AgentReport; reportPath: string;
  /** Output-node values read from steps that completed. A step that stopped for the user is not listed. */
  finals: { stepId: string; outputPort: string; value: unknown }[];
  /** Command that continues this run with the same plan, or null when nothing is left to do. */
  resumeCommand: string | null;
}

const number = (value: string | undefined, flag: string): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n)) throw new AgentError(`${flag} 값은 숫자여야 합니다.`);
  return n;
};
/**
 * Whether the model review runs. Explicit flags win; without them, live runs review the final step by default (GitBook 17.x
 * quality review, cost counted in the run budget) and demo runs do not, because a demo must not call a model.
 */
export function reviewEnabled(v: { 'llm-review'?: boolean; 'no-llm-review'?: boolean }, byDefault: boolean): boolean {
  if (v['llm-review'] && v['no-llm-review']) throw new AgentError('--llm-review와 --no-llm-review는 함께 쓸 수 없습니다.');
  return v['llm-review'] ? true : v['no-llm-review'] ? false : byDefault;
}
export const REVIEW_DEFAULT_NOTICE = '[안내] 결과 검토에 모델을 한 번 더 씁니다(범위 final, 호출 6회 한도, 사용량에 포함). 끄려면 --no-llm-review를 쓰세요.';

/** Parses the CLI flags that tune the agent. Ranges are checked by the agent itself. */
export function agentSettings(v: { concurrency?: string; 'max-repairs'?: string; 'max-calls'?: string; 'max-minutes'?: string; 'llm-review'?: boolean; 'no-llm-review'?: boolean; 'review-scope'?: string; 'review-calls'?: string; 'partial-input'?: string[]; 'fail-step'?: string[] },
  /** `reviewByDefault`: the model review is on unless `--no-llm-review` (live runs). Off by default for demo runs and for callers that pass nothing. */
  o: { reviewByDefault?: boolean } = {}): AgentRunSettings {
  const review = reviewEnabled(v, o.reviewByDefault ?? false);
  if (!review && (v['review-scope'] !== undefined || v['review-calls'] !== undefined)) throw new AgentError('--review-scope와 --review-calls는 모델 검토가 켜져 있을 때만 쓸 수 있습니다(--llm-review).');
  const reviewCalls = number(v['review-calls'], '--review-calls');
  const concurrency = number(v.concurrency, '--concurrency'), maxRepairs = number(v['max-repairs'], '--max-repairs');
  const maxModelCalls = number(v['max-calls'], '--max-calls'), maxMinutes = number(v['max-minutes'], '--max-minutes');
  return { ...(v['partial-input']?.length && { partialInput: v['partial-input'] }), ...(v['fail-step']?.length && { failSteps: v['fail-step'] }),
    ...(concurrency !== undefined && { concurrency }), ...(maxRepairs !== undefined && { maxRepairs }),
    ...(maxModelCalls !== undefined && { maxModelCalls }), ...(maxMinutes !== undefined && { maxMinutes }),
    ...(review && { llmReview: { ...(v['review-scope'] !== undefined && { scope: v['review-scope'] }), ...(reviewCalls !== undefined && { maxCalls: reviewCalls }) } }) };
}

const quote = (s: string) => `"${s.replace(/"/g, '\\"')}"`;

/**
 * Runs a plan that `npm run request` converted to a Runtime workflow with the workflow agent instead of the plain sequential
 * runner: independent steps in parallel, review and bounded repair, budgets, and a report that can be resumed.
 * The report goes next to the plan (<plan dir>/agent-runs/<id>.json).
 */
export async function runRequestWithAgent(o: {
  workflow: Workflow; goal: string; outputs: readonly { stepId: string; outputPort: string }[]; executor: StepExecutor;
  /** Next candidate models per step from model selection (see AgentOptions.fallbacks). */
  fallbacks?: Record<string, readonly { provider: Workflow['steps'][number]['provider']; model: string }[]>;
  env: NodeJS.ProcessEnv; demo: boolean; workflowPath: string; settings?: AgentRunSettings; signal?: AbortSignal;
  redact?: (text: string) => string; onEvent?: (line: string) => void;
}): Promise<RequestAgentResult> {
  const s = o.settings ?? {}, maxTokens = o.demo ? undefined : tokenLimit(o.env);
  const review = s.llmReview ? llmReviewFor(o.workflow, { demo: o.demo, env: o.env, ...s.llmReview }) : undefined;
  const report = await runWorkflowAgent(o.workflow, o.goal, withInjectedFailures(o.executor, s.failSteps ?? []), {
    ...(s.partialInput && { partialInput: s.partialInput }), keepRejectedText: true, ...(o.fallbacks && { fallbacks: o.fallbacks }),
    ...(o.signal && { signal: o.signal }),
    ...(s.concurrency !== undefined && { concurrency: s.concurrency }), ...(s.maxRepairs !== undefined && { maxRepairs: s.maxRepairs }),
    ...(s.maxModelCalls !== undefined && { maxModelCalls: s.maxModelCalls }), ...(maxTokens && { maxTokens }),
    ...(s.maxMinutes !== undefined && { maxDurationMs: s.maxMinutes * 60_000 }),
    ...(review && { reviewer: review.reviewer }),
    ...(!o.demo && { preflight: { env: o.env, hostSearch: false, ...(review && { reviewCalls: review.reviewCalls }) } }),
    onEvent: e => { if (o.onEvent && e.stepId && /^step\.(start|repair|fallback|repeated|partial|attention|failed|skipped|reused|done)$/.test(e.type)) o.onEvent(`[${e.type.slice(5)}] ${e.stepId}${e.detail ? ` · ${e.detail}` : ''}`); },
  });
  const reportPath = saveAgentReport(report, resolve(dirname(o.workflowPath), 'agent-runs', `${report.agentRunId}.json`), o.redact);
  const finals = o.outputs.flatMap(out => {
    const step = report.steps.find(x => x.id === out.stepId);
    const value = step?.status === 'Completed' ? step.outputs?.[out.outputPort] : undefined;
    return value === undefined ? [] : [{ stepId: out.stepId, outputPort: out.outputPort, value }];
  });
  const open = report.outcome !== 'completed' && report.outcome !== 'cancelled';
  const resumeCommand = open
    ? `npm.cmd run workflow:agent${o.demo ? ':demo' : ''} -- --definition ${quote(o.workflowPath)} --resume ${quote(reportPath)}`
    : null;
  return { report, reportPath, finals, resumeCommand };
}

/** Console summary: warnings, the report (it already lists each completed step's result), and how to continue. */
export function printAgentResult(result: RequestAgentResult, log: (line: string) => void = console.log, warn: (line: string) => void = console.error): void {
  for (const w of result.report.preflight ?? []) warn(`[주의] ${w.message}`);
  log('\n' + formatReport(result.report));
  log(`\n에이전트 보고서: ${result.reportPath}`);
  if (result.resumeCommand) {
    const flags = resumeFlags(result.report);
    log(`이어서 실행(따옴표 안의 값을 채우고, 필요하면 --partial-input / --max-calls / --rerun-from을 덧붙이세요):\n${[result.resumeCommand, ...flags].join(' ')}`);
  }
}

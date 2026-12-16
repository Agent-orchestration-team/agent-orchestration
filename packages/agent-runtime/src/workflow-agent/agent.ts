import { createHash, randomUUID } from 'node:crypto';
import { WorkflowSchema, type Step, type StepExecutor, type StepInput, type StepOutput, type StepAttention, type ToolApproval } from '../workflow/schema.js';
import { executeStep } from '../workflow/step-execution.js';
import type { ExcerptRanking } from 'agent-ai-execution/step/excerpt-rerank.js';
import type { PortValues } from '../workflow/work-step-contract.js';
import type { StepCitation } from '../workflow/step-metadata.js';
import { AgentError } from '../types.js';
import { backend } from '../providers/config.js';
import { dependenciesOf, levelsOf } from './graph.js';
import { proposeChanges, type WorkflowChangeProposal } from './proposals.js';
export type { WorkflowChangeProposal };
export { dependenciesOf, levelsOf };
import { describeFailure, type FailureInfo } from './failure.js';
import { PRICE_DATE, priceOf } from './model-prices.js';
import type { Price } from './model-select.js';
import { preflightWorkflow, type PreflightIssue, type PreflightOptions } from './preflight.js';
import { emptyResultOf, feedbackText, reviewStepOutput, type ReviewIssue, type ReviewVerdict, type StepReviewer } from './review.js';

/**
 * How the Workflow Agent ended. The first two lines are final for this definition and input. The rest wait for someone:
 * the user (needs_input, needs_approval, needs_review) or a larger budget (limit_reached).
 * Mapping to the product states in GitBook 12.5 (Pending / Running / Completed / Attention / Failed / Skipped) is `productStatus`.
 */
export type AgentOutcome = 'completed' | 'failed' | 'cancelled' | 'needs_input' | 'needs_approval' | 'needs_review' | 'limit_reached';
export type ProductStatus = 'Completed' | 'Failed' | 'Cancelled' | 'Attention';
export type AgentStepState = 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Skipped' | 'Attention' | 'Cancelled';
/** Why a step waits. `gate` is a reviewBefore step, `review` is a result that still has issues after the allowed repairs. */
export type AgentAttention = StepAttention | { kind: 'gate'; inputs?: GateInput[] } | { kind: 'review'; issues: ReviewIssue[]; limit?: LimitKind };
/**
 * What a reviewBefore step will read once approved, so the user sees what they let through (HITL check, 2026-12-16).
 * `from` is `goal` or `단계ID.출력포트`; `preview` is the first GATE_PREVIEW characters of `length`.
 */
export interface GateInput { port: string; from: string; preview: string; length: number }
const GATE_PREVIEW = 500;
export type LimitKind = 'model_calls' | 'tokens' | 'time';

/** One executor request of a step. Never overwritten: a repair is a new attempt (GitBook 15.6). */
export interface AttemptRecord {
  sequence: number; kind: 'initial' | 'repair';
  /** Failed also covers a request whose result the review rejected (errorCode REVIEW_REJECTED, issues = issue codes). */
  status: 'Completed' | 'Failed' | 'Attention' | 'Cancelled';
  startedAt: string; durationMs: number; modelCalls: number; tokens: number;
  /** Calls and tokens a model reviewer spent on this attempt's result. Not part of modelCalls and tokens above. */
  reviewCalls?: number; reviewTokens?: number;
  errorCode?: string; issues?: string[];
  /** For a rejected attempt: the review opinions (cut to 300 characters each), and with `keepRejectedText` the start of the rejected text (600 characters), so that a later reader can tell a right rejection from a wrong one. */
  issueMessages?: string[]; rejectedOutput?: string;
  /** The model this attempt ran on, when the step switched to a fallback model. */
  model?: string;
  /** Tool calls this attempt made (web_search and others) and how many of them failed. Absent when none ran. */
  toolCalls?: number; toolFailures?: number;
  /**
   * Inputs the model saw only in part because the request was over the message limit (automatic excerpt): port,
   * original length and the length sent. Absent when everything was sent whole.
   */
  excerpted?: { port: string; sourceLength: number; selectedLength: number }[];
  /** How the excerpt was ranked: word overlap only, or fused with the Hub reranker (and why the reranker was not used). */
  excerptRanking?: ExcerptRanking;
}
export interface AgentStepRecord {
  id: string; status: AgentStepState;
  attemptLog: AttemptRecord[];
  /** Failed steps: category, retryability and a message for the user. `error` keeps the executor's own text. */
  failure?: FailureInfo;
  /** Where a reused result came from: the run that produced it (reused_from_node_run_id in GitBook 16.2). */
  reusedFrom?: { agentRunId: string; stepId: string };
  /** Skipped because a step it reads failed or was denied. Internal state BLOCKED; other skips are SKIPPED. */
  blocked?: boolean;
  /** Ran without these failed or skipped steps because the user allowed partial input (GitBook 12.6). Such a result is not reused once they are fixed. */
  partialMissing?: string[];
  /** Executor requests for this step, repairs included. */
  attempts: number;
  /** Repairs used (a repair is a new attempt that carries review feedback). */
  repairs: number;
  /** SHA-256 over the step definition, the goal and the chain hashes of its dependencies. A changed step invalidates everything after it. */
  chain: string;
  dependsOn: string[];
  output?: string; outputs?: PortValues; citations?: StepCitation[]; resolvedExecution?: 'Model' | 'Agent';
  error?: string; errorCode?: string; attention?: AgentAttention;
  /** Open issues of a result that was kept (needs_review) or accepted by the user. */
  issues?: ReviewIssue[]; acceptedWithIssues?: boolean;
  skippedBecause?: string; reused?: boolean; warnings?: string[];
  /** The step moved to another candidate model after a provider failure (timeout, outage, rejected request). */
  fallbacks?: { from: string; to: string; reason: string }[];
  /** Includes review calls. `reviewCalls` and `reviewTokens` are the share a model reviewer spent. */
  modelCalls: number; tokens: number; tokensComplete: boolean; reviewCalls?: number; reviewTokens?: number;
  /** The step's own model calls, like usage.inputTokens/outputTokens: review calls are not in them. outputTokens includes reasoning tokens. */
  inputTokens?: number; outputTokens?: number;
  /**
   * Estimated USD of the step's own model calls at the official list prices (model-prices.ts), summed over attempts on the model
   * each ran on. null: a model without a price, or a call whose usage was not reported. Absent: the step made no call.
   */
  usd?: number | null;
}
/**
 * Output tokens as billed. Some providers report reasoning ("thinking") tokens only in the total (Gemini through FactChat:
 * total > input + output). They are charged at the output rate, so the gap counts as output; without it a thinking model
 * looks several times cheaper than it is.
 */
/** How report USD is estimated. FactChat may bill differently; model reviewer calls are not priced (their tokens are not split). */
export const PRICE_BASIS = `공식 표준 단가(${PRICE_DATE}) 기준 추정. 모델 검토 호출 제외. FactChat 청구액과 다를 수 있음`;
/** USD of one attempt. The long-prompt rate applies when the average input per call is over its threshold: usage per call is not kept. */
export function attemptUsd(price: Price, inputTokens: number, outputTokens: number, calls: number): number {
  const rate = price.long && calls > 0 && inputTokens / calls > price.long.above ? price.long : price;
  return (inputTokens * rate.input + outputTokens * rate.output) / 1e6;
}
export function billedOutput(u: { input_tokens: number; output_tokens: number; total_tokens: number }): number {
  return u.output_tokens + Math.max(0, u.total_tokens - u.input_tokens - u.output_tokens);
}
export interface AgentEvent {
  /** Order inside one run (GitBook 18.5). All trace events are persistent; streaming deltas are not part of this trace. */
  seq: number;
  /** The run this event belongs to, so an observer that receives events one by one (not the report) can tell runs apart. */
  runId: string;
  /** For events of one attempt (step.attempt/review/repair): `<runId>:<stepId>:<attempt>`, so a viewer can join them (team proposal). */
  attemptId?: string;
  type: 'run.start' | 'step.start' | 'step.attempt' | 'step.review' | 'step.repair' | 'step.fallback' | 'step.repeated' | 'step.partial' | 'step.reused' | 'step.done' | 'step.attention' | 'step.failed' | 'step.skipped' | 'limit' | 'run.end';
  stepId?: string; attempt?: number; detail?: string; at: string;
}
export interface AgentReport {
  recordVersion: 1; agentRunId: string;
  /** The report this run continued from (parent_run_id): a resume, a partial re-run or an answer to a pause. */
  parentAgentRunId?: string;
  /** Steps from here on were run again even though their results could have been reused. */
  rerunFrom?: string;
  goal: string; workflowId: string;
  outcome: AgentOutcome; productStatus: ProductStatus;
  startedAt: string; durationMs: number;
  steps: AgentStepRecord[];
  /** Completed steps that no other step reads: what the workflow produced. */
  finalOutputs: { stepId: string; output: string; outputs?: PortValues }[];
  /** Totals include the calls of a model reviewer. `reviewCalls` and `reviewTokens` show that share and appear only when there was one. */
  usage: { modelCalls: number; tokens: number; tokensComplete: boolean; /** Step model calls only (review calls are not split). outputTokens includes reasoning tokens that only the total showed. */ inputTokens?: number; outputTokens?: number; reviewCalls?: number; reviewTokens?: number;
    /** Sum of the steps' `usd` that have a price, with `unpricedSteps` steps left out. Absent when no step that called a model has a price. */
    usd?: number; unpricedSteps?: number; priceBasis?: string };
  limit?: { kind: LimitKind; message: string };
  /** Warnings from the preflight check, when it was requested. Errors stop the run before it starts. */
  preflight?: PreflightIssue[];
  /** What has to happen for the run to continue, in plain words. */
  nextAction: string;
  /** Notes on a finished result that the status does not show, for example a table that is almost all "자료 부족". The status stays as it is. */
  resultWarnings?: { stepId: string; code: 'EMPTY_RESULT'; message: string }[];
  /** Changes the agent suggests. It never edits the workflow itself; the Runtime validates and asks the user. */
  proposals?: WorkflowChangeProposal[];
  /** Format version of `proposals`, so Core/FE can read them across releases. */
  proposalVersion?: 1;
  trace: AgentEvent[];
}

export interface AgentOptions {
  /** Steps run at the same time when they do not depend on each other. 1 to 4. Default 1 (GitBook 18.9: 4 per run). */
  concurrency?: number;
  /**
   * Next candidate models per step (from model selection, best first). When a step's model fails with a provider error
   * the step runs once more on the first one. Format errors are repaired on the same model instead.
   */
  fallbacks?: Readonly<Record<string, readonly { provider: Step['provider']; model: string }[]>>;
  /** Repairs per step after a failed review or an invalid-output error. 0 to 3. Default 2 (the repair count in the scope document). */
  maxRepairs?: number;
  /** Whole-run ceilings. In-flight steps may finish past them; no new request starts once one is reached. */
  maxModelCalls?: number; maxTokens?: number; maxDurationMs?: number;
  signal?: AbortSignal;
  /** Extra reviewer after the built-in checks, for example an LLM check. */
  reviewer?: StepReviewer;
  /** Run the preflight check first (provider settings, tool permission, budget). Errors throw; warnings go to the report. */
  preflight?: Pick<PreflightOptions, 'env' | 'allowedTools' | 'reviewCalls' | 'hostSearch'>;
  /** Run this step and everything after it again, even where the earlier result could be reused ("From this step"). */
  rerunFrom?: string;
  /** The user refused the tool a step asked approval for. The step ends Failed (DENIED_BY_USER) and its readers are blocked. */
  toolDenials?: Record<string, ToolApproval['tool'][]>;
  /** Continue from an earlier report. Steps with an unchanged chain hash are reused without a request. */
  resume?: AgentReport;
  /** Answers to a needs_input pause, by step ID. The questions come from `resume`. */
  answers?: Record<string, string>;
  /** Tools approved for a step after a needs_approval pause. Covers that tool in that step only. */
  toolApprovals?: Record<string, ToolApproval['tool'][]>;
  /** reviewBefore steps the user let through. */
  approvedGates?: readonly string[];
  /** Steps that may continue with the results they have when a step they read failed or was skipped. Others are blocked (GitBook 12.6). */
  partialInput?: readonly string[];
  /** Steps whose kept result (needs_review) the user accepted as it is. */
  acceptedReviews?: readonly string[];
  onEvent?: (event: AgentEvent) => void;
  /**
   * Keep the start of a rejected result (`rejectedOutput`) in the attempt log. Off by default: GitBook 19.6 keeps prompt and
   * response text out of execution logs unless asked. The review opinions (`issueMessages`) are metadata and always kept.
   * The CLIs, which write local development reports, turn it on.
   */
  keepRejectedText?: boolean;
  now?: () => number;
}

const FIXABLE_ERRORS = new Set(['INVALID_OUTPUT', 'INVALID_CITATION', 'INSUFFICIENT_EVIDENCE']);
/** Provider failures another model may get past. Auth failures and cancellations are not among them. */
const FALLBACK_PROVIDER_CODES = new Set(['PROVIDER_CREDIT', 'PROVIDER_TIMEOUT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_NETWORK', 'PROVIDER_RATE_LIMIT', 'PROVIDER_BAD_REQUEST', 'PROVIDER_RESPONSE', 'PROVIDER_HTTP']);
const PROMPT_LIMIT = 6000;
const TRACE_LIMIT = 1000;

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
const clampInt = (value: number | undefined, min: number, max: number, fallback: number, name: string) => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new AgentError(`${name}은(는) ${min}~${max} 사이 정수여야 합니다.`);
  return value;
};
const positive = (value: number | undefined, name: string) => {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new AgentError(`${name}은(는) 양수여야 합니다.`);
  return value;
};

export function productStatusOf(outcome: AgentOutcome): ProductStatus {
  if (outcome === 'completed') return 'Completed';
  if (outcome === 'failed') return 'Failed';
  if (outcome === 'cancelled') return 'Cancelled';
  return 'Attention';
}

function withFeedback(step: Step, issues: readonly { message: string }[], repair: number): Step | null {
  if (!step.workStep) return null;
  const prompt = step.workStep.prompt + feedbackText(issues, repair);
  return prompt.length > PROMPT_LIMIT ? null : { ...step, workStep: { ...step.workStep, prompt } };
}

/**
 * Run a workflow as an agent: it decides what runs next, supervises each step, and always ends with a named outcome.
 *
 * Per step: run, review the result in code (and with the host reviewer), and on a fixable problem run again with the
 * issues appended to the prompt, up to `maxRepairs`. A step that asks the user, needs a tool approval, sits behind a
 * `reviewBefore` gate, or keeps failing review stops with Attention. A failed step skips only the steps that read it;
 * independent branches keep going. Nothing here edits the workflow: a change the agent wants is the user's decision.
 */
/** The step as the model sees it when some inputs are missing: those bindings are dropped and the prompt says what is absent. */
function withoutInputs(step: Step, missing: readonly string[]): Step {
  if (!step.workStep) return step;
  const note = `\n\n[부분 입력] 앞 단계 ${missing.join(', ')}의 결과가 없습니다. 그 결과가 필요한 내용은 추정하거나 지어내지 말고, "확보하지 못함"이라고 밝힌 뒤 있는 자료로만 작성하세요.`;
  const prompt = step.workStep.prompt.length + note.length > PROMPT_LIMIT ? step.workStep.prompt.slice(0, PROMPT_LIMIT - note.length) + note : step.workStep.prompt + note;
  return { ...step, workStep: { ...step.workStep, prompt, bindings: step.workStep.bindings.filter(b => b.from !== 'step' || !missing.includes(b.stepId)) } };
}

export async function runWorkflowAgent(definition: unknown, goal: string, execute: StepExecutor, options: AgentOptions = {}): Promise<AgentReport> {
  const parsed = WorkflowSchema.safeParse(definition);
  if (!parsed.success) throw new AgentError('워크플로 정의 오류: 단계 ID 중복, Agent·공급자 이름, 필수 필드를 확인하세요.');
  if (!goal.trim() || goal.length > 5000) throw new AgentError('목표는 비어 있지 않은 UTF-16 5,000 이하 문자열이어야 합니다.');
  const workflow = structuredClone(parsed.data);
  // Two at a time by default: independent steps (two searches, two drafts) finish together; calls and tokens stay the same.
  // The Hub's dev key allows one request at a time (v0.58.44), so there the default is 1.
  const onHub = (() => { try { return backend(options.preflight?.env ?? process.env) === 'hub'; } catch { return false; } })();
  const concurrency = clampInt(options.concurrency, 1, 4, onHub ? 1 : 2, 'concurrency');
  const maxRepairs = clampInt(options.maxRepairs, 0, 3, 2, 'maxRepairs');
  const maxModelCalls = positive(options.maxModelCalls, 'maxModelCalls');
  const maxTokens = positive(options.maxTokens, 'maxTokens');
  const maxDurationMs = positive(options.maxDurationMs, 'maxDurationMs');
  const clock = options.now ?? (() => Date.now());
  const started = clock(), startedAt = new Date(started).toISOString();
  const gates = new Set(options.approvedGates ?? []), accepted = new Set(options.acceptedReviews ?? []);

  const steps = workflow.steps, deps = dependenciesOf(steps);
  const byId = new Map(steps.map((s, i) => [s.id, i] as const));
  for (const id of [...Object.keys(options.answers ?? {}), ...Object.keys(options.toolApprovals ?? {}), ...gates, ...accepted, ...(options.partialInput ?? [])])
    if (!byId.has(id)) throw new AgentError(`워크플로에 없는 단계 ID입니다: ${id}`);
  const partialOk = new Set(options.partialInput ?? []);
  const prior = new Map((options.resume?.steps ?? []).map(s => [s.id, s] as const));

  if (options.rerunFrom !== undefined && !byId.has(options.rerunFrom)) throw new AgentError(`워크플로에 없는 단계 ID입니다: ${options.rerunFrom}`);
  // "From this step": the step and everything that reads it, directly or not.
  const rerun = new Set<string>(options.rerunFrom ? [options.rerunFrom] : []);
  for (const [i, s] of steps.entries()) if (deps[i]!.some(d => rerun.has(d))) rerun.add(s.id);
  const denials = options.toolDenials ?? {};
  for (const [id, tools] of Object.entries(denials)) {
    if (!byId.has(id)) throw new AgentError(`워크플로에 없는 단계 ID입니다: ${id}`);
    const asked = prior.get(id)?.attention;
    for (const tool of tools) if (asked?.kind !== 'approval' || asked.tool !== tool)
      throw new AgentError(`단계 ${id}에는 거부할 ${tool} 승인 요청이 없습니다. 승인을 요청한 보고서로 재개하세요.`);
  }
  let preflight: PreflightIssue[] | undefined;
  if (options.preflight) {
    const issues = preflightWorkflow(workflow, { ...options.preflight, concurrency, ...(maxModelCalls !== undefined && { maxModelCalls }) });
    const errors = issues.filter(i => i.severity === 'error');
    if (errors.length) throw new AgentError(`실행 전 검증 오류 ${errors.length}건. 실행하지 않았습니다.\n${errors.map(e => `- ${e.message}`).join('\n')}`);
    // A gate the user approved in this run does not pause it.
    preflight = issues.filter(i => i.code !== 'GATE_PAUSES' || !i.stepId || !gates.has(i.stepId));
  }

  const chains: string[] = [];
  steps.forEach((step, i) => { chains[i] = sha({ step, goal, deps: deps[i]!.map(d => chains[byId.get(d)!]) }); });
  const records: AgentStepRecord[] = steps.map((s, i) => ({
    id: s.id, status: 'Pending', attemptLog: [], attempts: 0, repairs: 0, chain: chains[i]!, dependsOn: deps[i]!,
    modelCalls: 0, tokens: 0, tokensComplete: true,
  }));

  // The run's ID is fixed at the start so that every event carries it.
  const agentRunId = randomUUID();
  const trace: AgentEvent[] = [];
  let seq = 0;
  const emit = (event: Omit<AgentEvent, 'at' | 'seq' | 'runId'>) => {
    const full: AgentEvent = { ...event, ...(event.stepId && event.attempt !== undefined && { attemptId: `${agentRunId}:${event.stepId}:${event.attempt}` }), runId: agentRunId, seq: ++seq, at: new Date(clock()).toISOString() };
    if (trace.length < TRACE_LIMIT) trace.push(full);
    try { options.onEvent?.({ ...full }); } catch { /* an observer must not change the run */ }
  };

  let calls = 0, tokens = 0, tokensComplete = true, reviewCalls = 0, reviewTokens = 0, inputTokens = 0, outputTokens = 0;
  let limit: AgentReport['limit'];
  let cancelled = false;
  const budgetHit = (): NonNullable<AgentReport['limit']> | undefined => {
    if (maxModelCalls !== undefined && calls >= maxModelCalls) return { kind: 'model_calls', message: `모델 호출 한도(${maxModelCalls}회)에 도달했습니다.` };
    if (maxTokens !== undefined && tokens >= maxTokens) return { kind: 'tokens', message: `토큰 한도(${maxTokens})에 도달했습니다.` };
    if (maxDurationMs !== undefined && clock() - started >= maxDurationMs) return { kind: 'time', message: `실행 시간 한도(${maxDurationMs}ms)에 도달했습니다.` };
    return undefined;
  };
  const stopForLimit = (hit: NonNullable<AgentReport['limit']>) => {
    if (!limit) { limit = hit; emit({ type: 'limit', detail: hit.message }); }
  };
  const aborted = () => options.signal?.aborted === true;
  emit({ type: 'run.start', detail: `${workflow.id}: 단계 ${steps.length}개, 동시 ${concurrency}개` });

  const finishStep = (rec: AgentStepRecord, status: AgentStepState, extra: Partial<AgentStepRecord> = {}) => {
    Object.assign(rec, extra, { status });
  };

  function gateInputs(step: Step): GateInput[] {
    const text = (value: unknown) => value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value);
    const entry = (port: string, from: string, value: unknown): GateInput => {
      const full = text(value);
      return { port, from, preview: [...full].slice(0, GATE_PREVIEW).join(''), length: [...full].length };
    };
    if (step.workStep) return step.workStep.bindings.map(b => b.from === 'goal' ? entry(b.port, 'goal', goal)
      : entry(b.port, `${b.stepId}.${b.outputPort}`, records[byId.get(b.stepId)!]?.outputs?.[b.outputPort]));
    return records[byId.get(step.id)!]!.dependsOn.map(id => entry(id, id, records[byId.get(id)!]?.output));
  }

  async function supervise(index: number) {
    const original = steps[index]!, rec = records[index]!;
    // Partial input: the steps it reads that did not complete are left out, and the step is told so it does not guess them.
    const missing = partialOk.has(original.id) ? rec.dependsOn.filter(d => records[byId.get(d)!]!.status !== 'Completed') : [];
    const step = missing.length ? withoutInputs(original, missing) : original;
    if (missing.length) { rec.partialMissing = missing; emit({ type: 'step.partial', stepId: original.id, detail: missing.join(',') }); }
    rec.status = 'Running';
    emit({ type: 'step.start', stepId: step.id });

    const denied = denials[step.id]?.[0];
    if (denied) {
      finishStep(rec, 'Failed', { error: `사용자가 ${denied} 사용을 거부했습니다.`, errorCode: 'DENIED_BY_USER', failure: describeFailure('DENIED_BY_USER') });
      emit({ type: 'step.failed', stepId: step.id, detail: 'DENIED_BY_USER' });
      return;
    }
    if (step.reviewBefore && !gates.has(step.id)) {
      finishStep(rec, 'Attention', { attention: { kind: 'gate', inputs: gateInputs(step) } });
      emit({ type: 'step.attention', stepId: step.id, detail: 'reviewBefore' });
      return;
    }
    const previous: StepInput['previous'] = [];
    for (const [i, s] of steps.entries()) {
      const r = records[i]!;
      if (!rec.dependsOn.includes(s.id) || r.status !== 'Completed') continue;
      previous.push({ stepId: s.id, output: r.output!, ...(s.workStep && r.outputs && { outputs: r.outputs }),
        ...(s.workStep && { outputTypes: new Map(s.workStep.outputs.map(p => [p.name, p.type] as const)) }) });
    }
    const approvedTools = options.toolApprovals?.[step.id] ?? [];
    const answer = options.answers?.[step.id]?.trim();
    const questions = prior.get(step.id)?.attention;
    const clarifications = answer ? [{ questions: questions?.kind === 'input' ? questions.questions : ['추가 확인 질문'], answer }] : [];

    let feedback: ReviewIssue[] | undefined;
    // The same problem after a repair means the repair is not working: stop instead of spending the remaining ones (scope document §11).
    let lastSig: string | undefined;
    const repeated = (sig: string) => { const same = sig === lastSig; lastSig = sig; if (same) { (rec.warnings ??= []).push('같은 문제가 보완 뒤에도 반복되어 더 이상 보완하지 않았습니다.'); emit({ type: 'step.repeated', stepId: step.id, detail: sig.slice(0, 120) }); } return same; };
    // Provider failure → the next candidate model, once per step.
    let active = step;
    // A timeout goes only to another provider: the next candidate of the same provider is often a larger, slower model
    // (first live run 2026-12-15: gemini-4-neon timed out, then gemini-4-carbon timed out too). Other errors take the first.
    const candidates = [...(options.fallbacks?.[step.id] ?? [])].filter(f => f.model !== step.workStep?.model);
    let fellBack = false;
    // A timeout may come from a slow provider, and an empty account fails for every model of that provider: both move to another provider only.
    const OTHER_PROVIDER_ONLY = new Set(['PROVIDER_TIMEOUT', 'PROVIDER_CREDIT']);
    const spareFor = (code: string) => fellBack ? undefined : OTHER_PROVIDER_ONLY.has(code) ? candidates.find(c => c.provider !== active.provider) : candidates[0];
    let kept: { text: string; outputs?: PortValues; citations?: StepCitation[]; resolvedExecution?: 'Model' | 'Agent' } | undefined;

    for (;;) {
      const hit = budgetHit();
      if (hit) {
        stopForLimit(hit);
        // Before the first request nothing exists yet and the step stays Pending. After one, keep the result for the user.
        if (!kept) { rec.status = 'Pending'; return; }
        finishStep(rec, 'Attention', { output: kept.text, ...(kept.outputs && { outputs: kept.outputs }), issues: feedback ?? [],
          attention: { kind: 'review', issues: feedback ?? [], limit: hit.kind } });
        return;
      }
      if (aborted()) { cancelled = true; finishStep(rec, 'Cancelled', { error: '사용자가 실행을 취소했습니다.', errorCode: 'CANCELLED' }); return; }
      const attemptStep = feedback ? withFeedback(active, feedback, rec.repairs) : active;
      if (!attemptStep) {
        finishStep(rec, 'Attention', { output: kept?.text ?? '', issues: feedback ?? [], attention: { kind: 'review', issues: feedback ?? [] } });
        emit({ type: 'step.attention', stepId: step.id, detail: 'review: 보완 지시를 붙일 여유가 없습니다.' });
        return;
      }
      rec.attempts++;
      emit({ type: 'step.attempt', stepId: step.id, attempt: rec.attempts });
      const attemptStart = clock();
      const attempt: AttemptRecord = { sequence: rec.attempts, kind: feedback ? 'repair' : 'initial', status: 'Failed',
        startedAt: new Date(attemptStart).toISOString(), durationMs: 0, modelCalls: 0, tokens: 0,
        ...(active !== step && active.workStep?.model && { model: active.workStep.model }) };
      rec.attemptLog.push(attempt);
      const { result, termination } = await executeStep({
        // runId lets host tools (web_search, read_artifact) tie a call to this run.
        runId: agentRunId, ...(options.signal && { signal: options.signal }), step: attemptStep, goal, previous,
        ...(approvedTools.length && { approvedTools: [...approvedTools] }), ...(clarifications.length && { clarifications }),
      }, execute);

      const meta = result.metadata;
      const used = meta?.modelCalls ?? 1;
      rec.modelCalls += used; calls += used;
      if (meta?.usage) {
        const out = billedOutput(meta.usage);
        rec.tokens += meta.usage.total_tokens; tokens += meta.usage.total_tokens; inputTokens += meta.usage.input_tokens; outputTokens += out;
        rec.inputTokens = (rec.inputTokens ?? 0) + meta.usage.input_tokens; rec.outputTokens = (rec.outputTokens ?? 0) + out;
      }
      else if (meta) { rec.tokensComplete = false; tokensComplete = false; }
      if (used > 0) {
        // Priced on the model this attempt ran on (a fallback attempt may use another one).
        const price = meta?.model ? priceOf(meta.model) : undefined;
        const cost = meta?.usage && price ? attemptUsd(price, meta.usage.input_tokens, billedOutput(meta.usage), used) : null;
        rec.usd = cost === null || rec.usd === null ? null : (rec.usd ?? 0) + cost;
      }
      if (result.resolvedExecution) rec.resolvedExecution = result.resolvedExecution;
      attempt.durationMs = Math.max(0, clock() - attemptStart); attempt.modelCalls = used; attempt.tokens = meta?.usage?.total_tokens ?? 0;
      if (meta?.toolCalls?.length) { attempt.toolCalls = meta.toolCalls.length; const bad = meta.toolCalls.filter(t => !t.ok).length; if (bad) attempt.toolFailures = bad; }
      if (meta?.contextSelection?.inputs.length) attempt.excerpted = meta.contextSelection.inputs.map(i => ({ port: i.port, sourceLength: i.sourceLength, selectedLength: i.selectedLength }));
      if (result.excerptRanking) attempt.excerptRanking = structuredClone(result.excerptRanking);

      if (termination === 'cancelled' || (!result.ok && result.cancelled) || (!termination && aborted())) {
        cancelled = true; attempt.status = 'Cancelled';
        finishStep(rec, 'Cancelled', { error: (!result.ok && result.error) || '사용자가 실행을 취소했습니다.', errorCode: 'CANCELLED', failure: describeFailure('CANCELLED') });
        emit({ type: 'step.failed', stepId: step.id, detail: 'cancelled' });
        return;
      }
      if (!result.ok) {
        if (result.attention && step.workStep && !termination) {
          attempt.status = 'Attention';
          finishStep(rec, 'Attention', { attention: result.attention });
          emit({ type: 'step.attention', stepId: step.id, detail: result.attention.kind });
          return;
        }
        const code = termination === 'timeout' ? 'STEP_TIMEOUT' : result.errorCode;
        if (code) attempt.errorCode = code;
        if (options.keepRejectedText && result.rejectedText) attempt.rejectedOutput = result.rejectedText.slice(0, 600);
        const providerCode = result.creditExhausted ? 'PROVIDER_CREDIT' : result.providerError?.code ?? '';
        const next = !termination && FALLBACK_PROVIDER_CODES.has(providerCode) && active.workStep ? spareFor(providerCode) : undefined;
        if (!next && !fellBack && providerCode === 'PROVIDER_TIMEOUT' && candidates.length && !termination)
          (rec.warnings ??= []).push('시간 초과는 같은 공급자의 다른 모델로 대체하지 않습니다(더 느린 모델일 수 있음). 다른 공급자 후보가 없어 대체하지 않았습니다.');
        if (!next && !fellBack && providerCode === 'PROVIDER_CREDIT' && candidates.length && !termination)
          (rec.warnings ??= []).push('크레딧 부족은 같은 공급자의 다른 모델로 대체하지 않습니다(같은 계정이라 똑같이 실패). 다른 공급자 후보가 없어 대체하지 않았습니다.');
        if (next && active.workStep) {
          fellBack = true;
          const from = active.workStep.model ?? `${active.provider} 기본 모델`;
          active = { ...active, provider: next.provider, workStep: { ...active.workStep, model: next.model } };
          (rec.fallbacks ??= []).push({ from, to: next.model, reason: providerCode });
          (rec.warnings ??= []).push(`${from}이(가) ${providerCode}로 실패해 다음 후보 ${next.model}(으)로 다시 실행했습니다.`);
          emit({ type: 'step.fallback', stepId: step.id, detail: `${from} → ${next.model} (${providerCode})` });
          continue;
        }
        if (!termination && code && FIXABLE_ERRORS.has(code) && step.workStep && rec.repairs < maxRepairs && !repeated(`${code}:${result.error.replace(/\d+/g, '#').slice(0, 200)}`)) {
          rec.repairs++; feedback = [{ code: 'CUSTOM', message: result.error }];
          emit({ type: 'step.repair', stepId: step.id, attempt: rec.repairs, detail: code });
          continue;
        }
        finishStep(rec, 'Failed', { error: result.error, ...(code && { errorCode: code }),
          failure: describeFailure(code, termination ? undefined : result.creditExhausted ? { code: 'PROVIDER_CREDIT', retryable: false } : result.providerError) });
        emit({ type: 'step.failed', stepId: step.id, detail: code ?? result.error.slice(0, 120) });
        return;
      }

      // Completed request: review the result.
      const issues = reviewStepOutput(step, result, { goal, previous });
      // The added reviewer did not judge this attempt (budget, failed or unreadable request): "pass" would say it did.
      let reviewerSkipped = false;
      if (options.reviewer) {
        const stop = budgetHit();
        if (stop) { reviewerSkipped = true; (rec.warnings ??= []).push(`${stop.message} 추가 검토는 건너뛰고 코드 검사 결과만 반영했습니다.`); }
        else try {
          const searchSources = result.searchSources;
          const raw = await options.reviewer({ step, goal, outputs: result.outputs ?? {}, text: result.text, previous, codeIssues: [...issues],
            ...(result.toolResults?.length && { toolResults: result.toolResults }), ...(searchSources?.length && { searchSources }),
            ...(options.signal && { signal: options.signal }) });
          const verdict: ReviewVerdict = Array.isArray(raw) ? { issues: raw } : raw;
          issues.push(...verdict.issues);
          const spent = verdict.modelCalls ?? 0;
          if (spent > 0) {
            rec.modelCalls += spent; calls += spent; reviewCalls += spent; rec.reviewCalls = (rec.reviewCalls ?? 0) + spent;
            attempt.reviewCalls = (attempt.reviewCalls ?? 0) + spent;
            if (verdict.tokens === undefined || verdict.tokens === null) { rec.tokensComplete = false; tokensComplete = false; }
            else {
              rec.tokens += verdict.tokens; tokens += verdict.tokens; reviewTokens += verdict.tokens;
              rec.reviewTokens = (rec.reviewTokens ?? 0) + verdict.tokens; attempt.reviewTokens = (attempt.reviewTokens ?? 0) + verdict.tokens;
            }
          }
          if (verdict.note) { reviewerSkipped = !verdict.issues.length; (rec.warnings ??= []).push(verdict.note); }
        } catch {
          reviewerSkipped = true;
          (rec.warnings ??= []).push('추가 검토기를 실행하지 못해 코드 검사 결과만 반영했습니다.');
        }
      }
      emit({ type: 'step.review', stepId: step.id, attempt: rec.attempts,
        detail: issues.length ? issues.map(i => i.code).join(',') : reviewerSkipped ? 'pass(코드 검사만)' : 'pass' });
      kept = { text: result.text, ...(result.outputs && { outputs: result.outputs }), ...(result.citations && { citations: result.citations }),
        ...(result.resolvedExecution && { resolvedExecution: result.resolvedExecution }) };
      if (!issues.length) {
        const emptyNote = emptyResultOf(result.text);
        if (emptyNote) (rec.warnings ??= []).push(`EMPTY_RESULT: ${emptyNote} 이 결과를 읽는 단계는 자료 없이 진행됩니다.`);
        attempt.status = 'Completed';
        finishStep(rec, 'Completed', { output: result.text, ...(result.outputs && { outputs: result.outputs }), ...(result.citations && { citations: result.citations }) });
        delete rec.issues;
        emit({ type: 'step.done', stepId: step.id, ...(rec.repairs && { detail: `보완 ${rec.repairs}회 후 통과` }) });
        return;
      }
      attempt.errorCode = 'REVIEW_REJECTED'; attempt.issues = issues.map(i => i.code);
      attempt.issueMessages = issues.slice(0, 6).map(i => i.message.slice(0, 300));
      if (options.keepRejectedText) attempt.rejectedOutput = result.text.slice(0, 600);
      // Every result this step reads is empty ("자료 부족" only): rewriting this step cannot add the missing data, so do not spend repairs on it.
      const inputsEmpty = previous.length > 0 && previous.every(p => emptyResultOf(p.output) !== undefined);
      if (inputsEmpty && rec.repairs === 0) (rec.warnings ??= []).push('앞 단계 결과가 모두 "자료 부족"이라 보완해도 같은 결과가 나와 보완을 건너뜁니다. 자료를 보강한 뒤 앞 단계부터 다시 실행하세요.');
      if (step.workStep && rec.repairs < maxRepairs && !inputsEmpty && issues.some(i => i.fixable !== false) && !repeated(issues.map(i => i.code + ':' + i.message.replace(/\d+/g, '#').slice(0, 80)).sort().join('|'))) {
        rec.repairs++; feedback = issues;
        emit({ type: 'step.repair', stepId: step.id, attempt: rec.repairs, detail: issues.map(i => i.code).join(',') });
        continue;
      }
      finishStep(rec, 'Attention', { output: result.text, ...(result.outputs && { outputs: result.outputs }), ...(result.citations && { citations: result.citations }),
        issues, attention: { kind: 'review', issues } });
      emit({ type: 'step.attention', stepId: step.id, detail: 'review' });
      return;
    }
  }

  // Reuse results whose chain is unchanged: a changed step or goal drops itself and everything after it.
  for (const rec of records) {
    const old = prior.get(rec.id);
    if (!old || old.partialMissing?.length || rerun.has(rec.id) || old.chain !== rec.chain || !rec.dependsOn.every(d => records[byId.get(d)!]!.status === 'Completed')) continue;
    const keep = old.status === 'Completed' ? old
      : old.status === 'Attention' && old.attention?.kind === 'review' && accepted.has(rec.id) && old.output !== undefined ? old : undefined;
    if (!keep) continue;
    Object.assign(rec, {
      status: 'Completed' as const, reused: true, reusedFrom: keep.reusedFrom ?? { agentRunId: options.resume!.agentRunId, stepId: keep.id }, output: keep.output!, ...(keep.outputs && { outputs: keep.outputs }),
      ...(keep.citations && { citations: keep.citations }), ...(keep.resolvedExecution && { resolvedExecution: keep.resolvedExecution }),
      ...(keep.status === 'Attention' && { acceptedWithIssues: true, issues: keep.issues ?? [] }),
      ...(keep.acceptedWithIssues && { acceptedWithIssues: true, issues: keep.issues ?? [] }),
    });
    emit({ type: 'step.reused', stepId: rec.id, ...(rec.acceptedWithIssues && { detail: '검토 의견을 확인하고 그대로 수락' }) });
  }

  // The fan-out warning is about steps that will run. Steps reused from the earlier report do not count.
  if (preflight?.some(i => i.code === 'WIDE_FANOUT')) {
    const widest = Math.max(0, ...levelsOf(steps).map(level => level.filter(id => !records[byId.get(id)!]!.reused).length));
    if (widest <= concurrency) preflight = preflight.filter(i => i.code !== 'WIDE_FANOUT');
  }

  // Scheduler: ready steps start as slots free up. A failed or skipped dependency skips only its readers.
  const running = new Map<number, Promise<void>>();
  for (;;) {
    for (const rec of records) {
      if (rec.status !== 'Pending') continue;
      const bad = rec.dependsOn.find(d => ['Failed', 'Skipped', 'Cancelled'].includes(records[byId.get(d)!]!.status));
      // A partial-input step is not blocked while another step it reads can still finish, or while it has nothing at all to read.
      const status = (d: string) => records[byId.get(d)!]!.status;
      const partialHold = partialOk.has(rec.id) && bad !== undefined && !rec.dependsOn.some(d => status(d) === 'Cancelled')
        && (rec.dependsOn.some(d => status(d) === 'Completed') || rec.dependsOn.some(d => ['Pending', 'Running', 'Attention'].includes(status(d))));
      if (bad && !partialHold) {
        finishStep(rec, 'Skipped', { skippedBecause: bad, blocked: true });
        emit({ type: 'step.skipped', stepId: rec.id, detail: bad });
      }
    }
    if (!cancelled && !aborted() && !limit) {
      for (const [i, rec] of records.entries()) {
        if (running.size >= concurrency) break;
        if (rec.status !== 'Pending' || running.has(i)) continue;
        const settled = (d: string) => records[byId.get(d)!]!.status;
        const ready = partialOk.has(rec.id)
          ? rec.dependsOn.every(d => ['Completed', 'Failed', 'Skipped'].includes(settled(d))) && rec.dependsOn.some(d => settled(d) === 'Completed')
          : rec.dependsOn.every(d => settled(d) === 'Completed');
        if (!ready) continue;
        const task = supervise(i).catch(() => {
          finishStep(rec, 'Failed', { error: '에이전트 실행 중 내부 오류가 발생했습니다.', errorCode: 'AGENT_INTERNAL', failure: describeFailure('AGENT_INTERNAL') });
          emit({ type: 'step.failed', stepId: rec.id, detail: 'AGENT_INTERNAL' });
        }).finally(() => { running.delete(i); });
        running.set(i, task);
      }
    }
    if (!running.size) break;
    await Promise.race(running.values());
  }
  if (aborted()) cancelled = true;
  if (cancelled) for (const rec of records) if (rec.status === 'Pending') {
    finishStep(rec, 'Skipped', { skippedBecause: 'cancelled' });
    emit({ type: 'step.skipped', stepId: rec.id, detail: 'cancelled' });
  }

  const has = (s: AgentStepState) => records.some(r => r.status === s);
  const attention = records.filter(r => r.status === 'Attention');
  const kindOf = (r: AgentStepRecord) => r.attention?.kind;
  const outcome: AgentOutcome =
    cancelled || has('Cancelled') ? 'cancelled'
    : has('Failed') ? 'failed'
    : limit ? 'limit_reached'
    : attention.some(r => kindOf(r) === 'input') ? 'needs_input'
    : attention.some(r => kindOf(r) === 'approval' || kindOf(r) === 'gate') ? 'needs_approval'
    : attention.length ? 'needs_review'
    : records.every(r => r.status === 'Completed') ? 'completed'
    : 'limit_reached';

  const read = new Set(records.flatMap(r => r.dependsOn));
  const finalOutputs = records.filter(r => r.status === 'Completed' && !read.has(r.id))
    .map(r => ({ stepId: r.id, output: r.output!, ...(r.outputs && { outputs: r.outputs }) }));
  const ran = records.filter(r => r.usd !== undefined), unpricedSteps = ran.filter(r => r.usd === null).length;
  // Only when at least one step has a price: a run on unpriced models shows usd: null per step and no total.
  const cost = ran.length > unpricedSteps ? { usd: ran.reduce((n, r) => n + (r.usd ?? 0), 0), ...(unpricedSteps && { unpricedSteps }), priceBasis: PRICE_BASIS } : {};
  const report: AgentReport = {
    recordVersion: 1, agentRunId, ...(options.resume && { parentAgentRunId: options.resume.agentRunId }),
    ...(options.rerunFrom && { rerunFrom: options.rerunFrom }), ...(preflight?.length && { preflight }), goal, workflowId: workflow.id, outcome, productStatus: productStatusOf(outcome),
    startedAt, durationMs: clock() - started, steps: records, finalOutputs,
    usage: { modelCalls: calls, tokens, tokensComplete, inputTokens, outputTokens, ...(reviewCalls > 0 && { reviewCalls, reviewTokens }), ...cost }, ...(limit && { limit }),
    nextAction: nextActionOf(outcome, records, limit), trace,
  };
  const resultWarnings = finalOutputs.flatMap(f => { const m = emptyResultOf(f.output); return m ? [{ stepId: f.stepId, code: 'EMPTY_RESULT' as const, message: `${m} 자료를 보강하거나 검색 도구를 연결해 다시 실행하세요.` }] : []; });
  if (resultWarnings.length) report.resultWarnings = resultWarnings;
  const proposals = proposeChanges(records, limit, partialOk);
  if (proposals.length) { report.proposals = proposals; report.proposalVersion = 1; }
  emit({ type: 'run.end', detail: outcome });
  report.trace = trace;
  return report;
}

export function nextActionOf(outcome: AgentOutcome, steps: readonly AgentStepRecord[], limit?: AgentReport['limit']): string {
  const ids = (pred: (r: AgentStepRecord) => boolean) => steps.filter(pred).map(r => r.id).join(', ');
  switch (outcome) {
    case 'completed': return '추가 조치가 필요하지 않습니다. 결과를 확인하세요.';
    case 'cancelled': return '완료된 단계 결과는 보존되었습니다. 이 기록으로 재개하면 완료된 단계는 다시 실행하지 않습니다.';
    case 'failed': return steps.some(r => r.errorCode === 'DENIED_BY_USER')
      ? `단계 ${ids(r => r.errorCode === 'DENIED_BY_USER')}는 사용자가 도구 사용을 거부해 실행하지 않았고, 이 단계를 읽는 단계는 막혔습니다. 지시를 고치거나 승인한 뒤 이어서 실행하세요.`
      : `실패한 단계(${ids(r => r.status === 'Failed')})의 오류를 확인하세요. 입력이나 단계 지시를 고친 뒤 재개하면 그 단계와 뒤 단계만 다시 실행합니다.`;
    case 'limit_reached': return `${limit?.message ?? '한도에 도달했습니다.'} 한도를 늘려 재개하면 완료된 단계는 재사용합니다.`;
    case 'needs_input': return `단계 ${ids(r => r.attention?.kind === 'input')}의 질문에 답한 뒤 재개하세요.`;
    case 'needs_approval': return `단계 ${ids(r => r.attention?.kind === 'approval' || r.attention?.kind === 'gate')}의 승인이 필요합니다. 승인한 뒤 재개하세요.`;
    case 'needs_review': return `단계 ${ids(r => r.attention?.kind === 'review')}의 결과에 검토 의견이 남아 있습니다. 결과를 확인하고 그대로 수락하거나 지시를 고쳐 다시 실행하세요.`;
  }
}

const usdText = (v: number) => v === 0 ? '0' : v >= 0.01 ? v.toFixed(3) : v.toPrecision(2);
/** Plain-text summary for the CLI and for logs. */
/**
 * The flags that answer what the run stopped for, to add to a --resume command. Values in quotes are placeholders the user fills in.
 * A limit is raised by the caller, which knows the limit it used.
 */
export function resumeFlags(report: AgentReport): string[] {
  return report.steps.flatMap(s => {
    switch (s.attention?.kind) {
      case 'input': return [`--answer ${s.id}="답변"`];
      case 'approval': return [`--approve-tool ${s.id}=${s.attention.tool}`];
      case 'gate': return [`--approve-gate ${s.id}`];
      case 'review': return s.attention.limit ? [] : [`--accept ${s.id}`];
      default: return [];
    }
  });
}

export function formatReport(report: AgentReport): string {
  const out = [`워크플로 에이전트: ${report.outcome} (${report.productStatus}) / 모델 ${report.usage.modelCalls}회 / 토큰 ${report.usage.tokens}${report.usage.tokensComplete ? '' : ' 이상(일부 사용량 미보고)'}${report.usage.reviewCalls ? ` (모델 검토 ${report.usage.reviewCalls}회·토큰 ${report.usage.reviewTokens ?? 0} 포함)` : ''}${report.usage.usd !== undefined ? ` / 추정 $${usdText(report.usage.usd)}${report.usage.unpricedSteps ? ` (금액 미확인 ${report.usage.unpricedSteps}단계 제외)` : ''}` : ''}`];
  if (report.usage.usd !== undefined && report.usage.priceBasis) out.push(`  비용: ${report.usage.priceBasis}`);
  for (const s of report.steps) {
    const extra = [s.reused ? '재사용' : '', s.partialMissing?.length ? `부분 입력(${s.partialMissing.join(',')} 없음)` : '', s.repairs ? `보완 ${s.repairs}회` : '', s.acceptedWithIssues ? '검토 의견 수락' : '', s.reviewCalls ? `모델 검토 ${s.reviewCalls}회` : '',
      s.skippedBecause ? `${s.skippedBecause} 때문에 건너뜀` : '', s.errorCode ?? ''].filter(Boolean).join(' · ');
    out.push(`  ${s.status.padEnd(9)} ${s.id}${extra ? `  (${extra})` : ''}`);
    if (s.usd !== undefined && (s.usd !== null || s.inputTokens !== undefined))
      out.push(`      비용: ${s.inputTokens !== undefined ? `입력 ${s.inputTokens}·출력 ${s.outputTokens ?? 0}토큰 · ` : ''}${s.usd === null ? (s.tokensComplete === false ? '금액 미확인(사용량 없음)' : '금액 미확인(단가 없음)') : `$${usdText(s.usd)}`}`);
    if (s.attention?.kind === 'input') for (const q of s.attention.questions) out.push(`      질문: ${q}`);
    if (s.attention?.kind === 'approval') out.push(`      승인 요청: ${s.attention.tool} (위험도 ${s.attention.risk})`);
    if (s.attention?.kind === 'review') for (const i of s.attention.issues) out.push(`      검토 의견: ${i.message}`);
    if (s.attention?.kind === 'gate' && s.attention.inputs?.length) {
      out.push('      승인하면 이 단계가 읽을 입력:');
      for (const i of s.attention.inputs) {
        const flat = i.preview.replace(/\s+/g, ' ').trim();
        out.push(`        ${i.port} ← ${i.from}: ${flat || '(비어 있음)'}${i.length > [...i.preview].length ? ` … (앞 ${[...i.preview].length}자, 전체 ${i.length}자)` : ''}`);
      }
    }
    if (s.failure) out.push(`      원인(${s.failure.category}${s.failure.retryable ? ', 재시도 가능' : ''}): ${s.failure.userMessage}`);
    else if (s.error) out.push(`      오류: ${s.error}`);
    // Step warnings (fallback model, skipped or failed model review, repeated issue) were only in the JSON report.
    // An empty final result is already said once below as a result warning.
    for (const w of new Set(s.warnings ?? []))
      if (!(w.startsWith('EMPTY_RESULT') && report.resultWarnings?.some(r => r.stepId === s.id))) out.push(`      주의: ${w}`);
    for (const a of s.attemptLog) if (a.issueMessages?.length) out.push(`      반려 #${a.sequence}: ${a.issueMessages.join(' / ')}`);
    const lastRanking = s.attemptLog.at(-1)?.excerptRanking?.rerank;
    if (lastRanking && lastRanking.status !== 'used') out.push(`      발췌: 리랭커를 쓰지 못해 단어 겹침으로만 골랐습니다(${lastRanking.reason ?? lastRanking.status}).`);
    if (s.attemptLog.length > 1) out.push(`      시도: ${s.attemptLog.map(a => `#${a.sequence} ${a.kind === 'repair' ? '보완 ' : ''}${a.status}${a.errorCode ? `(${a.errorCode})` : ''}`).join(' → ')}`);
  }
  for (const f of report.finalOutputs) out.push(`\n--- 결과: ${f.stepId} ---\n${f.output}`);
  // A step stopped with review issues: the user decides on --accept from this text, so it is shown here, not only in the JSON.
  for (const s of report.steps) if (s.attention?.kind === 'review' && s.output !== undefined)
    out.push(`\n--- 검토 의견이 남은 결과: ${s.id} (그대로 쓰려면 --accept ${s.id}) ---\n${s.output}`);
  out.push(`\n다음 조치: ${report.nextAction}`);
  for (const w of report.resultWarnings ?? []) out.push(`주의(${w.code}, ${w.stepId}): ${w.message}`);
  if (report.proposals?.length) { out.push('워크플로 변경 제안(적용 전 승인·검증 필요):'); for (const p of report.proposals) out.push(`  - ${p.stepId ? `[${p.stepId}] ` : ''}${p.reason} → ${p.suggestion}`); }
  return out.join('\n');
}

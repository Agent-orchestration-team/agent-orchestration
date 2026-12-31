import { z } from 'zod';
import { stepOutput } from './schema.js';
import { modelFailure, stopFailure } from './errors.js';
import { decodeStructured, wireOf } from '../providers/structured.js';
import { ProviderError, type OutputFormat } from '../types.js';
import type { WorkflowNode } from '../generator/schema.js';
import { buildStepContext, STEP_CONTEXT_CHARS, type ContextSources, type StepContext, type StepRevision } from './context.js';
import type { IntentChanges } from './request-updates.js';
import { answerText, type OnUsage, type StepAnswer } from './usage.js';

/** Calls the model with one prompt. `output` is the answer format to request: its name and JSON Schema. */
export type StepCall = (prompt: string, signal: AbortSignal, output?: OutputFormat) => Promise<StepAnswer>;
// The prompt itself is built by the Context Builder (context.ts, KAN-15).
export { STEP_CONTEXT_CHARS, type StepRevision };
/**
 * One work step, as the Runtime hands it to the step itself (agent internals 6.1).
 * KAN-29 moved the existing prompt, model call and checks here unchanged; KAN-15/32 own what happens inside.
 */
export interface StepRequest {
  node: Pick<WorkflowNode, 'id' | 'name' | 'task' | 'output_ports'>;
  intent: unknown;
  /** Port name → value, routed by the Runtime from the node's incoming edges. */
  inputs: Record<string, string>;
  /** Set when this node is re-run for an automatic revision. */
  revision: StepRevision | null;
  /** Automatic revisions so far in this run. */
  reviewRound: number;
  /** Inputs this step runs without (KAN-49): the step accepts partial input and these sources have no output. */
  missing?: { port: string; source_node: string; reason: 'excluded' | 'blocked' | 'rejected' }[];
  /** Some of those inputs are missing because the person rejected a step (KAN-72): the source itself, or one behind a blocked source. */
  rejection?: boolean;
  /** What an edited plan changed since the first one (KAN-103). */
  requestUpdates?: IntentChanges | undefined;
  limits: {
    /** Whole step prompt limit. */
    contextChars: number;
    /** Target characters per output port, from the downstream fan-in. */
    outputChars: Record<string, number>;
  };
  /** Where each input came from; used only to explain a CONTEXT_LIMIT failure. */
  sources?: ContextSources;
  signal: AbortSignal;
  /** Runs after the prompt is checked and before the model is called (the Runtime saves and reports Running). Errors propagate. */
  beforeCall?: () => Promise<void>;
  /** The tokens of the model call, once it answered or failed (KAN-106). Not called when the caller has none to pass on. */
  onUsage?: OnUsage;
}
export type StepPhase = 'input_routing' | 'model_call' | 'json_parse' | 'output_validation';
export type StepResult =
  | { ok: true; outputs: Record<string, string>; verdict: 'pass' | 'needs_revision' | null; issues: string[] }
  | { ok: false; code: string; message: string; phase: StepPhase; fields: string[]; cause: unknown;
      /** Worth one more attempt: rate limit or server error (API_HTTP_429, API_HTTP_5xx). Output contract failures never are. */
      retryable: boolean;
      /** The wait the server asked for before another attempt; null when it gave none or the failure is not retryable. */
      retryAfterMs: number | null };
/** Retryable by the current error codes; KAN-17 may replace this with the provider's own classification. */
export const isRetryable = (code: string) => /^API_HTTP_(429|5\d\d)$/.test(code);

/** Run-level error codes that may be stored as-is. Anything else becomes EXECUTION_INPUT_INVALID. */
const STORED_CODES = ['INVALID_WORKFLOW', 'TEXT_PORTS_ONLY', 'TOOLS_NOT_SUPPORTED', 'UNKNOWN_INPUT', 'MISSING_INPUT', 'DEPENDENCY_ERROR', 'MISSING_STEP_INPUT', 'CONTEXT_LIMIT'];
/** The stored error for a failure at `phase`. Never keeps provider messages or raw responses. */
export function failureOf(e: unknown, phase: string): { code: string; message: string; fields: string[] } {
  let message = '실행 입력과 워크플로우 연결을 확인하세요.';
  let code = e instanceof Error && STORED_CODES.includes(e.message) ? e.message : 'EXECUTION_INPUT_INVALID';
  if (phase === 'model_call') {
    const failure = modelFailure(e); code = failure.code; message = failure.message;
  } else if (phase === 'json_parse') {
    code = 'MODEL_INVALID_JSON'; message = 'AI 응답이 JSON 형식이 아닙니다. 실행 결과를 저장하지 않았습니다.';
  } else if (phase === 'output_validation') {
    code = 'MODEL_OUTPUT_SCHEMA_INVALID'; message = 'AI 응답의 출력 포트·자료형·검토 상태가 실행 계약과 다릅니다.';
  }
  if (code === 'CONTEXT_LIMIT') message = '단계 입력과 작업 지시가 전체 문맥 한도(40,000자)를 초과했습니다.';
  // Over the context limit: the current length, and the longest parts first so the person knows which input to shorten.
  if (e instanceof ContextLimitError) message += ` 현재 ${e.context.chars.toLocaleString('en-US')}자입니다. 긴 입력부터 줄이세요.`;
  const fields = e instanceof StepOutputError ? e.fields
    : e instanceof z.ZodError ? e.issues.map(i => `${i.path.join('.')}: ${i.code}`)
    : e instanceof ContextLimitError ? e.context.parts.map(p => `${p.part}${p.source ? ` ← ${p.source}` : ''}: ${p.chars}자`) : [];
  return { code, message, fields: fields.slice(0, 10) };
}
class HookError { constructor(readonly cause: unknown) {} }
class ContextLimitError extends Error {
  constructor(readonly context: Extract<StepContext, { ok: false }>) { super('CONTEXT_LIMIT'); }
}
/** The answer was not JSON, or broke the step's output contract. `fields` holds paths and issue codes, never model text. */
class StepOutputError extends Error {
  constructor(readonly code: 'MODEL_INVALID_JSON' | 'MODEL_OUTPUT_SCHEMA_INVALID', readonly fields: string[]) { super(code); }
}

/**
 * The step prompt from the Context Builder, without a model call (KAN-64: an approval point checks it before it waits).
 * Throws ContextLimitError (CONTEXT_LIMIT) when it exceeds the whole-prompt limit. runStep uses it too, so both agree.
 */
export function stepPrompt(request: Omit<StepRequest, 'signal' | 'beforeCall'>): string {
  const { node, intent, inputs, revision, reviewRound, missing, rejection, requestUpdates, limits, sources } = request;
  const context = buildStepContext({ node, intent, inputs, revision: revision?.node_id === node.id ? revision : null,
    reviewRound, requestUpdates, outputChars: limits.outputChars, ...(missing?.length ? { missing, ...(rejection ? { rejection } : {}) } : {}),
    ...(sources ? { sources } : {}) }, limits.contextChars);
  if (!context.ok) throw new ContextLimitError(context);
  return context.prompt;
}

/** One attempt of one work step: build the prompt, call the model, check the answer. */
export async function runStep(request: StepRequest, call: StepCall): Promise<StepResult> {
  const { node: n, signal } = request;
  let phase: StepPhase = 'input_routing';
  try {
    const isReview = n.task!.kind === 'final_review';
    // One definition: requested from the model and checked against its reply (KAN-16).
    const output = stepOutput(n.output_ports, isReview);
    const prompt = stepPrompt(request);
    try { await request.beforeCall?.(); } catch (cause) { throw new HookError(cause); }
    signal.throwIfAborted();
    phase = 'model_call';
    const raw = await answerText(() => call(prompt, signal, wireOf(output)), request.onUsage);
    signal.throwIfAborted();
    phase = 'json_parse';
    const decoded = decodeStructured(raw, output);
    if (!decoded.ok) {
      if (decoded.code === 'MODEL_OUTPUT_SCHEMA_INVALID') phase = 'output_validation';
      throw new StepOutputError(decoded.code, decoded.fields);
    }
    const answer = decoded.value;
    return { ok: true, outputs: answer.outputs, verdict: answer.verdict, issues: answer.issues };
  } catch (e) {
    if (e instanceof HookError) throw e.cause;
    // A stopped step reports the cancellation itself, never a connection error, and is never retried (KAN-32 review).
    if (signal.aborted) return { ok: false, ...stopFailure(signal), phase, fields: [], cause: e, retryable: false, retryAfterMs: null };
    const failure = failureOf(e, phase);
    const retryable = phase === 'model_call' && isRetryable(failure.code);
    return { ok: false, ...failure, phase, cause: e, retryable, retryAfterMs: retryable && e instanceof ProviderError ? e.retryAfterMs : null };
  }
}

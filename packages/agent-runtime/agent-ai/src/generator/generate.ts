import { z } from 'zod';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { GeneratorRequestSchema, type DraftResponse, type GeneratorRequest } from './schema.js';
import { validateDraft, type Validation, type Issue } from './validate.js';
import { buildContext, PROMPT_VERSION, SYSTEM_PROMPT } from './prompt.js';
import { compactInputPorts, fillInputPortsFromEdges, localRepair } from './local-repair.js';
import { GenerationError, type GenerationProvider, type Usage } from './provider.js';
export const LimitsSchema = z.object({
  maxRepairs: z.number().int().min(0).max(5).default(2),
  maxApiRetries: z.number().int().min(0).max(3).default(1),
  // A large draft (a five-stage pattern, near 16k output tokens) can take over a minute in one request. A per-request
  // cap far below the total only cut those off and resent them from scratch, paying for both.
  totalTimeoutMs: z.number().int().min(1).max(600_000).default(180_000),
  requestTimeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
  maxOutputTokens: z.number().int().min(512).max(32000).default(8192),
  maxContextChars: z.number().int().min(100).max(200_000).default(60000),
  retryDelayMs: z.number().int().min(0).max(10000).default(500),
}).strict();
export type Limits = z.infer<typeof LimitsSchema>;
export interface GenerationRecord {
  revision_changes?: string[];
  run_id: string; started_at: string; duration_ms: number;
  schema_version: '0.1'; prompt_version: string; model: string; mode: GenerationProvider['mode']; limits: Limits;
  request: GeneratorRequest;
  outcome: 'draft' | 'needs_clarification' | 'failed'; response: DraftResponse | null;
  validation: Validation | null; human_review_required: boolean;
  error: { code: string; message: string } | null;
  stats: { model_calls: number; api_retries: number; repairs: number; local_repairs?: number; usage: Usage; usage_complete: boolean };
  attempts: { version: number; candidate: unknown; validation: Validation; changes: string[]; response_id: string | null; local_repair?: string[]; filled_input_ports?: string[] }[];
}
function changes(previous: unknown, next: unknown, path = '$', result: string[] = []): string[] {
  if (JSON.stringify(previous) === JSON.stringify(next)) return result;
  if (result.length >= 100) return result;
  if (previous && next && typeof previous === 'object' && typeof next === 'object') {
    for (const key of new Set([...Object.keys(previous), ...Object.keys(next)]))
      changes((previous as Record<string, unknown>)[key], (next as Record<string, unknown>)[key], `${path}.${key}`, result);
  } else result.push(path);
  return result;
}
export async function generateWorkflow(raw: unknown, provider: GenerationProvider, options: Partial<Limits> = {}, signal?: AbortSignal): Promise<GenerationRecord> {
  const request = GeneratorRequestSchema.parse(raw), limits = LimitsSchema.parse(options);
  const start = Date.now(), deadline = AbortSignal.timeout(limits.totalTimeoutMs);
  const combined = signal ? AbortSignal.any([deadline, signal]) : deadline;
  const record: GenerationRecord = {
    run_id: randomUUID(), started_at: new Date(start).toISOString(), duration_ms: 0,
    schema_version: '0.1', prompt_version: request.pattern ? `${PROMPT_VERSION}/${request.pattern.id}-v${request.pattern.version}` : PROMPT_VERSION, model: provider.model, mode: provider.mode, limits, request,
    outcome: 'failed', response: null, validation: null, human_review_required: false, error: null,
    stats: { model_calls: 0, api_retries: 0, repairs: 0, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 }, usage_complete: true }, attempts: [],
  };
  let locked: DraftResponse['intent'] | null = request.draft_revision ? structuredClone(request.draft_revision.previous_draft.intent) : null;
  if (locked) locked.requirements = [...new Set([...locked.requirements, ...request.confirmed_requirements])];
  const account = (usage: Usage | null) => {
    if (!usage) record.stats.usage_complete = false;
    else for (const k of ['input_tokens', 'output_tokens', 'total_tokens'] as const) record.stats.usage[k] += usage[k];
  };
  try {
    for (let version = 0; version <= limits.maxRepairs; version++) {
      combined.throwIfAborted();
      record.stats.repairs = version;
      const previous = record.attempts.at(-1);
      const context = buildContext(request, previous ? { previous_candidate: compactInputPorts(previous.candidate), validation_errors: previous.validation.errors, locked_intent: locked } : undefined);
      if (context.length > limits.maxContextChars) throw new GenerationError('CONTEXT_LIMIT', '입력과 보정 문맥의 길이 한도를 초과했습니다. 자료 또는 요청을 줄이세요.');
      let reply;
      let empties = 0;
      while (true) {
        combined.throwIfAborted();
        record.stats.model_calls++;
        try {
          reply = await provider.generate({ system: SYSTEM_PROMPT, context, maxOutputTokens: limits.maxOutputTokens, signal: combined, timeoutMs: limits.requestTimeoutMs });
          account(reply.usage); break;
        } catch (e) {
          account(e instanceof GenerationError ? e.usage : null);
          if (combined.aborted || !(e instanceof GenerationError)) throw e;
          // A reply that finished normally with no text: the same request again, as steps do (runModel). Counted in model
          // calls, not API retries. Refusals and cut-off replies are other codes and are never resent.
          if (e.code === 'EMPTY_RESPONSE') {
            if (empties < (provider.emptyRetries ?? 0)) { empties++; continue; }
            if (empties) throw new GenerationError(e.code, `${e.message} 같은 요청을 ${empties + 1}번 보냈고 모두 비었습니다.`, false, e.usage);
            throw e;
          }
          if (!e.retryable || record.stats.api_retries >= limits.maxApiRetries) throw e;
          // A request that timed out is resent only when a full request still fits before the overall deadline.
          if (e.code === 'API_TIMEOUT' && limits.totalTimeoutMs - (Date.now() - start) < limits.requestTimeoutMs) throw e;
          record.stats.api_retries++;
          await delay(limits.retryDelayMs * record.stats.api_retries, undefined, { signal: combined });
        }
      }
      combined.throwIfAborted();
      // Compact format: input ports declared only by edges are filled in before anything else looks at the draft.
      const filled = fillInputPortsFromEdges(reply.value);
      reply = { ...reply, value: filled.value };
      let checked = validateDraft(reply.value, request);
      let local: string[] | undefined;
      if (!checked.validation.passed) {
        // Apply the deterministic repairs when that alone makes the draft valid; keep the model's attempt on record.
        const fixed = localRepair(reply.value);
        const rechecked = fixed.changes.length ? validateDraft(fixed.value, request) : null;
        if (rechecked?.validation.passed) {
          record.attempts.push({ version, candidate: reply.value, validation: checked.validation, changes: previous ? changes(previous.candidate, reply.value) : [], response_id: reply.response_id });
          record.stats.local_repairs = (record.stats.local_repairs ?? 0) + 1;
          checked = rechecked;
          reply = { ...reply, value: fixed.value, response_id: null };
          local = fixed.changes;
        }
      }
      if (checked.response?.status === 'draft') {
        if (locked) {
          const after = checked.response.intent;
          const extra: Issue[] = [];
          if ((locked.goal.trim() && after.goal !== locked.goal) || (locked.deliverable.trim() && after.deliverable !== locked.deliverable) || JSON.stringify([...after.requirements].sort()) !== JSON.stringify([...locked.requirements].sort()))
            extra.push({ code: 'INTENT_CHANGED_DURING_REPAIR', node_id: null, path: 'intent', message: '보정 중 목적·산출물·필수 조건을 바꿀 수 없습니다. 기존 intent를 복구하거나 사용자에게 질문하세요.' });
          checked.validation.errors.push(...extra); checked.validation.passed = checked.validation.errors.length === 0;
          // Missing values may be completed; previously stated values remain locked.
          if (!locked.goal.trim()) locked.goal = after.goal;
          if (!locked.deliverable.trim()) locked.deliverable = after.deliverable;
        } else {
          locked = structuredClone(checked.response.intent);
          // A dropped user constraint must remain repairable, never frozen as absent.
          locked.requirements = [...new Set([...locked.requirements, ...request.confirmed_requirements])];
        }
      }
      record.attempts.push({ version, candidate: reply.value, validation: checked.validation, changes: local ? local.map(p => `local:${p}`) : previous ? changes(previous.candidate, reply.value) : [], response_id: reply.response_id, ...(local ? { local_repair: local } : {}), ...(filled.filled.length ? { filled_input_ports: filled.filled } : {}) });
      record.response = checked.response; record.validation = checked.validation;
      if (checked.validation.passed && checked.response) {
        record.outcome = checked.response.status;
        record.human_review_required = checked.response.status === 'draft';
        return record;
      }
    }
    throw new GenerationError('VALIDATION_FAILED', '보정 한도 내에 차단 오류를 해결하지 못했습니다. 마지막 초안과 검증 오류를 확인하세요.');
  } catch (e) {
    const error = combined.aborted
      ? new GenerationError(signal?.aborted ? 'CANCELLED' : 'GENERATION_TIMEOUT', signal?.aborted ? '사용자가 생성을 취소했습니다.' : '전체 생성 시간 한도를 초과했습니다.')
      : e instanceof GenerationError ? e : new GenerationError('GENERATION_ERROR', '생성 처리 중 오류가 발생했습니다.');
    record.error = { code: error.code, message: error.message };
    return record;
  } finally {
    record.duration_ms = Date.now() - start;
    if (request.draft_revision && record.response) record.revision_changes = changes(request.draft_revision.previous_draft, record.response);
  }
}

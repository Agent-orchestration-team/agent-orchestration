import { object } from './http.js';

/**
 * Why a direct provider response did not finish, for the error message: the provider's own reason and the reasoning tokens
 * it reports, so a run log tells an output limit (reasoning ate it) apart from a filter or another stop. The first live run
 * (2026-12-15) could not tell these apart until the FactChat path recorded them.
 */
const short = (v: unknown) => typeof v === 'string' && v ? v.slice(0, 40) : '없음';
const tokens = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? `, 추론 토큰 ${v}` : '';

/** Why a normally finished reply had no text: the finish reason, the output and reasoning tokens, and the reasoning text length. */
export function emptyDetail(finish: unknown, outputTokens: unknown, reasoningTokens: unknown, reasoningText?: unknown): string {
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? String(v) : '모름';
  return `종료 사유 ${short(finish)}, 출력 토큰 ${count(outputTokens)}${tokens(reasoningTokens)}${typeof reasoningText === 'string' ? `, 추론 글 ${reasoningText.length}자` : ''}`;
}
/** OpenAI Responses: status, incomplete_details.reason (for example max_output_tokens) and output_tokens_details.reasoning_tokens. */
export function openaiUnfinished(data: Record<string, unknown>): string {
  const reason = object(data.incomplete_details ?? {}).reason;
  const reasoning = object(object(data.usage ?? {}).output_tokens_details ?? {}).reasoning_tokens;
  return `상태 ${short(data.status)}${reason !== undefined ? `, 사유 ${short(reason)}` : ''}${tokens(reasoning)}`;
}
/** Gemini generateContent: finishReason (for example MAX_TOKENS, SAFETY) and usageMetadata.thoughtsTokenCount. */
export function geminiUnfinished(candidate: Record<string, unknown>, data: Record<string, unknown>): string {
  return `종료 사유 ${short(candidate.finishReason)}${tokens(object(data.usageMetadata ?? {}).thoughtsTokenCount)}`;
}

import { readUsage, type UsageFormat, type UsageObserver, type TokenUsage } from "./usage.js";
import { AgentError } from "../types.js";
export type Transport = typeof fetch;
export const object = (x: unknown): Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
export const array = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
export const text = (x: unknown): string => typeof x === "string" ? x : "";
// 계획 생성(generator/provider.ts)의 응답 한도와 같은 값. 출력 한도(최대 16,384 토큰)의 JSON 응답보다 충분히 크다.
export const MAX_RESPONSE_BYTES = 1_000_000;
const TOO_LARGE = "API 응답 크기 한도(1MB)를 초과했습니다. 출력 한도 설정을 확인하세요.";

// A response that has arrived was billed, so it is read to the end and its usage recorded even after a cancel;
// the transport's own signal still stops a body that is still arriving.
async function readJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new AgentError(TOO_LARGE);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty body");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new AgentError(TOO_LARGE);
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

export type ProviderErrorCode =
  | 'PROVIDER_AUTH' | 'PROVIDER_RATE_LIMIT' | 'PROVIDER_BAD_REQUEST' | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_HTTP' | 'PROVIDER_NETWORK' | 'PROVIDER_TIMEOUT' | 'PROVIDER_RESPONSE' | 'PROVIDER_CANCELLED' | 'PROVIDER_CREDIT';
/** Status codes that a later identical request may succeed on. */
export const RETRYABLE_STATUS: readonly number[] = [408, 429, 500, 502, 503, 504];
/** A provider failure normalized to a code. The message never contains the response body or credentials. */
export class ProviderError extends AgentError {
  constructor(readonly code: ProviderErrorCode, message: string, readonly retryable: boolean, readonly status?: number) { super(message); }
}
/**
 * The account has no credit left (v0.58.44). Waiting does not help, so it is not retried, and another model of the same
 * provider fails the same way. Markers seen in the direct probe of 2026-12-15 and in provider docs:
 *   OpenAI 429 `insufficient_quota` / `credit_balance_exhausted`, Claude 400 "credit balance is too low",
 *   Gemini 402 (prepay balance at zero, Gemini API billing docs). A plain 429 rate limit is not credit exhaustion.
 * Only these status codes are read; the body is matched here and never copied into a message.
 */
export const CREDIT_STATUS: readonly number[] = [400, 402, 429];
const CREDIT_MARKERS = /insufficient_quota|credit_balance_exhausted|credit balance is too low/i;
export const creditExhausted = (status: number, body = '') => status === 402 || ((status === 400 || status === 429) && CREDIT_MARKERS.test(body));
/** Reads at most the first 4,000 characters of an error body, for creditExhausted() only. */
export async function errorBody(response: Response): Promise<string> {
  if (!CREDIT_STATUS.includes(response.status)) { await response.body?.cancel().catch(() => {}); return ''; }
  try { return (await response.text()).slice(0, 4_000); } catch { return ''; }
}
export function providerErrorForStatus(status: number, body = ''): ProviderError {
  const retryable = RETRYABLE_STATUS.includes(status);
  if (creditExhausted(status, body)) return new ProviderError('PROVIDER_CREDIT', `API HTTP ${status}: 공급자 계정의 크레딧(잔액)이 부족합니다. 공급자 콘솔의 결제 페이지에서 충전한 뒤 다시 실행하세요.`, false, status);
  if (status === 401 || status === 403) return new ProviderError('PROVIDER_AUTH', `API HTTP ${status}: API 키와 접근 권한을 확인하세요.`, false, status);
  if (status === 429) return new ProviderError('PROVIDER_RATE_LIMIT', `API HTTP ${status}: 요청 한도 또는 API 사용 잔액을 확인하세요.`, true, status);
  if (status === 400 || status === 404) return new ProviderError('PROVIDER_BAD_REQUEST', `API HTTP ${status}: 모델 ID와 해당 API 지원 여부를 확인하세요.`, false, status);
  return new ProviderError(retryable ? 'PROVIDER_UNAVAILABLE' : 'PROVIDER_HTTP', `API HTTP ${status}: 공급자 서비스 상태를 확인하세요.`, retryable, status);
}

/**
 * Time limits for one model request (env, milliseconds). A thinking model with a large input can take well over a minute,
 * and the old fixed 60 s cut such answers off while they were still being written (live run 2026-12-05, final review).
 *   AGENT_REQUEST_TIMEOUT_MS  whole request without streaming (default 120000)
 *   AGENT_STREAM_TIMEOUT_MS   whole request with streaming (default 300000); a stream that keeps sending is not cut at 120 s
 *   AGENT_STREAM_IDLE_MS      a stream that sends nothing for this long is stopped (default 60000)
 */
const ms = (v: string | undefined, fallback: number) => { const n = Number(v); return Number.isInteger(n) && n >= 10_000 && n <= 600_000 ? n : fallback; };
export const requestTimeoutMs = (env: NodeJS.ProcessEnv = process.env) => ms(env.AGENT_REQUEST_TIMEOUT_MS, 120_000);
export const streamTimeoutMs = (env: NodeJS.ProcessEnv = process.env) => ms(env.AGENT_STREAM_TIMEOUT_MS, 300_000);
export const streamIdleMs = (env: NodeJS.ProcessEnv = process.env) => ms(env.AGENT_STREAM_IDLE_MS, 60_000);
/**
 * Output token limit of one tool request (env AGENT_TOOL_MAX_OUTPUT_TOKENS, 1,024~128,000). OpenAI, Gemini and Claude all count
 * reasoning tokens toward this limit (provider docs, checked 2026-12-15), and OpenAI recommends reserving at least 25,000 for
 * reasoning and output. Research steps used 10,000~25,000 reasoning tokens in the first live run (2026-12-15), so the old fixed
 * 4,096 of direct OpenAI/Gemini tool requests would cut them off. Defaults: direct OpenAI/Gemini 32,768 (temporary value),
 * FactChat and Hub 16,384 (unchanged: not run with a larger value; the Hub's dev key caps output at 24,576). Claude tool requests keep their own 16,000 and ignore this setting.
 */
export function toolOutputTokens(env: NodeJS.ProcessEnv = process.env, backend: 'factchat' | 'direct' | 'hub' = 'direct'): number {
  const n = Number(env.AGENT_TOOL_MAX_OUTPUT_TOKENS);
  return env.AGENT_TOOL_MAX_OUTPUT_TOKENS?.trim() && Number.isInteger(n) && n >= 1_024 && n <= 128_000 ? n : backend !== 'direct' ? 16_384 : 32_768;
}
/** A transport that reads a whole SSE stream before it returns marks itself, so post() gives it the streaming limit. */
export const isStreaming = (t: Transport) => (t as Transport & { streaming?: boolean }).streaming === true;
const seconds = (n: number) => `${Math.round(n / 1000)}초`;

export async function post(url: string, headers: Record<string, string>, body: unknown, transport: Transport, cancellation?: AbortSignal, usageFormat?: UsageFormat, onUsage?: UsageObserver): Promise<Record<string, unknown>> {
  const limit = isStreaming(transport) ? streamTimeoutMs() : requestTimeoutMs();
  const timeout = AbortSignal.timeout(limit);
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  let dispatched = false;
  let usage: TokenUsage | null = null;
  try {
    signal.throwIfAborted();
    dispatched = true;
    let response: Response;
    try {
      response = await transport(url, {
        method: "POST", headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body), signal, redirect: "error",
      });
    } catch (error) {
      if (error instanceof AgentError || signal.aborted) throw error;
      throw new ProviderError('PROVIDER_NETWORK', "네트워크 연결 또는 API 응답 형식을 확인하세요.", true);
    }
    if (!response.ok) throw providerErrorForStatus(response.status, await errorBody(response));
    let data: Record<string, unknown>;
    try { data = object(await readJson(response)); }
    catch (error) {
      // An over-limit body is its own error (MODEL_RESPONSE_TOO_LARGE), not a malformed one.
      if (error instanceof AgentError || signal.aborted) throw error;
      throw new ProviderError('PROVIDER_RESPONSE', "네트워크 연결 또는 API 응답 형식을 확인하세요.", false);
    }
    if (usageFormat && onUsage) usage = readUsage(data, usageFormat);
    return data;
  } catch (error) {
    if (error instanceof AgentError) throw error;
    // 공급자 응답 원문·인증 헤더를 오류 로그에 포함하지 않습니다.
    if (cancellation?.aborted) throw new ProviderError('PROVIDER_CANCELLED', "사용자가 실행을 취소했습니다.", false);
    if (timeout.aborted) throw new ProviderError('PROVIDER_TIMEOUT', `API 요청 제한 시간(${seconds(limit)})을 초과했습니다.`, false);
    throw new ProviderError('PROVIDER_NETWORK', "네트워크 연결 또는 API 응답 형식을 확인하세요.", true);
  } finally {
    if (dispatched) onUsage?.(usage);
  }
}
/**
 * A reply that ended normally but carried no text. Each adapter has already turned refusals, filtering and output limits into
 * errors of their own, so this one is the model stopping early. runModel sends the request once more.
 * gpt-oss-120b on the Hub (2026-12-16, the same request 20 times): 8 replies were empty, all with null content, no reasoning
 * text and 9 to 47 output tokens, and all 8 had a reply shape the 12 good ones did not (other message fields, cached prompt
 * tokens reported). It looks like one of the servers behind the Hub, picked at random, not the request.
 * `detail` (finish reason, output and reasoning tokens) goes into the message so a run log shows which kind of empty it was.
 */
export class EmptyAnswerError extends AgentError {}
export function requireText(value: string, detail?: string): string {
  if (!value.trim()) throw new EmptyAnswerError(`텍스트 답변이 없습니다${detail ? `(${detail})` : ''}. 거부·필터링·출력 한도 또는 모델 지원 범위를 확인하세요.`);
  return value;
}

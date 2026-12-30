import { AgentError, ProviderError, type FinishReason, type Usage } from "../types.js";
export type Transport = typeof fetch;
export const object = (x: unknown): Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
export const array = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
export const text = (x: unknown): string => typeof x === "string" ? x : "";
// 계획 생성(generator/provider.ts)의 응답 한도와 같은 값. 출력 한도(최대 16,384 토큰)의 JSON 응답보다 충분히 크다.
export const MAX_RESPONSE_BYTES = 1_000_000;
const TOO_LARGE = "API 응답 크기 한도(1MB)를 초과했습니다. 출력 한도 설정을 확인하세요.";
const CONNECTION = "네트워크 연결 또는 API 응답 형식을 확인하세요.";

/**
 * `Retry-After` in milliseconds: whole seconds or an HTTP-date (RFC 9110). A past date is 0. Anything else is null, so the
 * caller uses its own delay. The format is checked first because Date.parse also accepts values such as "-5".
 */
export function retryAfterMs(value: string | null, now = Date.now()): number | null {
  const raw = value?.trim() ?? "";
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw)) return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderError("too_large", TOO_LARGE);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty body");
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new ProviderError("too_large", TOO_LARGE);
      chunks.push(part.value);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    try { return JSON.parse(body); } catch { throw new ProviderError("invalid_response", CONNECTION); }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

export async function post(url: string, headers: Record<string, string>, body: unknown, transport: Transport, cancellation?: AbortSignal): Promise<Record<string, unknown>> {
  const timeout = AbortSignal.timeout(60_000);
  const signal = cancellation ? AbortSignal.any([timeout, cancellation]) : timeout;
  try {
    signal.throwIfAborted();
    const response = await transport(url, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body), signal, redirect: "error",
    });
    if (!response.ok) {
      // 본문 취소가 실패해도 원래 HTTP 상태 오류를 유지합니다.
      await response.body?.cancel().catch(() => {});
      const hint = response.status === 401 || response.status === 403 ? "API 키와 접근 권한을 확인하세요."
        : response.status === 429 ? "요청 한도 또는 API 사용 잔액을 확인하세요."
        : response.status === 400 || response.status === 404 ? "모델 ID와 해당 API 지원 여부를 확인하세요."
        : "공급자 서비스 상태를 확인하세요.";
      throw new ProviderError("http", `API HTTP ${response.status}: ${hint}`, {
        status: response.status, retryable: response.status === 408 || response.status === 429 || response.status >= 500,
        retryAfterMs: retryAfterMs(response.headers.get("retry-after")),
      });
    }
    return object(await readJson(response, signal));
  } catch (error) {
    if (error instanceof AgentError) throw error;
    // 공급자 응답 원문·인증 헤더를 오류 로그에 포함하지 않습니다.
    if (cancellation?.aborted) throw new ProviderError("cancelled", "사용자가 실행을 취소했습니다.");
    if (timeout.aborted) throw new ProviderError("timeout", "API 요청 제한 시간(60초)을 초과했습니다.", { retryable: true });
    throw new ProviderError("network", CONNECTION, { retryable: true });
  }
}
export function requireText(value: string, usage: Usage | null = null): string {
  if (!value.trim()) throw new ProviderError("empty", "텍스트 답변이 없습니다. 거부·필터링·출력 한도 또는 모델 지원 범위를 확인하세요.", { usage });
  return value;
}
/** Usage in the common shape, or null when the provider sent no valid counts. */
export function usageOf(input: unknown, output: unknown, total: unknown): Usage | null {
  const count = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  return count(input) && count(output) && count(total) ? { input_tokens: input, output_tokens: output, total_tokens: total } : null;
}
/** Turns an abnormal finish into its coded error. `subject` names the request in the message, e.g. "OpenAI 응답이". `blockKind` is a known filter name. */
export function requireFinish(finish: FinishReason, subject: string, usage: Usage | null, toolsAllowed = false, blockKind: string | null = null): void {
  if (finish === "completed" || (finish === "tool_calls" && toolsAllowed)) return;
  if (finish === "refused") throw new ProviderError("refused", `${subject} 거절되었습니다.`, { usage });
  if (finish === "blocked") throw new ProviderError("blocked", `${subject} 안전 필터에 막혀 거절되었습니다.`, { usage, blockKind });
  throw new ProviderError("incomplete", `${subject} 정상 완료되지 않았습니다. 출력 한도와 모델 지원 여부를 확인하세요.`, { usage });
}

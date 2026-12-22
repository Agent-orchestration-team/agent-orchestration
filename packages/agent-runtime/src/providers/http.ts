import { AgentError } from "../types.js";
export type Transport = typeof fetch;
export const object = (x: unknown): Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : {};
export const array = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
export const text = (x: unknown): string => typeof x === "string" ? x : "";
// 계획 생성(generator/provider.ts)의 응답 한도와 같은 값. 출력 한도(최대 16,384 토큰)의 JSON 응답보다 충분히 크다.
export const MAX_RESPONSE_BYTES = 1_000_000;
const TOO_LARGE = "API 응답 크기 한도(1MB)를 초과했습니다. 출력 한도 설정을 확인하세요.";
// Retry-After (RFC 9110): delta-seconds or HTTP-date. Unparseable values mean "no server wait".
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) {
    const ms = Number(raw) * 1000;
    return Number.isSafeInteger(ms) ? ms : undefined;
  }
  if (!/[a-z]/i.test(raw)) return undefined;
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new AgentError(TOO_LARGE);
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
      if (size > MAX_RESPONSE_BYTES) throw new AgentError(TOO_LARGE);
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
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
      // Message format is matched by execution/errors.ts; the wait travels as a field.
      throw new AgentError(`API HTTP ${response.status}: ${hint}`, parseRetryAfter(response.headers.get("retry-after")));
    }
    return object(await readJson(response, signal));
  } catch (error) {
    if (error instanceof AgentError) throw error;
    // 공급자 응답 원문·인증 헤더를 오류 로그에 포함하지 않습니다.
    throw new AgentError(cancellation?.aborted ? "사용자가 실행을 취소했습니다." : timeout.aborted ? "API 요청 제한 시간(60초)을 초과했습니다." : "네트워크 연결 또는 API 응답 형식을 확인하세요.");
  }
}
export function requireText(value: string): string {
  if (!value.trim()) throw new AgentError("텍스트 답변이 없습니다. 거부·필터링·출력 한도 또는 모델 지원 범위를 확인하세요.");
  return value;
}

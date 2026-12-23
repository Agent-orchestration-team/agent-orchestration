import { AgentError, ProviderError, type ProviderErrorCode } from '../types.js';
import { MAX_RESPONSE_BYTES } from '../providers/http.js';
/** Provider error code → the code and message the screen already knows (agent-internals 4.2, D2·D6). `http` also carries the status. */
const FAILURES: Record<Exclude<ProviderErrorCode, 'http'>, { code: string; message: string }> = {
  config: { code: 'MODEL_CONFIG_ERROR', message: '.env의 공급자·키·모델·Gateway 주소 설정을 확인하세요.' },
  timeout: { code: 'API_TIMEOUT', message: 'API 응답 대기 시간이 60초를 초과했습니다.' },
  // This is not a connection problem. MODEL_ prefix keeps the screen's model-response guidance without a screen change.
  too_large: { code: 'MODEL_RESPONSE_TOO_LARGE', message: `모델 응답이 크기 한도(${MAX_RESPONSE_BYTES / 1_000_000}MB)를 넘었습니다. 연결 문제가 아닙니다. 출력 한도 설정을 확인하거나 요청 범위를 줄이세요.` },
  refused: { code: 'MODEL_REFUSAL', message: '모델이 요청을 거절했습니다.' },
  blocked: { code: 'MODEL_REFUSAL', message: '공급자의 안전 필터가 요청 또는 응답을 막았습니다.' },
  incomplete: { code: 'MODEL_INCOMPLETE', message: '응답이 정상 종료되지 않았습니다. 출력 한도 또는 모델 지원 범위를 확인하세요.' },
  empty: { code: 'MODEL_EMPTY_OUTPUT', message: '모델에서 텍스트 답변을 받지 못했습니다.' },
  unsupported_output: { code: 'STRUCTURED_OUTPUT_UNSUPPORTED', message: '선택한 본사 API 연결은 이 실행의 구조화 출력을 지원하지 않습니다. 학교 Gateway 설정을 사용하세요.' },
  invalid_response: { code: 'MODEL_CONNECTION_ERROR', message: '네트워크 또는 공급자 응답 형식을 확인하세요.' },
  network: { code: 'MODEL_CONNECTION_ERROR', message: '네트워크 또는 공급자 응답 형식을 확인하세요.' },
  cancelled: { code: 'CANCELLED', message: '사용자가 실행을 취소했습니다.' },
};
export function modelFailure(error: unknown): { code: string; message: string } {
  if (!(error instanceof AgentError)) return { code: 'MODEL_CALL_FAILED', message: '모델 호출에 실패했습니다. 연결 상태와 설정을 확인하세요.' };
  // Runtime errors without a provider code (request length, tool protocol) keep the general code.
  if (!(error instanceof ProviderError)) return FAILURES.invalid_response;
  if (error.code === 'blocked' && error.blockKind) return { ...FAILURES.blocked, message: `${FAILURES.blocked.message} (차단: ${error.blockKind})` };
  if (error.code !== 'http') return FAILURES[error.code];
  const status = String(error.status);
  return { code: `API_HTTP_${status}`, message: ['401','403'].includes(status) ? 'API 키와 모델 접근 권한을 확인하세요.' : status === '429' ? '학교 API 잔액 또는 요청 한도를 확인하세요.' : ['400','404'].includes(status) ? '모델 ID와 Chat Completions API 지원 여부를 확인하세요.' : '학교 API 서비스 상태를 확인하세요.' };
}
/**
 * Why a run stopped (KAN-42). The run's time limit aborts with a TimeoutError reason (AbortSignal.timeout, also through
 * AbortSignal.any); anything else is the person's cancellation. Records before KAN-42 hold CANCELLED_OR_TIMEOUT for both.
 */
export function stopFailure(signal: AbortSignal): { code: 'CANCELLED' | 'RUN_TIMEOUT'; message: string } {
  return (signal.reason as { name?: unknown } | undefined)?.name === 'TimeoutError'
    ? { code: 'RUN_TIMEOUT', message: '전체 실행 제한 시간이 지나 중단했습니다.' }
    : { code: 'CANCELLED', message: '사용자가 실행을 취소했습니다.' };
}
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  // Accept exactly one wrapping JSON fence; never extract arbitrary braces from prose.
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
}

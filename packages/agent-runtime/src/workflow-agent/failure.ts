/** Error categories of GitBook 19.4. Detail for developers stays in `error`; `userMessage` says cause, effect and next action. */
export type FailureCategory = 'PROVIDER' | 'TOOL' | 'VALIDATION' | 'PERMISSION' | 'NETWORK' | 'TIMEOUT' | 'PERSISTENCE' | 'RUNTIME' | 'USER_INPUT';
export interface FailureInfo { category: FailureCategory; code: string; retryable: boolean; userMessage: string }

const f = (category: FailureCategory, retryable: boolean, userMessage: string) => ({ category, retryable, userMessage });

const PROVIDER_CODES: Record<string, ReturnType<typeof f>> = {
  PROVIDER_RATE_LIMIT: f('PROVIDER', true, '모델 서비스가 요청을 잠시 제한했습니다. 잠시 후 이어서 실행하면 완료된 단계는 다시 실행하지 않습니다.'),
  PROVIDER_UNAVAILABLE: f('PROVIDER', true, '모델 서비스가 일시적으로 응답하지 않습니다. 잠시 후 이어서 실행하세요.'),
  PROVIDER_NETWORK: f('NETWORK', true, '모델 서비스에 연결하지 못했습니다. 네트워크를 확인한 뒤 이어서 실행하세요.'),
  PROVIDER_TIMEOUT: f('TIMEOUT', true, '모델 응답이 제한 시간 안에 오지 않았습니다. 이어서 실행하거나 단계 제한 시간을 늘리세요.'),
  PROVIDER_AUTH: f('PROVIDER', false, '모델 서비스 인증에 실패했습니다. API 키와 모델 설정을 확인하세요.'),
  PROVIDER_CREDIT: f('PROVIDER', false, '모델 공급자 계정의 크레딧(잔액)이 부족합니다. 공급자 콘솔에서 충전한 뒤 이어서 실행하면 완료된 단계는 다시 실행하지 않습니다.'),
  PROVIDER_BAD_REQUEST: f('PROVIDER', false, '모델 서비스가 요청을 받아들이지 않았습니다. 모델 ID와 단계 설정을 확인하세요.'),
  PROVIDER_RESPONSE: f('PROVIDER', false, '모델 응답을 해석하지 못했습니다. 단계 지시나 출력 정의를 단순하게 고쳐 다시 실행하세요.'),
  PROVIDER_HTTP: f('PROVIDER', false, '모델 서비스가 오류를 반환했습니다. 설정을 확인한 뒤 다시 실행하세요.'),
  PROVIDER_CANCELLED: f('USER_INPUT', false, '실행이 취소되었습니다.'),
};
const CODES: Record<string, ReturnType<typeof f>> = {
  INVALID_OUTPUT: f('VALIDATION', true, '모델 결과가 정해진 출력 형식에 맞지 않았고 자동 보완으로도 고쳐지지 않았습니다. 출력 정의나 지시를 단순하게 고치세요.'),
  INVALID_CITATION: f('VALIDATION', true, '결과의 인용이 원문과 일치하지 않았습니다. 인용 설정이나 자료를 확인하세요.'),
  INSUFFICIENT_EVIDENCE: f('VALIDATION', false, '필요한 근거 자료가 부족합니다. 자료를 더 연결하거나 근거 요구를 줄이세요.'),
  MISSING_INPUT: f('VALIDATION', false, '앞 단계 결과가 없어 이 단계를 실행하지 못했습니다. 앞 단계를 먼저 완료하세요.'),
  INVALID_INPUT: f('VALIDATION', false, '앞 단계 출력의 자료형이 이 단계 입력과 맞지 않습니다. 연결을 확인하세요.'),
  INVALID_STEP: f('VALIDATION', false, '단계 정의가 올바르지 않습니다. 워크플로 정의를 확인하세요.'),
  TOOL_UNAVAILABLE: f('TOOL', false, '단계가 쓰려는 도구를 이 환경에서 쓸 수 없습니다. 호스트의 허용 도구 설정을 확인하세요.'),
  SEARCH_WITH_TOOLS: f('TOOL', false, '학교 게이트웨이(FactChat)에서는 웹 검색과 다른 도구를 한 단계에서 함께 쓸 수 없습니다. 도구를 web_search 하나로 줄이거나 단계를 나누세요.'),
  REQUIRED_TOOL_UNUSED: f('TOOL', true, '필수 도구가 사용되지 않았습니다. 단계 지시에 도구 사용을 분명히 적고 다시 실행하세요.'),
  STEP_TIMEOUT: f('TIMEOUT', true, '단계가 제한 시간 안에 끝나지 않았습니다. 이어서 실행하거나 제한 시간을 늘리세요.'),
  CONTEXT_LIMIT: f('RUNTIME', false, '자료가 모델 입력 한도를 넘었습니다. 자료를 줄이거나 나누어 연결하세요.'),
  CONTEXT_BUDGET: f('RUNTIME', false, '필수 지시와 자료가 토큰 예산에 들어가지 않습니다. 자료를 줄이세요.'),
  MODEL_CALL_LIMIT: f('RUNTIME', false, '단계의 모델 호출 한도에 도달했습니다. 단계 지시를 단순하게 하거나 한도를 늘리세요.'),
  DENIED_BY_USER: f('PERMISSION', false, '사용자가 도구 사용을 거부해 이 단계를 실행하지 않았습니다. 지시를 고치거나 승인한 뒤 이어서 실행하세요.'),
  CANCELLED: f('USER_INPUT', false, '실행이 취소되었습니다. 완료된 단계 결과는 보존되었습니다.'),
  AGENT_INTERNAL: f('RUNTIME', false, '에이전트 내부 오류가 발생했습니다. 다시 실행해도 같으면 개발자에게 알려 주세요.'),
  MODEL_ERROR: f('PROVIDER', false, '모델 호출에 실패했습니다. 설정을 확인하세요.'),
  AGENT_ERROR: f('PROVIDER', false, '도구를 쓰는 모델 호출에 실패했습니다. 설정을 확인하세요.'),
  REVIEW_REJECTED: f('VALIDATION', true, '결과가 자동 검토를 통과하지 못했습니다. 검토 의견을 확인하세요.'),
};

/** Classify a step failure. A normalized provider failure code wins over the step-level code (MODEL_ERROR, AGENT_ERROR). */
export function describeFailure(code: string | undefined, provider?: { code: string; retryable: boolean }): FailureInfo {
  const hit = (provider && PROVIDER_CODES[provider.code]) || (code ? CODES[code] : undefined)
    || f('RUNTIME', false, '단계가 실패했습니다. 오류 내용을 확인하세요.');
  return { category: hit.category, code: provider?.code ?? code ?? 'UNKNOWN', retryable: provider ? provider.retryable && hit.retryable : hit.retryable, userMessage: hit.userMessage };
}

import { AgentError } from '../types.js';
import { MAX_RESPONSE_BYTES } from '../providers/http.js';
export function modelFailure(error: unknown): { code: string; message: string } {
  if (!(error instanceof AgentError)) return { code: 'MODEL_CALL_FAILED', message: '모델 호출에 실패했습니다. 연결 상태와 설정을 확인하세요.' };
  const status = /^API HTTP (\d{3}):/.exec(error.message)?.[1];
  if (status) return { code: `API_HTTP_${status}`, message: ['401','403'].includes(status) ? 'API 키와 모델 접근 권한을 확인하세요.' : status === '429' ? '학교 API 잔액 또는 요청 한도를 확인하세요.' : ['400','404'].includes(status) ? '모델 ID와 Chat Completions API 지원 여부를 확인하세요.' : '학교 API 서비스 상태를 확인하세요.' };
  // providers/http.ts rejects bodies over MAX_RESPONSE_BYTES; this is not a connection problem.
  // MODEL_ prefix keeps the screen's model-response guidance without a screen change.
  if (error.message.includes('응답 크기 한도')) return { code: 'MODEL_RESPONSE_TOO_LARGE', message: `모델 응답이 크기 한도(${MAX_RESPONSE_BYTES / 1_000_000}MB)를 넘었습니다. 연결 문제가 아닙니다. 출력 한도 설정을 확인하거나 요청 범위를 줄이세요.` };
  if (error.message.includes('구조화 실행')) return { code: 'STRUCTURED_OUTPUT_UNSUPPORTED', message: '단계의 출력 형식을 선택한 모델 연결의 구조화 출력으로 옮길 수 없어 호출하지 않았습니다.' };
  if (error.message.includes('60초')) return { code: 'API_TIMEOUT', message: 'API 응답 대기 시간이 60초를 초과했습니다.' };
  // providers/gemini.ts가 알려진 차단 종류만 붙입니다. 코드는 늘리지 않고 진단 문구에만 남깁니다.
  const blocked = /\(차단: ([A-Z_]+)\)$/.exec(error.message)?.[1];
  if (error.message.includes('거절')) return { code: 'MODEL_REFUSAL', message: `모델이 요청을 거절했습니다.${blocked ? ` (차단: ${blocked})` : ''}` };
  if (error.message.includes('정상 완료')) return { code: 'MODEL_INCOMPLETE', message: '응답이 정상 종료되지 않았습니다. 출력 한도 또는 모델 지원 범위를 확인하세요.' };
  // 구조화 응답 검증 실패. execution/run.ts의 json_parse·output_validation 단계와 같은 코드입니다.
  if (error.message.includes('JSON 형식이 아닙니다')) return { code: 'MODEL_INVALID_JSON', message: 'AI 응답이 JSON 형식이 아닙니다. 실행 결과를 저장하지 않았습니다.' };
  if (error.message.includes('요청한 스키마')) return { code: 'MODEL_OUTPUT_SCHEMA_INVALID', message: 'AI 응답의 출력 포트·자료형·검토 상태가 실행 계약과 다릅니다.' };
  if (error.message.includes('텍스트 답변')) return { code: 'MODEL_EMPTY_OUTPUT', message: '모델에서 텍스트 답변을 받지 못했습니다.' };
  if (error.message.includes('.env') || error.message.includes('FACTCHAT_BASE_URL') || error.message.includes('AI_BACKEND')) return { code: 'MODEL_CONFIG_ERROR', message: '.env의 공급자·키·모델·Gateway 주소 설정을 확인하세요.' };
  return { code: 'MODEL_CONNECTION_ERROR', message: '네트워크 또는 공급자 응답 형식을 확인하세요.' };
}
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  // Accept exactly one wrapping JSON fence; never extract arbitrary braces from prose.
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
}

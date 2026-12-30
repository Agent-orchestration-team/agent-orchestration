# Gemini 직접 연결 구조화 출력 검증 (KAN-18)

2026-12-23, Windows 10. 모두 모의 HTTP(`Transport` 주입)로 확인했다. 실제 Gemini API는 호출하지 않았다.

## 기준

요청 필드와 종료 사유는 공식 v1beta 명세(`https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta`)를 2026-12-23에 확인했다. 명세가 `responseSchema`와 `_responseJsonSchema`를 폐기 예정으로 표시하고 `response_format`을 안내하므로 `generationConfig.responseFormat.text`를 쓴다.

## 확인한 것

| 항목 | 결과 |
| --- | --- |
| 구조화 요청 | `mimeType: APPLICATION_JSON`과 단계 스키마 전송. 길이 제한은 `description`으로 이동. 일반 요청 본문은 그대로 |
| 정상 응답 | 문자열 중간에서 나뉜 part도 하나의 JSON으로 합침. 5단계 실행 완료 |
| 형식 위반 | 다른 공급자와 같이 `json_parse`·`output_validation` 단계의 실패로 기록 |
| 옮길 수 없는 스키마 | HTTP 호출 없이 `STRUCTURED_OUTPUT_UNSUPPORTED` |
| 안전 필터 차단 | 일반·구조화·도구 호출 모두 `MODEL_REFUSAL`, 진단 문구에 `(차단: SAFETY)` 등. 명세에 없는 값은 원문을 남기지 않음 |
| 출력 한도 초과 | 세 호출 모두 `MODEL_INCOMPLETE` |
| 그 밖 | 빈 답변, 깨진 응답, HTTP 401·429, 크기 초과가 기존 코드로 분류됨 |

명령: `npm --prefix packages/agent-runtime run check` 통과, `npm --prefix packages/agent-runtime test` 418개 중 417개 통과·1개 건너뜀(Windows에서 제외되는 CLI Ctrl+C 테스트).

2026-12-29, KAN-16(#146)이 들어간 develop(`3c09edb`)을 병합한 작업 트리에서 다시 확인했다. 스키마 변환(`geminiSchema`)은 `src/providers/structured.ts`로 옮겼고 요청 본문은 같다. 타입 검사 통과, Runtime 496개 중 494개 통과·2개 건너뜀(Windows에서 제외되는 테스트).

## 실제 키로 확인할 것

- 고른 모델이 `responseFormat`을 지원하는지.
- 일반 단계의 `verdict`처럼 `null` 타입 하나만 적은 스키마를 받는지.

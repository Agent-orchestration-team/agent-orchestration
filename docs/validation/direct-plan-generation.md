# Claude·Gemini 직접 연결의 계획 생성 검증 (KAN-100)

2026-12-30, Windows 10. 모두 모의 HTTP(`Transport` 주입)와 고정 응답으로 확인했다. **실제 모델 호출은 하지 않았다.**

## 기준

- Claude: [Structured outputs 문서](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules)를 2026-12-30에 확인했다.
- Gemini: 공식 v1beta 명세(`https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta`, revision 20261223)를 확인했다. 키 없이 받는 공개 명세이며 모델 호출이 아니다.

## 확인한 것 (두 연결 모두)

| 항목 | 결과 |
| --- | --- |
| 요청 | 본사 주소와 본사 키만 사용. Claude는 `output_config`, Gemini는 `generationConfig.responseFormat`에 계획 스키마 |
| 정상 응답 | 문자열 중간에서 나뉜 답도 하나의 JSON으로 합쳐 검증 통과, 사용량 기록 |
| 틀린 JSON·스키마 위반·설명으로 옮긴 길이 제한 위반 | `SCHEMA_INVALID`로 보정 요청. 한도까지 틀리면 `VALIDATION_FAILED` |
| 거절·안전 차단 / 끊긴 답 / 빈 답 | `MODEL_REFUSAL` / `INCOMPLETE_RESPONSE` / `EMPTY_RESPONSE`. 끊긴 답은 한 번 다시 부름(KAN-104), 거절과 빈 답은 다시 부르지 않음 |
| HTTP 400·401·429, 깨진 본문 | `HTTP_400`·`HTTP_401`은 한 번, `HTTP_429`는 한 번 재시도. 깨진 본문은 `API_RESPONSE_INVALID`. 원문은 남지 않음 |
| 지원하지 않는 모델, 빠진 키·모델 | 호출 없이 `CONFIG_UNSUPPORTED`, `CONFIG_INVALID` |
| OpenAI 직접·학교 Gateway | 요청 본문과 오류 코드를 고정한 기존 테스트가 그대로 통과 |

명령: `npm --prefix packages/agent-runtime run check` 통과, `npm --prefix packages/agent-runtime test` 549개 중 547개 통과·2개 건너뜀.

## 실제 키로 확인할 것

- Claude가 계획 스키마를 복잡도 한도("Schema is too complex for compilation", HTTP 400)로 거절하지 않는지. 학교 Gateway의 Claude에서는 비슷한 거절이 기록돼 있다.
- 고른 Gemini 모델이 `responseFormat`과 이 스키마 크기를 받는지.
- 요청 제한 60초와 출력 한도 8,192토큰(추론 포함) 안에 계획이 끝까지 나오는지.

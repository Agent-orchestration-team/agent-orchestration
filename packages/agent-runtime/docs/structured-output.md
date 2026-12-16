# Structured Output 틀

모델에 JSON Schema 형식의 답을 요청하는 모든 경로는 `src/providers/structured.ts`를 거친다(KAN-16). 이전에는 계획 생성(`generator/provider.ts`)과 실행 단계(`providers/factchat.ts`·`openai.ts`)가 요청 형식을 각자 만들었고, 본사 Gemini 차단은 `run.ts`에 따로 있었다. 실행 단계에서는 `src/execution/step.ts`의 `runStep`이 정의 하나(`stepOutput`)로 요청 형식을 넘기고 응답을 확인한다.

## 흐름

```
defineStructuredOutput(이름, 검증 스키마(zod), 요청 스키마(JSON Schema))
  → structuredRoute(연결 설정)                  chat_completions | openai_responses | gemini_direct
  → structuredRequestFields(경로, 정의)          공급자 요청 본문에 넣을 필드. 미지원이면 호출 전에 실패
  → 모델 호출
  → decodeStructured(응답 원문, 정의)            같은 정의의 검증 스키마로 확인
```

| 정의 | 이름 | 요청 스키마 | 검증 스키마 |
| --- | --- | --- | --- |
| 계획 생성 `workflowDraftOutput()` | `workflow_draft` | `responseJsonSchema()` | `DraftResponseSchema` |
| 실행 단계 `stepOutput(ports, review)` | `workflow_step` | `stepResponseSchema()` | `stepContract()` |

요청 스키마는 검증 스키마보다 느슨할 수 있다. 예를 들어 실행 단계는 선택 포트도 키를 요구하되 빈 문자열을 허용하고, 일반 작업의 verdict는 로컬에서 null로 바꾼다. 판단은 항상 로컬 검증 스키마가 한다.

## 공급자별 요청 형식

| 경로 | 연결 | 요청 필드 |
| --- | --- | --- |
| `chat_completions` | 학교 Gateway(OpenAI·Gemini·Claude 모델 모두) | `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }` |
| `openai_responses` | OpenAI 본사 Responses API | `text: { format: { type: 'json_schema', name, strict: true, schema } }` |
| `gemini_direct` | Gemini 본사 API | 지원하지 않음. 호출 전에 `StructuredOutputUnsupportedError` |

형식을 지원하지 않는 모델이 HTTP 오류를 돌려줘도 일반 텍스트 요청으로 바꿔 다시 보내지 않는다.

## 오류 코드

| 상황 | 실행 기록 `error` | `diagnostic.phase` |
| --- | --- | --- |
| 공급자가 구조화 요청을 지원하지 않음 | `STRUCTURED_OUTPUT_UNSUPPORTED` | `model_call` |
| 응답이 JSON이 아님(감싼 JSON 코드블록 하나는 허용) | `MODEL_INVALID_JSON` | `json_parse` |
| JSON이지만 검증 스키마 위반 | `MODEL_OUTPUT_SCHEMA_INVALID` | `output_validation` |

모두 기존 코드라 화면(`apps/desktop/src/domain/run.ts`)과 Rust는 바꾸지 않았다. 형식 위반의 `diagnostic.fields`에는 경로와 위반 종류(`outputs.report: too_small`)만 남고 모델 원문은 남지 않는다.

계획 생성은 응답을 실패로 끝내지 않고 보정 루프로 넘긴다. JSON이 아니거나 스키마를 어기면 `validate.ts`가 같은 `DraftResponseSchema`로 `SCHEMA_INVALID`를 기록하고 다시 생성한다. 이 동작은 바꾸지 않았다.

## 본사 Gemini 경로: 지금처럼 명시적으로 실패

결정: 본사 Gemini API(`AI_BACKEND=direct`, `gemini`)의 구조화 요청은 계속 호출 전에 `STRUCTURED_OUTPUT_UNSUPPORTED`로 실패시킨다. 일반 텍스트 요청은 그대로 지원한다.

근거:

1. 학교 Gateway로 Gemini 모델을 쓰면 다른 공급자와 같은 `response_format` 형식으로 이미 구조화 실행이 된다. 제품의 기본 연결도 Gateway다.
2. 본사 Gemini API의 JSON 출력 설정은 요청 필드와 지원하는 스키마 키워드가 OpenAI 형식과 다르다. 지금 스키마(`additionalProperties: false`, `strict`)가 그대로 지켜지는지 확인하지 않고 붙이면, 형식은 통과해도 의미가 달라질 수 있다.
3. 이 작업 환경에서는 Gemini 본사 키로 Live 확인을 할 수 없다. 확인하지 않은 경로를 지원한다고 표시하지 않는다.
4. 실패 위치는 `structuredRequestFields('gemini_direct')` 하나다. 나중에 지원하려면 이 분기에 요청 형식을 넣고 Live로 확인하면 된다.

계획 생성은 이전처럼 Gateway가 아닌 Gemini·Claude 연결을 `CONFIG_UNSUPPORTED`로 막는다(`createGenerationProvider`).

## 하지 않은 것

- Claude 모델용 스키마 키워드 조정(`minLength`·`maxLength` 등 제거)은 넣지 않았다. 닫힌 KAN-14 브랜치의 `agent-ai/src/providers/schema-compat.ts`가 참고 구현이며, Gateway의 Claude 모델이 지금 스키마를 거부하는지는 Live로 확인하지 않았다.
- 실제 모델(Live) 호출은 하지 않았다. 모의 HTTP 응답으로만 확인했다.

## 검증

`tests/structured-output.test.ts`(10개): 경로별 요청 형식, 경로 선택, 이름 검사, JSON 구문 오류·형식 위반 구분과 원문 미노출, 실행 단계 정의(선택 포트·verdict), 계획 생성 정의, 계획 생성과 실행 단계의 요청 본문 일치(Gateway·OpenAI 본사 모의 HTTP), 본사 Gemini 호출 전 차단과 일반 요청 유지, 실행 기록의 오류 코드와 phase. 기존 `tests/execution-schema.test.ts`는 새 호출 인자(`structured: { name, schema }`)로 고쳤다.

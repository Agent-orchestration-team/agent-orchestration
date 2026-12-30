# Structured Output 틀

모델에 JSON Schema 형식의 답을 요청하는 모든 경로는 `src/providers/structured.ts`를 거친다(KAN-16). 이전에는 계획 생성(`generator/provider.ts`)과 실행 단계(`providers/factchat.ts`·`openai.ts`)가 요청 형식을 각자 만들었고, 본사 Gemini 차단은 `run.ts`에 따로 있었다. 요청 계약은 `types.ts`의 `ModelRequest.output{name, schema}`(KAN-17) 하나이고, 계획 생성도 실행 단계와 같은 Adapter(`providers/adapter.ts`의 `adapterFor`)로 호출한다. 연결마다 스키마를 요청하는 방식(strict·relaxed·prompt)도 이 모듈의 표 하나가 정한다.

## 흐름

```
defineStructuredOutput(이름, 검증 스키마(zod), 요청 스키마(JSON Schema))
  → structuredSupport(연결 설정)            연결별 요청 필드와 방식. 미지원이면 null
  → outputFields(연결, output)              Adapter가 요청 본문에 넣을 필드(structuredRequestFields). relaxed는 relaxedSchema(본사 Gemini는 geminiSchema)를 거친다.
                                           미지원이면 호출 전에 ProviderError('unsupported_output')
    structuredInstruction(요청)              prompt 방식만: 시스템 지시에 붙일 출력 형식과 스키마
  → 모델 호출
  → decodeStructured(응답 원문, 정의)        같은 정의의 검증 스키마로 확인(계획 생성은 보정 루프의 validate.ts)
```

| 정의 | 이름 | 요청 스키마 | 검증 스키마 |
| --- | --- | --- | --- |
| 계획 생성 `workflowDraftOutput()` | `workflow_draft` | `responseJsonSchema()` | `GeneratedDraftSchema` |
| 실행 단계 `stepOutput(ports, review)` | `workflow_step` | `stepResponseSchema()` | `stepContract()` |

실행 단계의 정의는 `stepOutput`(`src/execution/schema.ts`)이 출력 포트와 검토 여부로 만든다. 단계 하나를 실행하는 `runStep`(`src/execution/step.ts`)은 그 정의로 요청하고 같은 정의로 응답을 검증한다.

요청 스키마는 검증 스키마보다 느슨할 수 있다. 실행 단계는 선택 포트도 키를 요구하되 빈 문자열을 허용하고, 일반 작업의 verdict는 로컬에서 null로 바꾼다. 최종 검토에는 의견 자리 `review_notes`를 요구하지만 로컬은 없어도 받고 값을 쓰지 않는다(KAN-105, [최종 결과 고르기](final-output.md)). 계획 생성은 승인 표시 두 필드(`hitl_policy`·`hitl_reason`)를 모두 요구하고, 로컬은 `hitl_reason`의 `null`을 받아 필드를 뺀 계획으로 읽는다(KAN-75). `hitl_policy`가 빠진 응답은 로컬에서도 거부한다. 저장한 계획은 `DraftResponseSchema`로 읽고, 이 스키마는 표시가 없는 옛 계획도 받는다. relaxed 방식은 글자 수·범위·개수 제한을 요청에서만 설명으로 옮긴다. 판단은 항상 로컬 검증 스키마가 하므로 옮긴 제약도 그대로 검사한다.

## 요청 방식

| 방식 | 공급자 쪽 강제 | 요청 |
| --- | --- | --- |
| `strict` | 있음 | 정의한 스키마 그대로 |
| `relaxed` | 있음 | `relaxedSchema()`: `minLength`·`maxLength`·`minimum`·`maximum`·`exclusiveMinimum`·`exclusiveMaximum`·`multipleOf`·`maxItems`·`uniqueItems`와 0·1이 아닌 `minItems`를 그 자리의 `description`으로 옮긴다(예: `{minLength: 1, maxLength: 20000}`). `pattern`은 그대로 둔다. `properties`·`$defs`의 키는 이름이라 건드리지 않는다. 옮길 수 없는 스키마(`oneOf`, 외부 `$ref` 등)는 호출 전에 `unsupported_output`으로 실패한다. 학교 Gateway의 Claude와 Claude 본사가 같은 함수를 쓴다(KAN-17의 `anthropicSchema`를 합침) |
| `prompt` | 없음 | 요청 본문에 스키마 필드를 넣지 않는다. 시스템 지시 끝에 출력 형식 안내와 정의한 스키마 전체(제약 포함)를 붙이고, 응답은 첫 완결 JSON 객체를 꺼내(`parseLooseModelJson`) 로컬 검증한다 |

요청 필드는 학교 Gateway가 `response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } }`, OpenAI 본사 Responses API가 `text: { format: { type: 'json_schema', name, strict: true, schema } }`, Claude 본사 Messages API가 `output_config: { format: { type: 'json_schema', schema } }`, Gemini 본사 generateContent API가 `generationConfig: { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema } } }`다(뒤의 둘은 이름·strict 필드 없음).

## 연결별 지원 표(`structuredSupport`)

| 연결 | 실행 단계 | 계획 생성 | 근거 |
| --- | --- | --- | --- |
| 학교 Gateway · OpenAI | strict | strict | 기존 동작. 모의 HTTP로 확인 |
| 학교 Gateway · Gemini | strict | strict | 기존 동작. 모의 HTTP로 확인 |
| 학교 Gateway · Claude | relaxed | prompt | 아래 "Claude" 참고 |
| OpenAI 본사 | strict | strict | 기존 동작 |
| Gemini 본사 | relaxed | relaxed | KAN-100. 모의 HTTP로만 확인. 아래 "본사 Gemini의 요청 형식" 참고 |
| Claude 본사 | relaxed | relaxed | 실행은 KAN-17, 계획 생성은 KAN-100. 모의 HTTP로만 확인 |

형식을 지원하지 않는 모델이 HTTP 오류를 돌려줘도 일반 텍스트 요청으로 바꿔 다시 보내지 않는다. prompt 방식은 오류 뒤 바꾸는 대체 경로가 아니라 표에 정한 연결의 방식이다. 계획 생성 CLI는 prompt 방식일 때 `[LIVE]` 안내에 "(출력 형식: 프롬프트 지정 + 로컬 검증)"을 붙인다.

### Claude: 실행 단계 relaxed, 계획 생성 prompt

학교 Gateway의 Claude로 계획을 만들 때 쓰는 prompt 방식은 [D5](../../../docs/architecture/agent-internals.md)("일반 텍스트 요청으로 바꾸지 않고 호출 전에 실패")의 **승인된 예외**다(총괄 승인 2026-12-23). 이 경우에만 스키마를 시스템 지시에 적어 보내고, 같은 로컬 검증과 보정을 거친다. 실행 단계와 다른 연결은 D5 그대로다.

근거:

1. Anthropic 문서(Structured outputs, "JSON Schema limitations")는 숫자 범위(`minimum`·`maximum`·`multipleOf`), 문자열 길이(`minLength`·`maxLength`), `minItems` 0·1 밖의 배열 제약을 지원하지 않으며 쓰면 400 오류라고 적는다. `pattern`은 단순한 정규식만 지원한다.
2. 우리 스키마에는 이 키워드가 있다. 실행 단계: `minLength`·`maxLength`·`maxItems`. 계획 생성: `minLength` 17개, `maxLength` 19개, `pattern` 11개, `maxItems` 14개, `minItems: 4`.
3. 닫힌 KAN-14 브랜치(v0.58)의 CHANGELOG에 같은 관찰이 있다. v0.46.1은 "생성기가 Claude에서 HTTP 400으로 실패하던 문제"를 고치려고 학교 Gateway·direct 모두 Claude에 보내는 스키마에서 이 키워드를 뺐다. 이어 v0.46.2는 키워드를 뺀 뒤에도 학교 Gateway의 Claude가 생성기 스키마를 "compiled grammar is too large"(HTTP 400)로 거절해, Claude 계획 생성을 프롬프트 지정 + 로컬 검증·보정으로 바꿨다. v0.58의 생성기 스키마는 지금 스키마와 port 종류 하나(`url`)만 다르고, v0.58도 Claude 생성 기본값을 prompt로 두었다.
4. relaxed로 보내는 계획 스키마는 Anthropic의 명시 한도 안이다(선택 항목 0개/24, 유니온 항목 6개/16). 그래도 거절된 원인은 문서에 수치가 없는 내부 문법 크기 한도라 로컬에서 판단할 수 없다. 그래서 계획 생성은 prompt로 둔다. 실행 단계 스키마는 작아서(선택 0, 유니온 0, 수백 자) relaxed로 공급자 강제를 유지한다.
5. 앱 설정 화면이 "FactChat Gateway(OpenAI·Gemini·Claude)" 지원을 안내하므로, 이 연결이 기존 동작대로 400으로 실패하면 안내한 설정이 동작하지 않는다.

prompt 방식의 응답 처리: 계획 생성은 원래 응답을 실패로 끝내지 않고 보정 루프로 넘긴다. `parseLooseModelJson`은 그대로 JSON이면 그대로, 코드 블록이나 설명 문장이 붙으면 첫 완결 객체를 꺼내고, 끝내 객체가 없으면 원문을 넘겨 `validate.ts`가 `SCHEMA_INVALID`로 보정을 요청하게 한다. 공급자가 필수 필드를 강제하지 않으므로 `hitl_policy`가 빠질 수 있는데, 조용히 `none`으로 읽으면 사용자가 요청한 확인이 사라진다. 그래서 이것도 `SCHEMA_INVALID`로 보정한다(KAN-75). 출력 형식 안내 문장은 v0.58의 것을 그대로 썼다. 해석은 v0.58과 한 가지가 다르다: 작업 지시 문자열 안의 코드 예시(```)가 코드 블록을 일찍 닫으면 v0.58은 원문을 넘겨 보정을 한 번 더 요청하지만, 여기서는 응답 전체에서 객체를 다시 찾는다.

### 본사 Claude·Gemini의 계획 생성: relaxed(KAN-100)

계획 생성도 실행 단계와 같은 구조화 요청으로 보낸다. D5의 prompt 예외는 학교 Gateway의 Claude에만 승인됐으므로 본사 연결에는 쓰지 않는다. 받은 계획은 다른 연결과 같은 `validate.ts` 검증과 보정을 거친다.

| 연결 | 필요한 설정 |
| --- | --- |
| Claude 본사 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=claude`, `CLAUDE_API_KEY`, `CLAUDE_MODEL`(또는 `WORKFLOW_MODEL`) |
| Gemini 본사 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL`(또는 `WORKFLOW_MODEL`) |

호출 전에 `CONFIG_UNSUPPORTED`로 막는 경우:

- 계획 스키마를 그 공급자 형식으로 옮길 수 없을 때.
- 지원하지 않는다고 아는 모델일 때(`structuredModelBlocked`): Claude는 구조화 출력 이전 세대(Claude 1~3, Opus 4, Sonnet 4), Gemini는 Live·임베딩·TTS·이미지·네이티브 오디오 모델. 새 모델을 막지 않으려고 차단 목록만 둔다. 목록에 없는 모델을 공급자가 거절하면 `HTTP_400` 등으로 끝나고, 일반 텍스트로 다시 보내지 않는다.

**실제 키로 확인할 위험:** Claude가 계획 스키마를 "Schema is too complex for compilation"(HTTP 400)으로 거절할 수 있다. 학교 Gateway의 Claude에서 비슷한 거절이 있었고(위 근거 3), 내부 한도는 문서에 수치가 없어 로컬에서 알 수 없다. 거절되면 스키마를 줄이거나 D5 예외를 본사 Claude로 넓힐지 정해야 한다. 추론 토큰도 출력 한도(기본 8,192)에 들어가므로 긴 계획은 `INCOMPLETE_RESPONSE`로 끝날 수 있다. CLI는 `--max-output-tokens`로 늘릴 수 있다.

### 본사 Gemini의 요청 형식(D5)

1. 요청 필드는 `generationConfig.responseFormat.text`(`mimeType: APPLICATION_JSON`, `schema`)다. 공식 v1beta 명세(revision 20261223)가 `responseSchema`와 `_responseJsonSchema`를 폐기 예정으로 표시해 쓰지 않는다.
2. 스키마는 `geminiSchema()`가 옮긴다. `minLength`·`maxLength`·`pattern`·`exclusiveMinimum`·`exclusiveMaximum`·`multipleOf`·`uniqueItems`와 `date-time`·`date`·`time`이 아닌 `format`은 `description`으로 옮긴다. `const`는 뜻이 같은 값 하나짜리 `enum`으로 바꾼다(계획의 `schema_version`). 옮긴 제한은 로컬 검증이 그대로 검사한다.
3. 옮길 수 없는 스키마(`$ref`·`allOf`·`oneOf`, `type`과 `anyOf`가 둘 다 있거나 없는 경우 등)는 호출 전에 막는다.
4. 이 요청 형식은 KAN-18([PR #163](https://github.com/Agent-orchestration-team/agent-orchestration/pull/163), 2026-12-30 현재 병합 전)에서 필요한 부분만 가져왔다. 같은 표를 쓰므로 Gemini 실행 단계도 함께 열린다. 차단 종류 기록과 도구 루프 분류는 KAN-18에 남아 있다.

## 계획 생성의 공통 계약 이전(D1)

`generator/provider.ts`는 요청·HTTP·종료 사유 처리를 따로 두지 않고 실행 단계와 같은 Adapter를 부른 뒤, `ProviderError`의 코드를 화면이 이미 아는 계획 오류 코드로 바꾼다([4.2의 대응표](../../../docs/architecture/agent-internals.md)). `GenerationProvider`는 답을 JSON으로 풀어 보정 루프에 넘기는 얇은 껍데기로 남고, Demo·테스트 공급자도 이것을 쓴다. 이전 구현과 달라진 점:

- 안전 필터 차단은 `INCOMPLETE_RESPONSE`가 아니라 `MODEL_REFUSAL`이다(D6).
- 재시도 여부는 `ProviderError.retryable`을 따른다. 408·429와 500 이상 전체라서 501·529 등도 포함한다(이전에는 408·429·500·502·503·504). 횟수와 간격은 그대로다.
- 응답 본문이 없거나 읽는 중에 끊기면 `API_RESPONSE_INVALID`가 아니라 `NETWORK_ERROR`(재시도 대상)다.

## 오류 코드

| 상황 | 실행 기록 `error` | `diagnostic.phase` |
| --- | --- | --- |
| 연결이 구조화 요청을 지원하지 않음 | `STRUCTURED_OUTPUT_UNSUPPORTED` | `model_call` |
| 응답이 JSON이 아님(감싼 JSON 코드블록 하나는 허용) | `MODEL_INVALID_JSON` | `json_parse` |
| JSON이지만 검증 스키마 위반 | `MODEL_OUTPUT_SCHEMA_INVALID` | `output_validation` |

모두 기존 코드라 화면(`apps/desktop/src/domain/run.ts`)과 Rust는 바꾸지 않았다. 형식 위반의 `diagnostic.fields`에는 경로와 위반 종류(`outputs.report: too_small`)만 남고 모델 원문은 남지 않는다. 실행 단계는 prompt 방식을 쓰지 않으므로 응답 해석은 엄격한 `parseModelJson`(설명 문장에서 괄호를 찾아내지 않음)을 유지한다.

## 참고 구현(KAN-14 v0.58)에서 가져온 것과 가져오지 않은 것

| 참고 구현 | 판단 |
| --- | --- |
| `schema-compat.ts`의 Claude 키워드 제거 | 가져오지 않음. KAN-17의 변환(제한을 설명으로 옮김)을 `relaxedSchema` 하나로 쓴다 |
| `capabilities.ts`의 연결별 기능 표 | 실행·계획 생성의 출력 방식만 가져옴(`structuredSupport`). Hub 행, 도구·스트리밍 열은 지금 코드에 없는 연결·기능이라 뺐다 |
| 생성기 prompt 방식(`PROMPT_FORMAT`·`parseLooseJson`) | 가져옴(`structuredInstruction`·`parseLooseModelJson`) |
| `WORKFLOW_SCHEMA_MODE` 설정 | 가져오지 않음. 표 하나로 정하고, Live 확인 뒤 바꿀 때 표를 고친다 |
| 본사 Gemini `responseJsonSchema` | 가져오지 않음. 폐기 예정이라 `responseFormat`을 쓴다 |
| 모델 점검(`models --probe`) | 가져오지 않음. 점검 스키마가 작아 문법 크기 거절을 잡지 못하고, 도구 점검이 도구 호출을 강제(`tool_choice: 'required'`)해 강제 호출을 받지 않는 최신 Claude 모델을 거절로 잘못 표시할 수 있다 |

## 하지 않은 것

- 실제 모델(Live) 호출은 하지 않았다. Claude 실행 단계 relaxed 스키마와 계획 생성 prompt 방식이 학교 Gateway에서 통과하는지는 미실행이다. 모의 HTTP 응답과 Anthropic 문서, v0.58 기록으로만 확인했다.
- Gateway가 `response_format`을 Claude에 어떻게 넘기는지(변환 방식)는 문서로 확인할 수 없었다.

## 검증

KAN-100에서 더한 본사 Claude·Gemini 계획 생성 테스트는 [검증 기록](../../../docs/validation/direct-plan-generation.md)에 있다. 아래는 KAN-16 당시 목록이고, 본사 Gemini 차단 테스트는 KAN-100에서 지원 테스트로 바꿨다.

`tests/structured-output.test.ts`(23개): 방식별 요청 형식(strict·relaxed·prompt), 연결별 지원 표와 미지원 차단, `relaxedSchema`(제한을 설명으로 옮김, 포트 이름 유지, 원본 불변), relaxed 실행·계획 스키마의 제한 키워드 부재와 명시 한도, 이름 검사, JSON 구문 오류·형식 위반 구분과 원문 미노출, prompt 응답 해석(코드 블록·설명 문장·닫힌 뒤 반복 키·문자열 안 코드 예시·실패 시 원문), 실행 단계 정의(선택 포트·verdict·뺀 제약의 로컬 검사), 계획 생성 정의(승인 표시의 `null` 이유와 빠진 `hitl_policy` 포함), 모의 HTTP 요청 본문(Gateway OpenAI·Gemini strict, Gateway Claude 실행 relaxed·계획 prompt, OpenAI 본사 strict, Claude 본사 실행 relaxed), 본사 Gemini 호출 전 차단과 일반 요청 유지, 실행 기록의 오류 코드와 phase, `runStep`이 `stepOutput` 정의로 요청, 공통 계약으로 옮긴 계획 생성의 오류 코드·재시도·사용량·취소. 기존 `tests/execution-schema.test.ts`와 `tests/factchat.test.ts`의 Claude 기대값은 relaxed·prompt로 고쳤다.

아래 비교는 KAN-15·KAN-17을 병합하기 전 코드(207b672)로 한 기록이고, 병합 뒤에는 다시 돌리지 않았다. 병합 뒤 Gateway Claude의 실행 단계 요청은 제한을 빼는 대신 설명으로 옮긴다.

develop(f65a704)과의 비교(모의 실행, Live 호출 없음): 무작위 계획 200개(병렬 115·순차 85, 작성 단계 1~5개, 합류 단계 일부에 `partial_input` 표시)를 다섯 연결에 나눠 계획 생성부터 실행까지 두 코드에서 같은 가짜 응답으로 돌렸다. 가짜 응답에는 형식 위반·거절·빈 응답·HTTP 429/500(재시도)·출력 토큰 초과가 섞였다. 검사 12,664개에서 문제는 0건이다.

- 요청 본문: Gateway OpenAI·Gemini와 OpenAI 본사의 실행 단계 요청은 develop과 같고, Gateway Claude는 develop 스키마에서 거절 키워드만 뺀 것과 같다. 본사 Gemini는 두 코드 모두 요청 전에 `STRUCTURED_OUTPUT_UNSUPPORTED`로 멈춘다. 계획 생성 요청(보정 1회 포함)도 Gateway OpenAI·Gemini와 OpenAI 본사는 develop과 같고, Gateway Claude만 스키마 필드 없이 시스템 지시에 스키마를 붙이는 prompt 방식으로 바뀐다.
- 실행 기록: 200개 모두 프롬프트와 기록(재시도·수정 회차·`node_runs` 포함)이 develop과 같았다. 프롬프트는 이 변경이 건드리지 않는다. 별도로 계획 300개(동시 실행 1·2·4, 87개는 작업 단계 하나를 빼고 실행, KAN-49)도 프롬프트와 기록이 모두 같았다.
- 독립 재현: 모든 호출의 입력·수정 문맥·검토 회차·목표 글자 수·요청 스키마·저장 결과와, 시도 기록(최초·재시도·수정)을 계획만 보고 따로 계산한 값과 맞췄다.
- 검사가 실제로 잡는지: Claude 요청에 `maxLength` 남김, 최종 검토를 일반 단계 형식으로 요청하는 버그를 각각 넣으면 346·985건이 문제로 잡혔다.
- 10개 실행은 목표 글자 수가 20,000자를 넘는 단계에서 모델이 목표를 따르다 형식 위반(`MODEL_OUTPUT_SCHEMA_INVALID`)으로 끝났다. develop도 같고, 목표 상한은 KAN-15가 고친다.

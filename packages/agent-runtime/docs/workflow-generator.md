# Workflow 생성기 v0.1 개발 안내

현재 0.15.0의 학교 Gateway 설정은 [학교 API 안내](factchat.md)를 따른다. 아래 OpenAI 본사 키 설정은 direct 모드용이다. 학교 모드에서는 세 공급자 모두 선택 가능하며 생성기 CLI의 출력 토큰 기본값은 16384다.

자연어에서 **질문 또는 Workflow 계획 JSON**을 생성한다. 새 `nodes/ports/edges` 계약은 기존 Runtime의 `steps` 계약과 별개이며 자동 실행·기존 Compiler 변환은 하지 않는다. 설계 명세를 기준으로 시작한 첫 구현이다.

## 빠른 시작

Node.js 24가 필요하다. ZIP을 새 폴더에 풀고 `packages/agent-runtime` 폴더를 VS Code로 연다. 아래는 Windows PowerShell 명령이다.

```powershell
npm.cmd ci
npm.cmd run generate:demo
```

데모는 API를 호출하지 않고 고정 예시 응답을 주입해 생성 파이프라인을 확인한다. 임의 자연어를 이해하는 모델이나 모델 성능 평가가 아니다. 정상 시 `결과: draft`와 7개 Node가 표시된다. 결과 폴더는 매번 새로 생성된다.

```powershell
npm.cmd run generate:demo -- --scenario clarification
npm.cmd run generate:demo -- --scenario repair
npm.cmd run generate:demo -- --scenario failure
```

- `clarification`: 질문 1개와 `workflow: null` 반환.
- `repair`: 최종 검토가 빠진 초안 → 오류 검출 → 전체 수정본 → 재검증 통과. 구조 보정 1회.
- `failure`: 같은 오류가 계속 남아 한도에 도달한다. `VALIDATION_FAILED`, 종료 코드 1이 의도한 결과다.

## 실제 자연어 생성

1. `.env.example`을 `.env`로 복사한다. 기존 `.env`가 있으면 복사로 덮어쓰지 않고 필요한 값만 추가한다.
2. `.env`의 `OPENAI_API_KEY`와 `WORKFLOW_MODEL`에 본인 API 키와 Structured Outputs를 지원하는 실제 API 모델 ID를 넣는다.
3. `WORKFLOW_MODEL`이 비어 있으면 기존 `OPENAI_MODEL` 값을 사용한다.

```dotenv
OPENAI_API_KEY=
WORKFLOW_MODEL=
```

설계 대화의 **Sol은 자동으로 API 모델 ID에 매핑하지 않았다.** 계정에서 사용 가능한 정확한 ID를 직접 설정한다. 키를 소스 코드나 사용자 요청에 넣지 않는다. ZIP에는 `.env`가 포함되지 않는다.

```powershell
npm.cmd run generate -- --request "기획안 A·B·C를 개발 난이도, 사용자 가치, 차별성으로 비교하고 추천 보고서를 작성하는 절차를 만들어줘. 첨부 자료만 사용해." --no-search
```

원문의 모든 조건을 보존하려면 상세 요청 JSON도 사용할 수 있다. `confirmed_requirements`에는 확정 조건의 원문을, `policies.allow_external_search`에는 코드로 강제할 정책을 적는다.

```powershell
npm.cmd run generate -- --input examples/generator/request.json
```

`--no-search`는 도구 capability가 `web_search`인 도구를 계획에서 요구하지 못하게 한다. 자연어에만 적힌 복잡한 조건은 모델의 해석과 사용자 검토가 필요하다. 정책 플래그와 확정 조건 배열은 기계 검증을 강화하기 위한 입력이다.

## 질문에 답하고 이어 생성

`needs_clarification` 응답이 나오면 출력된 기록 경로를 사용한다. 원래 요청과 확정 조건은 유지하고 질문·답변을 문맥에 누적한다. 이 명령은 실제 모델을 다시 호출한다.

```powershell
npm.cmd run generate -- --resume ".local/generations/앞서_출력된_ID/record.json" --answer "최종 산출물은 비교 보고서이고 대상은 기획안 A·B·C입니다."
```

한 번에 나온 질문 여러 개에는 `--answer` 문자열 안에서 각각 답하면 된다. 반복 질문 여부의 의미 판단은 모델이 담당한다. 새 주제로 바꾸려면 `--request` 또는 `--input`으로 새 요청을 시작한다.

## 저장되는 파일

각 실행은 `.local/generations/<UUID>/`에 새 기록을 남긴다.

| 파일 | 내용 |
|---|---|
| `response.json` | 모델 응답 계약. 질문 또는 Workflow. 파싱할 수 없는 실패에서는 없을 수 있음 |
| `validation.json` | 시스템 검사 결과와 오류·권고 |
| `record.json` | 입력, 모델·Prompt·Schema 버전, 설정, 전체 후보와 검증 기록, 변경 경로, 사용량, 최종 상태 |

`record.json.outcome`은 `draft`, `needs_clarification`, `failed` 중 하나다. `response.status=draft`인데도 최종 검증에 실패하면 `outcome=failed`가 될 수 있다. 항상 외부 `outcome`과 `validation.passed`를 함께 본다. 실제 작업 실행 상태는 이 계약에 없다.

실행 기록에는 사용자 요청과 자료 설명이 포함된다. `.local/`은 Git과 배포 ZIP에서 제외한다. API 키는 인증 헤더에만 사용하고 공급자 오류 원문을 기록하지 않는다. CLI는 환경변수에 설정된 공급자 키가 기록에 나타나면 가린다. 사용자가 자료에 포함한 임의의 모든 비밀정보까지 탐지하는 DLP 기능은 아니다.

## 첫 구현에서 상세화한 계약

기존 Word 명세에서 미정인 세부 필드를 다음과 같이 **구현 기준안**으로 정했다. 팀 합의가 추가로 필요한 부분이며 상위 Canonical Schema를 대체하지 않는다.

| 항목 | 첫 구현 |
|---|---|
| 지원 연결 | Input 1개 → 작업 → final_review 1개 → Output 1개. 위상 정렬 순서가 하나인 순차 DAG |
| 이전 데이터 전달 | 이전 자료를 뒤쪽 단계로 전달하는 추가 Edge 허용. 독립 작업·분기·순환은 차단 |
| Port | `name`, `type`, `description`, `required`, `fields` |
| 내부 필드 | object는 평탄한 객체, table은 행 구조. 필드는 `name`, `type(text/number/boolean)`, `required` |
| 출력 required | 해당 출력이 항상 제공됨을 선언. 필수 입력에 선택적 출력을 연결할 수 없음 |
| task | `kind`, `purpose`, `instructions`, `completion_criteria`, `rationale`, `prerequisites`, `required_tools`, `missing_capabilities`, `requirement_refs`, `partial_input`, `hitl_policy`, `hitl_reason` |
| task.partial_input | 일부 입력 허용 표시(KAN-48). 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계면 `true`, 기본 `false`. 앞 작업 단계가 둘 이상인 단계(최종 검토 포함)에만 둘 수 있고, 어긋나면 `PARTIAL_INPUT_NOT_FAN_IN`. 표시가 없는 옛 계획은 `false`로 읽는다. 실행은 아직 이 표시를 쓰지 않는다(KAN-49) |
| task.hitl_policy | 실행 전 확인 표시(KAN-63, KAN-75). `before_run`이면 그 단계를 실행하기 전에 멈추고 사용자의 확인을 받는다. `none`이면 묻지 않는다. 한 계획에 `before_run`은 3개까지이고, 넘으면 `APPROVAL_POINT_LIMIT` |
| task.hitl_reason | 무엇을 확인하는지 적는 한 줄, 1~400자. `before_run` 단계에만 두고, 어긋나면 `APPROVAL_REASON_WITHOUT_POINT`. 안에 줄바꿈이 있으면 `SCHEMA_INVALID` |
| task.kind | `work` 또는 `final_review`. Input/Output의 task는 null |
| 설계 근거 | `kind`, `reference_id`, `location`, `reason`. 모델 제안은 ID·위치 null |
| 조건 추적 | `requirement_refs`에서 intent.requirements 원문 참조. 실제 작업과 최종 검토에 모든 조건 연결 |
| 결과 전달 | Output은 최종 검토 단계의 출력만 수신 |

Schema 원본은 `src/generator/schema.ts`, 자동 생성 JSON은 `schemas/workflow-generator-response.schema.json`이다. Schema 변경 후 `npm run generate:assets`로 예시와 Schema JSON을 다시 만든다. 테스트에서 둘의 일치를 검사한다.

### 승인 표시의 전송 형식과 저장 형식

| 자리 | `hitl_policy` | `hitl_reason` |
|---|---|---|
| 모델에 보내는 응답 Schema | 필수. `none` 또는 `before_run` | 필수. 이유가 없으면 `null` |
| 저장하는 계획(`response`) | 선택. 없으면 `none`과 같다 | 선택. `null`은 저장하지 않고 필드를 뺀다 |

두 필드가 없는 옛 계획은 그대로 읽히며 묻지 않는 계획이다. 모델 응답은 다르다. `hitl_policy`가 빠지면 `none`으로 읽지 않고 `SCHEMA_INVALID`로 거부해 보정한다. 형식을 강제하지 않는 연결(학교 Gateway의 Claude)에서 사용자가 요청한 확인이 조용히 사라지지 않게 하려는 것이다. `hitl_reason`만 빠진 응답은 이유가 없는 것으로 읽는다.

## 호출과 보정 한도

아래 값은 첫 구현의 유한한 기본값이다. 실행 결과 품질 보완 최대 2회 정책과는 독립적이다.

| 설정 | 기본값 | 변경 |
|---|---|---|
| 구조 보정 | 최초 생성 후 최대 2회 | `--max-repairs` |
| API 재시도 | 생성 요청 전체에서 최대 1회 | `--max-api-retries` |
| 전체 생성 기한 | 120초 | `--timeout-ms` |
| API 호출별 기한 | 60초 | Provider 코드 설정 |
| 호출당 최대 출력 토큰 | 8192 | `--max-output-tokens` |
| 문맥 길이 | Context JSON 60000자 | 라이브러리 `maxContextChars` |
| HTTP 응답 크기 | 1MB | Provider 코드 설정 |

기본값의 최대 API 시도 수는 최초 1 + 구조 보정 2 + API 재시도 1 = 4다. 408·429·5xx·연결 오류 등과, 출력 한도 등으로 끊긴 답(`INCOMPLETE_RESPONSE`)만 재시도한다(KAN-104). 둘은 같은 한도를 함께 쓴다. 연결 오류로 이미 재시도했으면 끊긴 답 때문에 더 부르지 않고, 구조 보정 중에 끊겨도 같다. 끊긴 답은 같은 요청을 그대로 다시 보내고 출력 한도는 늘리지 않는다. 다시 받은 답도 끊기면 `INCOMPLETE_RESPONSE`로 끝난다. 400·401·403·거절·안전 차단·빈 답은 재시도 또는 보정으로 감추지 않는다. JSON/Schema/그래프 오류는 구조 보정으로 처리한다. 그 가운데 답이 하나뿐인 것은 [코드가 먼저 고친다](#코드가-고치는-구조-오류-kan-108). 전체 기한은 재시도 대기에도 적용된다.

`record.json`의 `stats.api_retries`는 두 재시도를 합한 횟수다. 끊긴 답이 쓴 토큰도 `stats.usage`에 더한다. 끊긴 답의 내용은 저장하지 않는다. 다시 시도해서 실제로 성공하는 비율은 아직 모른다(Live 사용에서 확인 예정).

보정 요청은 직전 후보(`repair.previous_candidate`)와 검증 오류를 함께 보낸다. 직전 후보는 `record.json`의 `attempts[].candidate`에 남기는 것과 같은, 모델이 돌려준 그대로의 응답이다. 예외로 코드가 구조를 고친 경우(`attempts[].normalization`)에는 고친 계획을 저장 형식으로 보낸다. 이때 `null`인 `hitl_reason`은 빠져 있다.

### 코드가 고치는 구조 오류 (KAN-108)

답이 하나로 정해지는 구조 오류는 모델을 다시 부르지 않고 `src/generator/normalize.ts`가 고친다. `stats.repairs`에는 세지 않는다.

| `repairs[].kind` | 고치는 것 | 고치지 않고 모델에 넘기는 경우 |
|---|---|---|
| `output_port_restored` | Output의 빠진 입력 포트 선언을 최종 검토에서 오는 연결로 복원 | 연결이 없거나 둘 이상, 출처가 최종 검토가 아님 |
| `review_input_connected` | 최종 검토가 받지 않는 원본 입력을 같은 이름의 포트로 연결(포트가 없으면 함께 선언) | 그 이름의 포트가 이미 다른 출처를 받음, 타입이나 내부 필드가 다름 |
| `review_input_declared` | 원본 연결은 있는데 최종 검토에 포트 선언이 없으면 원본과 같게 선언 | 그 포트로 오는 연결이 둘 이상 |
| `review_input_required` | 필수 원본을 받는 검토 포트가 선택 입력이면 필수로 되돌림 | 타입이나 내부 필드가 다름 |
| `duplicate_prerequisite_removed` | 앞 작업의 결과를 `kind=input` 선행 조건에 또 적은 항목만 제거. 포트와 연결은 유지 | 앞 작업에서 오는 연결이 없음, 이름이 Input 포트와 같음, 요청의 `materials`에 `not_provided` 자료가 하나라도 있음 |
| `rationale_without_guidance` | `guidance`가 비었는데 참고 근거를 적었으면 `model_proposal`로 바꿈. 이유는 유지 | `guidance`가 있음 |

사람(`human`)·도구(`tool`) 선행 조건과 아직 받지 못한 외부 자료는 어떤 경우에도 빼지 않는다. 자료의 ID와 포트 이름이 다를 수 있어 이름으로는 가려낼 수 없으므로, `not_provided` 자료가 있으면 `duplicate_prerequisite_removed`는 하지 않는다. 고친 계획이 모든 검사를 통과할 때만 쓴다. 고칠 수 없는 오류가 하나라도 남으면 아무것도 고치지 않고 원래 답과 오류를 모델에 보낸다.

고친 기록은 `attempts[].normalization`에 남는다. `repairs`는 고친 곳의 목록이고 `original_errors`는 고치기 전의 검증 오류다. 모델의 원래 답은 `attempts[].candidate`에 그대로 있다. KAN-108 전의 기록은 `repairs` 대신 `node_id`와 `input_port`를 가진다(Output 포트 복원만 있었다).

```powershell
npm.cmd run generate -- --input examples/generator/request.json --max-repairs 1 --max-api-retries 0 --timeout-ms 120000 --max-output-tokens 10000
```

호출 횟수·입력 길이·출력 토큰·시간을 제한하지만 **원화/달러 비용의 강제 상한과 입력 토큰의 사전 정밀 계산은 아직 구현하지 않았다.** 사용량은 공급자가 반환한 값을 합산하고, 누락 응답이 있으면 `usage_complete=false`다. 알 수 없는 비용을 0으로 확정하지 않는다. 취소와 타임아웃은 이미 발생한 공급자 사용량을 되돌리지 않는다.

## 지시문 버전

`src/generator/prompt.ts`의 `PROMPT_VERSION`은 생성 기록의 `prompt_version`에 남는다. 지시문을 바꾸면 올린다.

| 버전 | 바뀐 것 |
|---|---|
| `workflow-generator-0.7.0` (KAN-108) | 예시 계획의 소재를 시험 요청과 겹치지 않는 별자리 관측 카드로 바꿨다. 규칙은 그대로다 |
| `workflow-generator-0.6.0` (KAN-108) | 짧은 요청과 그 계획 전체를 좋은 예시로 넣고, 예시와 겹치는 마지막 연결 예시를 뺐다 |
| `workflow-generator-0.5.0` (KAN-108) | 첫 채점에서 약했던 곳의 규칙을 고쳤다. 결과물(`deliverable`)은 계획이 아니라 사용자가 받을 것으로 적기, 요청에 본문이 있는 자료를 다시 요구하지 않기, `before_run`은 확인할 결과를 받아 쓰는 다음 작업에 붙이기, 도구가 필요한 일은 등록된 도구가 없어도 선행 조건으로 적기, 수량 조건은 계산해 보고 안 맞으면 묻기, 완료 조건은 결과물로 가릴 수 있게 적기, 포트는 `text`만 쓰기 |

포트를 `text`만 쓰라는 것은 지시문의 규칙이다. 응답 Schema와 구조 검사는 지금처럼 `table`·`object`·`file_ref`도 받는다. 점수가 실제로 나아졌는지는 모델로 다시 재야 알 수 있다.

예시 계획(`EXAMPLE_PLAN`)은 테스트에서 구조 검사를 통과하는지 확인한다. 예시를 바꿀 때는 `examples/generator/evaluation-cases.json`의 시험 요청 문장이나 주제를 쓰지 않는다. 시험 요청과 겹치면 점수가 규칙이 아니라 예시를 재게 된다.

## 검증 범위와 한계

검증 범위는 `structural_and_explicit_policies`다. Schema, 참조, 필수 연결, 내부 필드, 유일한 순차 순서, 최종 검토 경로, 등록 도구, 명시 검색 정책, Reference ID·위치, 확정 조건의 보존과 작업 연결을 검사한다. 보정 중 최초로 구조 파싱에 성공한 초안에서 이미 채워진 목적·산출물·필수 조건 변경도 막는다. 빈 목적·산출물의 완성과 누락된 사용자 확정 조건의 복구는 허용한다.

이 검사는 다음 사항까지 증명하지 않는다.

- 원문 자연어의 모든 요구사항을 모델이 빠짐없이 추출했는지
- 작업 지시가 의미상 충분하고 목적 달성에 적절한지
- 제공 Reference 내용을 정확히 해석·적용했는지
- 최종 검토라고 표시한 작업이 실행 중 충분히 검토하는지
- 실제 파일 접근 가능 여부와 실행 결과의 품질

따라서 정상 초안도 `human_review_required=true`와 `SEMANTIC_REVIEW_REQUIRED` 경고를 반환한다. 의미 검토 모델, 실제 Agent 실행, UI 및 기존 Runtime Compiler 연결은 후속 단계다.

## 개발 파일

| 경로 | 책임 |
|---|---|
| `src/generator/schema.ts` | 입력·응답 계약, JSON Schema |
| `src/generator/prompt.ts` | 생성 Prompt, Context Builder |
| `src/generator/provider.ts` | OpenAI Responses의 Structured Outputs, 거절·잘림·HTTP 오류 분류 |
| `src/generator/validate.ts` | 구조·명시 정책 검사 |
| `src/generator/normalize.ts` | 답이 하나인 구조 오류를 코드로 고침 |
| `src/generator/generate.ts` | 생성·보정·재시도·기한·기록 |
| `src/generator/cli.ts` | 자연어/JSON 입력, 질문 답변 재개, 결과 저장 |
| `src/generator/demo.ts` | 실제 모델을 쓰지 않는 고정 예시 |
| `tests/generator.test.ts` | 실패 경로 포함 회귀 테스트 |
| `examples/generator/evaluation-cases.json` | 계획 생성 평가의 시험 요청 31개(튜닝 21개, 마지막 확인 10개). 사용법과 점수는 `generator-evaluation.md` |

## 검증 명령과 모델 평가

```powershell
npm.cmd run check
npm.cmd run test:generator
npm.cmd test
npm.cmd run generate -- --validate examples/generator/expected-draft.json --input examples/generator/request.json
```

실제 LLM을 연결한 후 대표 과제를 각각 실행하고 요청 이해·질문 적절성·절차·근거를 사람이 평가한다. 고정 데모와 HTTP 모의 테스트의 성공률을 모델 생성 품질로 집계하지 않는다. 이번 개발 환경에는 사용자 API 키와 모델 ID가 설정되어 있지 않아 실제 API 생성 품질 검증은 수행하지 않았다.

## 공식 API 참고

OpenAI Responses API의 `text.format`에 strict JSON Schema를 지정한다. 모든 객체는 추가 필드를 금지하며 nullable 필드도 required로 명시한다. 거절과 incomplete 응답은 정상 Workflow와 분리한다.

- https://developers.openai.com/api/docs/guides/structured-outputs?api-mode=responses

확인일: 2026-11-18. 모델 ID와 계정별 지원 여부는 실행 환경에서 확인한다.

# 에이전트 내부 설계: 단계 하나가 실행될 때

Jira KAN-32 · GitHub #71. Runtime 실행 엔진은 "어떤 단계를 언제 실행할지"를 맡고, 이 문서는 **그 단계 안에서 AI가 어떻게 일하는지**를 다룹니다. 문맥 구성, 출력 계약, Provider 공통 계약, Agent Loop·Tool Calling이 그 내용입니다. 기획(GitBook 05. System Design, 06. Engineering, 07. 팀 역할)의 Agent / AI Execution 역할과 같은 범위입니다.

이 문서는 계약과 경계를 정합니다. 즉 무엇이 들어가고 나오는지, 누가 무엇을 맡는지를 정합니다. 구현 방법은 AI 담당 작업(KAN-15 Context Builder, KAN-16 Structured Output, KAN-17·18 Provider)이 정합니다.

**읽는 법**

- 경로는 모두 `packages/agent-runtime/` 기준입니다(`apps/`로 시작하는 경로만 예외). 줄 번호는 `develop` 3b24067 기준입니다. `src/tool-loop.ts`와 `src/tools/`의 줄 번호는 KAN-83에서 바뀐 코드 기준입니다.
- **사실**에는 `파일:줄`을 붙였습니다. 코드로 확인하지 못한 것은 "미확인", 판단은 "추정"이라고 적었습니다.
- **[제안]** 표시가 붙은 절과 문장은 앞으로의 구조입니다. 아직 코드에 없고, 정해지지도 않았습니다.
- **[확정 Dn]** 표시는 총괄이 정한 구조입니다(2026-12-17). 아직 코드에 없고, 9장의 표에 적은 작업이 구현합니다.
- 결정은 9장에 모았습니다. 본문에서는 `D1`처럼 번호로 가리킵니다.

관련 문서: [Runtime Sidecar 계약](runtime-sidecar-contract.md), [Runtime 실행 경로 비교와 통합 방안](runtime-execution-paths.md)(둘 다 PR #66, 병합 전), `packages/agent-runtime/docs/structured-execution.md`, `factchat.md`.

## 1. 지금 코드: 단계 하나의 실행 흐름

### 1.1 실행 경로는 둘이고, 앱은 하나만 씁니다

| | 앱 경로(화면이 쓰는 길) | Sidecar 경로(`workflow/`) |
| --- | --- | --- |
| 단계 실행 함수 | `executeDraft`(`src/execution/run.ts:36`) | `liveExecutor`(`src/workflow/executors.ts:11-21`) |
| 모델 호출 | 단계마다 구조화 출력 요청 1회(`src/execution/run.ts:113`) | Agent 1회 호출(`src/agent-runner.ts:22`) 또는 도구 루프(`src/workflow/executors.ts:17`) |
| 단계 문맥 | 노드·의도·작업·입력·규칙을 담은 JSON(`src/execution/run.ts:95-108`) | 고정 안내문 + `{goal, previous}` JSON(`src/workflow/executors.ts:14`) |
| 결과 | 포트별 문자열 + 검토 판정(`src/execution/run.ts:83`) | 텍스트 하나(`src/workflow/executors.ts:19`) |

총괄 결정(KAN-28 B안, KAN-29 C안)에 따라 앱 경로의 `executeDraft`를 sidecar `task.run`으로 옮기는 중입니다(PR #67). 그래서 이 문서는 **앱 경로를 기준**으로 씁니다. Sidecar 경로는 도구 루프가 지금 붙어 있는 유일한 곳이라 5장에서 다룹니다.

### 1.2 앱 경로의 순서

화면의 실행 요청은 `desktopTask`(`src/task/desktop.ts:39`)로 들어옵니다. 저장된 계획을 읽고, `runTask`(`src/task/session.ts:9-16`)를 거쳐 `executeDraft`를 부릅니다.

1. **단계 호출 함수 만들기**(`src/task/desktop.ts:67-73`): `StepCall`은 `(prompt, signal, output?) => Promise<string | {text, usage}>`입니다(`src/execution/step.ts`의 `StepCall`, KAN-106 기준). 글자만 돌려주면 사용량을 전하지 않는다는 뜻입니다.
   - Demo: 프롬프트 JSON을 읽어 고정 응답을 글자로 돌려줍니다(`src/task/desktop.ts:68-70`).
   - Live: `runModel`을 부르고 글과 사용량을 함께 돌려줍니다(`src/task/desktop.ts:72`). 시스템 지시문은 호출하는 쪽이 정합니다(같은 줄. CLI는 다른 문구, `src/execution/cli.ts:43`).
2. **원 요청을 입력으로 넣기:** `user_request` 포트에 원 요청을 넣습니다(`src/task/session.ts:15`).
3. **계획 다시 검증:** `validateDraft`(`src/execution/run.ts:46-48`).
4. **준비 검사:** `assessReadiness`가 막으면 모델을 부르지 않고 끝납니다(`src/execution/run.ts:53-59`). 도구가 필요한 단계는 여기서 `TOOLS_NOT_SUPPORTED`로 막힙니다(`src/execution/readiness.ts:15-16`).
5. **다음 노드 고르기:** 선행 노드가 모두 끝난 노드를 하나씩 고릅니다(`src/execution/run.ts:67-71`).
6. **입력 모으기:** 연결(edge)로 값을 모으고 필수 입력을 확인합니다(`src/execution/run.ts:73-78`). 출력 노드는 모인 값을 결과로 삼고 끝납니다(`:79`).
7. **출력 계약 만들기:** 출력 포트별 Zod 검사기(`src/execution/run.ts:81-83`)와, 공급자에게 보낼 JSON Schema(`src/execution/schema.ts:3-15`)를 따로 만듭니다.
8. **문맥 만들기:** 프롬프트 JSON을 조립하고(`src/execution/run.ts:95-108`) 길이를 검사합니다(`:109`). 내용은 2장에 정리했습니다.
9. **체크포인트 저장 → 모델 호출**(`src/execution/run.ts:110-113`).
10. **응답 해석:** JSON 파싱(`src/execution/run.ts:116`, `src/execution/errors.ts:18-23`) → 계약 검사(`src/execution/run.ts:118`) → 기록·저장(`:120-122`).
11. **검토·자동 수정:** 최종 검토가 `needs_revision`이면 마지막 작업 노드와 검토 노드를 다시 대기열 앞에 넣습니다(`src/execution/run.ts:123-134`). 한도(기본 2, 최대 3, `:19`)를 넘으면 `needs_review`로 끝납니다(`:124`).
12. **실패 분류:** 실패한 단계(phase)에 따라 오류 코드를 정합니다(`src/execution/run.ts:138-156`). 내용은 3장에 정리했습니다.
13. **최종 결과(KAN-105):** Output 노드에 닿으면 `finalOutput`(`src/execution/final-output.ts`)이 검토의 답에 검토한 결과물이 들어 있는지 글자로 견줍니다. 의견뿐이면 검토가 읽은 결과물을 최종 결과로 쓰고, 끝 작업의 결과가 통째로 빠졌으면 안내와 함께 뒤에 붙입니다. 모델 호출은 늘지 않습니다. 규칙과 한계는 [최종 결과 고르기](../../packages/agent-runtime/docs/final-output.md)에 있습니다.

### 1.3 계획 생성 쪽(비교용)

계획 생성은 자기 Provider 계약과 문맥 조립기를 따로 가집니다.

- **문맥:** `buildContext`(`src/generator/prompt.ts`), 시스템 지시문 `SYSTEM_PROMPT`, 버전 `PROMPT_VERSION`. 버전마다 바뀐 것은 [Workflow Generator](../../packages/agent-runtime/docs/workflow-generator.md#지시문-버전)에 있습니다.
- **Provider:** `GenerationProvider`(`src/generator/provider.ts:7-11`).
- **반복:** 보정 반복과 API 재시도가 있습니다(`src/generator/generate.ts:55-100`).
- **코드가 고치는 구조 오류(KAN-108):** 답이 하나로 정해지는 구조 오류는 모델을 다시 부르지 않고 코드가 고칩니다(`src/generator/normalize.ts`). 고친 곳과 원래 오류는 생성 기록의 `attempts[].normalization`에, 모델의 원래 답은 `attempts[].candidate`에 남습니다.
  - **원칙:** 전에는 "연결(edge)을 새로 만들지 않는다"였습니다. 지금은 "**고를 것이 없을 때만 고친다**"입니다.
  - **연결을 새로 만들어도 되는 한 가지:** Input 포트에서 최종 검토로 가는 연결입니다. 모든 계획에 그 연결이 있어야 하고(`REVIEW_ORIGINAL_INPUT_MISSING`) 양 끝이 정해져 있어서, 코드가 모델 대신 판단하는 것이 없습니다. 검토가 원본을 하나 더 볼 뿐 다른 작업의 순서와 입력은 그대로입니다.
  - **여전히 하지 않는 것:** 여러 출처 가운데 고르기, 이미 있는 연결의 양 끝 바꾸기, 포트의 타입·내부 필드 바꾸기, 사람·도구 선행 조건이나 아직 받지 못한 외부 자료를 빼기. 이런 오류가 하나라도 있으면 아무것도 고치지 않고 원래 답을 모델에게 다시 고치게 합니다.
  - 고치는 종류별 조건은 [Workflow Generator](../../packages/agent-runtime/docs/workflow-generator.md#코드가-고치는-구조-오류-kan-108)에 있습니다.
- **말로 고치기:** 저장된 계획이나 고치던 계획을 말로 고치는 요청·응답, 바뀐 곳의 계산, 글의 역할 구분은 [Runtime Sidecar 계약 3.13](runtime-sidecar-contract.md#313-taskrevise-kan-96)에 정했습니다(구현 KAN-101, 아직 코드에 없음).

## 2. 문맥 구성 (KAN-15)

### 2.1 지금 코드

**단계 문맥의 내용과 순서** — `JSON.stringify` 한 번으로 만듭니다(`src/execution/context.ts`의 `buildStepContext`). 키 순서는 다음과 같습니다.

| 순서 | 키 | 내용 |
| ---: | --- | --- |
| 1 | `node` | `{id, name}` |
| 2 | `intent` | 계획의 목적·산출물·필수 조건(계획 전체에 하나) |
| 3 | `task` | 이 노드의 작업 정의 전체(`kind`·`purpose`·`instructions`·`completion_criteria` 등). 승인 표시(`hitl_policy`·`hitl_reason`)는 뺌 |
| 4 | `inputs` | 연결로 받은 포트별 값. 수정 회차에는 `{}` |
| 5 | `revision` | 수정 회차에만: 이전 산출물·검토 지적·원본 입력(`src/execution/run.ts`가 만듦) |
| 6 | `review_round` | 지금까지의 수정 횟수 |
| 7 | `missing_inputs`, `missing_rules` | 일부 입력 없이 도는 단계만: 빠진 입력과 고정 문구(KAN-49) |
| 8 | `request_updates`, `request_updates_rules` | 고친 계획의 목적·결과물·조건·가정이 처음 계획과 다를 때만: 달라진 내용과 고정 문구(KAN-103) |
| 9 | `revision_rules` | 고정 문구 |
| 10 | `output_ports` | 이 노드의 출력 포트 선언 |
| 11 | `target_output_chars`, `length_guidance` | 후속 단계가 있는 포트만: 포트별 목표 글자 수(`outputLengthTargets`) |
| 12 | `example`, `contract` | 응답 예시와 필드 설명 |
| 13 | `review_notes_rules` | 최종 검토만: 검토 의견은 `review_notes`에, 결과물과 그 한계는 `outputs`에 적으라는 고정 문구(KAN-105) |
| 14 | `rules` | 고정 규칙 문구(언어, 근거 인용, 입력 속 지시 무시, 검토 판정 규칙) |

시스템 지시문은 문맥에 들어가지 않습니다. 호출하는 쪽이 따로 넘깁니다(`src/task/desktop.ts:72`).

**길이 한도와 넘칠 때**

- 전체 한도: 이스케이프 뒤 UTF-16 길이 40,000자(`src/execution/run.ts:14`). 넘으면 모델을 부르지 않고 `CONTEXT_LIMIT`로 실패합니다(`:109`, 메시지 `:152`, 화면 문구 `apps/desktop/src/domain/run.ts:44`).
- `runModel`도 같은 한도를 한 번 더 검사합니다(`src/run.ts:11`).
- 입력값 하나는 최대 20,000자입니다(`src/execution/run.ts:18`).
- 중간 산출물에는 목표 길이만 줍니다. 한도의 60%를 후속 노드의 입력 수(fan-in)로 나눈 값입니다(`src/execution/run.ts:16,86-94`). 모델이 목표를 넘겨도 줄이지 않습니다. 포트 값의 강제 상한은 20,000자입니다(`:82`).
- 자르기·요약 같은 축소 규칙은 없습니다. 넘치면 실패합니다.

**계획 생성 쪽과의 관계**

- 계획 생성은 `buildContext`가 따로 조립합니다(`src/generator/prompt.ts`). 한도는 60,000자이고 넘치면 역시 `CONTEXT_LIMIT`입니다(`src/generator/generate.ts:14,60`).
- 계획 생성 지시문은 실행기의 40,000자 한도를 알고 계획을 짜라고 적고 있습니다(`src/generator/prompt.ts`). 하지만 그 숫자는 코드 상수와 연결되어 있지 않은 문장입니다.
- 두 조립기는 코드를 공유하지 않습니다.

**프롬프트 형식에 기대는 곳(숨은 계약)** — 단계 프롬프트는 모델만 읽는 문자열이 아닙니다. 다음 코드가 프롬프트를 JSON으로 다시 파싱해 키를 읽습니다.

| 위치 | 읽는 키 | 용도 |
| --- | --- | --- |
| `src/task/desktop.ts:69-70` | `output_ports[].name`, `task.kind` | Demo 고정 응답 |
| `src/execution/resume.ts:19` | `node.id` | 이어하기에서 저장된 단계 결과를 다시 끼워 넣기 |
| `src/execution/cli.ts:41-42` | `node.name`, `node.id`, `revision`, `review_round` | 진행 출력 |

그래서 문맥 형식을 바꾸면 Demo·이어하기·CLI가 함께 깨질 수 있습니다. 지금은 키를 유지합니다(D4).

### 2.2 문맥 구성의 계약 (D3·D4 확정, 나머지 제안)

**[제안]** KAN-15의 Context Builder는 아래 입출력을 지킵니다. 구현 방식(파일 구조, 함수 이름)은 KAN-15가 정합니다.

**입력** — 지금 `executeDraft`가 가진 값 그대로입니다.

- 노드(id·이름·작업·포트)와 계획의 `intent`
- 연결로 받은 입력값
- 수정 회차 정보(`revision`·`review_round`)
- 후속 단계 fan-in에서 나온 포트별 목표 길이
- 문맥 한도

**출력**

- 모델에 보낼 문맥 문자열
- 문맥 길이와 구성 요소별 길이(진단용)
- 한도 초과 여부

**순서 규칙** — 2.1의 순서를 유지합니다.

- 고정 규칙(`revision_rules`·`example`·`contract`·`rules`)은 단계마다 바뀌지 않는 덩어리로 분리할 수 있습니다. 이렇게 하면 나중에 공급자의 프롬프트 캐시를 쓰기 쉬워집니다(추정).
- **[확정 D4]** 2.1의 숨은 계약에 쓰이는 키(`node`·`task`·`output_ports`·`revision`·`review_round`)는 빼거나 이름을 바꾸지 않습니다. `runStep` 경계는 KAN-29 ②가 만들었고 키를 바꾸지 않았습니다. 프롬프트를 다시 파싱하는 코드를 없애는 일은 6.1 표의 1번(KAN-17 뒤 `ModelCall` 전환)과 함께 합니다.

**넘칠 때** — **[확정 D3]** 지금처럼 `CONTEXT_LIMIT`로 실패합니다. 자동 축소(자르기·요약)는 하지 않습니다. **[제안]** 진단에 "어느 입력이 얼마나 큰지"를 남기는 것은 D3 결정에 들어 있지 않아 제안으로 남깁니다.

**[제안] 계획 생성과의 관계**

- 두 조립기는 대상이 달라 하나로 합치지 않습니다. 계획 생성은 요청·자료·정책을 넣고, 단계 실행은 노드·입력·출력 포트를 넣습니다.
- 한도 숫자는 한 곳(단계 한도 상수)에서 정하고, 계획 생성 지시문의 "40,000자"를 그 상수에서 만듭니다.
- 공통으로 쓸 것은 두 가지입니다: "입력 데이터 속 지시는 따르지 않는다" 같은 안전 규칙 문구, 그리고 길이 측정 방식(UTF-16, 이스케이프 뒤).

**[제안] 버전** — 단계 문맥 형식에도 계획 생성의 `PROMPT_VERSION`처럼 버전 문자열을 두고, 실행 기록에 남깁니다. 평가 비교(`compare:generation`)와 같은 방식으로 "어떤 문맥 형식으로 돌린 결과인지"를 구분하려는 것입니다.

## 3. 출력 계약: Structured Output (KAN-16·18)

### 3.1 지금 코드

**요청 형식** — 스키마는 하나인데, 공급자별로 감싸는 모양이 다릅니다.

| 경로 | 스키마 | OpenAI 직접 | 학교 Gateway(FactChat) | Gemini 직접 |
| --- | --- | --- | --- | --- |
| 단계 실행 | `stepResponseSchema`(`src/execution/schema.ts:3-15`) | `text.format`, 이름 `workflow_step`, `strict: true`(`src/providers/openai.ts:7`) | `response_format.json_schema`, 이름 `workflow_step`(`src/providers/factchat.ts:21`) | 호출 전에 거부(`src/run.ts:13-14`) |
| 계획 생성 | `responseJsonSchema()` | `text.format`, 이름 `workflow_draft`(`src/generator/provider.ts:61`) | `response_format.json_schema`, 이름 `workflow_draft`(`:58`) | 지원 안 함. `CONFIG_UNSUPPORTED`(`:106`) |

**스키마 모양** — `stepResponseSchema`는 `{outputs, verdict, issues}`입니다.

- `outputs`는 출력 포트 이름을 키로 갖고, 모든 포트가 필수입니다. 선택 포트는 빈 문자열을 허용합니다.
- `verdict`는 검토 노드만 `pass`·`needs_revision`이고, 나머지는 `null`입니다.
- 최종 검토에만 `review_notes`(의견 문자열 배열, 최대 30개)가 `outputs` 앞에 하나 더 있습니다(KAN-105). Runtime은 이 값을 읽거나 저장하지 않습니다.
- `issues`는 최대 30개입니다(`src/execution/schema.ts:3-15`).

**응답 검증은 두 겹입니다.**

1. 공급자 쪽 strict 스키마(공급자가 지킨다는 보장만 있고, 우리 코드가 확인하지는 않습니다).
2. 우리 쪽 검증: `parseModelJson`(코드 펜스 하나만 벗김, `src/execution/errors.ts:18-23`) → Zod 계약(`src/execution/run.ts:83,118`). 필수 포트의 공백 금지(`:82`)처럼 Zod가 더 엄격한 곳이 있어, 최종 판단은 Zod입니다(`src/execution/schema.ts:1-2` 주석).

**실패 분류(단계 실행)** — 실패한 phase에 따라 정합니다(`src/execution/run.ts:145-151`).

| phase | 오류 코드 | 근거 |
| --- | --- | --- |
| `model_call` | `modelFailure`가 문구로 분류: `API_HTTP_<상태>`, `MODEL_RESPONSE_TOO_LARGE`, `STRUCTURED_OUTPUT_UNSUPPORTED`, `API_TIMEOUT`, `MODEL_REFUSAL`, `MODEL_INCOMPLETE`, `MODEL_EMPTY_OUTPUT`, `MODEL_CONFIG_ERROR`, 그 밖은 `MODEL_CONNECTION_ERROR` | `src/execution/errors.ts:3-17` |
| `json_parse` | `MODEL_INVALID_JSON` | `src/execution/run.ts:147-148` |
| `output_validation` | `MODEL_OUTPUT_SCHEMA_INVALID` | `src/execution/run.ts:149-150` |
| 그 밖(입력·연결) | 허용 목록의 코드 또는 `EXECUTION_INPUT_INVALID` | `src/execution/run.ts:142-144` |

- **분류 방식:** `modelFailure`는 오류 **문구의 부분 문자열**로 분류합니다(`"거절"`, `"정상 완료"`, `"60초"` 등, `src/execution/errors.ts:9-15`). Provider가 문구를 바꾸면 분류가 조용히 바뀝니다(D2).
- **재시도:** 단계 실행에는 형식 위반 재시도도, API 재시도도 없습니다. 실패하면 그 실행이 끝납니다.
- **오류 이름이 두 벌:** 계획 생성은 다른 이름을 씁니다(`INCOMPLETE_RESPONSE`·`EMPTY_RESPONSE`·`HTTP_<상태>`, `src/generator/provider.ts:67,75,78`). 화면도 계획 오류 목록(`apps/desktop/src/domain/plan.ts:14-19`)과 실행 오류 문구(`apps/desktop/src/domain/run.ts:41-49`)를 따로 둡니다.

**지원하지 않을 때**

- 단계 실행: Gemini 직접 연결이면 호출 전에 "구조화 실행" 문구로 실패하고 `STRUCTURED_OUTPUT_UNSUPPORTED`가 됩니다(`src/run.ts:13-14`, `src/execution/errors.ts:10`, 화면 `apps/desktop/src/domain/run.ts:46`).
- 계획 생성: Gemini·Claude 직접 연결은 설정 단계에서 막힙니다(`src/generator/provider.ts:106`).

### 3.2 출력 계약 (D5·D7 확정, 나머지 제안)

**[제안] 스키마의 주인** — 스키마는 호출하는 쪽(단계 실행·계획 생성)이 정합니다. 형식 변환은 공통 틀이 맡고, 공급자에게 보낼 모양은 각 Adapter가 만듭니다(KAN-16).

```
OutputContract
├─ name          // 'workflow_step' | 'workflow_draft' (공급자에게 보내는 이름, 지금 값 유지)
├─ schema        // JSON Schema (공급자에게 보냄)
└─ validate      // 우리 쪽 최종 검증 (Zod). 공급자 strict 여부와 관계없이 항상 실행
```

**[제안] 실패 분류는 4갈래** — 화면에 가는 코드 이름은 지금 것을 유지합니다.

1. 공급자가 구조화 출력을 지원하지 않음 → 호출 전에 `STRUCTURED_OUTPUT_UNSUPPORTED`
2. 응답이 JSON이 아님 → `MODEL_INVALID_JSON`
3. JSON이지만 계약 위반 → `MODEL_OUTPUT_SCHEMA_INVALID`
4. 응답 자체가 비정상(거절·미완료·빈 응답) → Provider 계약(4장)의 종료 사유로 분류

**지원하지 않는 공급자** — **[확정 D5]** Gemini 직접 연결도 구조화 출력을 지원합니다. 우리 스키마를 그 공급자 형식으로 옮길 수 없으면, 그 요청만 호출 전에 `STRUCTURED_OUTPUT_UNSUPPORTED`로 실패합니다. 조용히 일반 텍스트 요청으로 바꾸지 않습니다. 텍스트 요청으로 대신 보내면 2·3의 실패가 늘고 원인이 가려지기 때문입니다(추정).

**D5의 승인된 예외**(총괄 승인 2026-12-23) — 학교 Gateway의 Claude로 계획을 만들 때만 스키마를 시스템 지시에 적어 보내고, 같은 로컬 검증과 보정을 거칩니다. 실행 단계와 다른 연결은 D5 그대로입니다.

**재시도** — **[확정 D7]** 3(계약 위반)의 재시도는 두지 않습니다. API 재시도(429·5xx)는 지금 없고, Run·NodeRun·Attempt 기록(KAN-29 ②)과 함께 KAN-40에서 넣어 Attempt로 남깁니다.

## 4. Provider 공통 계약 (KAN-17)

### 4.1 지금 코드

**계약이 두 벌입니다.**

| | 단계 실행·Agent용 `Provider` | 계획 생성용 `GenerationProvider` |
| --- | --- | --- |
| 정의 | `src/types.ts:2-4` | `src/generator/provider.ts:7-11` |
| 요청 | `{prompt, system, maxTokens, signal?, responseSchema?}` | `{system, context, maxOutputTokens, signal}` |
| 응답 | `{provider, model, text}`. 사용량·종료 사유·응답 ID 없음 | `{value, usage, response_id}` |
| 오류 | `AgentError`(코드 없음, 문구만, `src/types.ts:6`) | `GenerationError(code, message, retryable, usage)`(`src/generator/provider.ts:12-14`) |
| HTTP | `post()`(`src/providers/http.ts:35-59`): 60초, 1MB 상한, 리다이렉트 거부, 원문을 오류에 넣지 않음 | 자체 구현(`src/generator/provider.ts:21,41-100`): 같은 60초·1MB 상한을 따로 가짐 |
| 재시도 | 없음 | 408·429·5xx를 재시도 대상으로 표시(`:66-67`), 반복은 `generate.ts:62-74` |
| 공급자 | OpenAI·Gemini 직접, FactChat(`src/run.ts:15-16`) | OpenAI 직접, FactChat(`src/generator/provider.ts:102-106`) |

**공급자 선택과 설정**

- `resolveSettings`가 `AI_BACKEND`(`factchat`·`direct`)와 `<PREFIX>_MODEL`·`<PREFIX>_API_KEY`를 읽습니다(`src/providers/config.ts:9-13,31-40`).
- Claude 직접 연결은 막혀 있습니다(`:36`).
- 출력 토큰 한도는 단계 실행에서 FactChat 16,384, 직접 연결 4,096으로 고정입니다(`src/run.ts:19`).

**종료 사유 처리(Adapter마다 다름)**

| Adapter | 거절 | 미완료 | 빈 답변 |
| --- | --- | --- | --- |
| OpenAI | `content[].type==='refusal'` → "거절"(`src/providers/openai.ts:12`) | `status!=='completed'` → "정상 완료"(`:13`) | `requireText`(`src/providers/http.ts:60-63`) |
| FactChat | `message.refusal` → "거절"(`src/providers/factchat.ts:9`) | `finish_reason!=='stop'` → "정상 완료"(`:10-11`) | `requireText` |
| Gemini | 구분 없음 | `finishReason!=='STOP'`이면 안전 차단도 "정상 완료"(`src/providers/gemini.ts:13`) | `requireText` |

**새 공급자를 더할 때 지금 고쳐야 하는 곳**

- `src/types.ts:1`(`ProviderId`), `src/providers/config.ts:2-3,36`(목록·접두사·차단)
- 새 Adapter 파일과 `src/run.ts:15-16`(선택 분기)
- 도구 루프를 쓰려면 `src/providers/tool-session.ts`(공급자별 분기가 파일 안에 있음, `:30,51`)
- 계획 생성까지 쓰려면 `src/generator/provider.ts:102-106`
- 오류 분류가 문구에 기대므로 새 Adapter의 오류 문구를 `src/execution/errors.ts:9-15`의 단어에 맞춰야 합니다.

### 4.2 공통 계약 (D1·D2·D6 확정, 필드 모양은 제안)

**[확정 D1]** 계획 생성과 단계 실행은 아래 공통 계약 하나를 씁니다. **[제안]** 필드 모양은 기획의 `ModelRequest`·`ModelResponse`(GitBook 05. 데이터 / 인터페이스 설계, Provider Adapter)를 지금 코드에 맞게 줄인 모양입니다. 필드 이름은 KAN-17이 정합니다.

```
ModelRequest
├─ system
├─ input            // 단계 문맥(2장) 또는 계획 생성 문맥
├─ output?          // 3장의 OutputContract (name, schema)
├─ maxOutputTokens
├─ tools?           // 5장. 지금 앱 경로에서는 쓰지 않음
└─ signal

ModelResponse
├─ text             // 구조화 요청이면 JSON 문자열
├─ toolCalls[]      // 도구 루프에서만
├─ finish           // 'completed' | 'incomplete' | 'refused' | 'blocked' | 'tool_calls'
├─ usage | null     // {input_tokens, output_tokens, total_tokens}. 공급자가 안 주면 null
└─ meta             // provider, model, response_id

ProviderError
├─ code             // 아래 표의 공통 코드
├─ retryable
├─ usage | null
└─ message          // 사용자 안내 문구. 공급자 원문·키를 넣지 않음
```

**공통 오류 코드와 화면 코드의 대응** — **[확정 D2]** 오류는 문구가 아니라 코드로 분류합니다. `src/execution/errors.ts`의 문구 분류도 함께 고칩니다. **[제안]** 화면에 가는 코드는 지금 이름을 유지하고, 아래처럼 공통 코드에서 바꿔 냅니다. 안전 차단은 `MODEL_REFUSAL`로 합치고, 구분은 진단 문구로만 남깁니다(D6).

| 공통 코드 | 단계 실행 화면 코드(지금) | 계획 생성 화면 코드(지금) |
| --- | --- | --- |
| `config` | `MODEL_CONFIG_ERROR` | `CONFIG_MISSING`·`CONFIG_INVALID`·`CONFIG_UNSUPPORTED` |
| `http`(상태 포함) | `API_HTTP_<상태>` | `HTTP_<상태>` |
| `timeout` | `API_TIMEOUT` | `API_TIMEOUT` |
| `too_large` | `MODEL_RESPONSE_TOO_LARGE` | `RESPONSE_TOO_LARGE` |
| `refused` | `MODEL_REFUSAL` | `MODEL_REFUSAL` |
| `blocked`(안전 필터) | `MODEL_REFUSAL` **[확정 D6]** | `MODEL_REFUSAL` **[확정 D6]** |
| `incomplete` | `MODEL_INCOMPLETE` | `INCOMPLETE_RESPONSE` |
| `empty` | `MODEL_EMPTY_OUTPUT` | `EMPTY_RESPONSE` |
| `unsupported_output` | `STRUCTURED_OUTPUT_UNSUPPORTED` | `CONFIG_UNSUPPORTED` |
| `network` | `MODEL_CONNECTION_ERROR` | `NETWORK_ERROR` |
| `cancelled` | 실행 쪽에서 `CANCELLED_OR_TIMEOUT` | `CANCELLED` |

**공급자별 차이를 두는 자리** — Adapter 파일 안에만 둡니다.

- 요청 모양(엔드포인트, 메시지 형식, 구조화 출력 감싸기)
- 종료 사유 해석(위 표의 세 줄)
- 사용량 필드 이름(`prompt_tokens` ↔ `input_tokens`)
- 도구 호출 형식과 대화 이력 보존(5장)

HTTP 공통 처리(시간 제한·크기 상한·리다이렉트·원문 차단)는 `post()` 하나로 모읍니다. 계획 생성의 `readBounded`는 같은 일을 하는 두 번째 구현입니다.

**새 공급자를 더할 때 고칠 곳(목표)** — 세 곳으로 줄입니다.

1. Adapter 파일 하나
2. 공급자 목록·설정 한 곳
3. 그 공급자의 모의 HTTP 테스트

오류 분류 문구를 맞추는 일은 없어집니다(D2 확정). Anthropic 직접 연결(KAN-17)이 이 목표의 첫 확인 사례입니다.

**두 계약의 통합** — **[확정 D1]** 하나로 합칩니다. KAN-17이 계약과 단계 실행 쪽을, KAN-16이 계획 생성 쪽 이전을 맡습니다.

**사용량·재시도** — 단계 실행도 사용량을 받아 시도(Attempt) 기록에 남깁니다(KAN-106). 기록 형식은 [Runtime Sidecar 계약](runtime-sidecar-contract.md) 3.10의 「토큰 사용량」에 있습니다. **[제안]** 재시도 정책은 Provider가 아니라 호출하는 쪽(단계 실행·계획 생성)이 `retryable`을 보고 정합니다. 계획 생성은 지금 이렇게 하고 있고, `retryable`이 아닌 끊긴 답(`incomplete`)도 같은 횟수 안에서 다시 시도합니다(KAN-104, `src/generator/generate.ts:70`). 단계 실행의 API 재시도는 KAN-40(KAN-29 다음 단계)에서 넣습니다(D7 확정). `runStep`의 `retryable`도 그때 더합니다(6.1 표 6번).

**출력 토큰 한도** — **[확정 D9]** 단계 실행의 출력 토큰 한도는 고정값(`src/run.ts:19`)이 아니라 단계 계약의 설정값(`maxOutputTokens`)으로 두고, 기본값은 8,192로 합니다. 학교 Gateway의 값(지금 16,384)은 결정에 언급이 없어 9장에 확인할 것으로 남겼습니다.

## 5. Agent Loop와 Tool Calling

### 5.1 지금 코드

**구조** — `runToolLoop(session, limits, signal, link)`(`src/tool-loop.ts:10-42`)이 공급자와 무관한 반복을 맡습니다. 공급자별 대화는 `ToolSession.next(results)`가 맡습니다(`src/tool-loop.ts:5`).

- OpenAI·Gemini 직접: `src/providers/tool-session.ts:9-70`
- FactChat: `src/providers/factchat.ts:27-51`

**반복 규칙**

- 모델 응답에 도구 호출이 없으면 끝입니다. 텍스트가 비면 실패합니다(`src/tool-loop.ts:25-28`).
- 마지막 모델 호출에서 나온 도구 호출은 실행하지 않습니다(`:30`). 결과를 모델에 돌려줄 수 없기 때문입니다.
- 도구 호출 ID가 비거나 중복이면 실패합니다(`:32-33`).

**한도**

- 모델 호출: 기본 4, 최대 10. 도구 호출: 기본 8, 최대 20(`src/tool-loop.ts:10,15-17`, 단계 설정 `src/workflow/schema.ts:14`).
- 공급자 요청마다 출력 토큰 한도가 있습니다: 직접 4,096(`src/providers/tool-session.ts:33,53`), FactChat 16,384(`src/providers/factchat.ts:35`).
- 첫 프롬프트는 10,000자까지입니다(`src/providers/tool-session.ts:11`).

**도구**

- **등록된 도구:** `file`(읽기·만들기·덮어쓰기·삭제 4동작)과 `text_stats`입니다(`registry/tools.json`, 읽기와 검사 `src/tools/registry.ts:8`).
- **실행할 수 있는 도구:** `text_stats` 하나입니다. Runtime 안에서 바로 계산하고(`src/tools/calculators/text-stats.ts`), 외부·로컬 시스템에 닿지 않습니다. 모델에 보여 주는 도구 정의도 이것뿐입니다(`src/tools/registry.ts:26-27`). `file`은 정책이 읽을 값만 등록되어 있고 실행하는 코드가 없습니다.
- 실행할 수 없는 도구나 잘못된 인수는 `TOOL_NOT_ALLOWED`·`INVALID_TOOL_INPUT` 결과로 모델에 돌려줍니다(`src/tools/registry.ts:46-51`).

**기록**

- 반복 이벤트는 `ModelTurn`·`ToolCompleted`(`src/tool-loop.ts:6,22,36`)입니다.
- 실행 기록에는 `toolTrace`(모델 호출 수와 도구 결과)만 남깁니다(`src/workflow/tool-executor.ts:16-17`, 형식 `src/workflow/tool-trace.ts:4-10`).
- 원시 모델 응답·reasoning·인증 정보·도구 입력 원문은 남기지 않습니다(`src/workflow/tool-executor.ts:16` 주석).
- 공급자 대화 이력(OpenAI reasoning 항목, Gemini thoughtSignature)은 세션 안에서만 보존합니다(`src/providers/tool-session.ts:8,48,66-67`).

**단계 실행과의 연결**

- Sidecar 경로에서만 쓰입니다: 단계에 `tools`가 있으면 도구 루프(`src/workflow/executors.ts:17`, `src/workflow/tool-executor.ts:9-21`), 없으면 Agent 1회 호출(`src/agent-runner.ts:13-28`)입니다.
- 앱 경로(`executeDraft`)에는 도구 루프가 없습니다. 도구가 필요한 계획은 준비 검사에서 막힙니다(`src/execution/readiness.ts:15-16,21`).
- `agents.ts`의 고정 역할 3개(`planner`·`writer`·`reviewer`, `src/agents.ts:1-14`)도 Sidecar 경로와 CLI에서만 씁니다. 앱 경로의 단계 지시는 계획의 `task`에서 옵니다.

### 5.2 Agent Loop의 자리 (D8 확정, 나머지 제안)

**[제안] 단계 실행 방식** — 단계 하나의 실행은 다음 둘 중 하나입니다.

- **단발 호출:** 지금 앱 경로. 구조화 출력 1회.
- **도구 루프:** 구조화 출력을 마지막 답으로 받는 반복.

어느 쪽을 쓸지는 단계의 `required_tools`가 정합니다. 기획의 Work Step `Execution: Auto | Model | Agent`(GitBook 04. Workflow 설계)와 같은 자리입니다.

**[제안] 도구 루프의 끝** — 도구 루프의 마지막 답도 3장의 출력 계약(`{outputs, verdict, issues}`)으로 검증합니다. 지금 루프의 끝은 "비어 있지 않은 텍스트"뿐이라(`src/tool-loop.ts:26`) 포트별 출력과 맞지 않습니다.

**[제안] 한도와 기록** — 한도는 지금 값(4·8)을 단계 기본값으로 두고, 실행 기록에는 지금의 `toolTrace` 수준만 남깁니다. 원문을 남기지 않는 규칙은 기획의 로그 정책(GitBook 06. 개발 규칙: Prompt / Response 전문, API Key, Authorization Header는 일반 로그에 저장하지 않음)과 같습니다.

**[제안] 도구 실행의 주인** — 도구 실행 자체는 6.2의 Tool Gateway로 넘깁니다. Agent Loop는 "모델이 요청한 도구 호출을 Tool 계약으로 바꿔 넘기고, 결과를 모델에 돌려주는 일"만 맡습니다.

**적용 시점** — **[확정 D8]** Tool Gateway와 Tool 계약이 정해질 때까지 앱 경로는 지금처럼 도구가 필요한 계획을 준비 검사에서 막습니다(`src/execution/readiness.ts:15-16,21`). 도구 루프는 그 뒤에 앱 경로에 넣습니다.

## 6. 경계

### 6.1 Runtime 실행 엔진과의 경계

**전제(총괄 결정)**

- KAN-28: 앱 계획을 sidecar `task.run`으로 실행합니다(B안).
- KAN-29: 실행 형식을 통합하고 병렬로 실행합니다(C안).
- 실행 기록 저장은 우선 Runtime이 맡습니다. Rust로 옮기는 것은 KAN-21 뒤입니다.

| 맡는 일 | Runtime 실행 엔진(Lead·dev-runtime) | 단계 내부(Agent / AI) |
| --- | --- | --- |
| 무엇을 언제 | 다음 노드 고르기, 입력 모으기, 병렬·순서, 취소·시간 제한 | — |
| 단계 상태 | `step.status` 이벤트(`Running`·`Completed`·`Attention`·`Failed`·`Cancelled`·`Skipped`. PR #67 브랜치 `src/execution/run.ts`의 `StepStatus`) | 상태를 직접 내지 않음. 결과·오류를 돌려줄 뿐 |
| 기록 | `ExecutionRecord`·체크포인트 저장(`src/execution/run.ts:20-34,38-41`) | 단계 결과(`outputs`·`verdict`·`issues`), 도구 기록을 돌려줌. 사용량은 `onUsage`로 알림(KAN-106) |
| 검토·자동 수정 | 다시 돌릴 노드 정하기, 한도(`src/execution/run.ts:123-134`) | 검토 판정(`verdict`·`issues`)을 내는 것까지 |
| 문맥·출력·Provider | — | 2·3·4장 |

**경계면: `runStep`** — **[확정 D4]** 단계 하나를 부르는 함수 하나로 정합니다. KAN-29 ②가 이 경계를 먼저 만들었습니다(브랜치 `feat/KAN-29-parallel-run-model` @13fb4da, `src/execution/step.ts`. `develop`에는 아직 없음). 이 절의 줄 번호는 그 커밋 기준입니다. 동작을 바꾸지 않으려고 가장 작은 모양으로 만들었으므로, 아래에 **지금 모양**(구현)과 **가려는 모양**(제안)을 나눠 적습니다. 가려는 모양의 필드는 해당 작업이 정합니다.

**지금 모양** (`src/execution/step.ts`의 `StepCall`·`StepRequest`·`StepResult`·`runStep`. 아래 블록은 처음 만든 커밋이 아니라 KAN-106의 코드에 맞춘 것입니다)

```
runStep(request: StepRequest, call: StepCall) -> Promise<StepResult>

StepCall = (prompt, signal, output?) -> Promise<string | {text, usage | null}>   // 모델 호출. Runtime이 넘김. output은 요청할 답 형식(이름과 JSON Schema)

StepRequest
├─ node             // id, name, task, output_ports (input_ports는 넘기지 않음)
├─ intent
├─ inputs           // 포트별 값. 필수 입력 검사(MISSING_STEP_INPUT)는 Runtime이 먼저 함
├─ revision         // StepRevision | null
├─ reviewRound      // 이 실행의 자동 수정 횟수
├─ missing?         // 비운 채 도는 입력 [{port, source_node, reason}] (KAN-49)
├─ rejection?       // 그 입력이 거절 때문에 비었는지 (KAN-72)
├─ requestUpdates?  // 고친 계획이 처음 계획과 달라진 것 (KAN-103)
├─ limits
│  ├─ contextChars  // 문맥 한도 (40,000)
│  └─ outputChars   // 포트별 목표 글자 수. 후속 단계 fan-in으로 Runtime이 계산(src/execution/run.ts:114-124)
├─ sources?         // 입력이 온 곳. 문맥 한도 초과를 설명할 때만 씀
├─ signal
├─ beforeCall?      // 문맥 검사 뒤·모델 호출 전에 Runtime이 체크포인트 저장과 Running 보고. 오류는 그대로 던짐
└─ onUsage?         // 모델 호출이 답하거나 실패한 즉시 사용량(모르면 null)을 알림. StepCall이 글자만 돌려주면 부르지 않음 (KAN-106)

StepResult
├─ ok: true  → outputs, verdict ('pass' | 'needs_revision' | null), issues
└─ ok: false → code, message, phase, fields, retryable, cause
               // phase: input_routing | model_call | json_parse | output_validation
```

**6.1 초안과의 차이와 정리** — KAN-29 ②의 첫 구현을 초안과 비교한 표입니다. 그 뒤에 들어간 것은 칸 안에 작업 번호로 적었습니다. (가)는 문서를 구현에 맞춘 것입니다. (나)는 구현이 나중에 문서 쪽으로 가야 하는 것입니다.

| # | 차이 | 정리 | 가려는 모양과 맡을 작업 |
| ---: | --- | --- | --- |
| 1 | 모델 호출 함수 `call`을 두 번째 인자로 받음(`src/execution/step.ts:62`). 프롬프트 문자열을 받는 `StepCall` 그대로 | **(가)+(나)** | 모델 호출을 Runtime이 주입하는 구조는 유지합니다(가). 가짜 함수로 단계 실행을 시험하는 지금 방식(7장)도 이 구조 덕분입니다. 다만 `StepCall`은 프롬프트 문자열만 받아서 시스템 지시문·출력 토큰 한도가 오가지 못합니다. 사용량은 KAN-106부터 답과 함께 돌려줄 수 있습니다(`{text, usage}`. 글자만 돌려주는 함수도 그대로 받습니다). **KAN-17**에서 공통 계약의 `ModelRequest`를 받고 `ModelResponse`를 돌려주는 함수로 바꿉니다(나). 시스템 지시문은 지금 호출하는 쪽마다 다르므로(`src/task/desktop.ts:72`, `src/execution/cli.ts:43`) 그때 단계 내부로 옮깁니다 |
| 2 | `reviewRound`, `limits.outputChars` 추가. 출력 토큰·도구 호출 한도는 없음 | **(가)+(나)** | 두 필드는 지금 문맥에 그대로 들어가는 값이라 문서에 넣습니다(가). `limits.outputTokens`(D9, 기본 8,192)는 Provider 쪽 자리를 **KAN-17**이 만든 뒤 Runtime이 넘깁니다. 넘기는 쪽은 **KAN-40** 또는 그 뒤의 Runtime 작업입니다(범위 조정 필요, `issue-edits.md`). 도구 호출 한도는 D8에 따라 Tool Gateway 뒤입니다(나) |
| 3 | `beforeCall` hook 추가(`src/execution/step.ts:34-35,86`) | **(가)** | 문맥 한도 검사 → 저장·`Running` → 모델 호출 순서를 Runtime이 지키는 자리입니다. 이 순서 덕분에 문맥 초과는 `Running` 없이 `Failed`만 나갑니다. hook 오류(저장 실패)는 단계 실패가 아니라 Runtime 오류이므로 결과로 바꾸지 않고 던지는 것이 맞습니다 |
| 4 | `phase`가 `context` 대신 `input_routing`(`src/execution/step.ts:37`) | **(가)** | `execution.json`의 `diagnostic.phase`에 저장되는 값이라 이름을 바꾸지 않습니다. `runStep` 안에서 `input_routing`은 "문맥 만들기와 한도 검사"를 뜻합니다(`:64-85`). `tool`은 도구 루프가 들어올 때(D8 뒤) 더합니다 |
| 5 | `fields`·`cause` 추가(`src/execution/step.ts:40,56`) | **(가)** | `fields`는 계약 위반 위치(Zod 경로, 최대 10개)이고 진단에 저장합니다. `cause`는 원래 예외이며 Runtime 안에서만 씁니다. 공급자 원문이 들어 있을 수 있으므로 **저장하거나 이벤트로 내보내지 않습니다**(`src/execution/run.ts:175-179`가 지킴: 진단에는 `failure.message`·`fields`만 저장) |
| 6 | `usage`·`toolTrace`·`retryable` 없음. `retryable`(KAN-40)과 `usage`(KAN-106)는 그 뒤에 들어감 | **(나)** | `retryable`은 **KAN-40**이 지금의 오류 코드로 넣었습니다(`API_HTTP_429`·`API_HTTP_5xx`). 공통 오류의 `retryable`(D2, **KAN-17**)로 바꾸는 일은 남아 있습니다. `usage`는 **KAN-106**이 넣었습니다. `runStep`의 결과에 싣지 않고, 모델 호출이 답하거나 실패한 즉시 `StepRequest.onUsage`로 Runtime에 알립니다. Runtime은 그 시도의 기록에 적습니다. 성공·실패·취소로 갈라지는 결과마다 싣지 않아도 되고, 결과를 만들기 전에 끊겨도 값이 남기 때문입니다. `toolTrace`는 D8에 따라 Tool Gateway 뒤입니다 |

**가려는 모양** ([제안], 위 (나)를 모두 반영한 뒤)

```
runStep(request: StepRequest, model: ModelCall) -> Promise<StepResult>

ModelCall = (ModelRequest) -> Promise<ModelResponse>   // 4.2의 공통 계약 (KAN-17)

StepRequest   = 지금 모양 + limits.outputTokens (D9)  [+ limits.tools, 도구 루프 뒤]
StepResult    = 지금 모양
├─ ok: true  → outputs, verdict, issues                         [+ toolTrace, 도구 루프 뒤]
└─ ok: false → code, message, phase, fields, retryable, cause
```

**지금 모양에서도 지키는 규칙**

- **취소의 주인은 Runtime입니다.** 취소·시간 제한으로 중단되면 `runStep`은 그 시점의 `phase`로 실패 결과를 돌려줄 수 있습니다(예: `model_call` → 연결 오류 코드). Runtime은 결과 코드 대신 `signal.aborted`를 보고 `cancelled`·`CANCELLED_OR_TIMEOUT`으로 기록합니다(`src/execution/run.ts:174-178`). 단계 결과만 보고 취소 여부를 판단하지 않습니다.
- **프롬프트 키는 그대로입니다**(D4). `runStep` 안의 문맥 조립(`src/execution/step.ts:71-84`)은 2.1의 키를 바꾸지 않았습니다. Demo·이어하기·CLI는 아직 프롬프트를 파싱하므로, 이 파싱을 없애는 일은 1번(나)의 `ModelCall` 전환과 함께 합니다. Demo 고정 응답은 `ModelRequest`를 보거나 `StepRequest`를 받는 가짜 `ModelCall`로 바꾸면 됩니다(추정).
- **문맥 조립은 KAN-15의 자리입니다.** KAN-15의 Context Builder는 `runStep` 안(`src/execution/step.ts:66-85`)만 바꾸면 되고, Runtime(`src/execution/run.ts`)은 고치지 않아도 됩니다. PR #67과 `executeDraft`를 함께 고치는 충돌(10장)은 KAN-29 ②가 병합되면 줄어듭니다.
- `step.status` 이벤트, 기록 저장, 재실행·이어하기, 검토 상태 결정(자동 수정 중은 완료, 사람이 봐야 할 때만 확인 필요)은 Runtime에 남습니다. 단계 내부는 `verdict`를 낼 뿐입니다.
- **Attempt:** Run·NodeRun·Attempt 기록은 Runtime이 만듭니다(KAN-29 ②). 단계 내부는 한 번의 시도 결과만 돌려줍니다. **[확정 D7]** API 재시도는 이 Attempt 기록과 함께 넣습니다. 실제로 넣는 작업은 KAN-29의 다음 단계인 KAN-40입니다.

### 6.2 Tool Gateway·정책(코어, 1월)과의 경계

**지금 코드** — Tool Gateway는 없고, 호출을 넘길 자리(`ToolGateway`, `src/tools/contract.ts:71`)만 있습니다. `effect: "none"`으로 등록된 도구는 Runtime 안의 `executeTool`이 바로 계산하고(`src/tools/registry.ts:46-51`), 그 밖의 호출은 실행하지 않고 막습니다.

**Provider 호출과 외부 전송 정책** — Provider 호출은 Node가 직접 HTTPS로 보냅니다(`src/providers/http.ts:40-43`). 기획은 Provider 호출도 외부 데이터 전송으로 보고 Outbound Policy를 적용하라고 합니다(GitBook 05. 보안 및 권한 설계). 지금 코드에는 이 정책 검사가 없습니다.

**키** — `.env` 값을 읽어 씁니다(`src/providers/config.ts:37`). 기획의 `secret_ref` → Rust Secret Manager 구조는 아직 없습니다. 실행 기록에는 키 값을 가린 문자열만 저장합니다(`src/execution/report.ts:8`의 `redactSecrets`, 호출 `src/task/desktop.ts:41`).

**[제안] 경계**

- **Tool 계약은 Agent / AI와 코어가 함께 정합니다**(기획 07. 팀 역할의 공동 설계 영역). Agent Loop는 모델의 도구 호출을 기획의 `ToolRequest`(`tool_id`·`action`·`arguments`·`permission_context`·`execution_context`)로 바꿔 Tool Registry에 넘깁니다. `ToolResult`(`success`·`output`·`error`·`artifacts[]`·`metadata`)를 모델에 돌려줍니다.
- **로컬에 영향을 주는 도구는 반드시 Rust Tool Gateway를 거칩니다.** 정책 판정(ALLOW·ASK·DENY)과 승인 대기는 코어와 Runtime이 맡습니다. 단계 내부는 ASK를 "승인 대기 결과"로 받아 루프를 멈추고 Runtime에 돌려줍니다. 기다리는 동안 모델 호출을 붙잡지 않습니다.
- **`text_stats`처럼 순수 계산만 하는 내부 도구는 명시적으로 등록된 `effect: "none"` 도구일 때만 Gateway 밖(Runtime)에서 실행합니다.** 미등록 이름은 Gateway로 보내 정책 DENY와 감사 기록 대상으로 둡니다([보안·권한 설계](security-design.md) 3.2). 예외로, 계산 도구의 인수 오류가 있는 차례는 로컬에 영향을 주는 호출을 하나도 실행하지 않고 모델에 돌려주므로 Gateway에 넘기지 않습니다(같은 문서 4.3). D8은 그대로이고, 앱 경로의 도구는 호스트가 Gateway 지원을 알린 뒤에만 켜집니다(같은 문서 3.4·11장).
- **Provider 호출의 Outbound Policy와 `secret_ref`는 코어의 정책 작업이 생긴 뒤 Provider 공통 계약에 자리만 둡니다.** 예를 들어 요청 전 검사 hook, 키를 `secret_ref`로 받는 설정이 그 자리입니다. 이 문서는 그 정책 내용을 정하지 않습니다.
- 보안·권한 설계(Tool Gateway, 정책, 허가, Secret, 외부 전송 검사, 감사 기록)는 [보안·권한 설계](security-design.md)(KAN-67)에서 정했습니다.

## 7. Live 없이 검증하는 방법

AI 쪽 작업은 실제 모델 호출 없이 개발·검증합니다. 목표는 "`.env`에 키만 넣으면 쓸 수 있는 상태"입니다.

| 층 | 방법 | 지금 있는 것 |
| --- | --- | --- |
| Adapter(요청 모양·응답 해석·오류) | **모의 HTTP**: `Transport`(=`fetch` 대체)를 넘겨 요청 본문을 단언하고 정상·거절·미완료·HTTP 오류·크기 초과 응답을 돌려줌 | `Transport` 주입(`src/providers/http.ts:2`, `src/run.ts:9`). 테스트 `tests/providers.test.ts`, `tests/factchat.test.ts`, `tests/tools.test.ts` |
| 단계 실행(문맥·출력 계약·실패 분류·검토 반복) | **고정 응답**: `StepCall` 자리에 가짜 함수를 넣어 프롬프트를 단언하고 정해진 JSON을 돌려줌 | `tests/execution.test.ts`(예: `:17,24,43`) |
| 계획 생성 | **고정 Provider**: `GenerationProvider`를 고정 초안으로 대체 | `sampleDraft`(`src/generator/demo.ts:10`), 평가 fixture(`src/evaluation/generator.ts:54`) |
| 앱 전체 흐름 | **Demo**: 고정 계획(`src/task/desktop.ts:20-32`)과 고정 단계 응답(`:68-70`) | 앱의 Demo 모드 |

**[제안] 지킬 것**

1. 새 Adapter(KAN-17 Anthropic, KAN-18 Gemini 구조화)는 모의 HTTP 테스트로 다음을 모두 확인합니다: 요청 본문 모양(구조화 출력 감싸기 포함), 정상 응답, 거절, 미완료, 안전 차단(`MODEL_REFUSAL`로 분류, D6), 옮길 수 없는 스키마(호출 없이 실패, D5), HTTP 401·429, 크기 초과. 실제 공급자 응답 예시는 공식 문서의 형식을 따르고, 테스트에 출처를 적습니다.
2. Context Builder(KAN-15)는 고정 응답 테스트로 다음을 확인합니다: 문맥 키 순서, 한도 경계(한도 바로 아래 통과·바로 위 실패), 수정 회차 문맥.
3. Demo가 프롬프트 형식에 기대는 지금 구조(2.1)를 바꾸면 Demo 테스트(`tests/desktop.test.ts`)와 이어하기 테스트(`tests/execution-resume.test.ts`)를 같이 돌립니다.
4. Demo·고정 응답 결과는 실제 AI 답변이 아니므로 검증 기록에 Demo / Live를 구분해 적습니다. Live 확인은 총괄이 따로 정합니다.

## 8. 기획과 지금 코드의 차이

| 항목 | 기획(GitBook) | 지금 코드 |
| --- | --- | --- |
| Provider 계약 | `ModelRequest`(model·messages·system·tools·generation_options·response_format) / `ModelResponse`(content·tool_calls·usage·finish_reason·metadata)로 정규화(05. 데이터 / 인터페이스 설계) | 두 벌: `Provider`(`src/types.ts:2-4`, 사용량·종료 사유 없음)와 `GenerationProvider`(`src/generator/provider.ts:7-11`). 도구 호출은 별도 `ToolSession`(`src/tool-loop.ts:5`) |
| 공급자 | OpenAI·Anthropic·Gemini·Other/Local | OpenAI·Gemini 직접, Claude는 학교 Gateway로만(`src/providers/config.ts:36`). 계획 생성은 OpenAI 직접·Gateway만(`src/generator/provider.ts:106`) |
| SDK | 공급자 SDK는 Adapter 내부에서만 | SDK 없이 HTTP 직접(`src/providers/http.ts:35-59`). 기획과 어긋나지 않음 |
| 오류 분류 | Error Category와 공급자별 재시도 정책 분리(08. 위험요소 및 대응) | 문구 부분 문자열로 분류(`src/execution/errors.ts:9-15`). 단계 실행은 재시도 없음, 계획 생성만 재시도(`src/generator/generate.ts:62-74`) |
| Prompt / Context | Work Step은 Prompt 하나 중심, System Context·Tool 정보·선행 Output은 Runtime이 조합(04. Workflow 설계) | 계획의 `task`(목적·지시·완료 조건 등 여러 필드)를 그대로 JSON에 넣음(`src/execution/run.ts:97`). 조합은 실행 엔진 함수 안에 있음(`:95-108`) |
| Structured Output | `response_format` 공통 필드 | OpenAI·Gateway는 strict JSON Schema(`src/providers/openai.ts:7`, `factchat.ts:21`), Gemini 직접은 미지원(`src/run.ts:13-14`) |
| Agent Loop | Work Step `Execution: Auto/Model/Agent`, Tools `Auto/선택` | 앱 경로는 단발 호출만. 도구 루프는 Sidecar 경로에만(`src/workflow/executors.ts:17`) |
| Tool 계약 | `ToolRequest`/`ToolResult`, Tool Registry → Local(Rust Gateway)·MCP·Remote | 계약과 등록 항목(`src/tools/contract.ts`, `registry/tools.json`). 실행하는 것은 Runtime 안의 `text_stats` 하나. Gateway·MCP 없음 |
| 실행 기록 단위 | Run·NodeRun·Attempt, 재시도는 Attempt로 남김(05. 도메인 및 실행 모델) | `ExecutionRecord.steps[]`에 시도마다 한 줄(`attempt` 번호, `src/execution/run.ts:31,120`). API 재시도·형식 재시도는 기록 없음 |
| 사용량 | `ModelResponse.usage` | 단계 실행은 시도마다 기록(KAN-106, `src/execution/usage.ts`). 계획 생성은 합계(`src/generator/generate.ts:50-53`) |
| 키 | `secret_ref` → Rust Secret Manager → Stronghold | `.env` 직접(`src/providers/config.ts:37`), 기록에서는 가림(`src/execution/report.ts:8`) |
| 외부 전송 정책 | Provider 호출도 Outbound Policy 대상(05. 보안 및 권한 설계) | 정책 검사 없음 |
| 스트리밍 | Token Stream은 Transient Event로 Tauri Channel(06. 구현 구조) | 스트리밍 없음(`stream: false`, `src/providers/factchat.ts:20`) |
| 동시 실행 | Provider별 Concurrency / Rate Limit은 Adapter 단위(06. 구현 구조) | 순차 실행이라 해당 없음. Adapter에 동시성 제어 없음 |

## 9. 결정된 것 (총괄 결정 2026-12-17)

총괄이 아래 9가지를 정했습니다(2026-12-17). 모두 이 문서 초안의 권장안입니다. 고르지 않은 선택지는 짧게만 남깁니다.

| # | 결정 | 한 줄 이유 | 고르지 않은 선택지 |
| --- | --- | --- | --- |
| D1 | Provider 계약을 하나로 합침(4.2). KAN-17이 계약과 단계 실행 쪽을, KAN-16이 계획 생성 쪽 이전을 맡음 | HTTP 처리(`post`·`readBounded`)와 오류 이름이 두 벌이라 새 공급자를 두 번 붙여야 함 | A 두 벌 유지 / C 계획 생성 계약 기준(도구 호출 자리가 없음) |
| D2 | 오류를 문구가 아니라 코드로 분류. `src/execution/errors.ts`도 함께 고침. 화면 코드 이름은 유지 | 문구를 맞추는 수정이 반복됨(KAN-3·11·12) | A 문구 부분 문자열(지금) |
| D3 | 단계 문맥이 한도를 넘으면 지금처럼 `CONTEXT_LIMIT`로 실패 | 자동 축소·요약은 사용자 모르게 결과 품질을 바꿈 | B 자동 축소 / C 모델 요약 |
| D4 | 지금은 프롬프트 JSON 키를 유지. `runStep` 경계(6.1)는 KAN-29 때 Runtime과 함께 | `executeDraft`를 PR #67도 고치고 있어 지금 크게 바꾸면 충돌 | — (A → B 순서로 둘 다 채택) |
| D5 | Gemini 직접 연결도 구조화 출력 지원. 옮길 수 없는 스키마면 그 요청만 `STRUCTURED_OUTPUT_UNSUPPORTED`로 실패. 예외: 학교 Gateway의 Claude로 계획을 만들 때만 스키마를 시스템 지시에 적어 보내고 같은 로컬 검증과 보정을 거침(총괄 승인 2026-12-23). 실행 단계와 다른 연결은 D5 그대로 | 같은 Zod 검증을 거치면 공급자와 관계없이 결과 형식이 같음 | B 지금처럼 전부 호출 전 실패 |
| D6 | 안전 필터 차단을 `MODEL_REFUSAL`로 합침. 구분은 진단 문구로만 | 화면 안내와 사용자가 할 일이 같고, 계획 화면의 코드 목록을 늘리지 않음 | B 새 코드 |
| D7 | 단계 실행 재시도는 지금 없음. KAN-29의 Attempt 기록과 함께 API 재시도(429·5xx) 도입 | 기록 없는 재시도는 기획의 "재시도는 Attempt로 남긴다"와 어긋남 | C 계약 위반 재시도까지(비용 두 배 가능) |
| D8 | Tool Gateway·Tool 계약이 정해질 때까지 앱 경로에서 도구를 지금처럼 막음 | 루프 끝 검증과 승인 대기 처리가 함께 필요하고, 내부 계산 도구만으로는 이득이 작음 | B 내부 계산 도구만 먼저 허용 |
| D9 | 단계 출력 토큰 한도를 고정값이 아닌 단계 계약의 설정값으로, 기본 8,192 | 포트 상한 20,000자에 비해 직접 연결 4,096토큰이 작아 잘릴 수 있음(추정, Live 미확인) | A 지금 고정값(직접 4,096·Gateway 16,384) |

**누가 구현하는지**

| # | 구현할 작업 | 비고 |
| --- | --- | --- |
| D1 | KAN-17(계약·단계 실행 쪽), KAN-16(계획 생성 `GenerationProvider` 이전) | KAN-17 이슈의 "`types.ts`의 `Provider` 기준" 문장은 고쳐야 함 |
| D2 | **범위 조정 필요** | `src/execution/errors.ts`는 dev-runtime 영역이고 지금 어느 이슈에도 없음. KAN-17에 넣고 dev-runtime이 리뷰하는 안을 `.agents/work/KAN-32/issue-edits.md`에 적음 |
| D3 | KAN-15 | 지금 동작 유지를 테스트로 고정. 입력별 크기 진단(2.2)은 결정 밖이라 제안으로 남김 |
| D4 | KAN-15(키 유지), KAN-29(`runStep` 경계) | KAN-29 2단계 brief에 넣을 내용은 issue-edits.md 끝에 적음 |
| D5 | KAN-18 | 선행 KAN-16 |
| D6 | KAN-18 | 일반 호출과 도구 루프 모두 |
| D7 | KAN-29 | 지금 맡을 AI 작업 없음 |
| D8 | 맡을 작업 없음 | 지금 동작(`src/execution/readiness.ts:15-16,21`) 유지. Tool 계약은 코어와 함께 1월에 |
| D9 | **범위 조정 필요** | `src/run.ts:19`의 고정값은 지금 어느 이슈에도 없음. Provider 요청의 `maxOutputTokens` 자리는 KAN-17에, 단계 계약 `limits`로 넘기는 일은 KAN-29에 넣는 안을 issue-edits.md에 적음 |

**결정 뒤에도 남은 확인**

- D9의 학교 Gateway 값: 결정은 "기본 8,192"만 말합니다. 지금 Gateway의 16,384(`src/run.ts:19`)도 8,192로 내릴지는 정해지지 않았습니다(미확인). 내리면 지금 Gateway에서 되던 긴 출력이 잘릴 수 있습니다(추정).
- D3의 진단: 초안의 A안에는 "진단에 입력별 크기를 더함"이 들어 있었지만, 결정 설명은 "지금처럼 실패"만 말합니다. 그래서 진단은 제안으로 남겼습니다.

## 10. 팀원 작업과의 관계

이 문서를 쓸 때(2026-12-17) AI 담당(woo)이 올린 브랜치·PR은 없었습니다(`gh pr list --state open`, `git branch -r`로 확인). 이슈 #51~#54의 배경·완료 조건을 위 결정에 맞추는 수정 초안은 `.agents/work/KAN-32/issue-edits.md`에 있고, 매니저가 반영합니다.

| 작업 | 결정에 따라 할 일 | 조정이 필요한 곳 |
| --- | --- | --- |
| KAN-15 Context Builder (#51) | 2.2의 입출력과 순서 유지, 한도 초과 시 `CONTEXT_LIMIT` 실패 유지(D3), 프롬프트 키 유지(D4) | KAN-29 ②가 병합되면 문맥 조립은 `src/execution/step.ts`의 `runStep` 안에만 있으므로, 그 위에서 작업하면 `executeDraft`(PR #67) 충돌을 피함 |
| KAN-16 Structured Output (#52) | 3.2의 `OutputContract`, 실패 4갈래, 계획 생성 Provider를 공통 계약으로 이전(D1), Gemini 지원 틀(D5) | "본사 Gemini를 지원할지 정한다" 완료 조건은 D5로 정해졌으므로 바꿈 |
| KAN-17 Provider 계약 (#53) | 4.2의 공통 계약 하나(D1), 코드 기반 오류 분류(D2), 출력 토큰 설정 자리(D9) | 이슈의 "`types.ts`의 `Provider` 기준"은 D1과 다름. `errors.ts`(dev-runtime 영역)와 `src/run.ts:19`는 범위 조정 필요 |
| KAN-18 Gemini (#54) | 구조화 출력 지원(D5), 안전 차단은 `MODEL_REFUSAL`(D6), 일반 호출과 도구 루프의 같은 분류 | 선행 KAN-16. 새 화면 코드는 생기지 않음 |
| KAN-28 `task.run` (PR #67) | 단계 상태 이벤트는 Runtime 몫(6.1) | `StepObserver` 추가와 Context Builder 분리가 같은 함수 |
| KAN-29 실행 형식 통합(C안) | ②(@13fb4da)에서 `runStep` 경계(D4)와 Run·NodeRun·Attempt 기록을 만듦. 6.1 초안과의 차이 6가지는 6.1 표에 정리 | 남은 일은 KAN-40: API 재시도·`retryable`(D7), 단계 `limits`의 출력 토큰(D9, 범위 조정 필요) |
| KAN-17 (`runStep` 쪽) | 6.1 표 1·6번: `StepCall`을 공통 계약의 `ModelCall`로(`usage`는 KAN-106에서 끝남) | `runStep` 시그니처가 바뀌므로 dev-runtime과 함께 |
| KAN-30 평가 도구 (PR #69) | 단계 문맥 버전을 기록에 남기면 평가 비교에도 쓸 수 있음(2.2, 제안) | 없음 |

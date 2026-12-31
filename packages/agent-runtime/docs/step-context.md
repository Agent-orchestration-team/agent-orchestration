# 실행 단계 Context Builder

실행 단계(일반 작업·최종 검토)에서 모델에 보낼 문맥은 `src/execution/context.ts`의 `buildStepContext`가 만든다(KAN-15). `src/execution/step.ts`의 `stepPrompt`가 이 함수를 부른다. 단계 하나를 실행하는 `runStep`과, 승인 지점이 기다리기 전에 하는 한도 검사(KAN-64)가 모두 `stepPrompt`를 쓴다. 실행 순서·병렬 실행·재시도·검토 수정·기록 저장은 `src/execution/run.ts`에 그대로 있다. 계획 생성의 문맥은 따로 `src/generator/prompt.ts`의 `buildContext`가 만든다.

설계 기준은 [에이전트 내부 설계](../../../docs/architecture/agent-internals.md) 2장이다. 한도를 넘으면 `CONTEXT_LIMIT`로 실패하고(D3), 프롬프트 키 이름과 순서를 바꾸지 않는다(D4).

## 입력과 출력

| 입력 | 설명 |
| --- | --- |
| `node` | 작업 노드(id·이름·작업·출력 포트). Input·Output 노드는 받지 않는다. 승인 표시(`hitl_policy`·`hitl_reason`)는 사용자용이라 프롬프트에서 뺀다(KAN-63) |
| `intent` | 계획의 목적·조건·가정·산출물 |
| `inputs` | 이 노드의 입력 포트로 연결된 값 |
| `revision` | 최종 검토가 이 노드에 수정을 요청했을 때만 전달. 원본 입력·이전 산출물·검토 의견을 담고, 이때 `inputs`는 비워 보낸다(낡은 중간 결과를 다시 보내지 않음). 병렬 계획에서는 검토가 받는 끝 작업마다 하나씩 만든다(`run.ts`) |
| `reviewRound` | 지금까지의 검토 수정 횟수 |
| `missing` | 일부 입력 없이 실행할 때만 전달(KAN-49). 앞 단계가 빠지거나(`excluded`) 그 때문에 실행되지 않아(`blocked`), 또는 사용자가 앞 단계를 거절해(`rejected`, KAN-72) 비어 있는 입력 포트 목록이다. 일부 입력을 허용한(`partial_input`) 합류 단계에만 생긴다 |
| `rejection` | 빠진 입력 가운데 거절 때문인 것이 있을 때만 `true`(KAN-72). `missing_rules`에 거절 문구를 더한다 |
| `requestUpdates` | 고친 계획의 목적·결과물·조건·가정이 처음 계획과 다를 때만 전달(KAN-103). 달라진 내용과 뺀 조건이며, `request_updates`와 고정 규칙 문구 `request_updates_rules`로 모든 작업 단계와 최종 검토에 넣는다. 실행 기록의 `snapshot.generation.request_updates`에서 온다. 형식은 [Runtime Sidecar 계약 3.13](../../../docs/architecture/runtime-sidecar-contract.md#결과물과-조건이-바뀔-때)에 있다 |
| `outputChars` | 포트별 출력 목표 글자 수. `run.ts`가 `outputLengthTargets`로 구해 `limits.outputChars`로 넘긴다 |
| `sources` | 입력값마다 그 값을 만든 노드 출력(`노드.포트`)과 Input 노드 id. `run.ts`가 연결을 따라 값을 모을 때 함께 넘긴다(`StepRequest.sources`). 한도 초과 진단에만 쓰고 프롬프트에는 넣지 않는다 |

출력은 둘 중 하나다.

- `{ ok: true, prompt, chars }`: 모델에 보낼 JSON 문자열. 형식은 이전 `runStep`이 만들던 것과 한 글자도 다르지 않다. 확인 방법은 아래 "검증"에 적었다.
- `{ ok: false, code: 'CONTEXT_LIMIT', chars, limit, parts }`: 한도 초과. 잘린 프롬프트는 만들지 않는다. `parts`는 입력 포트별 길이(수정 단계는 검토 의견 `revision.issues` 포함)와 나머지 지시문(`instructions`) 길이를 긴 순서로 담고, 합계는 `chars`와 같다. 입력에는 그 값을 만든 노드 출력(`source`, `노드.포트`)을 붙인다. Input 노드면 사람이 직접 줄일 수 있는 입력이고, 다른 작업 노드면 앞 단계의 출력이다.

프롬프트의 키 순서는 `node`, `intent`, `task`, `inputs`, `revision`, `review_round`, (`missing_inputs`, `missing_rules`), (`request_updates`, `request_updates_rules`), `revision_rules`, `output_ports`, (`target_output_chars`, `length_guidance`), `example`, `contract`, (`review_notes_rules`), `rules`다. Demo 응답(`task/desktop.ts`), 이어하기(`execution/resume.ts`), CLI 진행 출력(`execution/cli.ts`)이 프롬프트를 다시 읽으므로 키를 빼거나 이름을 바꾸지 않는다. 괄호 안은 해당할 때만 있는 키다. `review_notes_rules`와 `example`·`contract`의 `review_notes`는 최종 검토에만 있다(KAN-105, [최종 결과 고르기](final-output.md)).

## 한도와 초과 시 동작

- 한도는 `STEP_CONTEXT_CHARS`(40,000 UTF-16 단위, JSON 이스케이프 후 길이)다. `runStep`은 `limits.contextChars`로 받은 값을 쓰고, `src/run.ts`의 `runModel`도 이 모듈의 상수를 쓴다.
- 한도를 넘으면 **자르거나 요약하거나 입력을 빼지 않는다.** 모델을 호출하기 전에 `CONTEXT_LIMIT`(phase `input_routing`)로 실패한다. 근거 자료를 몰래 줄이면 최종 검토가 원본과 대조한다는 계약이 깨지기 때문이다.
- 실행 기록의 `diagnostic`에 현재 길이와 입력별 길이를 남긴다. 예: `message`는 "…전체 문맥 한도(40,000자)를 초과했습니다. 현재 41,782자입니다. 긴 입력부터 줄이세요.", `fields`는 `["inputs.data ← input.proposals: 20002자", "inputs.requirements ← input.requirements: 20002자", "instructions: 1778자"]`(최대 10개). 수정 단계에서는 `revision.original_inputs.<포트> ← <Input 노드>.<포트>`, `revision.previous_outputs.<포트> ← <이 노드>.<포트>`로 나눠 적고, 최종 검토가 쓴 검토 의견은 `revision.issues`로 따로 적는다(지시문 길이에 섞지 않음).
- 입력별 크기 진단은 설계 문서 2.2의 제안이다(D3 결정은 "지금처럼 실패"까지). 기존 `diagnostic.fields` 자리에 넣으므로 실행 기록 형식은 바뀌지 않는다.
- 오류 코드(`CONTEXT_LIMIT`)와 화면 안내, `desktop.ts`·`desktop-cli.ts`의 응답 형식, 실행 기록 형식은 그대로다. `diagnostic`은 화면이 읽지 않는다(실행 기록 `execution.json`과 CLI 출력에서 보인다). `CONTEXT_LIMIT`는 재시도하지 않는다.

## 출력 길이 목표

후속 작업으로 이어지는 출력 포트에는 `target_output_chars`를 붙인다. 값은 `40,000 × 0.6 ÷ 입력 연결 수`이고, 한 포트가 여러 작업으로 이어지면 입력 연결이 가장 많은 작업을 기준으로 한다(예: 입력 3개인 최종 검토로 가는 초안은 8,000자). Output 노드로만 가는 포트에는 붙이지 않는다. 목표는 모델에 주는 안내일 뿐 출력을 자르지 않는다.

목표는 포트 하나의 상한(`PORT_OUTPUT_CHARS`, 20,000자, `src/execution/schema.ts`)을 넘지 않는다. 입력이 하나뿐인 작업으로 가는 포트는 식대로면 24,000자인데, 모델이 이 목표를 따르면 출력 계약(최대 20,000자)을 어겨 `MODEL_OUTPUT_SCHEMA_INVALID`로 실패했다. 이 문제는 문맥 한도를 40,000자로 올린 뒤부터 있었다. 무작위 계획 200개 모의 실행에서 100개 계획에 이런 목표가 생겼고, 목표를 따른 모델이 15번 실패했다. 상한을 둔 뒤에는 0번이다. 요청 스키마의 `maxLength`, 로컬 계약의 최대 길이, 목표의 상한은 같은 상수를 쓴다.

## 참고 구현(KAN-14 v0.58)에서 가져온 것과 가져오지 않은 것

닫힌 KAN-14 브랜치의 `agent-ai/src/step/` 문맥 코드를 검토했다.

| 참고 구현 | 판단 | 이유 |
| --- | --- | --- |
| 입력별 출처(`ContextInputEntry.source`) | 가져옴 | 한도 초과 진단에서 사람이 줄일 수 있는 입력과 앞 단계 출력을 구분한다 |
| 토큰 예산(`estimateTokens`·문맥 창·출력 예약·여유분, `CONTEXT_BUDGET`) | 가져오지 않음 | 아래 계산처럼 40,000자 상한에서는 걸리지 않는다. 걸리게 하려면 문맥 창 설정(`<PREFIX>_CONTEXT_TOKENS`), 실행 호출부 연결, 화면 안내(지금 "40,000자"로 고정) 변경이 함께 필요하다 |
| 문맥 창 기준 입력 한도(`inputLimit`, 128k 창에서 Gateway 97,216자) | 가져오지 않음 | 40,000자 상한을 올리는 제품 결정이다. 화면 안내와 계획 생성 지시(`generator/prompt.ts`)도 40,000자를 전제한다 |
| 자동 발췌·재정렬(`auto-excerpt`·`excerpt-rerank`) | 가져오지 않음 | 한도를 넘으면 자르지 않고 실패한다는 결정(D3)과 맞지 않고, 재정렬은 외부 Hub로 자료를 보낸다 |
| 입력 지문(`sha256`) | 가져오지 않음 | 재실행 결과 재사용 판단용이며 지금 실행기에는 그 기능이 없다 |

토큰 예산이 걸리는 조건: 입력이 모두 한글이면 40,000자는 참고 구현의 추정식(ASCII 4자당 1토큰, 그 밖의 글자 1자당 1토큰)으로 최대 40,000토큰이다. 지시문 여유 8,000토큰, 출력 예약(Gateway 16,384, 직접 연결 4,096), 여유분 5%를 더하면 필요한 창은 Gateway 약 67,800토큰, 직접 연결 약 54,900토큰이다. 기본 가정 창(128,000토큰)에서는 걸리지 않으므로, 문맥 창이 이보다 작은 모델을 쓰거나 40,000자 상한을 올릴 때 다시 검토한다.

## 아직 하지 않은 것

- 40,000자 문맥이 Live 모델의 실제 문맥 한도 안에 드는지는 확인하지 않았다.

## 검증

- `tests/execution-context.test.ts`: 출력 길이 목표(입력 하나인 후속 작업의 상한 포함), 문맥 구성, 키 순서(빠진 입력 포함), 최종 검토, 수정 단계, 한도 경계(정확히 한도면 통과, 1자 넘으면 실패), 초과 시 입력별 길이·출처와 합계, 출처가 없을 때, 수정 단계 초과 보고(원본·이전 산출물의 출처), 긴 검토 의견을 지시문과 따로 보고, Input·Output 노드 거부, 실행 기록 진단(재시도 없음).
- `tests/saved-plan.test.ts`(KAN-103): 고친 계획이면 모든 단계와 최종 검토에 `request_updates`와 규칙 문구가 가고 나머지 키는 그대로다. 고치지 않은 계획의 프롬프트는 KAN-103 전 코드로 남긴 고정 자료와 한 글자도 다르지 않다.
- develop(f65a704)과의 비교: 무작위 계획 300개(병렬 191·순차 109, 동시 실행 1·2·4, 수정·한도 초과·형식 위반 포함)를 같은 고정 응답으로 두 코드에서 실행했다. 87개는 작업 단계 하나를 빼고 실행했고(KAN-49), 그중 31개는 빠진 입력(`missing_inputs`)이 든 프롬프트를 썼다. 모든 프롬프트가 같았고, 실행 기록은 `CONTEXT_LIMIT` 진단의 문구 뒷부분과 `fields`만 달랐다(40건). 목표 상한을 둔 뒤에는 95개 계획에서 처음 달라지는 프롬프트가 develop 프롬프트의 목표를 20,000자로 바꾼 것과 같았고, 나머지 205개는 그대로였다. 모의 실행이며 Live 호출은 하지 않았다.

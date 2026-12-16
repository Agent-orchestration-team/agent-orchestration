# Workflow 수행 Agent (v0.58.44)

Workflow를 **끝까지 수행하는 에이전트**입니다. `src/workflow-agent/`에 있고, 기존 Runtime의 `StepExecutor`(= Work Step 하나를 AI로 실행하는 함수) 위에서 동작합니다. LangGraph 없이 동작하며 같은 정의 JSON(`workflows/*.json`)을 씁니다.

역할 구분(GitBook 22.5): **Runtime Lead는 어떤 Step을 언제 실행할지, Agent Owner는 Step 안에서 AI가 어떻게 수행할지** 담당합니다. 이 에이전트는 그 사이에서 "다음에 무엇을 실행하고, 결과가 쓸 만한지 판단하고, 아니면 어떻게 할지"를 정합니다. 제품에서 LangGraph.js가 실행 순서를 맡으면 이 에이전트의 `supervise` 부분(단계별 검토·보완·종료 판단)을 노드 안에서 그대로 쓸 수 있습니다.

## 하는 일

| 판단 | 동작 |
|---|---|
| 무엇을 실행할까 | 바인딩에서 의존성을 읽어 준비된 단계부터 실행. 독립 단계는 `concurrency`(1~4) 안에서 함께 실행(Fan-out/Fan-in) |
| 결과가 쓸 만한가 | 코드 검토(`review.ts`)와 모델 검토(`--llm-review`) 또는 호스트가 주는 `reviewer`. 빈 출력, 미완성 표시(TODO·TBD·"작성 필요"), 입력 그대로 복사, 필수 인용 누락, 잘못된 URL |
| 고칠 수 있는가 | 문제 내용을 단계 지시 뒤에 붙여 다시 실행(`maxRepairs`, 기본 2). 출력 형식·인용 오류(`INVALID_OUTPUT`·`INVALID_CITATION`·`INSUFFICIENT_EVIDENCE`)도 같은 방식 |
| 실패하면 | 그 단계를 읽는 단계만 Skipped. 독립 갈래는 계속 진행(NFR-REL-04) |
| 사람이 필요하면 | 질문·도구 승인·`reviewBefore`·보완 후에도 남은 검토 의견에서 Attention으로 멈춤 |
| 한도 | 실행 전체 모델 호출·토큰·시간. 닿으면 새 요청을 시작하지 않고 받은 결과를 보존 |
| 이어서 | 보고서(`AgentReport`)를 `resume`으로 주면 단계 정의·목표·앞 단계가 같은 완료 단계는 요청 없이 재사용 |

Workflow 정의를 에이전트가 직접 바꾸지 않습니다. 필요한 변경은 사용자 결정입니다(범위 문서 11번).

## 종료 유형

| `outcome` | 제품 상태 | 의미 / 다음 조치 |
|---|---|---|
| `completed` | Completed | 모든 단계 완료 |
| `failed` | Failed | 고칠 수 없는 오류. 입력·지시를 고쳐 재개 |
| `cancelled` | Cancelled | 취소. 완료 결과 보존 |
| `needs_input` | Attention | 질문에 답하고 재개 (`answers`) |
| `needs_approval` | Attention | 도구 승인(`toolApprovals`) 또는 게이트 통과(`approvedGates`) |
| `needs_review` | Attention | 검토 의견이 남은 결과. 수락(`acceptedReviews`)하거나 지시를 고침 |
| `limit_reached` | Attention | 한도 도달. 한도를 늘려 재개 |

여러 조건이 겹치면 `cancelled > failed > limit_reached > needs_input > needs_approval > needs_review` 순으로 하나를 고릅니다. 각 단계의 상태는 보고서의 `steps`에 모두 남습니다.

## 자연어 요청에서 한 번에 (v0.54.0)

`npm run request`는 요청 문장 → 계획 생성 → 실행 workflow 변환 → 실행을 한 번에 합니다. 기본 실행은 순차 실행기입니다. `--agent`를 붙이면 마지막 실행 단계만 수행 에이전트로 바뀝니다. 계획 생성·질문·자료 입력(`--file`, `--value`)·`--plan`·`--resume`·`--plan-only`는 그대로입니다.

```sh
npm.cmd run request -- --request "요청 문장" --file 입력이름=자료.txt --agent [--concurrency N] [--max-repairs N] [--max-calls N] [--max-minutes N]
npm.cmd run request -- --plan .local/generations/ID/record.json --file 입력이름=자료.txt --agent   # 저장한 계획 재사용
```

- 실모델 실행은 실행 전 검증을 먼저 거칩니다. 모델 호출·시간·토큰 한도(`.env`의 토큰 한도 포함)가 적용됩니다.
- 보고서는 `<계획 폴더>/agent-runs/<실행ID>.json`에 저장합니다. 종료 코드는 완료 0, 실패 1, 사용자 조치·한도 2, 취소 130입니다.
- 검토 의견이 남아 멈춘 단계의 결과는 최종 결과로 출력하지 않습니다. 확인한 뒤 `--accept`로 수락하세요.
- 자료를 제공한 실행(`--file`, `--value`)에서는 계획의 가정 중 "아직 첨부되지 않았다"·"실행 시 제공된다" 같은 문장만 단계 지시에서 뺍니다(나머지 가정은 그대로). 계획은 실행 전에 쓰이므로 그 문장이 실행 때는 거짓이 되고, 단계가 "원문을 대조하지 못했다" 같은 불필요한 단서를 결과에 넣었기 때문입니다.
- 멈추면 이어서 실행할 명령을 출력합니다. 같은 계획(`workflow.json`)과 보고서로 `workflow:agent --resume`을 쓰며, 완료된 단계는 재사용합니다.

## 모델 검토 (v0.55.0)

코드 검토는 형식은 맞지만 내용이 틀린 결과(자료에 없는 수치, 자료와 다른 인용, 지키지 않은 완료 기준)를 잡지 못합니다. `--llm-review`를 켜면 결과를 다른 모델 호출로 한 번 더 검토합니다(GitBook의 "결과 검토"·"결과 보완").

```sh
npm.cmd run workflow:agent -- --definition 파일.json --llm-review [--review-scope final|all|단계ID,단계ID] [--review-calls N] "목표"
npm.cmd run request -- --request "..." --file 입력=자료.txt --agent --llm-review
```

검토가 지어낸 값을 실제로 잡는지는 `npm.cmd run probe:review -- --repeat 3`으로 시험합니다. 표 5개·서술형 3개의 고정 사례(지어낸 값·틀린 수치·올바른 결과)를 검토기에 직접 주고 "잘못된 결과를 반려한 비율"과 "올바른 결과를 통과시킨 비율"을 냅니다(검토 모델 호출 사례 수 × 반복 횟수).

반려 뒤의 보완이 실제로 값을 고치는지는 `npm.cmd run probe:repair -- --repeat 2`로 시험합니다. 지어낸 값이 든 고정 결과 5개에서 시작해, 실제 검토기의 반려 → 실제 단계 모델의 재작성 결과를 수치와 "자료 부족" 표시 규칙으로 확인하고 고쳐짐·고쳐지지 않음·반려되지 않음·중단으로 가릅니다.

- **무엇을 보나.** 단계의 지시·완료 기준(생성된 프롬프트의 "완료 기준")·사용자 요청과 근거 자료(단계 입력, 앞 단계 결과)를 결과와 대조해 `CRITERION_UNMET`(기준 미충족), `UNSUPPORTED_CLAIM`(자료에 없거나 어긋나는 주장·수치·인용)만 보고합니다. 문체와 자료로 확인할 수 없는 사항은 보지 않습니다. 근거 자료·결과는 구획 안의 데이터로 넘기고 그 안의 지시는 따르지 않게 했습니다.
- **지적이 있으면.** 의견을 그 단계 프롬프트 뒤에 붙여 다시 쓰게 합니다. 코드 검토와 같은 보완 횟수(`--max-repairs`)를 씁니다. 횟수를 다 쓰고도 남으면 `needs_review`입니다.
- **비용 한도(PDF 64쪽: 보완·재시도 횟수는 나누되 전체 한도에 묶는다).** 검토 호출은 `--max-calls`와 토큰 한도에 포함되고, 보고서에는 별도로 `usage.reviewCalls`·`reviewTokens`와 단계별 `reviewCalls`가 남습니다. 모델 검토만의 상한은 `--review-calls`(기본 6, 보완 후 재검토 포함)입니다. 한도가 차면 그 단계는 코드 검사만 하고 경고를 남깁니다. 실행 전 검증은 검토 호출을 더해 한도가 빠듯한지 알려 줍니다.
- **범위.** 기본은 다른 단계가 읽지 않는 마지막 단계만(`final`)입니다. 단계마다 검토하려면 `all`을 쓰되 호출이 단계 수만큼 늘어납니다. 코드 검토가 이미 반려한 결과는 모델 검토 없이 보완하고, 고친 결과를 검토합니다.
- **검토가 실패하면.** 응답을 읽지 못하거나 요청이 실패해도 단계는 실패하지 않고 코드 검사 결과로 진행하며 경고를 남깁니다(호출은 센다). 검토 때문에 실행이 막히지 않는 대신, 검토가 조용히 빠질 수 있으니 보고서의 `warnings`를 보세요.
- **모델 선택.** 기본은 검토할 단계와 같은 공급자·모델입니다. 같은 모델은 같은 실수를 놓치기 쉬우므로 `.env`의 `REVIEWER_PROVIDER`·`REVIEWER_MODEL`로 다른 모델을 지정할 수 있습니다.
- **한계.** 모델 검토(`--llm-review`)는 아직 프롬프트를 10,000자로 묶어 두어 긴 결과·자료는 잘라서 넘기고(잘린 부분은 검토 대상에서 뺀다고 알림), 잘린 뒷부분의 오류는 못 봅니다. 검토 모델도 틀릴 수 있습니다. 실제 오류를 얼마나 잡는지, 정상 결과를 얼마나 잘못 반려하는지는 실모델로 측정하지 못했습니다.

## 부분 입력·반복 탐지·변경 제안 (v0.56.0)

- `--partial-input 단계ID`(여러 번 가능): GitBook 12.6의 Partial Input. 그 단계가 읽는 앞 단계 중 일부가 실패·건너뜀이어도, 하나라도 완료됐다면 그 결과만으로 실행합니다. 지시에 없는 자료를 추정하지 말라는 문구가 붙고, 보고서에 `partialMissing`이 남습니다. 실패 단계를 고쳐 `--resume`하면 부분 결과는 재사용하지 않고 다시 실행합니다(Retry). 지정하지 않으면 기존대로 막힙니다(BLOCKED).
- `--fail-step 단계ID`: 그 단계를 모델 호출 없이 실패시킵니다(복구 시험용). 실모델 실행에서도 쓸 수 있어, 나머지 단계가 실제 모델일 때 부분 입력 지시가 지켜지는지 볼 수 있습니다. `request --agent`에서도 `--partial-input`, `--fail-step`을 씁니다.
- 같은 오류가 보완 뒤에도 반복되면 보완을 중단합니다(`step.repeated`).
- `report.proposals`: 에이전트가 제안하는 워크플로 변경입니다. 직접 적용하지 않습니다. 개발 범위 문서 §11의 "변경 제안을 반환하고 승인·검증 경로를 거친다"에 해당하며, 승인 UI와 검증은 Runtime 몫입니다.

## 에이전트 평가 (v0.58.0)

```
npm.cmd run evaluate:agent                              # 시나리오 16개, 모델 호출 없음
npm.cmd run evaluate:agent -- --list                    # 시나리오 목록
npm.cmd run evaluate:agent -- --case approval_denied    # 일부만
npm.cmd run evaluate:agent -- --baseline 이전\report.json  # 회귀 검사
```
각 시나리오는 단계 응답을 스크립트로 고정하고 에이전트를 한 번 이상 돌립니다. 두 번째 실행부터는 앞 실행의 보고서로 재개합니다. 종료 유형, 단계 상태, 실행 요청 횟수, "실행되면 안 되는 단계"(정책)를 확인합니다. 새 시나리오는 `src/workflow-agent/eval.ts`의 `SCENARIOS`에 더합니다. 이 평가는 에이전트의 실행·복구·권한·예산 동작을 지키는 회귀 검사입니다. 모델의 내용 품질은 측정하지 않으므로 실모델 평가와 사람 평가는 따로 필요합니다.

## 조사하지 못한 결과 (v0.53.0)

실모델 첫 실행에서, 도구 없이 "조사해서 비교"를 시키자 모델이 "자료와 조회 도구가 없어 확인하지 못했다"고 정직하게 답했고, 코드 검토를 모두 통과해 `Completed`로 표시됐습니다. 그래서 두 가지를 더했습니다.

- **검토 `NO_EVIDENCE_REPORT`.** 텍스트 출력의 앞부분(300자 이하면 전체, 아니면 처음 250자)이 "확인하지 못했다·조회 도구가 제공되지 않았다·비교할 수 없다" 같은 문구를 담으면 검토 의견을 냅니다. 입력에 있던 숫자를 3개 이상 다시 쓴 보고서는 실제로 작업한 결과로 보고 검사하지 않습니다. 그래서 정상 보고서 끝의 "성능은 비교할 수 없습니다" 같은 단서는 걸리지 않습니다. 단계에 도구가 없으면 같은 지시로 다시 해도 결과가 같으므로 보완 없이 바로 `needs_review`로 멈추고, 뒤 단계는 근거 없는 보고를 받지 않고 실행되지 않습니다. 도구가 있는 단계는 한 번 보완합니다. 정상 결과가 이 문구를 우연히 담으면 `--accept 단계ID`로 수락하세요.
- **실행 전 경고 `TOOLS_MISSING`.** 조사·검색·최신 정보를 요구하는 지시인데 `workStep.tools`가 비어 있으면 실행 전에 경고합니다. 막지는 않습니다. 생성된 프롬프트의 "작업 전체에 적용되는 가정" 이후와, "검색이 꺼져 있어"·"검색 없이" 같은 문장은 검색 요청으로 보지 않습니다.

공급자 API 키로 직접 연결(`AI_BACKEND=direct`)하면 `web_search`가 단계를 맡은 모델의 공급자 내장 검색으로 동작합니다(v0.58.38). FactChat 경로에는 검색 도구가 없으므로 `parallel-compare.json`은 목표에 적은 자료만 사용합니다. 규칙은 문구 패턴이라 목표 달성 여부나 근거 충실도는 판단하지 못합니다. 그것은 모델 검토(`--llm-review`, 아래)의 몫입니다.

## 재사용 규칙 (Context 무효화)

각 단계의 `chain`은 단계 정의, 목표, 의존하는 단계들의 `chain`의 SHA-256입니다. 지시를 고치면 그 단계와 뒤 단계의 `chain`이 달라져 다시 실행하고 앞 단계는 재사용합니다. 목표가 바뀌면 전부 다시 실행합니다. 질문 답변·도구 승인은 `chain`에 넣지 않고 그 단계 실행에만 전달합니다.

## 사용

```sh
npm run workflow:agent:demo -- --definition workflows/parallel-compare.json --concurrency 2 "A노트북: 14인치, 1.2kg, 배터리 20시간, 129만원. B노트북: 16인치, 1.8kg, 배터리 12시간, 99만원. 두 제품의 기능과 가격을 비교해줘."
npm run workflow:agent:demo -- --definition workflows/parallel-compare.json --resume .local/agent-runs/<실행ID>.json
npm run workflow:agent -- --definition workflows/parallel-compare.json --max-calls 12 --max-minutes 10 "목표와 비교에 쓸 자료"   # 실모델(.env)
# 멈춘 뒤 이어서: --answer 단계ID=답변 / --approve-tool 단계ID=web_search / --deny-tool 단계ID=web_search
#                 --approve-gate 단계ID / --accept 단계ID / --rerun-from 단계ID
```

종료 코드: 완료 0, 실패 1, 사용자 조치·한도 2, 취소 130. 보고서는 `.local/agent-runs/<실행ID>.json`에 저장합니다.

코드에서는 다음처럼 부릅니다.

```ts
const report = await runWorkflowAgent(definition, goal, workflowExecutor('live', deps), {
  concurrency: 3, maxRepairs: 2, maxModelCalls: 20, signal,
  reviewer: async ({step, outputs}) => [],          // 선택: LLM 검토 등
});
```

## GitBook 실행 모델과의 대응 (v0.52.0)

| GitBook | 구현 |
|---|---|
| 15.6 Retry·Attempt: 시도를 덮어쓰지 않음 | 단계마다 `attemptLog`(순번·종류 initial/repair·상태·소요·호출·토큰·오류 코드). 검토에서 반려된 시도는 `Failed` + `REVIEW_REJECTED`와 이슈 코드 |
| 15.7 Partial Re-run: 새 Run, `parent_run_id`, 재사용 출처 | 이어서 실행하면 새 `agentRunId`와 `parentAgentRunId`. 재사용 단계의 `reusedFrom`은 결과를 만든 최초 실행을 가리킴. `rerunFrom`으로 "이 단계부터" 강제 재실행 |
| 12.6 Validation: Error는 실행 차단, Warning은 알림 | `preflightWorkflow`: 공급자 설정·도구 허용·호출 한도(오류), 승인 대기·게이트·넓은 병렬 묶음·빠듯한 한도(경고). `preflight` 옵션을 주면 오류 시 실행하지 않음. CLI는 실모델 실행에서 자동 |
| 17.4·17.12 승인 거부 | `toolDenials`: 승인을 요청한 보고서로 재개할 때만 허용. 그 단계는 `DENIED_BY_USER`로 실패, 읽는 단계는 `blocked`(BLOCKED)로 Skipped, 독립 갈래는 계속 |
| 19.4 오류 분류 | `failure`: category(PROVIDER·TOOL·VALIDATION·PERMISSION·NETWORK·TIMEOUT·RUNTIME·USER_INPUT)·재시도 가능 여부·사용자 안내. 개발용 상세는 `error`에 그대로 |
| 18.5 이벤트 순서 | 모든 추적 이벤트에 실행 안의 `seq` |

아직 맞추지 못한 것: Partial Input(일부 선행 실패 시 확보한 결과로 계속)은 현재 Work Step 실행기가 연결된 입력이 모두 있어야 해서 지원하지 않습니다. 질문·검토 대기를 NodeRun 상태 중 무엇으로 볼지(WAITING_APPROVAL 확장 여부)는 Runtime Lead와 정해야 합니다. 승인 범위(1회·Run·Workflow)는 호스트 정책이라 이 에이전트는 "이 단계 한정"만 다룹니다.

## 한계와 합의가 필요한 점

- 기본 검토는 **형식·무작업 여부** 중심입니다. 내용이 맞는지(근거 충실도)는 `--llm-review`로 모델 검토를 켜거나 사람이 봐야 합니다. 모델 검토는 꺼져 있는 것이 기본입니다.
- 동시 실행은 이 에이전트 안에서만 동작합니다. 제품 Runtime(LangGraph)의 Scheduler·동시 Run 한도(Run 2개, Step 4개)는 Runtime Lead와 정해야 합니다. 병렬 중 한도는 이미 시작한 요청 수만큼 넘을 수 있습니다.
- 정의는 현재 Runtime 스키마(Work Step 최대 10개, 앞 단계만 참조)를 따릅니다. 조건 분기·반복은 지원하지 않습니다.
- 보완 지시는 단계 지시(최대 6,000자) 뒤에 붙입니다. 여유가 없으면 보완하지 않고 `needs_review`로 멈춥니다.
- 생성기(`request`)와 연결하는 명령은 아직 없습니다. 생성된 계획은 `workflow:from-plan`으로 변환한 JSON을 `--definition`에 주면 됩니다.
- 실행기가 던진 오류 내용은 보고서에 넣지 않습니다(비밀 노출 방지). 단계 실패 사유는 실행기가 돌려준 `error` 문구입니다.

팀과 합의해야 하는 항목과 PDF 기준 판단은 [team-agreement.md](team-agreement.md)에 정리했습니다.

## 모델 자동 선택 (`--select-models`)

기획서 12.2의 Work Step "Model: Auto 또는 직접 선택"에서 Auto를 구현한 것입니다. 모델의 강점을 기준으로 단계마다 모델을 배정합니다. `src/workflow-agent/model-select.ts`.

- **단계가 필요로 하는 능력**을 일곱 가지로 나눕니다: 웹 검색, 자료 조사, 코딩, 보고서·글 작성, 비교·분석·종합, 자료에서 값 정리, 검토. 도구 → 의존 관계(둘 이상을 합치면 분석) → 문구 순서로 판단합니다.
- **모델 프로필**의 `strengths`에 능력별 강점(1~3)과 근거(`source`: 측정, 문헌, 가정 등)를 적습니다. 근거 없는 강점은 받아들이지 않습니다. 적지 않은 능력은 "미확인"으로 보고 전체 `quality`를 쓰며, 선택 이유에 그렇게 표시합니다.
- 우선순위 `--model-priority`: `strength`(그 능력이 가장 강한 모델; 강점 정보가 있으면 기본), `balanced`(필요 수준을 채우는 모델 중 가장 저렴; 강점 정보가 없으면 기본), `speed`.
- `workStep.model`이 이미 있는 단계는 직접 지정으로 보고 바꾸지 않습니다. `--model`과는 함께 쓸 수 없습니다.
- 도구가 필요한데 도구를 쓸 수 있는 모델이 없으면 모델을 바꾸지 않고 경고합니다. 필요 수준을 채우는 모델이 없으면 가장 높은 모델을 고르고 경고합니다.
- 선택 이유와 상대 비용 비교(선택 대 항상 가장 강한 모델 대 항상 가장 가벼운 모델)를 출력하고 workflow.json에 모델을 기록합니다. 비용은 프로필 기준 상대값이며 측정값이 아닙니다.
- 내장 프로필에는 강점이 없습니다(지어내지 않음). `examples/model-profiles.example.json`의 강점 값은 "예시(측정 전)"입니다. 실제 값은 측정하거나 근거를 적어 채워야 하며, 우선순위와 값은 팀 합의가 필요한 제안입니다.

### 비기너용 모델 추천 (`--recommend-models`)

워크플로우를 만든 뒤 단계(Agent)마다 어떤 LLM이 어울리는지 보여 줍니다. 선택(`--select-models`)과 같은 판단이며 워크플로우는 바꾸지 않습니다. 사용자가 추천을 받아들이면 앱이 그 모델을 단계에 지정하거나 `--select-models`로 적용합니다.

- 출력: 단계별 1순위 모델, 이유(능력별 강점과 근거, 도구 필요 여부), 필요 수준을 채우는 다른 후보(비용·속도 포함). `--recommend-out`은 같은 내용을 JSON(`recommendations[].best/alternatives/belowNeed/strengthUnknown`)으로 저장합니다. 프로필을 주지 않으면 참고 프로필을 씁니다.
- 어떤 후보도 그 능력의 강점 자료가 없으면(우선순위를 직접 주지 않았을 때) 비용이 낮은 모델을 고르고 "비용 기준"이라고 표시합니다.

**참고 프로필(`--model-profiles reference`)의 만드는 법** — `src/workflow-agent/model-profiles-reference.ts`(조회일 2026-12-04). 아래 구간은 제안이며 팀 합의가 필요합니다.

| 능력 | 근거 | 3 | 2 | 1 |
|---|---|---|---|---|
| 코딩 | BenchLM 코딩(11/27) | 85 이상 | 75 이상 | 그 미만 |
| 비교·분석·종합 | BenchLM 추론(12/02) | 85 이상 | 75 이상 | 그 미만 |
| 보고서·글 작성 | BenchLM 지시 따르기(12/02). 글쓰기 직접 점수가 없어 대용 | 80 이상 | 70 이상 | 그 미만 |
| 웹 검색 | 검색 리더보드 순위(모델이 있는 표만) | 상위 3분의 1 | 중간 | 나머지 |
| 자료 조사, 값 정리, 검토 | 모델별 자료 못 찾음 | 미확인 | | |

- 전체 품질(quality)은 BenchLM 종합(85 이상 3, 75 이상 2, 그 미만 1), 비용은 Artificial Analysis 작업당 비용(1.5달러 이하 1, 7.5달러 이하 2, 그 위 3), 속도는 작업당 시간(15분 이하 3, 30분 이하 2, 그 위 1)입니다. 최대 추론 설정 값이며 상대값입니다.
- 한계: 일반 벤치마크이고 우리 과제(표 추출, 자료 부족 표시, 인용 유지)에서의 순위는 아닙니다. 도구 지원(`tools`)은 모두 true로 가정했고, **API 모델 ID(Claude 외)와 도구 지원은 연결 게이트웨이의 모델 목록으로 확인해야 합니다.** Artificial Analysis에 값이 없는 gpt-6.1-sol의 비용·속도는 중간(2) 가정입니다.
- 순위표에 없는 모델은 약한 것이 아니라 미확인입니다. 순위표 밖이어도 그 표의 하한 점수로 구간이 정해지는 경우(Haiku 5.5의 지시 따르기 70 미만)만 값으로 넣었습니다.

### 모델 연결: `.env`만 채우면 되는 설정

`.env.example`을 `.env`로 복사하고 `FACTCHAT_API_KEY`만 넣으면 됩니다(FactChat은 키 하나로 모든 모델을 쓰고, 단계마다 `workStep.model`로 모델을 바꿉니다).

| 설정 | 의미 |
|---|---|
| `OPENAI_MODEL`, `GEMINI_MODEL`, `CLAUDE_MODEL` | 공급자별 기본 모델. 항상 후보에 들어갑니다. |
| `MODEL_CANDIDATES` | 추천·자동 선택의 후보(쉼표 구분). 참고 프로필의 12종이 채워져 있고, 다른 모델은 `공급자:모델ID`. |
| `WORKFLOW_PROVIDER` | 설계·기본 실행 공급자(기본 claude). |

1. `npm.cmd run models:check` — 후보가 모델 목록에 있는지, 없으면 비슷한 ID와 남길 `MODEL_CANDIDATES` 줄을 보여 줍니다. **Claude 외 모델 ID는 이름만 보고 적은 값이므로 처음 한 번은 꼭 실행하세요.** 없는 모델을 두면 그 모델이 추천된 단계가 실행 때 실패합니다.
2. `npm.cmd run models -- --probe --provider 공급자 --model 모델ID` — 도구 호출·JSON 출력 지원 확인(기존 기능). 참고 프로필의 도구 지원(`tools`)은 가정입니다.
3. `npm.cmd run request -- --request "…" --recommend-models` (보기만) 또는 `--select-models` (적용).

모델이 하나만 연결되어 있으면(예: Haiku 5.5) 후보가 하나라 모든 단계가 그 모델이 되고, 필요 수준에 못 미치는 단계는 `QUALITY_BELOW_NEED` 경고로 알립니다.

### 모델 선택 PoC (`npm run poc:models`)

추천이 맞는지 직접 재는 실행기입니다. 같은 작은 과제를 후보 모델마다 돌려 능력별 통과율을 비교하고, 추천한 모델이 실측 1등과 같은 통과율인지 판정합니다.

```powershell
npm.cmd run poc:models                                   # 호출 없음: 후보, 과제 수, 최대 호출 수 확인
npm.cmd run poc:models -- --demo                         # 호출 없음: 출력 형식 점검(통과율은 의미 없음)
npm.cmd run poc:models -- --live --yes --models claude-haiku-5-5,gpt-6.2-sol --repeat 1   # 실제 호출(비용)
```

- 측정 능력: 값 정리(4개), 비교·분석(2개), 글 작성(6개), 코딩(2개). 검색·조사·검토는 규칙으로 채점할 수 없어 "측정 안 함"입니다.
- 판정: `match`(추천이 1등과 같은 통과율), `worse`(추천이 1등보다 낮음 → 프로필 값이나 구간 기준 재검토), `recommended_not_run`(추천 모델을 안 돌림), `not_measured`.
- 모델이 하나뿐이면 비교는 안 되고 그 모델의 능력별 통과율만 보입니다. 처음에는 `--models`로 2~3개만, `--repeat 1`로 시작하세요(호출 수 = 모델 × 14 × 반복, 보완 포함 최대 2배).
- 한계: 과제가 적어 방향만 보이고, 글의 문체·내용 품질과 모델이 채점하는 방식은 쓰지 않습니다. 같은 결과가 나와도 우리 실제 요청에서 같다는 보장은 아닙니다.

### 명령별 선택 PoC (`npm run poc:select`)

명령(요청)에 따라 단계마다 모델이 잘 골라지는지 봅니다. 모델을 호출하지 않으므로 비용이 없습니다.

```powershell
npm.cmd run poc:select                        # .env의 후보 모델(MODEL_CANDIDATES, *_MODEL)로
npm.cmd run poc:select -- --profiles reference   # 참고 프로필 12종 전체로(선택이 갈리는 모습)
npm.cmd run poc:select -- --json              # JSON으로
npm.cmd run request -- --request "내 요청" --plan-only --recommend-models   # 내 실제 요청 문장으로(계획 생성 1회 호출)
```

- 대표 명령 8개와 단계별 "필요한 능력" 정답은 `src/workflow-agent/model-poc-select.ts`의 `COMMANDS`에 있고, 팀이 고치거나 늘릴 수 있습니다(정답은 사람의 판단).
- 평가 항목: 능력 분류 일치, 필요 수준 충족, 도구 가능 모델, 비용 합리(같은 수준에서 더 싼 모델이 없는지), 모델 하나로 전부 처리했을 때와의 비교.
- 한계: 실제 답변 품질은 보지 않고 선택 규칙의 타당성만 봅니다. 강점 자료가 없어 전체 품질로 고른 단계의 "충족"은 근거가 약합니다. 답변 품질까지 보려면 `poc:models`(실제 호출)를 쓰세요.


#### 단계별 비용·FactChat 검색 조합 (v0.58.44)

- 보고서 단계 기록에 `inputTokens`·`outputTokens`·`usd`, 실행 합계 `usage`에 `usd`·`unpricedSteps`·`priceBasis`가 남습니다. 공식 단가 기준 추정치이고, 모델 검토 호출은 금액에서 뺍니다.
- FactChat에서 검색 단계에 다른 도구도 붙으면 사전 점검이 `SEARCH_WITH_TOOLS`로 막습니다. 실행 중에 만나도 호출 없이 같은 코드로 멈춥니다.
- 능력 분류: 앞 단계 결과를 하나 받는 단계도 지시문이 조사를 시키면("조사해", "검색으로") '자료 조사'로 분류합니다. "조사된 …", "조사 결과"는 앞 결과를 가리키는 말이라 보지 않습니다.

#### 제한 시간·대체 모델·동시 실행 (v0.58.34)

- 요청 제한 시간: 스트리밍 아님 120초, 스트리밍 전체 300초 + 무응답 60초(`.env`의 `AGENT_*_MS`).
- 모델 선택이 정한 다음 후보로, 공급자 오류 때 그 단계만 한 번 다시 실행합니다.
- 시간 초과와 크레딧 부족(v0.58.44)은 다른 공급자 후보로만 대체합니다. 크레딧 부족은 재시도도 하지 않습니다.
- 동시 실행 기본 2(`--concurrency`로 1~4).

#### 추론 토큰·자동 보완 (v0.58.33)

- 출력 토큰 = 보고된 출력 + (합계 − 입력 − 출력). Gemini의 추론 토큰이 비용 계산에 들어갑니다.
- `--select-models` 실행은 기본으로 수행 에이전트를 씁니다(형식 오류 보완). 이전 순차 실행기는 `--no-agent`.

#### PoC 후보 (v0.58.32)

`poc:models`와 `poc:select`는 기본으로 참고 프로필 전체(18종)를 후보로 씁니다. `.env` 후보는 `--profiles env`, 일부 모델은 `--models a,b`로 명시할 때만 씁니다. `poc:models -- --live --yes`는 18종 × 과제 17개라 최대 612회 호출(가정 토큰 기준 최대 약 $10)이므로, 실행 전 안내를 먼저 확인하세요.

#### 선정 모드 세 가지 (v0.58.31)

| 모드 | 옵션 | 고르는 방법 |
|---|---|---|
| 성능중심 | `--model-mode 성능중심` (performance) | 비용 무관, 단계마다 점수 1등 |
| 혼합형(기본) | `--model-mode 혼합형` (balanced) | 1등과 허용폭 이내 중 단계당 예상 비용이 가장 낮은 모델 |
| 비용중심 | `--model-mode 비용중심` (cost) | 점수와 상관없이 단계당 예상 비용이 가장 낮은 모델(필요 수준 미달이면 경고) |

`--recommend-models` 결과 끝에 같은 워크플로우를 세 모드로 돌린 예상 비용과 미달 단계 수가 나오므로, 사용자는 이를 보고 모드를 고를 수 있습니다.

#### 모델 선정 기준: 원점수 + 토큰 비용 (v0.58.30)

참고 프로필(`--model-profiles reference`, .env 후보)처럼 `scores`가 있는 프로필은 아래 순서로 고릅니다.

1. 단계의 능력을 분류합니다(검색·조사·코딩·글쓰기·분석·값 정리·검토).
2. 도구가 필요한 단계면 도구를 쓰는 모델만 남깁니다.
3. 그 능력의 원점수를 봅니다. 후보 모두에게 그 점수가 있으면 그 점수, 아니면 모두 종합 점수입니다. 우리 실측 통과율이 과제 5개·반복 3회 이상으로 모든 후보에 있으면 실측이 우선입니다.
4. 후보 1등 점수에서 허용폭(코딩·분석·검토 5, 글쓰기·조사·검색 10, 값 정리 15) 이내를 동급으로 봅니다.
5. 동급 중 단계당 예상 비용(토큰 × 공식 단가)이 가장 낮은 모델을 고릅니다. 검토 단계는 앞 단계를 만든 모델과 다른 모델을 먼저 고릅니다.

모드는 성능중심·혼합형·비용중심 세 가지입니다(아래 v0.58.31 참고). 실측을 넣으려면 `npm run poc:models -- --live --yes --out 폴더`로 만든 report.json을 `--model-measurements`로 줍니다. 단가는 `src/workflow-agent/model-prices.ts`이며 FactChat 요금이 다르면 이 파일이나 프로필의 `price`를 고칩니다.

#### 검토 실측 (v0.58.29)

`npm run poc:models -- --skills review`는 검토 과제 3개(틀린 값 찾기 2, 틀린 곳 없음 1)를 후보 모델마다 돌립니다. 검색·조사는 측정하지 않습니다.

#### 검토 독립·비용 동률·연결 제안 (v0.58.27)

- 검토 단계는 앞 단계를 만든 모델과 다른 모델을 먼저 고릅니다(다른 모델이 필요 수준 이상일 때만). 없으면 같은 모델로 가며 경고합니다.
- 프로필의 `costUsd`(선택)는 같은 비용 단계 안의 동률만 깹니다.
- `--recommend-models`에서 필요 수준 미달 단계는 "연결하면 해결: 모델(강점, 비용)"을 보여 줍니다. 강점 자료가 있는 참고 모델만 제안합니다.

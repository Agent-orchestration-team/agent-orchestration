# Runtime Sidecar 계약 (protocol v1)

Jira KAN-27 · GitHub #63. 이 문서는 `develop`의 현재 코드에 있는 Sidecar 규격을 그대로 옮긴 것입니다. 새로 설계한 내용은 없습니다(총괄 결정 2026-12-17: 코어의 Sidecar 연결 KAN-19는 지금의 protocol v1을 기준으로 함). 코어(KAN-19·KAN-20)와 프런트(KAN-25)가 이 문서를 보고 구현합니다.

- 경로는 모두 `packages/agent-runtime/` 기준이고, 줄 번호는 이 문서를 쓴 시점의 `develop` 기준입니다.
- **사실**에는 파일과 줄 위치를 붙였습니다. 위치 없이 "추정"이나 "권장"이라고 적은 문장은 코드로 확인하지 않은 것입니다.
- 규격을 바꿔야 하는 점은 코드를 고치지 않고 [열린 문제](#열린-문제)에 모았습니다.
- 개발 중에 쓰던 상세 메모는 [Runtime IPC 계약 초안](../../packages/agent-runtime/docs/ipc-contract.md)에 있습니다. 두 문서가 다르면 코드가 기준이고, 이 문서를 고칩니다.
- 앱의 현재 실행 경로(`desktop-cli`)와 이 경로의 차이, 그리고 두 경로를 합치는 방안은 [Runtime 실행 경로 비교와 통합 방안](runtime-execution-paths.md)에 있습니다.
- **최종 결과 고르기(KAN-105, 2026-12-30):** 통과한 최종 검토의 답이 결과물이 아니라 의견이면 Runtime이 검토한 결과물을 `output`에 넣고, 실행 기록에 선택 필드 `output_from`을 더합니다([3.10](#310-taskrun의-실행-기록-executionjson-kan-29)). 요청과 응답 형식은 그대로입니다.
- **고친 계획의 실행 바탕(KAN-103, 2026-12-30):** `task.run`과 `agent_task`의 `run`이 `plan.json`이 있으면 그 계획으로 돌고, 읽지 못하면 `PLAN_UNREADABLE`로 거부합니다([3.9](#39-taskrun-kan-28)). `request_updates`를 실행 기록과 단계 문맥에 넣고, 빈 곳 채우기 함수를 더했습니다([3.13](#313-taskrevise-kan-96)). `plan.json`을 쓰는 기능은 아직 없습니다(KAN-98).
- **고친 계획의 실행(KAN-95, 2026-12-30):** `task.run`에 선택 params `planRevision`과 오류 `PLAN_CHANGED`·`PLAN_UNREADABLE`을 코드보다 먼저 정합니다([3.9](#39-taskrun-kan-28)). `PLAN_UNREADABLE`은 KAN-103이 구현했고, `planRevision`과 `PLAN_CHANGED`는 KAN-98부터입니다. 저장 형식은 [계획 관리](plan-management.md)에 있습니다.
- **말로 계획 고치기(KAN-96, 2026-12-30):** 새 메서드 `task.revise`와 `agent_task`의 `revise`, 저장된 계획으로 빈 곳을 채우는 규칙, 고친 계획을 실행이 최신 기준으로 읽는 `request_updates`를 코드보다 먼저 정합니다([3.13](#313-taskrevise-kan-96)). 빈 곳 채우기 함수와 `request_updates`는 KAN-103이 구현했습니다. `task.revise`와 `agent_task`의 `revise`는 KAN-101이 구현하기 전에는 코드에 없습니다. 있는 메서드의 규칙은 바꾸지 않습니다.
- **승인 거절(KAN-72, 2026-12-22):** `task.approve`의 `reject`가 동작합니다([3.12](#312-taskapprove-kan-64)). 거절한 단계를 빼고 확보된 결과로 새 실행을 잇고, 최종 검토까지 막히면 모델 호출 없이 `cancelled` + `APPROVAL_REJECTED`로 끝냅니다. 기록 `skip_reason: "rejected"`·`approvals[].decision: "rejected"`·`resume.rejected`·`partial.rejected`·`approval_request.reject_impact`, 이벤트 `Skipped` + `reason: "rejected"`, 조회 값 `approvalDecided`를 더합니다([3.10](#310-taskrun의-실행-기록-executionjson-kan-29)).
- **실행 중 승인(KAN-64, 2026-12-18):** 계획의 `task.hitl_policy: "before_run"` 단계 앞에서 실행이 `waiting_approval`로 끝나고, 새 메서드 `task.approve`가 새 실행으로 잇습니다([3.12](#312-taskapprove-kan-64)). 실행·단계 상태 값 `waiting_approval`, 기록 `node_runs[].approval_request`·`approvals[]`·`resume.kind: "approval"`·`resume.approved`, 이벤트 `Attention` + `reason: "approval"`, 저장 구조 `desktop-tasks/<taskId>/approvals/`를 더합니다. 설계는 [실행 중 승인 설계](approval-design.md)(R1)입니다.
- **확보된 결과로 계속(KAN-49, 2026-12-17):** `task.resume`·`task.resumePlan`에 선택 params `exclude`, 미리보기 `canExclude`, 기록 `partial`·`resume.kind: "partial"`·`resume.excluded`·`node_runs[].skip_reason`, 이벤트 `reason: "excluded"`를 더합니다([3.10](#310-taskrun의-실행-기록-executionjson-kan-29), [3.11](#311-taskresume--taskresumeplan-kan-46)).
- **이 단계부터 다시(KAN-47, 2026-12-17):** `task.resume`·`task.resumePlan`에 선택 params `from`, 기록 `resume.kind: "from_step"`·`resume.from`을 더합니다([3.11](#311-taskresume--taskresumeplan-kan-46)).
- **앱 이어하기(KAN-46, 2026-12-17):** 새 메서드 `task.resume`·`task.resumePlan`([3.11](#311-taskresume--taskresumeplan-kan-46)), 이벤트 선택 필드 `reused`(2.4, 4.4), 기록 필드 `resume`(3.10)을 더합니다. 있는 필드의 뜻은 바꾸지 않습니다(protocol v1).
- **먼저 정한 규격(KAN-29, 2026-12-17):** 병렬 실행을 위해 이벤트와 실행 기록 형식을 코드보다 먼저 이 문서에 정합니다. "KAN-29 ②부터", "KAN-40부터"라고 적은 내용은 그 PR이 `develop`에 들어간 뒤의 동작이고, 들어가기 전의 코드는 그 앞 문장대로입니다.

| 항목 | KAN-29 ② | KAN-40 |
| --- | --- | --- |
| `run.start` 계열 이벤트의 `runId`(2.4) | 나감 | 그대로 |
| `execution.json`의 `record_version`·`started_at`·`completed_at`·`concurrency`·`node_runs[]`·`attempts[]`(3.10) | 저장됨(`concurrency: 1`) | 그대로(값의 범위만 넓어짐) |
| 이벤트 `sequence`, `Skipped`의 `reason`(2.4, 4.4) | 안 나감 | `task.run`에서 나감 |
| 동시에 `Running`인 단계가 여럿(4.4) | 없음(동시 1개 고정) | 있음(기본 4, `AGENT_RUN_CONCURRENCY` 1~8) |
| 선행 실패 뒤 시작 안 한 단계의 기록 상태 | `skipped`(실행이 실패에서 멈춤) | `blocked` + `blocked_by`(독립 갈래는 계속) |
| API 재시도(429·5xx 최대 2회), `attempts[].cause: "retry"`, `queued` 상태 | 없음 | 있음 |
| 응답 `data`(`task.run`·`agent_task`) | 그대로 | 그대로 |

## 1. 프로세스와 전송

| 항목 | 규격 | 근거 |
| --- | --- | --- |
| 실행 | `node --env-file-if-exists=.env --import tsx src/ipc/sidecar.ts` (cwd는 `packages/agent-runtime`). npm은 stdout에 헤더를 찍으므로 쓰지 않습니다 | `docs/ipc-contract.md`, `package.json`의 `sidecar` 스크립트 |
| 전송 | stdin으로 요청, stdout으로 응답·이벤트. UTF-8 JSON 한 줄(JSON Lines, LF로 구분) | `src/ipc/framing.ts:6-32`, `src/ipc/sidecar.ts:13` |
| stdout | JSONL만 씁니다. stdout 쓰기 오류가 나면 종료 코드 1로 바로 끝납니다 | `src/ipc/sidecar.ts:8-9` |
| stderr | 진단용입니다. 시작·통신 오류 한 줄을 씁니다 | `src/ipc/sidecar.ts:22` |
| 실행 기록 저장소 | SQLite. 경로는 `AGENT_RUNTIME_DB` 환경 변수, 없으면 `packages/agent-runtime/.local/agent-runtime.sqlite` | `src/ipc/sidecar.ts:12` |
| 저장소 성격 | 개발용 어댑터라고 코드에 적혀 있습니다("product persistence belongs to Rust Core") | `src/workflow/sqlite-store.ts:7`, `src/workflow/records.ts:59` |
| Live 설정 | API 키·모델은 프로세스 환경(`.env`)에서 읽습니다. 요청에 키나 DB 경로를 넣지 않습니다 | `src/ipc/service.ts:69,73,77,82` (`deps.env ?? process.env`) |
| 추적 | LangSmith·LangChain 추적 환경 변수를 시작할 때 비웁니다 | `src/ipc/sidecar.ts:7` |
| 출력 흐름 제어 | 요청 한 줄을 처리할 때마다 stdout이 `drain`될 때까지 기다린 뒤 다음 줄을 읽습니다 | `src/ipc/serve.ts:17`, `src/ipc/sidecar.ts:18-20` |

## 2. 메시지 형식

모든 메시지에는 `protocolVersion: 1`이 있습니다(`src/ipc/protocol.ts:4,29-34`). 종류는 넷입니다.

### 2.1 ready (Runtime → 호스트, 시작할 때 한 번)

```json
{"protocolVersion":1,"type":"ready","methods":["run.start","run.get","run.list","run.resume","run.rerun","run.approve","run.cancel","task.run","task.resume","task.resumePlan","task.approve"]}
```

- DB를 연 뒤 보냅니다. DB를 열지 못하면 ready 없이 stderr 한 줄을 쓰고 종료 코드 1로 끝납니다(`src/ipc/sidecar.ts:11-23`).
- KAN-101부터 `methods`에 `task.revise`가 더해집니다([3.13](#313-taskrevise-kan-96)).
- `methods`는 `METHODS` 상수 그대로입니다(`src/ipc/protocol.ts:5`). 호스트는 필요한 메서드가 목록에 있는지 확인합니다.

### 2.2 요청 (호스트 → Runtime)

```json
{"protocolVersion":1,"requestId":"req-1","method":"run.list","params":{}}
```

| 필드 | 규격 | 근거 |
| --- | --- | --- |
| `protocolVersion` | 숫자 `1`만 허용 | `src/ipc/protocol.ts:4` |
| `requestId` | 영문·숫자·`_`·`-` 1~64자(`^[a-zA-Z0-9_-]{1,64}$`). 호스트가 만듭니다 | `src/ipc/protocol.ts:3` |
| `method` | 메서드 8개 중 하나 | `src/ipc/protocol.ts:6-27` |
| `params` | 메서드별 객체. 정의에 없는 필드가 있으면 거부합니다(`.strict()`) | `src/ipc/protocol.ts:7-22` |

### 2.3 응답 (Runtime → 호스트, 요청마다 한 번)

성공:

```json
{"protocolVersion":1,"type":"response","requestId":"req-1","ok":true,"data":{"runs":[]}}
```

실패:

```json
{"protocolVersion":1,"type":"response","requestId":"req-2","ok":false,"error":{"code":"RUN_NOT_FOUND","message":"실행 ID를 찾을 수 없습니다."}}
```

- 형식은 `src/ipc/protocol.ts:33-36`에 있습니다. `message`는 화면에 보여 줄 수 있는 한국어 문장이고, 원시 예외나 입력 원문은 담지 않습니다(`src/ipc/service.ts:91-92`).
- 요청 ID를 믿을 수 없으면 `requestId`는 `null`입니다. 줄 형식 오류, JSON 오류, 요청 형식 오류에서 `requestId`가 규칙에 맞지 않는 경우가 여기에 해당합니다(`src/ipc/serve.ts:12`, `src/ipc/service.ts:29-31`).
- **`ok: true`는 명령을 처리했다는 뜻이지 실행이 성공했다는 뜻이 아닙니다.** 단계가 실패하거나 취소되거나 승인을 기다리는 실행도 `ok: true`로 오고, 결과는 `data.run.status`로 판단합니다. 실행 엔진은 결과 상태를 기록에 담아 돌려줄 뿐 예외를 던지지 않습니다(`src/workflow/runner.ts:113-115`).
- 응답 순서는 요청 순서와 다를 수 있습니다. 실행 중에 보낸 `run.get`의 응답이 먼저 올 수 있으므로 `requestId`로 짝을 맞춥니다(`src/ipc/serve.ts:13-16`: 요청을 기다리지 않고 병렬로 처리).

### 2.4 이벤트 (Runtime → 호스트, 실행 중)

```json
{"protocolVersion":1,"type":"event","requestId":"req-1","event":"step.status","stepId":"draft","status":"Running","runId":"<runId>"}
```

- 이벤트 종류는 `step.status` 하나입니다(`src/ipc/protocol.ts:32`, `src/ipc/service.ts:45`).
- `requestId`는 실행을 일으킨 요청의 ID입니다.
- `runId`는 실행 ID로, 모든 실행 메서드의 이벤트에 붙습니다. 그 요청의 최종 응답에 오는 실행 ID와 같습니다.
  - `task.run`: 응답 `data.runId`(KAN-28부터).
  - `run.start`·`run.resume`·`run.rerun`·`run.approve`: 응답 `data.run.runId`(**KAN-29 ②부터**, `src/workflow/runner.ts`의 이벤트 전송). 그 전에는 `runId`가 없고 최종 응답에서 받습니다.
- 선택 필드(`task.run`은 **KAN-40부터**, `task.resume`은 **KAN-46부터**, `task.approve`는 **KAN-64부터**):
  - `sequence`: 실행 안에서 1부터 1씩 늘어나는 순번. 저장 순서와 같습니다.
  - `reason`: `Skipped`의 사유. `upstream_failed`(선행 단계가 실패했거나, 뺀 단계·거절한 단계 때문에 막혀 실행하지 못함)나 `cancelled`(취소되거나 거절로 실행이 끝나 시작하지 못함), KAN-49부터 `excluded`(확보된 결과로 계속에서 사용자가 뺀 단계, `task.resume`와 그 뺀 단계를 이어받은 `task.approve`), KAN-72부터 `rejected`(사용자가 승인을 거절한 단계, `task.approve`와 그 거절을 이어받은 실행). KAN-64부터 `Attention`에도 `approval`(승인을 기다리는 단계)이 붙습니다. 검토 한도 초과의 `Attention`에는 지금처럼 `reason`이 없습니다. 그 밖의 상태에는 없습니다.
- 선택 필드(`task.resume`은 **KAN-46부터**, `task.approve`는 **KAN-64부터**):
  - `reused: true`: 원래 실행의 결과를 모델 호출 없이 재사용한 단계의 `Completed`에만 붙습니다([4.4](#44-taskrun의-이벤트-kan-28)). 다른 이벤트에는 없습니다.
  - `task.resume`·`task.approve` 이벤트에도 `runId`(새 실행 ID)·`sequence`·`reason`이 `task.run`과 같은 뜻으로 붙습니다.
- 받는 쪽은 모르는 필드를 버리지 말고 그대로 넘깁니다(KAN-19). 필드는 더해지기만 하고, 있는 필드의 이름과 뜻은 바뀌지 않습니다(protocol v1).
- 상태 값과 순서는 [4장](#4-단계-상태-이벤트-stepstatus)에 적었습니다.

## 3. 메서드

동시 실행 규칙(`src/ipc/service.ts:38-41`): 실행 메서드는 `run.start`·`run.resume`·`run.rerun`·`run.approve`·`task.run`, 그리고 KAN-46부터 `task.resume`, KAN-64부터 `task.approve`, KAN-101부터 `task.revise`입니다. 한 프로세스에서 한 번에 하나만 돌고, 실행 중에 다른 실행 메서드가 오면 `BUSY`입니다. `run.get`·`run.list`·`run.cancel`과 `task.resumePlan`(KAN-46)은 실행 중에도 처리합니다.

공통 제약:

| 항목 | 값 | 근거 |
| --- | --- | --- |
| `mode` | `demo`(API 호출 없음, 고정 문구) 또는 `live`. 생략할 수 없습니다 | `src/ipc/protocol.ts:9,12,18,21`, `src/workflow/executors.ts:22-29` |
| `runId` | UUID | `src/ipc/protocol.ts:9,15,18,21` |
| `stepId` | `^[a-z][a-z0-9_-]{0,63}$` | `src/ipc/protocol.ts:9,21` |
| Live 사전 검사 | Live 실행은 시작하기 전에 실제로 돌릴 단계의 공급자 설정을 검사합니다. 실패하면 `OPERATION_FAILED`이고 실행 기록을 만들지 않습니다 | `src/ipc/service.ts:69,73,77,82`, `src/workflow/executors.ts:6-10` |
| 새 실행 기록 | resume·rerun·approve는 원본을 고치지 않고 새 `runId`와 `parentRunId`(원본 ID)를 만듭니다 | `src/workflow/runner.ts:37,62,83,91` |

### 3.1 `run.start`

요청 params: `mode`, `goal`(공백만 있으면 안 됨, 1~5,000자), `workflow`(`WorkflowSchema`) (`src/ipc/protocol.ts:11-14`).

`WorkflowSchema` (`src/workflow/schema.ts:4-16`):

| 필드 | 규격 |
| --- | --- |
| `schemaVersion` | `1` |
| `id` | `^[a-z][a-z0-9_-]{0,63}$` |
| `name` | 1~100자 |
| `steps` | 1~10개, 단계 `id`는 중복될 수 없음. 순서대로 실행 |
| `steps[].id` | `^[a-z][a-z0-9_-]{0,63}$` |
| `steps[].agent` | `planner` · `writer` · `reviewer` |
| `steps[].provider` | `openai` · `gemini` · `claude` |
| `steps[].reviewBefore` | 선택. `true`면 그 단계를 실행하기 전에 승인을 기다림(Attention) |
| `steps[].timeoutMs` | 선택. 정수 100~300,000 |
| `steps[].tools` | 선택. `{maxModelCalls: 1~10(기본 4), maxToolCalls: 0~20(기본 8)}`. 있으면 도구 루프로 실행 |

```json
{"protocolVersion":1,"requestId":"start-1","method":"run.start","params":{"mode":"demo","goal":"캡스톤 개발 계획","workflow":{"schemaVersion":1,"id":"plan","name":"계획과 검토","steps":[{"id":"plan","agent":"planner","provider":"openai"},{"id":"draft","agent":"writer","provider":"openai"},{"id":"review","agent":"reviewer","provider":"openai","reviewBefore":true}]}}}
```

응답 data: `{run: WorkflowRun}`. 실행이 끝나거나 멈춘 시점(Completed·Failed·Cancelled·Attention)에 한 번 옵니다(`src/ipc/service.ts:83-88`).

### 3.2 `run.get`

```json
{"protocolVersion":1,"requestId":"get-1","method":"run.get","params":{"runId":"00000000-0000-4000-8000-000000000000"}}
```

응답 data: `{run: WorkflowRun}`. 없으면 `RUN_NOT_FOUND`입니다(`src/ipc/service.ts:59-62`). 실행 중인 기록도 조회할 수 있고, 그때 `status`는 `Running`입니다(단계마다 저장: `src/workflow/runner.ts:97-111`).

### 3.3 `run.list`

```json
{"protocolVersion":1,"requestId":"list-1","method":"run.list","params":{}}
```

응답 data: `{runs: RunSummary[]}`. 최근 갱신 순으로 최대 100개이고, 항목은 `runId`·`parentRunId`(있을 때)·`mode`·`status`·`startedAt`·`updatedAt`입니다(`src/workflow/sqlite-store.ts:34-39`, `src/workflow/records.ts:58`).

### 3.4 `run.resume`

```json
{"protocolVersion":1,"requestId":"resume-1","method":"run.resume","params":{"runId":"00000000-0000-4000-8000-000000000000","mode":"demo","recoverInterrupted":false}}
```

- `recoverInterrupted`는 선택이고 기본값은 `false`입니다(`src/ipc/protocol.ts:18`).
- 완료된 단계는 다시 쓰고, 끝나지 않은 단계부터 실행합니다(`src/workflow/runner.ts:29-37`).
- 거부하는 경우(`OPERATION_FAILED`): mode가 원본과 다를 때, 원본이 `Attention`·`Completed`일 때, 원본이 `Running`인데 `recoverInterrupted`가 `true`가 아닐 때(`src/workflow/runner.ts:22-25`).
- `recoverInterrupted: true`는 원래 실행하던 프로세스가 끝났다는 것을 호스트가 확인한 뒤에만 보냅니다. Runtime은 이를 확인하거나 잠그지 않습니다.

### 3.5 `run.rerun`

```json
{"protocolVersion":1,"requestId":"rerun-1","method":"run.rerun","params":{"runId":"00000000-0000-4000-8000-000000000000","mode":"demo","stepId":"review"}}
```

- 지정한 단계와 그 뒤 단계를 모두 처음부터 다시 실행합니다. 앞 단계는 모두 `Completed`여야 합니다(`src/workflow/runner.ts:46-49,57-61`).
- 원본이 `Running`이면 거부합니다(`src/workflow/runner.ts:45`).
- 새 기록에는 `rerunFromStepId`가 붙고, 지정한 단계와 그 뒤 단계의 승인은 지웁니다(`src/workflow/runner.ts:62`).

### 3.6 `run.approve`

```json
{"protocolVersion":1,"requestId":"approve-1","method":"run.approve","params":{"runId":"00000000-0000-4000-8000-000000000000","mode":"demo","stepId":"review"}}
```

- 원본이 `Attention`이고 `stepId`가 기다리는 단계와 같아야 합니다(`src/workflow/runner.ts:70-72`).
- 새 기록에는 `approvedSteps`와 `approval: {stepId, approvedAt}`가 붙습니다(`src/workflow/runner.ts:83-84`). 뒤에 다른 승인 지점이 있으면 다시 `Attention`이 될 수 있습니다.
- 같은 원본을 다른 `requestId`로 두 번 승인하면 실행 기록이 두 갈래로 생깁니다. 중복 제출은 호스트가 막아야 합니다(`docs/ipc-contract.md` "승인 게이트").
- 승인자 확인이나 권한 검사는 없습니다. 보안 권한 검사로 쓰지 않습니다.

### 3.7 `run.cancel`

```json
{"protocolVersion":1,"requestId":"cancel-1","method":"run.cancel","params":{"targetRequestId":"start-1"}}
```

```json
{"protocolVersion":1,"type":"response","requestId":"cancel-1","ok":true,"data":{"targetRequestId":"start-1","accepted":true}}
```

- 대상은 `runId`가 아니라 **실행 요청의 `requestId`**입니다(`src/ipc/protocol.ts:7`, `src/ipc/service.ts:46-51`).
- 그 요청이 지금 실행 중이 아니면 `NOT_RUNNING`입니다. `Attention`으로 멈춰 있는 기록도 실행 중이 아닙니다.
- `accepted`는 취소 신호를 보냈다는 뜻입니다. 대상 실행의 최종 응답은 원래 `requestId`로 따로 오고, 보통 `data.run.status`가 `Cancelled`입니다. 마지막 단계가 끝나는 것과 겹치면 `Completed`일 수도 있습니다(`src/workflow/compiler.ts:30,39,45`: 단계 경계에서 신호를 확인).
- 취소 응답 뒤에도 정리가 이어질 수 있습니다. 원래 실행의 최종 응답을 받기 전에 새 실행을 보내면 `BUSY`입니다(`src/ipc/service.ts:93`).

### 3.8 `WorkflowRun` (응답의 `run`)

`src/workflow/records.ts:7-25`. 저장할 때와 읽을 때마다 이 스키마와 상태 일관성 규칙(`:26-56`)으로 검사합니다(`src/workflow/sqlite-store.ts:23,41`).

| 필드 | 내용 |
| --- | --- |
| `recordVersion` | `1` |
| `runId` · `parentRunId`? · `rerunFromStepId`? | 실행 ID, 원본 실행 ID(resume·rerun·approve), 다시 실행을 시작한 단계 |
| `mode` | `demo` · `live` |
| `startedAt` · `updatedAt` · `durationMs` | ISO 시각, 경과 ms |
| `goal` · `snapshot` | 실행 당시의 목표와 `WorkflowSchema` 사본 |
| `status` | `Running` · `Completed` · `Failed` · `Attention` · `Cancelled` |
| `approvedSteps`? · `approval`? | 승인한 단계 목록, 이번 실행을 만든 승인 |
| `steps[]` | `snapshot.steps`와 같은 순서. `id`·`agent`·`provider`·`status`, 완료면 `output`(·`agentRunId`), 실패·취소면 `error`, 시간 초과면 `errorCode: "STEP_TIMEOUT"`, 도구 단계면 `toolTrace` |
| `events[]` | `{stepId, status}`. 이 실행에서 바뀐 단계 상태의 기록 |

### 3.9 `task.run` (KAN-28)

앱(데스크톱)에서 만든 계획을 실행합니다. 실행 엔진은 앱 경로의 `executeDraft`이고, 저장은 `desktop-tasks` 구조 그대로이며, 응답 `data`는 Rust `agent_task`의 실행 응답과 같은 필드입니다(총괄 결정 2026-12-17: B안).

요청 params(`src/ipc/protocol.ts:23-26`):

| 필드 | 규격 |
| --- | --- |
| `taskId` | UUID. `agent_task` 계획 생성 응답의 `taskId` |
| `inputs` | 입력 포트 이름(최대 100자) → 텍스트(최대 20,000자). 계획의 Input 노드가 요구하는 포트만. `user_request`는 넣지 않음(저장된 요청을 씀) |
| `planRevision` | **KAN-98부터.** 선택. UUID 또는 `null`. 사용자가 확인한 계획의 `revision`이고, 고쳐서 저장한 적이 없는 계획은 `null`. 지금 저장된 것과 다르면 `PLAN_CHANGED`. 보내지 않으면 비교하지 않음. 지금 코드는 모르는 필드로 보아 `INVALID_REQUEST`로 거부함 |

KAN-103부터 실행은 고쳐서 저장한 계획(`plan.json`)이 있으면 그것을, 없으면 `record.json`의 계획을 씁니다([계획 관리](plan-management.md) 3.2, 7.3, `src/task/saved-plan.ts`). `task.resume`과 `task.approve`는 실행 당시의 계획을 쓰므로 `planRevision`을 받지 않습니다.

`mode`는 받지 않습니다. 계획을 만들 때 저장한 `session.json`의 mode를 따릅니다(`src/task/desktop.ts:65`).

```json
{"protocolVersion":1,"requestId":"task-1","method":"task.run","params":{"taskId":"00000000-0000-4000-8000-000000000000","inputs":{"source":"원문 텍스트"}}}
```

응답(성공, 실제 값은 줄임):

```json
{"protocolVersion":1,"type":"response","requestId":"task-1","ok":true,"data":{"artifacts":[{"name":"answer.md","path":".../desktop-tasks/<taskId>/runs/<runId>/answer.md"}],"taskId":"<taskId>","runId":"<runId>","mode":"demo","status":"completed","markdown":"# ...","draft":null,"review":null,"error":null,"issues":[],"recordPath":".../desktop-tasks/<taskId>/runs/<runId>/execution.json"}}
```

- `data` 필드: `artifacts`·`taskId`·`runId`·`mode`·`status`·`markdown`·`draft`·`review`·`error`·`issues`·`recordPath`(`src/task/desktop.ts:87`). 화면의 `validateRun`(`apps/desktop/src/domain/run.ts`)을 고치지 않고 통과합니다(`tests/sidecar-task.test.ts`).
- `data.status`: `completed` · `needs_review` · `failed` · `cancelled`(`src/execution/run.ts` `ExecutionRecord`), KAN-64부터 `waiting_approval`(승인 지점 앞에서 멈춤, 3.12). `waiting_approval`이면 `markdown: ""`, `draft`·`review`·`error`가 `null`, `artifacts`가 빈 배열입니다. `ok: true`여도 실행 결과는 `data.status`와 `data.error`로 판단합니다.
- 저장 구조: `desktop-tasks/<taskId>/`에 `record.json`·`session.json`·`plan.md`와 `runs/<runId>/`(`execution.json`과 결과 파일)가 있습니다. KAN-64부터 `approvals/`가 더해질 수 있습니다: 승인 결정 표식 `<대기 실행 ID>.json`, 첫 저장의 커밋 `<대기 실행 ID>.commit.json`, 버려진 표식을 옮겨 둔 `<대기 실행 ID>.<밀리초>.<임의 8자>.abandoned.json`(3.12). Rust `workspace_query`는 계획 폴더에서 `record.json`·`session.json`·`plan.md`와 `runs/`만 읽으므로 이 폴더는 목록·파일 목록에 나오지 않습니다(`workspace/tests.rs` `waiting_approval_runs_read_without_error_and_carry_the_approval_fields`).
- 저장 위치: sidecar 프로세스 환경의 `AGENT_DESKTOP_TASKS_DIR`, 없으면 cwd 기준 `.local/desktop-tasks`(`src/ipc/sidecar.ts:14-16`, `src/task/desktop.ts:42`). Rust는 `desktop-cli`와 같은 값을 넘깁니다. `workspace_query`가 같은 파일을 읽습니다.
- 실행 메서드입니다. 실행 중 다른 실행 메서드는 `BUSY`, 취소는 `run.cancel`의 `targetRequestId`에 이 요청 ID를 넣습니다.
- 제한 시간: 전체 300초(`src/task/desktop.ts:44`). 사용자 취소와 시간 초과는 둘 다 `status: cancelled`이고, `data.error`로 구분합니다(KAN-42, `src/execution/errors.ts` `stopFailure`).
  - `CANCELLED`: `run.cancel`(또는 호스트가 넘긴 취소 신호)로 멈춤.
  - `RUN_TIMEOUT`: 전체 300초 제한 시간이 지나 멈춤. 제한 시간 신호의 중단 사유가 `TimeoutError`인 것으로 가릅니다.
  - `CANCELLED_OR_TIMEOUT`: KAN-42 전에 저장된 기록의 값(둘을 구분하지 않음). 새 실행은 이 값을 쓰지 않지만, 이 값이 든 기록도 그대로 읽고 이어서 실행할 수 있습니다.
  - 단계 이벤트(`Cancelled`, `Skipped` + `reason: "cancelled"`)와 실행 상태 `cancelled`는 두 경우가 같습니다.
- Live: 실행 전에 `WORKFLOW_PROVIDER`를 검사하고, 틀리면 실행 기록을 만들지 않고 `OPERATION_FAILED`입니다(`src/task/desktop.ts:67`).

오류(`ok: false`):

| 코드 | 언제 |
| --- | --- |
| `INVALID_REQUEST` | `taskId`가 UUID가 아님, 입력 값이 20,000자 초과, 추가 필드 |
| `TASK_NOT_FOUND` | `task.run` 전용. 계획 ID의 폴더·기록이 없음("계획 ID를 찾을 수 없습니다.")(`src/ipc/service.ts:13,18`) |
| `SAVE_ERROR` | `task.run` 전용. 실행 기록 저장 실패(디스크 공간·쓰기 권한)(`src/ipc/service.ts:13,17`) |
| `PLAN_CHANGED` | **KAN-98부터.** `planRevision`이 지금 저장된 계획과 다름. 실행 기록을 만들지 않음 |
| `PLAN_UNREADABLE` | **KAN-103부터.** `plan.json`이 있는데 읽을 수 없음(열 수 없음, 2MB 초과, [계획 관리](plan-management.md) 3.2의 형식과 다름, 담긴 계획이 `validateDraft`를 통과하지 못함). `record.json`의 계획으로 대신 실행하지 않고, 실행 기록을 만들지 않음 |
| `OPERATION_FAILED` | 저장된 계획이 실행할 수 없는 기록(질문 응답·형식 오류·2MB 초과)이거나 `inputs`에 `user_request`가 있음, Live 설정 오류 |
| `BUSY` | 다른 실행 중 |
| `INTERNAL_ERROR` | 그 밖의 예외 |

준비 검사에서 막히는 계획(필수 입력 없음, 텍스트가 아닌 포트, 도구·사람 작업)은 단계를 실행하지 않습니다. 이벤트 없이 `ok: true`, `data.status: failed`, `data.error`에 첫 사유 코드(`MISSING_INPUT` 등), `data.issues`에 전체 사유가 옵니다(`src/execution/run.ts:62-68`). 화면은 이를 `blocked`로 표시합니다.


### 3.10 `task.run`의 실행 기록 `execution.json` (KAN-29)

`task.run`과 `agent_task` 실행은 `desktop-tasks/<taskId>/runs/<runId>/execution.json`에 실행 기록을 남깁니다. 응답의 `recordPath`가 이 파일입니다. **KAN-29 ②부터** 기존 필드는 그대로 두고 아래 필드를 더합니다(`src/execution/run.ts` `ExecutionRecord`, `src/execution/node-runs.ts`).

| 필드 | 뜻 |
| --- | --- |
| `record_version` | `2`. 이 필드가 없으면 그 전 기록 |
| `started_at` · `completed_at` | 실행 시작·끝 시각(ISO). 실행 중에는 `completed_at: null` |
| `concurrency` | 이 실행에서 동시에 돌린 작업 단계 수. KAN-29 ②는 `1`, KAN-40부터 기본 4 |
| `snapshot.generation.request_updates` | KAN-103부터. 고친 계획이 처음 계획과 달라진 목적·결과물·조건·가정([3.13](#결과물과-조건이-바뀔-때)). 달라진 것이 없거나 고치지 않은 계획의 실행에는 없습니다. 이어하기와 승인은 이 값을 그대로 이어받습니다 |
| `output_from` | KAN-105부터. Runtime이 최종 결과(`output`)를 바꾼 실행에만 있습니다. `{kind, nodes}`: `kind`가 `drafts`면 검토의 답 대신 검토가 읽은 결과물을 썼고, `review_and_drafts`면 검토의 답 뒤에 안내 한 줄과, 답에 없던 끝 작업의 결과를 붙였습니다. `nodes`는 그 결과물을 낸 단계 ID(계획 순서)입니다. **이 필드가 없으면 `output`은 검토의 답을 그대로 쓴 것입니다**(그 전 기록 포함). 검토의 원래 답은 어느 경우에도 `steps`에 있습니다. 규칙은 [최종 결과 고르기](../../packages/agent-runtime/docs/final-output.md) |
| `node_runs[]` | 작업 단계마다 하나(Input·Output 노드는 없음). 계획의 노드 순서 |
| `node_runs[].node_id` · `status` | 노드 ID와 상태: `pending` · `queued` · `running` · `completed` · `attention` · `failed` · `blocked` · `cancelled` · `skipped`, KAN-64부터 `waiting_approval`(승인 지점에서 기다림, 시도 없음) |
| `status: "waiting_approval"` | KAN-64부터. 실패 없이 돌 단계가 다 끝났고 승인을 기다리는 단계가 남은 실행. `completed_at`이 있고 `current_node`는 `null`입니다(중단된 `running`과 구분). 기다리는 단계 때문에 아직 시작하지 않은 뒤 단계는 `pending`으로 남습니다. KAN-74(#150) 전에 만든 기록에서는, 뺀 단계나 거절한 단계가 있는 병렬 계획이면 그 단계가 `queued`로 남은 것도 있습니다. 읽는 쪽은 둘 다 시작하지 않은 단계로 봅니다. 뺀 단계나 거절한 단계 때문에 막힌 단계는 기다리는 단계 뒤에 있어도 `blocked`입니다(아래 "확보된 결과로 계속"·「거절」). 실패가 함께 있으면 실행은 `failed`이고 기다리던 단계는 `waiting_approval`로 남습니다 |
| `node_runs[].approval_request` | KAN-64부터, 기다리는 단계에만. `{requested_at, reason, input_refs, missing?, reject_impact?}`: 물은 시각, 계획의 `hitl_reason`(없으면 `null`), 승인 뒤 그 단계가 받을 포트마다 값의 자리 `input_refs: {포트: {node_id, port, step_index?}}`, 일부 입력으로 도는 단계의 빈 포트 `{port, source_node, reason}`(KAN-49 `missing_inputs`와 같은 모양), 그 단계만 거절했을 때의 영향 `reject_impact`(KAN-72부터, 아래 「거절」). `step_index`가 없으면 Input 노드의 포트이고 값은 이 기록의 `snapshot.inputs[port]`, 있으면 작업 단계의 출력이고 값은 `steps[step_index].outputs[port]`입니다. 실행 엔진의 포트 조합 그대로입니다. **값은 복사하지 않습니다**: 승인 지점 3개가 같은 15,000자 원본과 앞 단계 출력을 읽는 계획에서 복사한 대기 기록이 읽는 쪽 한도 2,000,000바이트를 넘었기 때문입니다(PR #128 리뷰). 승인 표시로 늘어나는 크기는 단계마다 수백 바이트입니다(승인 지점 3개에 1,935바이트, `reject_impact` 포함. KAN-72 전에는 1,458바이트). 승인 표시가 없는 같은 계획의 기록에 이 정도 여유가 있으면 대기 기록도 읽힙니다(`tests/approval-wait.test.ts` 경계값 테스트: 표시 없는 계획 1,971,271바이트, 대기 기록 1,971,443바이트) |
| `approvals[]` | KAN-64부터. 이 실행 사슬의 승인 결정 `{node_id, decision: "approved" \| "rejected", decided_at, asked_in}`(`rejected`는 KAN-72부터). `asked_in`은 그 단계가 기다리던 실행 ID. 이어받은 것과 이번 결정을 함께 적고, 결정이 있는 실행에만 있습니다. 승인자는 남기지 않습니다 |
| `node_runs[].blocked_by` | `blocked`일 때 원인이 된 실패 노드 ID들(직접 선행이 아니라 실제로 실패한 조상, 실패한 순서). KAN-40부터. 확보된 결과로 계속에서 뺀 노드 때문에 막힌 단계는 그 뺀 노드 ID들(계획 순서, KAN-49부터). 거절한 단계 때문에 막힌 단계도 같습니다(KAN-72부터) |
| `node_runs[].skip_reason` | `excluded`: 확보된 결과로 계속에서 사용자가 뺀 단계(`status: skipped`, 시도 없음). KAN-49부터. `rejected`: 사용자가 승인을 거절한 단계(같은 모양). KAN-72부터. 그 밖에는 없음 |
| `node_runs[].started_at` · `completed_at` | 첫 시도 시작, 마지막 끝 시각 |
| `resume` | 이어한 실행을 무엇으로 만들었는지: `{kind: "resume"}`(그냥 이어하기). 원래 기록이 `running`이었으면(중단된 실행 복구) `recovered_interrupted: true`가 더 붙습니다. "이 단계부터 다시"로 만든 실행은 `{kind: "from_step", from: [고른 노드 ID]}`입니다(KAN-47부터). 이어한 실행에만 있습니다. KAN-46부터. 확보된 결과로 계속으로 만든 실행은 `{kind: "partial", excluded: [이번 요청에서 뺀 노드 ID]}`입니다(KAN-49부터, 계획 순서). 부분 기록을 그냥 이어하거나 `from`으로 다시 돌린 실행은 `resume`·`from_step`이고, 이어받아 계속 뺀 단계는 `partial`에만 남습니다. 승인으로 만든 실행은 `{kind: "approval", approved?: [이번에 승인한 노드 ID], rejected?: [이번에 거절한 노드 ID]}`입니다(KAN-64부터, `rejected`는 KAN-72부터). 이번에 고른 것이 없는 쪽은 필드가 없습니다. 이어받은 결정은 `approvals[]`에만 있습니다 |
| `partial` | `{excluded: [뺀 노드 ID], rejected?: [거절한 노드 ID]}`(계획 순서. `rejected`는 KAN-72부터, 아래 「거절」). 그 실행에서 빠진 모든 단계입니다. 이번 요청에서 뺀 것과 부분 기록에서 이어받은 것을 함께 적습니다. 빠진 단계가 있는 실행에만 있습니다. 결과가 일부 갈래 없이 만들어졌다는 근거로, 결과 화면·보고서가 부분 결과로 표시할 때 씁니다(표시는 프런트 몫). KAN-49부터 |
| `node_runs[].reused_from` | 이어한 실행에서 그 노드가 원래 기록의 결과를 재사용했을 때 출처 `{run_id, step_index}`: 원래 실행 ID와, 그 노드의 **가장 최근에 완료된** 재사용 시도가 쓴 원래 기록 `steps`의 위치. 완료된 재사용 시도가 하나도 없는 노드에는 없음(재사용하지 않은 노드, 재사용 시도가 재생 중(`running`)이거나 재생 중 취소로 닫힌(`cancelled`) 것뿐인 노드). 같은 노드를 여러 번 재사용하다(자동 수정으로 두 번 완료된 작성 단계 등) 뒤 시도가 재생 중이거나 취소로 닫혀도, 앞서 완료된 재사용의 출처를 유지합니다. 재생 중 취소로 닫힌 시도는 `cause: reused`와 원래 `sequence`를 그대로 가집니다(KAN-55). 체크포인트와 최종 기록이 같은 규칙입니다. KAN-45부터 |
| `node_runs[].attempts[]` | 시도마다 하나: `sequence`(1부터, 실패한 시도까지 셈), `cause`(`initial` · `revision`(자동 수정으로 다시) · `retry`(429·5xx 뒤 다시, KAN-40부터) · `reused`(이어한 실행이 원래 기록의 완료 결과를 모델 호출 없이 씀, KAN-45부터)), `status`(`running` · `completed` · `failed` · `cancelled`), `started_at` · `completed_at`, 실패 시 `error: {code, phase}`, 완료 시 `step_index`(`steps`에서의 위치), 모델을 불렀으면 `usage`(KAN-106부터, 아래 「토큰 사용량」) |

- 기존 필드는 뜻이 그대로입니다.
  - `steps`는 **완료된 시도만** 완료 순서대로 담고, 단계 출력은 여기에만 있습니다(최종 결과 `output`에는 그 글이 들어갑니다). 실패한 시도는 `steps`에 없고 `attempts`에만 남습니다.
  - `steps[].attempt`는 그 노드의 완료된 시도 수입니다. API 재시도가 있으면 `attempts[].sequence`와 다를 수 있으므로 둘은 `step_index`로 잇습니다.
  - `current_node`는 가장 최근에 시작한 노드입니다. 동시 실행에서는 `node_runs[].status === "running"`으로 읽습니다.
- **토큰 사용량(KAN-106부터):** `node_runs[].attempts[].usage`는 그 시도의 모델 호출 한 번이 쓴 토큰입니다. 이름은 계획 기록의 `stats.usage`와 같습니다.
  - 값은 셋 중 하나입니다.

    | `usage` | 뜻 |
    | --- | --- |
    | `{input_tokens, output_tokens, total_tokens}` | 공급자가 알려 준 값. 답이 끊기거나 거절되거나 형식이 틀려 실패한 시도, 답이 온 뒤 취소된 시도에도 남습니다 |
    | `null` | 모델 호출을 시도했지만 공급자가 사용량을 알려 주지 않았습니다(HTTP 오류, 시간 초과, 호출 중 취소, 사용량이 없는 응답, 연결 설정 오류). 0이라는 뜻이 아닙니다 |
    | 필드 없음 | 모델을 부르지 않은 시도(`cause: reused`, 입력 확인에서 실패, 호출 전에 취소, Demo의 고정 응답)이거나, 아직 답을 받지 못한 `running` 시도이거나, KAN-106 전에 만든 기록입니다 |

  - 자동 수정과 API 재시도는 시도가 따로이므로 값도 따로 남습니다.
  - **실행 전체의 합은 저장하지 않습니다.** 그 기록의 시도별 값을 더해서 얻습니다(`src/execution/usage.ts`의 `runUsage`가 `{usage, usage_complete}`를 냅니다. 이름은 계획 기록의 `stats`와 같습니다). 이어한 실행이 재사용한 시도에는 값이 없으므로 원래 실행이 쓴 토큰을 다시 세지 않고, 이어진 실행들의 합을 더해도 겹치지 않습니다.
  - `usage_complete: false`는 사용량을 모르는 시도가 섞였다는 뜻입니다. 실제로 쓴 양은 합보다 많을 수 있습니다. `null`인 시도, 그리고 필드가 없는 시도 중 모델을 부르지 않은 것이 분명하지 않은 시도가 있으면 `false`입니다. 분명한 것은 `cause: reused`와 `error.phase: input_routing`(호출 전에 실패) 둘입니다. `node_runs`가 없는 기록도 `false`입니다. 그래서 KAN-106 전의 기록은 0이 아니라 알 수 없음으로 읽힙니다. Demo 기록도 같으므로, Demo인지는 계획 폴더 `session.json`의 `mode`로 구분합니다.
  - 응답 `data`, 이벤트, `workspace_query`에는 넣지 않습니다. 화면에 보이려면 Rust `Attempt` 구조체와 화면 `decode`에 더해야 합니다.
- 상태와 이벤트: `running`↔`Running`, `completed`↔`Completed`, `attention`↔`Attention`(needs_review로 끝난 검토), `waiting_approval`↔`Attention` + `reason: "approval"`(KAN-64부터), `failed`↔`Failed`, `cancelled`↔`Cancelled`, `skipped`↔`Skipped`, `blocked`↔`Skipped` + `upstream_failed`(KAN-40부터). `queued`(준비됐지만 자리를 기다림)는 KAN-40부터 쓰고 이벤트가 없습니다.
- KAN-29 ②에서 다른 점:
  - 실행이 실패·취소에서 멈추므로, 시작하지 않은 단계는 `skipped`로 남습니다(`blocked`·`queued`는 KAN-40부터).
  - 취소가 단계 사이에서 일어나면, 이벤트는 다음 단계에 `Cancelled`를 보내지만 기록은 그 단계를 `skipped`로 둡니다. 시작하지 않았기 때문이며, 이벤트 규칙을 바꾸지 않으려고 그대로 뒀습니다(KAN-40에서도 같음).
- 준비 검사에서 막혔거나 `checkOnly`로 검사만 한 기록에는 새 필드가 없습니다.
- 옛 기록(새 필드 없음)은 Runtime이 읽을 때 `steps`·`status`·`diagnostic`에서 `node_runs`를 만들어 냅니다(`nodeRunsOf`). 파일은 다시 쓰지 않습니다.
- Rust `workspace_query`는 모르는 필드를 무시하므로 지금처럼 읽습니다(`apps/desktop/src-tauri/src/workspace/mod.rs`의 `Run`·`Step` 구조체). KAN-60부터 실행 하나 조회(`get_run`)가 `resumed_from`·`resume`·`partial`·`node_runs[]`(`node_id`·`status`·`blocked_by`·`skip_reason`·`reused_from`·`attempts[]`의 `sequence`·`cause`·`status`·`step_index`)를 이 이름 그대로 넘깁니다. KAN-72부터 `resume.rejected`, `partial.rejected`, `approval_request.reject_impact`와, 이미 결정한 대기 실행의 `approvalDecided`(아래 「거절」)를 넘깁니다. KAN-64부터 `approvals[]`, `resume.approved`, `node_runs[].approval_request`(`input_refs` 포함), 계획 그래프 `task`의 `hitl_policy`·`hitl_reason`(있을 때만)도 넘기고, 실행 상태 `waiting_approval`을 받습니다. 참조가 가리키는 값을 같은 응답에서 찾도록 그 실행의 Input 값 `inputs`(기록의 `snapshot.inputs`, 있을 때만)도 넘깁니다. 단계 출력은 지금처럼 `steps`에 있습니다. Runtime이 쓴 대기 기록 → 등록된 `workspace_query` → 화면 `decode`와 참조 풀기를 고정 파일로 이어 확인합니다(`apps/desktop/tests/fixtures/approval-waiting-record.json`·`approval-waiting-reply.json`). 이 객체들의 모르는 필드는 거부하지 않고 버립니다(화면 `decode`는 그대로 둡니다). 실행 줄(목록 포함)에는 참일 때만 `resumed: true`(`resumed_from` 있음)와 `hasPartial: true`(`partial` 있음)가 붙고, 원래 실행 ID는 `get_run`에만 있습니다. 없거나 이 표의 형식에 어긋난 필드(`attempts` 없음, `sequence` 0, 파서 깊이 한도를 넘는 중첩 등)는 그 필드만 없는 것으로 읽고, `node_runs`는 한 항목이라도 어긋나면 통째로 뺍니다.
- 이어한 실행(KAN-45부터. 앱에서는 KAN-46부터 `task.resume`, [3.11](#311-taskresume--taskresumeplan-kan-46)):
  - 원래 기록을 고치지 않고 새 실행 기록을 만듭니다. `resumed_from`은 원래 실행 ID, `reused_steps`는 재사용한 완료 시도 수입니다(뜻 그대로).
  - 저장된 결과는 노드 ID로 찾아 재사용합니다(그 노드의 n번째 호출에 n번째 완료 결과). 그래서 완료 순서가 계획 순서와 다른 병렬 기록도 이어집니다. 재사용한 결과도 새 기록의 `steps`에 들어가고, 재사용 시도(`cause: reused`)의 `step_index`와 이어집니다.
  - `attempts[].sequence`는 원래 기록에 이어서 셉니다. 재사용 시도는 원래 시도의 번호를 그대로 쓰고, 다시 돈 시도는 원래 기록에서 그 노드의 마지막 번호 다음부터 셉니다. 원래 기록에 `node_runs`가 없으면 `nodeRunsOf`로 만든 번호를 씁니다.
  - 이어하기를 거부하는 경우(`ResumeError`, 새 모델 호출 전): 저장된 `steps`가 완료 순서로 읽히지 않을 때(노드별 `attempt`가 1, 2, …가 아니거나, 어떤 단계가 자기가 읽는 작업 단계의 완료보다 앞에 있음), 저장된 결과가 계획에서 쓰이지 않거나 출력 검사를 통과하지 못할 때.
- 이 단계부터 다시(KAN-47부터, `from`):
  - 고른 작업 단계와 그 후손(그 단계의 출력을 직접·간접으로 읽는 작업 단계)은 끝났더라도 다시 돕니다. 이 노드들의 저장 결과는 쓰지 않습니다. 끝나지 않은 단계도 지금처럼 다시 돕니다.
  - 나머지 끝난 단계는 재사용하되, 원래 실행에서 자동 수정된 적이 있으면 **그 노드의 마지막 완료 결과(고친 뒤 결과)** 를 씁니다(총괄 결정 2026-12-17). 다시 돌리지 않은 단계는 사용자가 본 최종 내용 그대로 남고, 모델 호출도 줄어듭니다.
  - 재사용 시도는 시도 하나(`cause: reused`)로 남고, 그 `sequence`·`step_index`와 `reused_from.step_index`는 마지막 완료 결과의 것입니다. 수정 전 결과는 새 기록의 `steps`에 들어가지 않으므로 `reused_steps`는 재사용 노드 수와 같고, 원래 `steps` 수보다 작을 수 있습니다.
  - 최종 검토는 모든 갈래의 후손이라 `from`이 있으면 늘 다시 돕니다. 새 검토가 그 노드의 수정을 다시 요청하면 그때는 모델을 실제로 부르고, `cause: revision`, 번호는 원래 기록에서 그 노드의 마지막 번호 다음입니다.
  - 이 재사용은 "입력이 같을 때만 재사용"에서 벗어납니다. 고친 결과는 옛 검토의 지적을 받아 쓴 것이라, 새 실행에서 그 노드의 입력(검토 의견)과 같지 않습니다.
  - 다시 도는 단계의 `attempts[].sequence`는 원래 기록에서 그 노드의 마지막 번호 다음부터 셉니다. `reused_steps`는 재사용한 완료 시도 수입니다.
  - 언제나 원래 기록의 스냅샷(계획·입력)으로 돕니다. 계획이나 입력을 바꾼 뒤 재사용하는 것은 없습니다(설계 3.1).
  - 재사용하는 결과에는 이어하기와 같은 검사를 합니다(순서·출력 형식, 모두 쓰이는지). 다시 도는 노드의 저장 결과는 검사에서 빼므로 그 때문에 거부되지 않습니다.
- 확보된 결과로 계속(KAN-49부터, `exclude`, 설계 Q6·Q7·3.2):
  - 사용자가 뺀 실패 단계는 다시 돌지 않고 `skipped` + `skip_reason: "excluded"`가 됩니다. 출력이 없습니다.
  - 빠진 출력을 받는 작업 단계 중 계획에 일부 입력 허용(`task.partial_input: true`)이 있고, 작업 단계 입력이 하나라도 남은 단계는 빠진 포트를 비운 채 돕니다. 필수 포트가 비면 내던 `MISSING_STEP_INPUT`은 이 경우에만 풉니다.
  - 그렇지 않은 단계는 `blocked`(`blocked_by`는 뺀 노드들)이고 출력이 없습니다. 막힘은 일부 입력을 허용하는 단계에서 멈춥니다. 그 단계는 막힌 단계의 포트도 비운 채 돕니다.
  - 일부 입력으로 도는 단계의 프롬프트에는 `missing_inputs: [{port, source_node, reason}]`(`reason`은 `excluded`·`blocked`)와 "빠진 갈래를 추측해 채우지 말고 한계를 밝히라"는 규칙이 들어갑니다. 최종 검토도 같습니다. 빠진 입력이 없는 단계의 프롬프트는 그대로입니다.
  - 최종 검토의 자동 수정 대상(작성 단계)에서 뺀 단계와 막힌 단계를 제외합니다. 검토가 수정을 요청해도 그 단계는 돌지 않습니다.
  - 재사용: 뺀 단계와 **그 후손은 저장 결과를 쓰지 않습니다.** 자동 수정 중에 실패한 작성 단계를 빼면, 그 단계가 있을 때 만든 최종 검토 결과는 버리고 검토를 빠진 입력을 알고 새로 돌립니다. 그 밖의 끝난 단계는 **마지막 결과**를 재사용합니다("이 단계부터 다시"와 같은 규칙). 새 검토가 수정을 다시 요청하면 그때 실제로 부릅니다. 실패한 단계 중 빼지 않은 것과 막혔던 단계는 다시 돕니다. 시도 번호는 이어서 셉니다.
  - 미리보기와 실행은 같은 검사(재사용 결과를 모델 호출 없이 다시 돌려 봄)를 거치므로 같은 답을 냅니다. `canExclude`가 `ok: true`인 단계를 빼면 그 검사도 통과합니다.
  - 최종 검토가 막히면(빠진 입력을 받는 단계가 모두 일부 입력을 허용하지 않음) 결과에 이를 수 없으므로, 새 모델 호출 전에 거부합니다(3.11).
  - 막힘이 일부 입력 허용 단계에서 멈추는 것은 총괄 결정(2026-12-18)이고, 설계 3.2에 같은 문장이 있습니다.
- **부분 기록을 다시 쓸 때(KAN-49부터):** 확보된 결과로 계속해 만든 기록(`partial`이 있음)도 그냥 이어하기, `from`, 사용자 수정의 원래 기록이 될 수 있습니다.
  - 뺀 단계는 **계속 뺀 채로** 둡니다. 그 기록의 저장 결과가 뺀 단계 없이 만들어졌기 때문입니다. 새 기록에도 `partial`, `skip_reason: "excluded"`, 이벤트 `Skipped` + `excluded`가 그대로 옵니다.
  - 예외는 `from`이 뺀 단계를 다시 돌리는 경우입니다. 그 단계를 고르거나 그 단계가 고른 단계의 후손이면, 그 단계는 실행에 돌아오고 후손과 함께 다시 돕니다. 나머지 뺀 단계는 계속 빠집니다.
  - 실패한 부분 기록에 `exclude`를 더 주면 이어받은 것과 합쳐 뺍니다. `canExclude`와 최종 검토 막힘 검사도 합친 것으로 판단합니다.
  - 순서 검사(단계는 읽는 작업 단계의 완료 뒤에 옴)는 뺀 단계와 그 때문에 막힌 단계의 완료를 요구하지 않습니다.
  - `node_runs`가 없는 옛 형식 기록에서는 실패 단계를 `diagnostic.node_id`로 찾습니다(`exclude` 검사와 `canExclude`).
- **거절(KAN-72부터, `task.approve`의 `reject`, 설계 3.3):**
  - 거절한 단계는 돌지 않고 `skipped` + `skip_reason: "rejected"`가 됩니다. 후손은 확보된 결과로 계속(위)과 **같은 함수**(`exclusionPlan`)로 정합니다. 일부 입력을 허용하고 작업 단계 입력이 하나라도 남은 단계는 돌고, 나머지는 `blocked`(`blocked_by`는 거절한 노드)입니다. 이미 뺀 단계(`excluded`)가 있으면 합쳐서 계산합니다.
  - 거절한 단계를 직접 읽는 일부 입력 단계의 `missing[].reason`과 프롬프트 `missing_inputs[].reason`은 `rejected`입니다. 거절 때문에 막힌 단계(`blocked_by`에 거절한 노드가 있음)를 읽으면 이유는 `blocked` 그대로입니다. 두 경우 모두 프롬프트 규칙 문장(`missing_rules`)에 사용자가 거절했다는 구절이 들어갑니다. 빠진 입력이 거절과 관계없는 단계와 거절이 없는 실행의 프롬프트는 그대로입니다.
  - 최종 검토까지 막히면(거절한 단계가 최종 검토인 경우 포함) 모델을 부르지 않고 `status: "cancelled"`, `error: "APPROVAL_REJECTED"`로 끝냅니다. 끝난 단계의 저장 결과는 새 기록의 `steps`에 재사용으로 남으므로 `cancelled` 기록처럼 `draft.md`가 있을 수 있습니다. 함께 승인한 단계, 결정하지 않은 단계, 아직 돌지 않은 다른 단계는 `skipped`(`skip_reason` 없음)입니다. 다시 묻지 않습니다. 함께 승인한 결정은 `approvals[]`에 남습니다.
  - 이어받기: 거절은 `approvals[]`에서 읽어 그 뒤의 `task.approve`·그냥 이어하기·사용자 수정·자동 수정에서도 계속 빠집니다. `APPROVAL_REJECTED` 기록을 그냥 이어하면 모델 호출 없이 다시 `APPROVAL_REJECTED`입니다. `from`이 거절한 단계를 다시 돌리면(그 단계를 고르거나 그 단계가 고른 단계의 후손) 거절을 지우고 다시 묻습니다. 다시 도는 단계에 들지 않은 거절은 남으므로, 그 때문에 최종 검토가 막혀 있으면 `from`으로도 `APPROVAL_REJECTED`입니다. `exclude`는 뺀 단계 후손의 거절을 승인과 똑같이 지웁니다.
  - **`partial`을 남깁니다.** 거절한 단계를 빼고 이어 간 실행의 결과에는 그 갈래의 내용이 없습니다. 조회 목록이 부분 결과인지 아는 값은 `hasPartial` 하나이므로, 남기지 않으면 목록에서는 온전한 결과로 보이고 결과 화면에서만 부분 결과로 보입니다. 실패한 단계를 뺀 것과 거절한 것은 이유가 다르므로 `excluded`에 섞지 않고 `rejected`에 따로 적습니다(거절만 있으면 `excluded`는 빈 배열). `APPROVAL_REJECTED`로 끝난 실행은 결과를 만들지 않았으므로 거절로는 `partial`을 남기지 않습니다(이미 뺀 단계가 있으면 `excluded`만 남습니다).
  - **거절의 영향 `approval_request.reject_impact`** `{blocked: [노드 ID], partial: [노드 ID], final_review_blocked: boolean}`: 기다리는 단계마다 **그 단계만** 거절했을 때 새로 막히는 단계(최종 검토 포함), 그 거절로 입력이 더 빠진 채 도는 단계, 최종 검토가 막히는지(그 단계가 최종 검토이면 `true`)입니다. 목록은 계획 순서이고, 거절하는 단계 자신은 넣지 않습니다. Runtime이 단계를 대기로 둘 때 `exclusionPlan`으로 계산해 기록에 남기고, Rust와 화면은 계산하지 않고 넘깁니다. 이미 빼거나 거절한 단계 때문에 막힌 것은 세지 않습니다. KAN-72 전에 만든 기록에는 없습니다.
  - **여러 단계를 함께 거절한 영향은 넘기지 않습니다.** 단계별 값의 합으로 구할 수도 없습니다(보기: a→c→m, b→m, m은 일부 입력 허용. a만 거절하면 c, b만 거절하면 없음, 둘 다면 c·m·최종 검토). 넘기지 않는 이유는 셋입니다. ① 확정된 화면 명세(KAN-70 D21)가 "이 단계만 거절했을 때"의 영향과 안내 문구를 보이기로 해 쓰는 곳이 없습니다. ② 단계는 하나씩 기다리기 시작하므로 조합은 실행이 끝나야 정해지고, 단계별 `approval_request`에 담을 자리가 없습니다. ③ 틀린 결정이 되지 않습니다. 실제 막힘은 결정을 받을 때 Runtime이 함께 계산합니다. 필요해지면 실행 단위의 새 선택 필드로 더할 수 있습니다(계획당 승인 지점이 3개 이하라 조합은 많아야 4개).
  - **이미 결정했는지 `approvalDecided`**: `workspace_query`의 실행 줄(목록, 계획 하나 조회, `get_run`)에 `waiting_approval` 실행이 이미 결정됐을 때만 `approvalDecided: true`가 붙습니다. 원래 기록은 고치지 않습니다. Rust가 조회할 때 같은 계획의 `runs/*/execution.json`에서 `resumed_from`이 그 실행이고 `resume.kind`가 `approval`인 기록을 찾습니다(3.12 「두 번째 결정 막기」 1번과 같은 규칙). 목록과 계획 조회는 이미 읽은 기록으로 판단하고, `get_run`은 그 실행이 기다리는 중일 때만 같은 계획의 다른 기록을 결정을 찾을 때까지 읽습니다. 이 읽기도 조회 하나의 읽기 한도(4,096)에 들어가고, 넘으면 다른 조회처럼 `ENTRY_LIMIT` 오류입니다. 값이 없으면 "결정한 기록을 찾지 못함"입니다. `approvals/`의 표식과 커밋은 읽지 않으므로 처리 중이거나 커밋만 남은 결정, 그리고 이어진 기록을 읽을 수 없는 경우(2,000,000바이트 초과 등)는 알리지 않습니다. 이때도 두 번째 결정은 Runtime이 거부합니다.

### 3.11 `task.resume` · `task.resumePlan` (KAN-46)

앱에서 멈춘 실행을 **새 실행으로** 이어합니다(설계 KAN-44 R2, 총괄 결정 Q2·Q4·Q10). 원래 실행 기록과 결과 파일은 고치지 않고, 새 `runId` 폴더에 새 기록을 남깁니다. 끝난 단계의 결과는 모델 호출 없이 재사용하고(3.10 "이어한 실행"), 끝나지 않은 단계만 다시 돕니다.

- 엔진·저장·응답은 `task.run`과 같습니다. 상주 sidecar의 `task.resume`과 한 번 실행 경로(`agent_task` → `desktop-cli`, 요청 `{"action":"resume", ...}`)가 같은 함수(`src/task/desktop.ts` `desktopTask`)를 씁니다.
- 한 번 실행 경로를 화면이 쓰려면 Rust `agent_task`의 요청·응답 검사에 `resume` 갈래가 필요합니다(dev-desktop, 설계 D1). 이 작업에서는 Rust를 고치지 않았습니다.

요청 params(두 메서드가 같음, `src/ipc/protocol.ts`):

| 필드 | 규격 |
| --- | --- |
| `taskId` | UUID. 계획 ID |
| `runId` | UUID. 이어할 원래 실행 ID(그 계획의 `runs/<runId>/execution.json`) |
| `recoverInterrupted` | 선택, 기본 `false`. 원래 기록이 `running`으로 남은 실행(앱이 꺼지는 등으로 중단됨)을 이어할 때만 `true` |
| `from` | 선택(KAN-47부터). 다시 돌릴 작업 단계 노드 ID 배열(1~200개, 각 `^[a-z][a-z0-9_-]{0,63}$`). 그 단계와 후손을 다시 돌립니다(3.10 "이 단계부터 다시"). 없으면 그냥 이어하기 |
| `exclude` | 선택(KAN-49부터). 빼고 계속할 실패 단계 노드 ID 배열(형식은 `from`과 같음). 3.10 "확보된 결과로 계속". `from`과 함께 줄 수 없음 |

- `from`의 형식이 틀리거나 빈 배열이면 `INVALID_REQUEST`입니다. 형식은 맞지만 그 실행 계획(스냅샷)의 작업 단계가 아니면(없는 노드, Input·Output 노드) `OPERATION_FAILED`("다시 돌릴 단계는 그 실행 계획의 작업 단계여야 합니다.")입니다. `run.rerun`의 없는 단계와 같은 규칙입니다. 같은 노드가 두 번 오면 한 번으로 셉니다.
- `exclude`에 올 수 있는 노드는 **원래 실행에서 실패한(`node_runs[].status: failed`) 작업 단계**뿐입니다. 형식이 틀리거나 빈 배열이면 `INVALID_REQUEST`, 계획에 없는 노드·완료한 노드·막혔던 노드·작업 단계가 아닌 노드면 `OPERATION_FAILED`("뺄 수 있는 단계는 원래 실행에서 실패한 작업 단계뿐입니다.")입니다. 같은 노드가 두 번 오면 한 번으로 셉니다.
- `exclude`를 받는 원래 실행은 `status: failed`뿐입니다(설계 Q6 "실패로 끝난 실행에서"). 그 밖의 상태는 `OPERATION_FAILED`입니다. 부분 기록(`partial` 있음)은 아래 표의 모든 열에서 다른 기록과 같은 상태 규칙을 따르고, 뺀 단계는 이어받습니다(3.10 "부분 기록을 다시 쓸 때").
- `from`과 `exclude`를 함께 주면 `INVALID_REQUEST`입니다. `from`은 끝난 실행을 다시 돌리는 것이고 `exclude`는 실패한 실행을 일부 결과로 마치는 것이라, 함께 쓰면 "다시 도는 노드가 뺀 노드의 후손인지"에 따라 결과가 달라져 미리보기와 규칙이 복잡해집니다. 쓰임이 생기면 그때 규칙을 더합니다.
- 빼면 최종 검토가 막히는 경우 `OPERATION_FAILED`("이 단계를 빼면 최종 검토가 실행될 수 없습니다. …")이고 모델을 부르지 않습니다. 미리보기의 `canExclude`로 먼저 알 수 있습니다.
- `mode`는 받지 않습니다. `task.run`처럼 계획의 `session.json`을 따릅니다.

이어할 수 있는 원래 실행:

| 원래 `status` | `from`·`exclude` 없음(그냥 이어하기) | `from` 있음(이 단계부터 다시, KAN-47부터) | `exclude` 있음(확보된 결과로 계속, KAN-49부터) |
| --- | --- | --- | --- |
| `failed` | 이어함 | 다시 돌림 | 계속함 |
| `cancelled` | 이어함 | 다시 돌림 | `OPERATION_FAILED` |
| `running` | `recoverInterrupted: true`일 때만. 없으면 `OPERATION_FAILED` | 같음(`recoverInterrupted: true`일 때만) | `OPERATION_FAILED` |
| `waiting_approval`(KAN-64부터) | `OPERATION_FAILED`(승인을 건너뛰는 길이 되므로. 결정은 `task.approve`) | 다시 돌림. 다시 도는 단계의 승인 지점에서 다시 묻습니다 | `OPERATION_FAILED` |
| `completed` · `needs_review` | `OPERATION_FAILED` | 다시 돌림 | `OPERATION_FAILED` |

- `running` 규칙(Q4): Runtime은 다른 프로세스가 아직 그 기록을 쓰는 중인지 알 수 없습니다. 호스트가 원래 실행 프로세스가 끝났음을 확인하고, 사용자가 이어하기를 고른 뒤에 `recoverInterrupted: true`를 보냅니다. 새 기록에는 `resume.recovered_interrupted: true`가 남습니다.
- 기록을 다시 읽을 수 없으면(단계 순서·출력 형식이 맞지 않음, 계획 스냅샷 없음) 새 모델 호출 전에 `OPERATION_FAILED`입니다(문구는 `ResumeError`의 것, 3.10).

`task.resume` 응답 `data`: `task.run`과 같은 필드이고(`runId`는 새 실행 ID), 화면 `validateRun`을 고치지 않고 통과합니다(`tests/task-resume.test.ts`). 실행 메서드이므로 실행 중이면 `BUSY`, 취소는 `run.cancel`, 제한 시간은 `task.run`과 같은 전체 300초입니다.

`task.resumePlan` 응답 `data`(조회, 모델 호출 없음, 실행 중에도 처리):

```json
{"taskId":"<taskId>","runId":"<원래 runId>","reuse":["summarize","compare"],"rerun":["recommend","write","review"],"blocked":[],"canExclude":[{"node":"recommend","ok":false,"reason":"final_review_blocked"}]}
```

- `reuse`: 저장된 결과를 재사용해 끝나는 작업 단계. `rerun`: 모델을 다시 부르는 작업 단계(시작 안 함·실패·취소, 자동 수정 중에 멈춘 단계 포함). 둘 다 계획의 노드 순서입니다.
- `from`이 있으면 `rerun`은 고른 단계와 후손, 그리고 끝나지 않은 단계입니다. `reuse`는 그 밖의 끝난 단계입니다.
- 빠진 단계(이번 `exclude`, 이어받은 뺀 단계 `partial.excluded`, KAN-72부터 이어받은 거절)는 세 목록 어디에도 없고, 그 때문에 못 도는 단계가 `blocked`에 옵니다(계획 순서). 이어받은 것이 있으면 그냥 이어하기와 `from`에서도 같습니다. 다만 `from`이 다시 돌리는 단계는 더는 빠진 단계가 아니므로 `rerun`에 옵니다. 빠진 단계가 없으면 `blocked`는 빈 배열입니다.
- 거절 때문에 최종 검토가 막혀 `APPROVAL_REJECTED`로 끝날 실행이면 `rerun`은 빈 배열입니다(KAN-72부터).
- `canExclude`(KAN-49부터, 늘 있음): 원래 실행이 `failed`이고 `from`이 없을 때, 원래 실행에서 실패한 작업 단계마다(이미 `exclude`에 든 것은 빼고) `{node, ok, reason?}`입니다. 지금 `exclude`(이어받은 뺀 단계와 이어받은 거절도 함께)에 그 노드를 더해도 최종 검토가 돌 수 있으면 `ok: true`, 아니면 `ok: false`와 `reason: "final_review_blocked"`입니다. 그 밖의 경우는 빈 배열입니다.
- `task.resume`과 같은 검사를 하므로, 이어할 수 없는 실행이면 같은 오류가 옵니다.

예시(취소된 실행 이어하기, 첫 단계는 재사용):

```json
{"protocolVersion":1,"requestId":"resume-1","method":"task.resume","params":{"taskId":"<taskId>","runId":"<원래 runId>"}}
{"protocolVersion":1,"type":"event","requestId":"resume-1","event":"step.status","stepId":"summarize","status":"Completed","runId":"<새 runId>","sequence":1,"reused":true}
{"protocolVersion":1,"type":"event","requestId":"resume-1","event":"step.status","stepId":"compare","status":"Running","runId":"<새 runId>","sequence":2}
{"protocolVersion":1,"type":"response","requestId":"resume-1","ok":true,"data":{"runId":"<새 runId>","status":"completed","...":"..."}}
```

오류(`ok: false`):

| 코드 | 언제 |
| --- | --- |
| `INVALID_REQUEST` | `taskId`·`runId`가 UUID가 아님, `from`·`exclude` 형식 오류·빈 배열, `from`과 `exclude`를 함께 줌, 추가 필드 |
| `TASK_NOT_FOUND` | 계획 ID의 폴더·기록이 없음 |
| `RUN_NOT_FOUND` | 그 계획 아래에 `runId` 실행 기록이 없음(다른 계획의 실행 ID 포함). protocol v1에 있던 코드를 그대로 씀(5장) |
| `OPERATION_FAILED` | 이어할 수 없는 상태(위 표), 다시 읽을 수 없는 기록, 계획의 작업 단계가 아닌 `from`, 원래 실행의 실패 단계가 아닌 `exclude`, 빼면 최종 검토가 막히는 `exclude`, Live 설정 오류 |
| `SAVE_ERROR` | `task.resume`. 새 실행 기록 저장 실패 |
| `BUSY` | `task.resume`. 다른 실행 중 |
| `INTERNAL_ERROR` | 그 밖의 예외 |

### 3.12 `task.approve` (KAN-64)

승인을 기다리며 끝난 실행(`status: waiting_approval`)에 결정을 내려 **새 실행으로** 잇습니다([실행 중 승인 설계](approval-design.md) 3.1~3.4, 4.4). 원래 기록과 그 실행 폴더는 고치지 않습니다. 끝난 단계는 모델 호출 없이 재사용하고(3.10 "이어한 실행"), 승인한 단계와 그 뒤 단계를 돕니다. 거절한 단계는 빼고 확보된 결과로 계속합니다(KAN-72부터, 3.10 「거절」).

- 엔진·저장·응답은 `task.resume`과 같습니다. 상주 sidecar의 `task.approve`와 한 번 실행 경로(`agent_task` → `desktop-cli`, 요청 `{"action":"approve", ...}`)가 같은 함수(`src/task/desktop.ts` `desktopTask`)를 씁니다. Rust `agent_task`는 `approve` 요청의 응답을 `run`과 같은 규칙으로 검사합니다.
- 실행 메서드입니다. 실행 중이면 `BUSY`, 취소는 `run.cancel`, 제한 시간은 새 300초입니다. `waiting_approval` 기록은 실행 중이 아니므로 그 기록을 만든 요청에 `run.cancel`을 보내면 `NOT_RUNNING`입니다.
- 응답 `data`: `task.run`과 같은 필드이고 `runId`는 새 실행 ID입니다. 새 실행도 다른 승인 지점에서 다시 `waiting_approval`로 끝날 수 있습니다.

요청 params(`src/ipc/protocol.ts`, `src/task/desktop.ts` `ApproveFields`):

| 필드 | 규격 |
| --- | --- |
| `taskId` | UUID. 계획 ID |
| `runId` | UUID. 승인을 기다리는 실행 ID |
| `approve` | 선택. 승인할 노드 ID 배열(1~200개, 각 `^[a-z][a-z0-9_-]{0,63}$`) |
| `reject` | 선택. 거절할 노드 ID 배열. 형식은 `approve`와 같음. `approve`와 함께 줄 수 있음. KAN-72부터 동작(그 전에는 `OPERATION_FAILED`) |

결정의 유효성(설계 4.4 표):

| 요청 | 처리 |
| --- | --- |
| `approve`·`reject`가 둘 다 없음, 빈 배열, 노드 ID 형식 오류, 추가 필드 | `INVALID_REQUEST` |
| 한 노드가 `approve`와 `reject` 양쪽에 있음 | `INVALID_REQUEST` |
| 같은 배열에 같은 노드가 두 번 | 한 번으로 셉니다 |
| 계획 폴더 없음 / 그 계획에 `runId` 기록 없음 | `TASK_NOT_FOUND` / `RUN_NOT_FOUND` |
| 원래 기록이 `waiting_approval`이 아님, 다시 읽을 수 없는 기록 | `OPERATION_FAILED`("승인을 기다리는 실행이 아닙니다." 등) |
| 그 기록에서 기다리지 않는 노드를 하나라도 줌(계획에 없음, 다른 상태) | `OPERATION_FAILED`("승인하거나 거절할 수 있는 단계는 그 실행에서 승인을 기다리는 단계뿐입니다."). 결정은 하나도 적용하지 않습니다 |
| 이미 결정한 기록 | `OPERATION_FAILED`("이미 결정한 승인입니다.") |
| 결정을 처리하는 중이거나, 결정 표식만 남은 지 360초가 안 됨(아래) | `OPERATION_FAILED`("결정을 처리하는 중입니다. 잠시 뒤 실행 기록을 다시 확인하세요.") |
| 기다리는 단계 중 일부만 결정(승인·거절을 섞어도 됨) | 받습니다. 결정하지 않은 단계는 새 실행에서 모델 호출 없이 다시 `waiting_approval`이 되고, 그 새 기록이 따로 결정을 받습니다. 거절 때문에 최종 검토가 막히면 다시 기다리지 않고 `APPROVAL_REJECTED`로 끝납니다 |

- 한 번 실행 경로(`desktop-cli`)에서는 위 거부가 모두 `{"status":"failed","error":"RUNTIME_ERROR",…}`와 종료 코드 1입니다(`src/task/desktop-cli.ts`). 오류 코드를 나눠 보내는 것은 sidecar 응답(`ok: false`)뿐입니다. 저장 실패는 두 경로 모두 `SAVE_ERROR`입니다.
- 승인 이어받기(설계 3.2): 새 실행의 `approvals[]`는 원래 기록의 것에 이번 결정을 더한 것입니다. 그냥 이어하기(`task.resume`)와 자동 수정은 승인을 이어받아 다시 묻지 않습니다. `from`은 다시 도는 단계(고른 단계와 후손)의 승인을, `exclude`는 뺀 단계 후손의 승인을 지웁니다. 저장된 결과를 재사용하는 단계도 다시 묻지 않습니다.
- 승인한 단계의 시도는 `cause: initial`이고 번호는 원래 기록에 이어서 셉니다.

**두 번째 결정 막기(설계 3.4).** 같은 대기 기록에서 승인으로 이어지는 실행은 최대 하나입니다. 프로세스가 달라도(앱 두 개, 한 번 실행 경로와 상주 sidecar) 지켜집니다.

1. 기록 조회: 그 계획의 `runs/*/execution.json` 중 `resumed_from`이 그 대기 실행이고 `resume.kind`가 `approval`인 기록이 있으면 이미 결정한 것입니다.
2. 결정 표식: 유효성 검사와 재사용 검사(모델 호출 없음)를 마친 뒤, 새 실행 기록을 처음 저장하기 **전에** `approvals/<대기 실행 ID>.json`을 배타 생성합니다(`open(…, 'wx')`). 이미 있으면 그 요청은 멈춥니다. 내용은 `{run_id, decided_at, approved, rejected?}`입니다(`run_id`는 이 결정으로 만들 새 실행 ID, `approved`는 승인한 노드 ID, `rejected`는 거절한 노드 ID로 거절이 있을 때만. KAN-72부터). 승인과 거절은 같은 표식을 씁니다. 설계의 `{run_id, decided_at}`에 `approved`를 더했습니다.
3. 첫 저장 커밋(PR #128 리뷰 3): 새 실행은 첫 저장 직전에 표식이 아직 자기 `run_id`를 가리키는지 확인하고, `approvals/<대기 실행 ID>.commit.json`(`{run_id}`)을 배타 생성한 뒤에야 저장합니다. 표식이 다르면(아래 복구로 다른 요청이 이어받음) 또는 커밋이 이미 있으면 아무것도 저장하지 않고 멈춥니다. 표식은 복구로 바뀔 수 있지만 커밋은 대기 기록마다 하나만 생기므로, 복구가 겹치거나 복구와 첫 저장이 겹쳐도 이어지는 기록은 하나입니다. 커밋이 있으면 기록이 아직 없어도 결정한 것으로 봅니다(1번과 같음).

**결정 표식만 남은 경우의 복구(PR #119 3차 리뷰, 이 작업에서 정함).** 표식이 있고 그 `run_id`의 기록이 없는 상태는 두 가지입니다: 결정한 요청이 아직 첫 저장 전이거나, 그 전에 끝났습니다.

| 상태 | 판단 | 처리 |
| --- | --- | --- |
| 첫 저장이 실패함(디스크·권한) | 같은 요청이 압니다 | 그 요청은 `SAVE_ERROR`로 끝나면서 **자기 커밋과 표식을 이 순서로 지웁니다.** 결정하지 않은 상태로 돌아가므로 다시 승인할 수 있습니다 |
| 표식·커밋 파일을 배타 생성한 뒤 그 파일의 쓰기·`sync`·`close`가 실패함(`ENOSPC` 등) | 같은 요청이 압니다 | 그 요청은 **자기가 만든 파일만** 지우고 실패로 끝납니다. 지우기 전에 그 경로의 파일이 자기가 연 파일인지(장치·inode) 확인하므로, 그 사이 다른 요청이 그 자리에 둔 예약은 지우지 않습니다. 커밋 쓰기가 실패하면 표식도 거둡니다. 다시 승인할 수 있습니다(PR #128 3차 리뷰) |
| 표식만 있고 기록 없음, 표식이 360초 안 | 처리 중인지 끝났는지 파일로는 가를 수 없음 | 새 결정은 `OPERATION_FAILED`("결정을 처리하는 중입니다…"). 처리 중이라면 곧 기록이 생깁니다 |
| 표식만 있고 기록·커밋 없음, 360초 지남 | 버려진 결정. 어떤 요청도 이보다 오래 살지 않습니다: Runtime은 300초에 실행을 멈추고 그때도 기록을 저장하며, Rust는 345초에 프로세스를 끝냅니다 | 다음 승인 요청이 표식을 `approvals/<대기 실행 ID>.<밀리초>.<임의 8자>.abandoned.json`으로 옮기고 새 표식을 만듭니다. **옮기는 것은 만료로 판단한 그 표식 파일뿐입니다**: 옮긴 뒤 파일 식별자(장치·inode)를 판단할 때의 것과 비교하고, 다르면(그 사이 다른 복구가 새 표식을 만듦) 덮어쓰지 않는 `link`로 되돌리고 "결정을 처리하는 중입니다…"로 멈춥니다. 앞선 결정은 이어받지 않고 **새 요청의 결정**을 씁니다. 사용자는 화면에서 원래 대기 기록만 보고 다시 결정한 것이기 때문입니다. 옮긴 파일은 남겨 둡니다 |
| 커밋만 있고 기록 없음(커밋과 첫 저장 사이에 끝남) | 이미 결정함 | 결정은 `OPERATION_FAILED`("이미 결정한 승인입니다."). 커밋과 첫 저장은 연달아 일어나 이 틈은 짧습니다. 그 대기 기록에 `from`으로 다시 시작합니다 |
| 이어지는 기록이 `running`으로 남음(첫 저장 뒤 끝남) | 이미 결정함 | 결정은 `OPERATION_FAILED`("이미 결정한 승인입니다."). 그 기록을 `task.resume` + `recoverInterrupted: true`로 잇습니다(3.11) |

- 판단 시각은 표식의 `decided_at`이고, 읽을 수 없는 표식은 파일 수정 시각으로 봅니다.
- 어느 경우든 그 대기 기록에 `from`(`task.resume`)으로 다시 시작할 수 있습니다. `from`은 다시 도는 단계의 승인 지점에서 다시 묻고, 그 새 대기 기록이 따로 결정을 받습니다.
- 화면 조회(`workspace_query`)는 표식을 읽지 않습니다. 이어지는 기록으로 알 수 있는 결정만 `approvalDecided`로 알립니다(KAN-72부터, 3.10 「거절」). 표식 상태(처리 중, 360초 만료)를 화면에 알릴지는 추후 결정 사항입니다(F1 화면 설계 때 총괄·프런트·매니저). 화면 조작 흐름은 정하지 않았습니다.
- 남는 틈 [추정]: 360초 기준은 호스트가 345초에 프로세스를 끝낸다는 전제입니다. 이 전제를 지키지 않는 호스트(예: 제한 시간 없이 Runtime을 붙잡는 sidecar)에서는 처리 중인 결정이 버려진 것으로 보일 수 있습니다. 그때도 3번 커밋으로 두 번째 기록은 생기지 않지만, 늦은 쪽 요청이 실패합니다. 배타 생성·rename·link의 원자성과 inode 비교는 로컬 파일시스템에서만 확인했습니다: 테스트 실행은 macOS APFS(로컬)와 CI Ubuntu입니다. Windows는 CI에서 Rust 컴파일(`cargo check`)만 하고 Runtime 테스트를 돌리지 않으므로, Windows의 파일 연산 동작은 확인하지 않았습니다. 네트워크 폴더도 확인하지 않았습니다.
- 순서를 제어한 경합(복구 둘이 겹침, 복구가 첫 저장 직전 요청을 이어받음, 복구가 판단한 뒤 원래 요청이 먼저 커밋, 늦은 첫 저장)은 `tests/approval-wait.test.ts`의 "경합(순서 제어)" 테스트들이, 결정 파일 쓰기 실패는 "결정 파일 쓰기 실패" 테스트들이(쓰기·`sync`·`close`에 `ENOSPC` 주입) 확인합니다.

예시(승인 지점 `compare`에서 멈춘 실행을 승인):

```json
{"protocolVersion":1,"requestId":"approve-1","method":"task.approve","params":{"taskId":"<taskId>","runId":"<기다리는 runId>","approve":["compare"]}}
{"protocolVersion":1,"type":"event","requestId":"approve-1","event":"step.status","stepId":"summarize","status":"Completed","runId":"<새 runId>","sequence":1,"reused":true}
{"protocolVersion":1,"type":"event","requestId":"approve-1","event":"step.status","stepId":"compare","status":"Running","runId":"<새 runId>","sequence":2}
{"protocolVersion":1,"type":"response","requestId":"approve-1","ok":true,"data":{"runId":"<새 runId>","status":"completed","...":"..."}}
```

예시(순차 계획에서 `compare`를 거절. 최종 검토까지 막혀 모델 호출 없이 끝남, 중간 `Skipped`는 줄임):

```json
{"protocolVersion":1,"requestId":"reject-1","method":"task.approve","params":{"taskId":"<taskId>","runId":"<기다리는 runId>","reject":["compare"]}}
{"protocolVersion":1,"type":"event","requestId":"reject-1","event":"step.status","stepId":"compare","status":"Skipped","runId":"<새 runId>","sequence":1,"reason":"rejected"}
{"protocolVersion":1,"type":"event","requestId":"reject-1","event":"step.status","stepId":"summarize","status":"Completed","runId":"<새 runId>","sequence":5,"reused":true}
{"protocolVersion":1,"type":"response","requestId":"reject-1","ok":true,"data":{"runId":"<새 runId>","status":"cancelled","error":"APPROVAL_REJECTED","...":"..."}}
```

오류(`ok: false`): 위 유효성 표의 코드와 `SAVE_ERROR`(새 실행 기록 저장 실패), `BUSY`, `INTERNAL_ERROR`입니다.

### 3.13 `task.revise` (KAN-96)

저장된 계획이나 화면에서 고치던 계획을 사용자의 말로 고쳐, **고친 계획과 바뀐 곳**을 돌려줍니다(FR-EDIT-03·05). 이 절은 코드보다 먼저 정한 규격입니다. **KAN-101이 구현하기 전에는 이 메서드가 없습니다.** 이 절에서 "지금"이라고 적은 것만 현재 코드의 사실입니다. 「빈 곳 채우기」의 함수(`src/task/plan-fill.ts`)와 「실행과 최종 검토의 기준」은 KAN-103이 먼저 구현했습니다. 채우기 함수를 부르는 요청은 아직 없습니다.

총괄 결정(2026-12-30):

- 말로 결과물의 모양까지 바꿀 수 있습니다(예: 보고서를 발표 개요로). 전혀 다른 업무로 바꾸는 요청이면 고치지 않고 새로 요청하라고 답합니다.
- 단계를 지워 맡은 단계가 없어진 조건은 마지막 검토에서도 뺍니다. AI는 그 조건을 채우려고 지운 단계를 되살리지 않습니다.

기본 규칙:

- **아무 파일도 쓰지 않습니다.** 원본 계획, 저장된 계획, `plan.md`, 실행 기록은 성공·질문·실패·취소 어느 경우에도 그대로입니다. 버리기는 화면이 응답을 버리는 것으로 끝납니다. 적용한 계획의 저장과 실행은 `docs/architecture/plan-management.md`(KAN-95)를 따릅니다.
- 한 번 실행 경로(`agent_task` → `desktop-cli`, 요청 `{"action":"revise", ...}`)와 상주 sidecar의 `task.revise`가 같은 함수(`src/task/desktop.ts` `desktopTask`)를 씁니다. 아래 요청 필드와 응답 `data`는 두 경로가 같습니다.
- 실행 메서드입니다. 다른 실행 중이면 `BUSY`이고, 취소는 `run.cancel`입니다. `step.status` 이벤트는 보내지 않습니다. 한 번 실행 경로에는 지금처럼 취소가 없습니다.
- `mode`는 받지 않습니다. `task.run`처럼 계획의 `session.json`을 따릅니다.
- 바뀐 것은 모두 보여 주고, 사용자는 통째로 적용하거나 버립니다. 하나씩 고르는 형식은 두지 않습니다.

#### 요청

| 필드 | 규격 |
| --- | --- |
| `taskId` | 필수. UUID. 저장된 계획의 ID |
| `feedback` | 필수. 수정 요청 문장. 앞뒤 공백을 뺀 1~2,000자 |
| `workflow` | 선택. 화면에서 고치던 계획 `{name, nodes, edges}`. 없으면 저장된 계획에서 시작. 노드 1~30개, 연결 200개까지 |
| `intent` | 선택. 고치던 계획의 `{goal, deliverable, requirements, assumptions}`. 없으면 저장된 계획의 값 |
| `droppedRequirements` | 선택. 고치던 계획에서 이미 뺀 조건의 원문 배열. 없으면 저장된 계획의 값 |
| `baseRevision` | 선택. 문자열 또는 `null`. 고치기 시작한 저장 판의 `revision`(UUID, `docs/architecture/plan-management.md` 3.2)이고, `plan.json`이 없는 처음 계획은 `null`. 지금 저장된 판과 다르면 `PLAN_CHANGED`. 필드가 없으면 비교하지 않음 |
| `clarifications` | 선택. 이번 수정 요청에 대한 질문과 답 `[{questions, answer}]`, 최대 10개. 화면이 들고 있다가 같은 `feedback`과 함께 다시 보냄 |

정의에 없는 필드는 거부합니다. `workflow` 안의 단계·포트·작업에서 필드가 빠진 것은 거부하지 않습니다(아래 「빈 곳 채우기」).

```json
{"protocolVersion":1,"requestId":"revise-1","method":"task.revise","params":{"taskId":"<taskId>","feedback":"보고서 대신 발표 개요로 바꿔 줘"}}
```

#### 고치던 계획의 빈 곳 채우기

지금 `workspace_query`는 완료 기준, 설계 근거, 필요 도구, 요구사항 연결, 포트 내부 필드를 빼고 화면에 넘깁니다(`apps/desktop/src-tauri/src/workspace/mod.rs:79-118`). 화면의 계획은 그대로는 검증을 통과하지 못합니다. 그래서 Runtime이 저장된 계획으로 빈 곳을 채웁니다. **계획 저장(KAN-98)도 같은 함수 하나를 씁니다.** 모델은 부르지 않습니다. 저장에서는 검증보다 먼저, 수정에서는 모델을 부르기 전에 아래 순서대로 한 번 돌립니다. 1~4는 화면이 모르던 값을 채우는 일이고, 5~7은 **계획을 바꾸는 일**이라 수정의 바뀐 곳에 나옵니다([바뀐 곳](#바뀐-곳changes)).

1. 기준은 지금 저장된 계획입니다. 고쳐 저장한 계획이 있으면 그것, 없으면 `record.json`의 계획입니다.
2. 단계는 ID와 종류(`type`)가 모두 같을 때, 포트는 그 단계 안에서 방향과 이름이 같을 때 짝으로 봅니다. 화면에서 새로 더한 단계와 입력은 쓴 적 없는 ID와 이름을 갖습니다(`docs/architecture/plan-management.md` 8장).
3. 화면이 보낸 값이 우선입니다. 빈 문자열도 보낸 값입니다. **필드가 아예 없을 때만** 저장된 값을 넣습니다. 화면이 모르는 필드가 와도 지우지 않습니다. 예외는 하나입니다. `hitl_reason`은 채운 뒤의 `hitl_policy`가 `before_run`일 때만 저장된 값을 넣습니다. 말로 고쳐 확인을 끈 계획에 옛 이유가 다시 붙으면 `APPROVAL_REASON_WITHOUT_POINT`로 막히는데 화면에 고칠 자리가 없기 때문입니다. 화면이 보낸 `hitl_reason`은 지우지 않습니다.
4. 짝이 없는 단계와 포트(손으로 더한 것)는 온 그대로 둡니다. 내용을 지어내지 않고, 빠진 필드의 목록을 결과와 함께 돌려줍니다. 저장할 때만 넣는 정해진 값은 KAN-95 문서가 정합니다.
5. **맡은 단계가 없어진 조건을 뺍니다.** `intent.requirements` 가운데 어느 `kind: "work"` 단계의 `requirement_refs`에도 없는 조건을 `requirements`와 모든 `requirement_refs`(최종 검토 포함)에서 빼고, 원문을 뺀 조건 목록에 더합니다. 검증 규칙(`REQUIREMENT_NOT_MAPPED`)은 느슨하게 하지 않습니다.
6. 뺀 조건 목록과 `requirements`에 같은 원문이 함께 있지 않습니다. 조건이 다시 들어오면 목록에서 뺍니다. 저장할 때의 자리는 `plan.json`의 `dropped_requirements`입니다(KAN-95).
7. `partial_input`이 `true`인데 연결된 앞 작업 단계가 둘보다 적은 단계(갈래를 지운 경우)는 `false`로 바꿉니다. 화면에 이 값을 고칠 자리가 없어 `PARTIAL_INPUT_NOT_FAN_IN`으로 계속 막히기 때문입니다.

채운 뒤에도 남은 문제(빠진 필드, 끊긴 연결 등)는 수정을 막지 않습니다. 고칠 곳으로 모델에 함께 넘깁니다. 고친 **결과**는 새로 만든 계획과 같은 검증(`validateDraft`)과 보정을 거쳐야 하고, 하나라도 남으면 `VALIDATION_FAILED`입니다.

#### 결과물과 조건이 바뀔 때

- 모델은 부탁받은 만큼 `intent`(목적, 결과물, 조건, 가정)를 바꿀 수 있습니다. 지금의 수정 기능은 이것을 막습니다(`INTENT_CHANGED_DURING_REPAIR`, `src/generator/generate.ts:48,81`). 수정에서는 첫 응답의 `intent`를 기준으로 삼고, 그 뒤의 **보정 중에** 바꾸는 것만 막습니다.
- 수정 요청 문장을 조건에 자동으로 넣지 않습니다. 지금은 넣습니다(`src/generator/revise.ts:15`). "둘로 나눠 줘" 같은 절차 요청이 최종 검토의 조건이 되고, "다시 합쳐 줘"를 하면 서로 어긋나는 조건이 쌓이기 때문입니다. "영어로 써 줘"처럼 결과물이 지킬 조건이면 모델이 조건으로 더합니다.
- 말로 고쳐 빠진 조건도 뺀 조건 목록에 더합니다. 조건의 문장을 고치면 앞 문장은 빠지고 새 문장이 더해진 것으로 봅니다.
- 이미 뺀 조건은 모델에 "사용자가 뺀 조건"으로 따로 알립니다. 수정 요청이 다시 넣으라고 할 때만 조건이나 단계를 되살릴 수 있습니다. 되살린 것은 바뀐 곳에 추가로 나옵니다.
- 계획 이름(`workflow.name`)은 바꾸지 않습니다. 모델이 바꾸면 Runtime이 원래 이름으로 되돌립니다. 지금 편집본은 이름이 달라지면 읽히지 않고(`apps/desktop/src/app/graphDraftStorage.ts:21`), 이름은 「이름 바꾸기」(KAN-97)가 맡습니다.

**실행과 최종 검토의 기준.** 처음 요청 글(`record.json`의 `request.request`)은 고치지 않습니다. 실행할 때 `user_request` 입력에도 지금처럼 그 글이 갑니다(`src/task/session.ts:15`). 단계 문맥의 `intent`는 고친 계획의 것이므로, 둘이 다를 때 무엇이 최신인지 단계마다 알립니다.

1. 저장된 계획을 읽을 때 `record.json`의 처음 `intent`와 지금 계획의 `intent`를 비교해 `request_updates`를 만듭니다. **바뀐 곳의 `changes.intent`와 같은 함수, 같은 형식입니다.** 목적, 결과물, 조건, 가정 가운데 무엇이 바뀌어도 담깁니다.

   ```json
   {
     "deliverable": {"before": "비교 보고서", "after": "발표 개요"},
     "requirements": {"added": ["발표 개요는 10장 이내"], "removed": ["비교표를 포함한 보고서"]},
     "assumptions": {"added": ["발표 시간은 10분이다"], "removed": []}
   }
   ```

   - `goal`·`deliverable`은 `{before, after}`, `requirements`·`assumptions`는 `{added, removed}`입니다. 달라진 항목만 담습니다. 여러 번 고쳐도 견주는 쪽은 늘 처음 계획입니다.
   - `requirements.removed`에는 뺀 조건 목록(`dropped_requirements`)도 합칩니다. 말로 더했다가 뺀 조건은 처음 `intent`에 없어 비교만으로는 나오지 않기 때문입니다.
   - 담을 항목이 하나도 없으면 만들지 않습니다. 단계만 고치고 `intent`가 그대로인 계획이 그렇습니다. 결과물이 지킬 기준은 처음 요청과 같고, 고친 지시는 지금처럼 단계 문맥의 `task`로 갑니다.
2. `request_updates`를 실행 기록의 `snapshot.generation`에 함께 저장합니다. 이어하기와 승인이 실행 당시와 같은 기준을 쓰게 하려는 것입니다. `executeDraft`가 `outcome`·`request`·`response`와 함께 남깁니다(KAN-103). 필드가 없는 예전 기록은 지금처럼 읽습니다.
3. 모든 작업 단계와 최종 검토의 문맥에 `request_updates`와 고정 규칙 문구(`request_updates_rules`)를 넣습니다. 규칙의 뜻은 셋입니다.
   - 처음 요청 글과 `intent`·`task`가 다르면 `intent`와 `task`를 따른다. 더한 조건과 바뀐 가정도 같다.
   - 뺀 조건(`requirements.removed`)은 처음 요청 글에 적혀 있어도 채우지 않고, 최종 검토에서 지적하지 않는다.
   - 지금 `intent.requirements`에 있는 내용은 뺀 조건과 겹쳐 보여도 지킨다.
4. 고치지 않은 계획의 단계 문맥은 지금과 한 글자도 다르지 않습니다. 있는 키는 빼거나 이름을 바꾸지 않습니다([에이전트 내부 설계](agent-internals.md) D4). 단계 문맥의 길이 한도(40,000자)도 그대로입니다.

#### 전혀 다른 업무

| 판단 | 기준 | 예(기획안 셋을 비교하는 보고서 계획) | 응답 |
| --- | --- | --- | --- |
| 같은 업무 | 다루는 대상과 자료가 이어지고, 결과물의 형식·구성·언어·분량이나 절차가 바뀜 | "발표 개요로 바꿔 줘", "비교표만 남겨 줘", "영어로 써 줘" | `draft` |
| 분명하지 않음 | 대상과 자료, 쓰는 목적 가운데 하나만 이어짐 | "이 기획안들로 모집 공고를 써 줘" | `needs_clarification` |
| 전혀 다른 업무 | 대상과 자료도, 쓰는 목적도 이어지지 않음 | "다음 달 여행 일정을 짜 줘" | `different_task` |

- 이 판단은 모델만 합니다. 기준을 프롬프트에 적지만 코드로는 확인할 수 없습니다. 맞게 가르는지는 **테스트로 확인 예정**입니다(Live 평가).
- 모델의 응답 형식에는 수정 전용 상태 `different_task`를 더합니다. 계획 생성의 형식(`workflow_draft`)은 바꾸지 않고, 수정에는 이름이 다른 출력 정의를 씁니다. 이 상태면 `workflow`는 `null`, `questions`는 빈 배열이어야 합니다.

#### 응답 `data`

아래는 `source → write → review → output`인 계획에 "보고서 대신 10장 이내 발표 개요로 바꾸고, 장별 구성을 따로 정리해 줘"라고 했을 때입니다. `workflow`의 `nodes`·`edges`만 줄여 빈 배열로 적었고, 나머지는 실제로 오는 모양입니다.

```json
{
  "taskId": "<taskId>", "mode": "live", "status": "draft",
  "workflow": {"name": "기획안 비교", "nodes": [], "edges": []},
  "intent": {
    "goal": "기획안 셋을 비교한다", "deliverable": "발표 개요",
    "requirements": ["발표 개요는 10장 이내"], "assumptions": []
  },
  "droppedRequirements": ["비교표를 포함한 보고서"],
  "changes": {
    "structural": true,
    "intent": {
      "deliverable": {"before": "비교 보고서", "after": "발표 개요"},
      "requirements": {"added": ["발표 개요는 10장 이내"], "removed": ["비교표를 포함한 보고서"]}
    },
    "steps": [
      {"id": "write", "change": "modified", "name": {"before": "보고서 작성", "after": "발표 개요 작성"},
       "fields": [
         {"field": "instructions", "before": "기획안을 비교해 보고서를 쓴다", "after": "기획안을 비교해 발표 개요를 쓴다"},
         {"field": "requirement_refs", "before": ["비교표를 포함한 보고서"], "after": ["발표 개요는 10장 이내"]}
       ]},
      {"id": "slides", "change": "added", "name": {"before": null, "after": "장별 구성"}},
      {"id": "review", "change": "modified", "name": {"before": "최종 검토", "after": "최종 검토"},
       "fields": [
         {"field": "requirement_refs", "before": ["비교표를 포함한 보고서"], "after": ["발표 개요는 10장 이내"]}
       ]}
    ],
    "edges": [
      {"change": "added", "source_node": "write", "source_port": "result", "target_node": "slides", "target_port": "draft"},
      {"change": "added", "source_node": "slides", "source_port": "result", "target_node": "review", "target_port": "draft"},
      {"change": "removed", "source_node": "write", "source_port": "result", "target_node": "review", "target_port": "draft"}
    ]
  },
  "questions": [], "inputs": [], "blockers": [], "message": null, "error": null
}
```

| `status` | 뜻 | 함께 오는 것 |
| --- | --- | --- |
| `draft` | 고친 계획. 새 계획과 같은 검증을 통과함 | `workflow`·`intent`·`droppedRequirements`·`changes`·`inputs`·`blockers` |
| `needs_clarification` | 설명이 더 필요하거나, 요청이 정책이나 다른 조건과 부딪힘 | `questions` 1~3개 |
| `different_task` | 전혀 다른 업무. 고치지 않음 | `message`: Runtime의 고정 문구 「지금 계획과 다른 업무로 보입니다. 새 요청으로 계획을 만들어 주세요.」 |
| `failed` | 실패 | `error`에 코드. `VALIDATION_FAILED`면 `validationCodes`도 |

- `draft`가 아니면 `workflow`·`intent`·`changes`는 `null`이고 `droppedRequirements`·`inputs`·`blockers`는 빈 배열입니다. 어느 경우에도 고치던 계획은 그대로입니다.
- `workflow`에는 화면이 모르는 필드까지 모두 담습니다. 화면은 `workflow`·`intent`·`droppedRequirements`를 함께 편집본에 넣고, 다음 수정이나 저장 때 함께 보냅니다. 화면이 아는 필드만 남기면 AI가 새로 만든 단계의 완료 기준 등이 사라집니다.
- `inputs`·`blockers`는 계획 생성 응답과 같은 뜻이고(`src/task/desktop.ts:79-83`), 고친 계획으로 다시 계산합니다.
- 응답은 보낸 계획을 기준으로 합니다. 화면은 보낸 계획과 지금 편집본이 같을 때만 적용합니다. 그러지 않으면 기다리는 동안 한 편집이 사라집니다.

#### 바뀐 곳(`changes`)

Runtime이 두 계획을 비교해 계산합니다. **모델에게 무엇을 바꿨는지 묻지 않습니다.** 부탁하지 않은 곳이 바뀌어도 모두 나옵니다. 어느 것이 부탁하지 않은 변경인지는 계산으로 알 수 없어 표시하지 않습니다.

- **앞쪽은 화면이 보낸 계획, 뒤쪽은 적용될 계획입니다.** 보낸 계획에 아예 없던 필드는 저장된 값으로 채워(「빈 곳 채우기」 1~4) 견줍니다. 화면이 몰랐을 뿐 바뀐 것이 아니기 때문입니다. `workflow`나 `intent`를 보내지 않았으면 저장된 값이 앞쪽입니다.
- 「빈 곳 채우기」 5~7이 바꾼 것은 모델이 바꾼 것과 똑같이 나옵니다. 맡은 단계를 지워 빠진 조건은 `intent.requirements.removed`와 최종 검토의 `requirement_refs`에, 꺼진 일부 입력 허용은 `partial_input`에 나옵니다. **모델이 아무것도 바꾸지 않았어도 이것이 있으면 바뀐 것이 있는 응답이고, 화면은 적용할 수 있게 합니다.**

| 필드 | 내용 |
| --- | --- |
| `structural` | 단계나 연결이 하나라도 추가·삭제되면 `true` |
| `intent` | 달라진 것만. `goal`·`deliverable`은 `{before, after}`, `requirements`·`assumptions`는 `{added, removed}`. 없으면 빈 객체. 화면은 결과물과 조건의 변경을 맨 위에 보임 |
| `steps[]` | `id`, `change`(`added`·`removed`·`modified`), `name {before, after}`, `fields[] {field, before, after}`. `fields`는 `modified`에만 있고(이름만 바뀌었으면 빈 배열), `added`·`removed`에는 필드 자체가 없음. 이름은 `name`에만 적음. 앞쪽에 없던 값은 `null`. 순서는 고친 계획의 노드 순서, 그 뒤에 삭제된 단계 |
| `edges[]` | `change`(`added`·`removed`)와 연결의 네 필드 |

`field`는 계획의 필드 이름 그대로입니다(`type`, `kind`, `purpose`, `instructions`, `completion_criteria`, `input_ports`, `output_ports`, `prerequisites`, `required_tools`, `missing_capabilities`, `partial_input`, `hitl_policy`, `hitl_reason`, `requirement_refs`, `rationale`). 표시가 없는 `hitl_policy`는 `none`과 같습니다. 실행 전 확인 표시의 변경은 화면이 접지 않고 보여 줍니다. `requirement_refs`와 `rationale`은 접어도 됩니다.

| 경우 | 처리 |
| --- | --- |
| 노드·포트·연결·조건(`requirement_refs` 포함)·가정의 배열 순서만 바뀜 | 변경이 아님 |
| 이름만 바뀜 | ID가 같으므로 `modified`, `name`에 전후 |
| 내용은 같고 ID만 바뀜 | Runtime이 단계와 연결을 **원래 ID로 되돌린 뒤** 비교하므로 변경이 아님. 화면의 카드 위치도 유지됨. 조건은 아래 「ID를 되돌리는 조건」 |
| ID가 바뀌고 그 조건에 맞지 않음 | 짐작으로 잇지 않고 삭제 + 추가. 실행 전 확인 표시 하나만 달라도 같음 |
| 한 단계를 둘로 나눔 | 프롬프트로 한쪽에 원래 ID를 남기게 하므로 보통 변경 1 + 추가 1. 지키지 않으면 삭제 1 + 추가 2. "나눴다"고 따로 표시하지 않음 |
| 두 단계를 합침 | 보통 변경 1 + 삭제 1 |
| 연결의 끝을 바꿈 | 삭제 + 추가 |
| 바뀐 것이 없음(「빈 곳 채우기」 5~7이 바꾼 것도 없음) | `structural: false`, `intent`는 빈 객체, `steps`·`edges`는 빈 배열. 화면은 바뀐 곳이 없다고 알리고 적용할 것을 두지 않음 |

**ID를 되돌리는 조건.** `changes`를 계산하기 전에, 모델에 보낸 계획(「빈 곳 채우기」를 마친 것)과 검증을 통과한 답을 견줍니다. 보낸 계획에만 있는 단계와 답에만 있는 단계가 다음 둘을 모두 만족하면 되돌립니다.

1. 이름과 위 `field` 목록의 값이 **하나도 빠짐없이** 같습니다. 포트와 실행 전 확인 표시도 들어갑니다. 연결은 보지 않고, 달라졌으면 되돌린 뒤 `edges`에 나옵니다.
2. 그런 상대가 양쪽에서 서로 하나뿐입니다. 똑같은 단계가 둘이면 되돌리지 않습니다.

#### 글이 지시로 섞이지 않게 하는 방법

지금 첨부 자료는 화면이 요청 글 뒤에 붙여 `user_request` 하나로 보냅니다(`apps/desktop/src/domain/attachments.ts:30-34`). 계획 생성 지시문은 `user_request`를 작업 요청으로 읽게 하므로(`src/generator/prompt.ts:7`), 수정할 때 그대로 쓰면 첨부 속 문장이 수정 지시로 읽힐 수 있습니다.

1. 모델에 보내는 문맥은 지금처럼 JSON 하나이고, 글마다 필드를 나눕니다. **무엇을 고칠지 정하는 글은 `feedback`과 이번 질문의 답뿐**이라고 지시문에 적습니다.
2. 처음 요청 글(첨부 포함), 처음 계획을 만들 때의 질문과 답, 지금 계획 안의 글, 뺀 조건, 자료는 모두 참고 데이터입니다. 이번 질문의 답은 처음 계획 때의 답과 다른 필드에 둡니다.
3. `feedback`도 계획을 고치는 요청일 뿐입니다. 출력 형식, 검증, 외부 검색 금지 정책을 바꾸는 지시로 쓰지 않습니다.
4. 등록되지 않은 도구와 외부 검색 금지 정책은 모델의 답과 관계없이 지금 검증이 막습니다.
5. 남은 위험은 사용자가 봅니다. 바뀐 곳을 모두 보여 주고, 적용하기 전에는 저장하거나 실행하지 않습니다.

모델이 첨부 속 지시를 실제로 무시하는지는 **테스트로 확인 예정**입니다(Live 평가).

#### 오류

계획을 찾은 뒤의 실패는 두 경로 모두 정상 응답(`ok: true`)의 `data.status: "failed"`와 `data.error`로 옵니다.

| `data.error` | 언제 |
| --- | --- |
| `REVISION_INPUT_INVALID` | 저장된 계획이 완성된 초안이 아님, 자료형은 맞지만 `workflow`의 내용으로 계획을 읽을 수 없음(아래 표). 모델을 부르지 않음 |
| `PLAN_UNREADABLE` | 고쳐 저장한 계획(`plan.json`)이 있는데 읽지 못함. 처음 계획으로 대신하지 않음(`docs/architecture/plan-management.md` 3.2). 모델을 부르지 않음 |
| `PLAN_CHANGED` | `baseRevision`이 지금 저장된 판과 다름. 모델을 부르지 않음 |
| `CONTEXT_LIMIT` | 모델에 보낼 문맥이 한도를 넘음. 자르거나 요약하지 않음 |
| `VALIDATION_FAILED` | 보정 뒤에도 검증을 통과하지 못함 |
| `GENERATION_TIMEOUT` · `CANCELLED` | 시간 한도 초과 · `run.cancel` |
| `CONFIG_MISSING`, `MODEL_REFUSAL`, `NETWORK_ERROR`, `HTTP_<상태>` 등 | 계획 생성과 같은 코드와 뜻 |

`ok: false`로 오는 것은 `INVALID_REQUEST`(형식이 틀린 params), `TASK_NOT_FOUND`, `BUSY`, `INTERNAL_ERROR`입니다. 한 번 실행 경로에서는 다른 요청처럼 `RUNTIME_ERROR`로 오므로(`BUSY`는 Rust가 답함) 화면이 글자 수를 먼저 검사합니다. 지운 계획(KAN-95)은 Runtime에 보내기 전에 Rust가 `TASK_DELETED`로, 그 계획이 실행·저장 중이면 `TASK_BUSY`로 거부합니다(`docs/architecture/plan-management.md` 7.3, 9장).

틀린 입력은 셋으로 나눕니다. **params의 형식과 자료형은 계획을 찾기 전에** 보고, 계획의 내용은 찾은 뒤에 봅니다. 둘 다 틀렸으면 `INVALID_REQUEST`입니다.

| 나눔 | 예 | 결과 |
| --- | --- | --- |
| params의 형식이나 자료형이 틀림 | 정의에 없는 params 필드. 빈 `feedback`이나 2,000자 초과. `clarifications` 11개. `baseRevision`이 숫자. `workflow`가 글이거나 `nodes`가 배열이 아님. 단계의 `name`이 숫자. `intent`에 `deliverable`이 없거나 `requirements`가 글 | `INVALID_REQUEST` |
| 자료형은 맞지만 계획으로 읽을 수 없음 | 같은 ID의 단계가 둘. 단계 31개나 연결 201개. 단계에 `id`나 `type`이 없음. 연결의 네 필드 가운데 하나가 없음 | `REVISION_INPUT_INVALID` |
| 읽을 수 있지만 아직 완성되지 않음 | 필수 입력이 끊김. 없는 단계로 가는 연결. 손으로 더한 단계의 지시가 비었음 | 거부하지 않고 고칠 곳으로 모델에 넘김 |

#### 한도

| 항목 | 값 |
| --- | --- |
| 요청 | 1,000,000바이트([6장](#6-크기와-개수-한도)) |
| 모델 문맥 | 60,000자(계획 생성과 같음, `src/generator/generate.ts:14`) |
| 전체 시간 | 120초(계획 생성과 같음, `src/generator/generate.ts:12`) |
| 보정 · API 재시도 | 2회 · 1회(계획 생성과 같음) |
| 출력 토큰 | 8,192, 학교 Gateway 16,384(계획 생성과 같음) |

#### 실제 모델 없이 확인하는 방법

- **Demo:** 지금의 Demo 생성기는 문맥을 읽지 않고 늘 같은 계획을 돌려주므로 수정에 쓸 수 없습니다. 수정 전용 고정 동작을 둡니다. 받은 계획에서 작업 단계 하나의 지시를 고치고, 최종 검토 앞에 단계 하나를 끼우고, 결과물 문구를 고칩니다. 화면이 변경·추가·연결·결과물의 전후를 모두 그려 볼 수 있습니다. 요청을 이해한 결과가 아니라 고정 예시라고 결과물 문구에 적습니다.
- **고정 응답:** 질문, 다른 업무, 검증 실패, 부탁하지 않은 변경, 단계 나누기·합치기, ID만 바뀜.
- **모의 HTTP:** 요청 본문에서 `feedback`과 자료가 다른 필드에 있는지, 거절·끊긴 답·429·형식 오류의 코드.

**테스트로 확인 예정(Live 평가):** 요청을 제대로 반영하는지, 부탁하지 않은 곳을 얼마나 바꾸는지, 원래 단계 ID를 지키는지, 뺀 조건을 최종 검토가 다시 지적하지 않는지, 지운 단계를 되살리지 않는지, 큰 계획의 답이 출력 한도에 잘리는지, 걸리는 시간.

**추후 결정 사항:**

- 바뀐 부분만 모델에게 받는 방식: Live 평가에서 답이 잘리거나 불필요한 변경이 많으면 AI 담당이 검토합니다.
- 실패한 수정의 진단 기록: 첫 버전은 남기지 않습니다. Live 평가를 시작할 때 총괄과 AI 담당이 정합니다.
- 첨부 자료를 요청 글과 나눠 보내기: 계획 생성의 형식도 바뀌므로 별도 작업으로 정합니다(매니저).

## 4. 단계 상태 이벤트 (`step.status`)

### 4.1 상태 값

`Pending` · `Running` · `Completed` · `Failed` · `Skipped` · `Attention` · `Cancelled` (`src/workflow/schema.ts:21`, `src/workflow/records.ts:6`).

`Pending`은 이벤트로 오지 않습니다. 실행을 시작할 때 모든 단계는 `Pending`이고(`src/workflow/runner.ts:14`), 이벤트는 그 뒤에 바뀐 상태만 보냅니다(`src/workflow/compiler.ts`의 `emit` 호출 지점).

### 4.2 바뀌는 순서

단계는 정의된 순서대로 하나씩 실행합니다(`src/workflow/compiler.ts:12,64-67`). 상태를 저장한 **다음에** 이벤트를 보냅니다(`src/workflow/compiler.ts:33,37-38,49-50,58-60`, `src/workflow/runner.ts:103`). 그래서 이벤트를 받은 시점에 `run.get`을 보내면 같은 상태가 보입니다.

| 경우 | 그 단계의 이벤트 | 뒤 단계 | 실행 최종 상태 | 근거 |
| --- | --- | --- | --- | --- |
| 성공 | `Running` → `Completed` | 다음 단계로 진행 | 모두 성공하면 `Completed` | `compiler.ts:36-51` |
| 실패·시간 초과 | `Running` → `Failed` | 각각 `Skipped` 이벤트 | `Failed` | `compiler.ts:53-61` |
| 승인 대기(`reviewBefore`) | `Attention`만(`Running` 없음) | 이벤트 없음, `Pending` 유지 | `Attention` | `compiler.ts:31-35`, `records.ts:51` |
| 취소 | `Cancelled`(`Running` 뒤일 수도, 없이 올 수도 있음) | 각각 `Skipped` 이벤트 | `Cancelled` | `compiler.ts:22-30,39,45` |
| 이미 완료된 단계(resume·rerun·approve) | 이벤트 없음 | — | — | `compiler.ts:20` |

예시. 세 단계 중 두 번째가 실패한 경우, 화면에 오는 줄은 다음 순서입니다.

```json
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"plan","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"plan","status":"Completed","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"draft","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"draft","status":"Failed","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"review","status":"Skipped","runId":"<runId>"}
{"protocolVersion":1,"type":"response","requestId":"start-1","ok":true,"data":{"run":{"status":"Failed","...":"..."}}}
```

(마지막 줄의 `run`은 줄였습니다. 실제로는 [3.8](#38-workflowrun-응답의-run)의 전체 기록이 옵니다.)

- 이벤트에는 실패 원인이 없습니다. `error`·`errorCode`는 최종 응답이나 `run.get`의 `steps[]`에서 확인합니다.
- `run.start` 계열 이벤트에는 순번이 없습니다. 한 프로세스의 stdout 순서가 곧 발생 순서입니다. 앱 실행 이벤트에는 `sequence`가 붙습니다(`task.run`은 KAN-40부터, `task.resume`은 KAN-46부터, `task.approve`는 KAN-64부터, [4.4](#44-taskrun의-이벤트-kan-28)).

### 4.3 화면 상태와의 대응

화면이 표시할 상태는 기획(FR-RUN-02)의 Pending·Running·Completed·Attention·Failed·Skipped입니다.

| Runtime 상태 | 화면 상태 | 비고 |
| --- | --- | --- |
| (실행 시작, 이벤트 전) | Pending | `run.start`는 호스트가 보낸 `workflow.steps`로, resume·rerun·approve는 원본 `run.get`의 `steps[].status`로 화면 초기값을 만듭니다(권장) |
| `Running` | Running | |
| `Completed` | Completed | |
| `Attention` | Attention | 승인을 기다리는 단계. 화면은 승인 행동(`run.approve`)을 제공합니다 |
| `Failed` | Failed | 원인은 최종 응답의 `steps[].error`·`errorCode` |
| `Skipped` | Skipped | 앞 단계의 실패나 실행의 취소로 실행하지 않은 단계. `task.resume`·`task.approve`에서는 사용자가 뺀 단계(`excluded`)와 거절한 단계(`rejected`), 그 때문에 막힌 단계도 받습니다. 앱 실행은 까닭을 `reason`으로 구분하고, 메서드마다 오는 값은 [2.4](#24-이벤트-runtime--호스트-실행-중)에 있습니다. 앞 단계의 실패로 막힌 `upstream_failed`는 '선행 실패로 실행 안 됨'으로 표시합니다(FR-ERR-01) |
| `Cancelled` | **대응하는 상태 없음** | [열린 문제 1](#열린-문제) |

### 4.4 `task.run`의 이벤트 (KAN-28)

- `stepId`는 계획의 **work_step 노드 ID**입니다. Input·Output 노드는 이벤트가 없습니다.
- 새 상태 값은 없습니다. `step.status`의 기존 값만 씁니다(`src/execution/run.ts` `StepStatus`).
- 체크포인트(`runs/<runId>/execution.json`)를 저장한 다음에 이벤트를 보냅니다(`src/execution/run.ts`의 `persist` 다음 `emit`).
- `task.run` 이벤트에는 실행 ID `runId`가 더 붙습니다. 기존 필드(`requestId`·`event`·`stepId`·`status`)의 이름과 뜻은 그대로입니다(`src/ipc/protocol.ts:31-32`). `run.start` 계열 이벤트에는 KAN-29 ②부터 붙습니다(2.4).
- `Attention`은 "사람이 봐야 함"이라는 뜻으로만 씁니다.
- `task.resume`(KAN-46부터)과 `task.approve`(KAN-64부터)에도 위 규칙이 같습니다: `stepId`는 작업 단계의 노드 ID이고, 기존 상태 값만 쓰고, 저장한 다음에 보내고, `runId`와 순번 `sequence`가 붙습니다. 다르거나 더해지는 것은 아래 항목입니다: 재사용, 승인 지점(`task.run`에도 옴), 뺀 단계, 거절.
  - 원래 실행의 결과를 재사용한 단계에는 `Running` 없이 `Completed` + `reused: true` 하나가 옵니다. 재사용 결과를 새 기록에 저장한 뒤 보냅니다.
  - 자동 수정 중에 멈춘 실행을 이어하면, 재사용한 시도마다 `Completed` + `reused: true`가 오고 다시 도는 시도부터 `Running`이 옵니다.
  - `sequence`는 새 실행에서 1부터 셉니다.
  - 승인 지점(KAN-64부터, `task.run`·`task.resume`·`task.approve`): 승인이 필요한 단계가 실행할 준비가 되면 `Running` 없이, 기록을 저장한 뒤 `Attention` + `reason: "approval"`이 옵니다. 준비는 필수 포트가 찼고(일부 입력으로 도는 단계는 뺀 단계나 거절한 단계 때문에 빈 포트를 빼고 봅니다. 그 포트는 3.10의 `approval_request.missing`에 적힙니다), 그 단계의 프롬프트를 모델 호출 없이 만들어 보아 문맥 한도(40,000자) 안에 든다는 뜻입니다. 한도를 넘으면 묻지 않고 승인 표시가 없을 때와 같이 `Failed`, 실행 오류 `CONTEXT_LIMIT`입니다(PR #128 리뷰 2). 앞 단계가 기다린다는 것만으로는 그 뒤 단계에 이벤트가 오지 않습니다. 뺀 단계나 거절한 단계, 다른 단계의 실패로 막힌 단계에는 그 까닭의 `Skipped`가 옵니다. 실행이 취소돼도 기다리는 단계에는 `Cancelled`·`Skipped`를 다시 보내지 않습니다. 승인으로 만든 실행에서 승인한 단계는 `Running` → `Completed`입니다.
  - 확보된 결과로 계속(KAN-49부터)에서 사용자가 뺀 단계에는 `Skipped` + `reason: "excluded"`(새 값), 그 때문에 막힌 단계에는 `Skipped` + `reason: "upstream_failed"`(실패로 막힌 단계와 같음)가 옵니다. 둘 다 첫 저장 뒤, 다른 단계 이벤트보다 먼저 계획 순서(계획의 `nodes` 배열 순서, 요청 순서가 아님)로 옵니다. 뺀 단계에는 그 뒤 취소돼도 `Skipped` + `cancelled`를 다시 보내지 않습니다.
  - 거절(KAN-72부터): 거절한 단계에는 `Skipped` + `reason: "rejected"`, 그 때문에 막힌 단계에는 `Skipped` + `reason: "upstream_failed"`가 `excluded`와 같은 자리(첫 저장 뒤, 다른 이벤트보다 먼저 계획 순서)에 옵니다. 거절을 이어받은 실행에도 옵니다. 최종 검토까지 막혀 `APPROVAL_REJECTED`로 끝나는 실행은 그다음 재사용한 단계의 `Completed` + `reused: true`가 오고, 돌지 않은 나머지 단계(함께 승인했거나 결정하지 않은 단계 포함)에는 최종 저장 뒤 `Skipped` + `reason: "cancelled"`가 옵니다. 멈춘 단계가 없으므로 `Cancelled`는 없습니다.

| 경우 | 이벤트 | 실행 기록 `status` |
| --- | --- | --- |
| 단계 시작 | `Running` | `running` |
| 단계 끝(작업, 또는 검토 `pass`) | `Completed` | `running` |
| 검토가 수정 요청, 자동 수정이 이어짐 | 검토 노드 `Completed`, 이어서 작성 노드 `Running`→`Completed`, 검토 노드 `Running`→… | `running` |
| 검토가 수정 요청, 수정 한도를 넘었거나 작성 노드를 찾지 못함 | 검토 노드 `Attention`(사람이 봐야 함) | `needs_review` |
| 실패 | 멈춘 단계 `Failed`, 그 후손 각각 `Skipped`(KAN-40부터 `reason: "upstream_failed"`, 독립 갈래는 계속) | `failed` |
| 취소·시간 초과 | 멈춘 단계 `Cancelled`(실행 중이 아니었으면 다음 단계), 뒤 단계 각각 `Skipped`(KAN-40부터 `reason: "cancelled"`) | `cancelled`(`error`는 취소 `CANCELLED`, 시간 초과 `RUN_TIMEOUT`, KAN-42부터) |
| 거절 때문에 최종 검토가 막힘(KAN-72부터) | 거절한 단계 `Skipped` + `rejected`, 뺀 단계가 있으면 `Skipped` + `excluded`, 막힌 단계 `Skipped` + `upstream_failed`, 재사용한 단계 `Completed` + `reused`, 나머지 `Skipped` + `cancelled` | `cancelled`(`error`는 `APPROVAL_REJECTED`) |
| 준비 검사에서 막힘 | 없음 | `failed`(error는 사유 코드) |

자동 수정 예시(작성 `write`, 검토 `review`, 수정 1회. `sequence`는 KAN-40부터이고, 앞의 네 단계 이벤트 8개 뒤라 9부터):

```json
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Running","runId":"<runId>","sequence":9}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Completed","runId":"<runId>","sequence":10}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"write","status":"Running","runId":"<runId>","sequence":11}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"write","status":"Completed","runId":"<runId>","sequence":12}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Running","runId":"<runId>","sequence":13}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Completed","runId":"<runId>","sequence":14}
```

취소 예시(첫 단계 실행 중 취소):

```json
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"summarize","status":"Running","runId":"<runId>","sequence":1}
{"protocolVersion":1,"type":"response","requestId":"cancel-1","ok":true,"data":{"targetRequestId":"task-1","accepted":true}}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"summarize","status":"Cancelled","runId":"<runId>","sequence":2}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"compare","status":"Skipped","runId":"<runId>","sequence":3,"reason":"cancelled"}
{"protocolVersion":1,"type":"response","requestId":"task-1","ok":true,"data":{"status":"cancelled","error":"CANCELLED","markdown":"","...":"..."}}
```

수정 한도를 넘는 경우 예시(마지막 줄): `{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Attention","runId":"<runId>","sequence":<n>}` 뒤에 `data.status: needs_review` 응답이 옵니다.

화면 상태 대응은 4.3과 같습니다. `task.run`의 `Attention`은 `needs_review`로 끝나 사람이 초안·검토 의견을 봐야 한다는 뜻이고, `run.start`의 승인 대기와 달리 `run.approve`로 넘길 수 없습니다.


**동시 실행(KAN-40부터).**

- 한 실행에서 작업 단계를 여러 개 동시에 돌립니다. 기본 4개이고, sidecar 환경 변수 `AGENT_RUN_CONCURRENCY`로 1~8까지 바꿀 수 있습니다. 1~8의 정수가 아니면 기본값 4를 씁니다. 요청 파라미터는 없습니다. 실제로 쓴 값은 실행 기록의 `concurrency`에 남습니다([3.10](#310-taskrun의-실행-기록-executionjson-kan-29)).
  - KAN-29 ②까지는 1로 고정이고, 이벤트 순서는 위 표와 같습니다.
- 지금 앱 계획은 계획 검사에서 순차 계획만 통과합니다. 병렬 계획은 계획 검사에 DAG 규칙이 들어간 뒤(KAN-39) 앱에서 나옵니다.
- 준비된 단계는 계획의 노드 순서대로 시작합니다. 자동 수정으로 다시 도는 단계는 맨 앞에 섭니다.
- 순서 보장:
  - 한 단계의 이벤트는 순서대로 옵니다(`Running` → 끝 상태).
  - 서로 다른 단계 사이에는 "선행의 `Completed`가 후속의 `Running`보다 먼저"만 보장합니다.
  - **동시에 `Running`인 단계가 여럿일 수 있습니다.** 화면은 "현재 단계 하나"를 전제하지 않습니다(KAN-25).
- 실패:
  - 한 단계가 실패해도 그 단계에 의존하지 않는 단계는 끝까지 돕니다.
  - 실패한 단계에는 `Failed`가 오고, 그 단계의 아직 시작 안 한 후손에는 곧바로 각각 `Skipped` + `reason: "upstream_failed"`가 옵니다.
  - 최종 검토는 모든 갈래의 후손이므로, 실패가 하나라도 있으면 실행은 `failed`로 끝납니다. 실행 기록의 `error`는 처음 실패한 단계의 코드입니다.
  - 실행을 끝내는 실패(더 돌 단계가 없음)는 최종 기록을 저장한 뒤 `Failed`와 `Skipped`를 보냅니다. 다른 갈래가 아직 돌고 있으면 실패를 저장하고 곧바로 보냅니다.
- 취소·시간 초과:
  - 진행 중인 단계에는 모두 `Cancelled`, 시작하지 않은 단계에는 `Skipped`(`reason: "cancelled"`)가 옵니다.
  - 진행 중인 단계가 없을 때(단계와 단계 사이) 취소되면, 지금처럼 다음 단계 하나에 `Cancelled`가 옵니다. 실행 기록에서는 그 단계가 `skipped`입니다(3.10).
  - 실패로 이미 `Failed`·`Skipped(upstream_failed)`를 받은 단계에는 다시 보내지 않습니다.
- 자동 수정: 검토 앞의 작성 단계(검토에만 들어가는 작업 단계)가 여럿이면 모두 다시 돕니다. 그들의 이벤트는 섞여 옵니다. 수정 한도는 그대로입니다.
- API 재시도:
  - 다시 시도할 수 있는 API 오류(`API_HTTP_429`, `API_HTTP_5xx`)는 첫 시도 뒤 최대 2번 다시 시도합니다(KAN-54).
  - 서버가 `Retry-After`(초 또는 HTTP-date)를 주면 그 값만큼, 없거나 읽을 수 없으면 지수 백오프(기본 1초, 2초)로 기다립니다.
  - 서버가 60초보다 긴 대기를 요구하면 다시 시도하지 않고 그 API 오류로 단계가 실패합니다.
  - 재시도 동안 단계는 `Running`으로 남고 `Running`을 다시 보내지 않습니다. 시도마다 실행 기록 `attempts[]`에 남습니다(`cause: "retry"`).
  - 출력 계약 위반·JSON 오류·그 밖의 HTTP 오류·취소된 단계는 다시 시도하지 않습니다.

병렬 예시(KAN-40, 갈래 b가 실패하고 a는 계속):

```json
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"a","status":"Running","runId":"<runId>","sequence":1}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"b","status":"Running","runId":"<runId>","sequence":2}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"b","status":"Failed","runId":"<runId>","sequence":3}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"merge","status":"Skipped","runId":"<runId>","sequence":4,"reason":"upstream_failed"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Skipped","runId":"<runId>","sequence":5,"reason":"upstream_failed"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"a","status":"Completed","runId":"<runId>","sequence":6}
{"protocolVersion":1,"type":"response","requestId":"task-1","ok":true,"data":{"status":"failed","error":"MODEL_INVALID_JSON","...":"..."}}
```

## 5. 오류 코드

| 코드 | 언제 | `requestId` | 근거 |
| --- | --- | --- | --- |
| `FRAME_TOO_LARGE` | 한 줄이 1,000,000바이트를 넘음 | `null` | `src/ipc/framing.ts:11,16`, `src/ipc/serve.ts:12` |
| `INVALID_UTF8` | 한 줄이 올바른 UTF-8이 아님 | `null` | `src/ipc/framing.ts:18-19`, `src/ipc/serve.ts:12` |
| `INVALID_JSON` | JSON으로 읽을 수 없음 | `null` | `src/ipc/service.ts:28-29` |
| `INVALID_REQUEST` | 버전·메서드·필수 필드·값이 규격과 다름 | 요청의 ID가 규칙에 맞으면 그 값, 아니면 `null` | `src/ipc/service.ts:30-33` |
| `DUPLICATE_REQUEST` | 이 프로세스에서 이미 쓴 `requestId` | 요청 ID | `src/ipc/service.ts:35` |
| `SESSION_LIMIT` | 이 프로세스에서 받은 요청이 1,000개 | 요청 ID | `src/ipc/service.ts:36` |
| `BUSY` | 실행 중에 실행 메서드가 또 옴 | 요청 ID | `src/ipc/service.ts:39` |
| `NOT_RUNNING` | `run.cancel` 대상이 지금 실행 중이 아님 | 요청 ID | `src/ipc/service.ts:47-49` |
| `RUN_NOT_FOUND` | 없는 `runId`(`run.get`·`run.resume`·`run.rerun`·`run.approve`). KAN-46부터 `task.resume`·`task.resumePlan`, KAN-64부터 `task.approve`에서 그 계획 아래에 실행 기록이 없을 때도 씀 | 요청 ID | `src/ipc/service.ts`, `src/task/desktop.ts` `RunNotFoundError` |
| `TASK_NOT_FOUND` | `task.run`·`task.resume`·`task.resumePlan`·`task.approve`, KAN-101부터 `task.revise` 전용. 계획 ID의 폴더·기록이 없음 | 요청 ID | `src/ipc/service.ts` |
| `SAVE_ERROR` | `task.run`·`task.resume`·`task.approve` 전용. 실행 기록 저장 실패(디스크 공간·쓰기 권한) | 요청 ID | `src/ipc/service.ts` |
| `PLAN_CHANGED` · `PLAN_UNREADABLE` | `task.run` 전용([3.9](#39-taskrun-kan-28)). `PLAN_CHANGED`는 KAN-98부터, `PLAN_UNREADABLE`은 KAN-103부터. 확인한 계획과 저장된 계획이 다름 · 고쳐 저장한 계획을 읽을 수 없음. `task.revise`에서는 `data.error`로 옴(3.13) | 요청 ID | `src/ipc/service.ts`(`PLAN_UNREADABLE`) |
| `OPERATION_FAILED` | Runtime이 거부한 명령: Live 설정 누락, mode 불일치, 상태가 맞지 않음, 기록 저장 실패, 저장된 기록 손상 등 | 요청 ID | `src/ipc/service.ts:91`, `src/workflow/runner.ts:11-12,20-25,44-49,67-72,100`, `src/workflow/sqlite-store.ts:42` |
| `INTERNAL_ERROR` | 그 밖의 예외 | 요청 ID | `src/ipc/service.ts:91-92` |

이 표는 요청을 거부할 때(`ok: false`)의 코드입니다. 실행이 끝난 결과의 오류는 `ok: true` 응답의 `data.error`(`task.run`) 또는 `data.run.steps[].errorCode`(`run.start` 계열)에 옵니다. `task.run`의 멈춤 코드는 `CANCELLED`(사용자 취소)·`RUN_TIMEOUT`(전체 제한 시간)이고, KAN-42 전 기록에는 `CANCELLED_OR_TIMEOUT`이 있을 수 있습니다([3.9](#39-taskrun-kan-28)). `task.revise`의 실패도 `data.error`로 옵니다([3.13](#313-taskrevise-kan-96)).

`requestId` 소비 규칙(`src/ipc/service.ts:33-39`): `INVALID_JSON`·`INVALID_REQUEST`로 거부된 ID는 기록되지 않아 다시 쓸 수 있습니다. 검사를 통과한 ID는 그 뒤 `BUSY`·`NOT_RUNNING`·`RUN_NOT_FOUND` 등으로 실패해도 다시 쓸 수 없습니다. 재시도할 때는 새 ID를 씁니다.

## 6. 크기와 개수 한도

| 항목 | 한도 | 근거 |
| --- | --- | --- |
| 요청 한 줄 | 1,000,000바이트(LF 제외, CR 포함). 앱 요청 한도와 같아 `task.run` 입력 20,000자가 한 줄에 들어감. 넘은 줄은 거부하고 다음 줄을 계속 읽음 | `src/ipc/framing.ts:1,11` |
| 빈 줄 | 무시 | `src/ipc/serve.ts:13` |
| 끝의 줄바꿈 없는 마지막 줄 | 처리 | `src/ipc/framing.ts:31` |
| 응답·이벤트 줄 | Runtime에는 한도 없음. 기록 전체(`snapshot`·단계 결과)가 한 줄로 오므로 호스트가 자기 한도를 정해야 함. `task.run` 응답은 `agent_task` 실행 응답과 같은 내용이고 Rust `agent_task`의 출력 한도는 8,000,000바이트이므로 호스트는 같은 값을 권장 | `src/ipc/sidecar.ts:13`, `apps/desktop/src-tauri/src/agent_task.rs:11` |
| 프로세스당 요청 수 | 1,000 | `src/ipc/service.ts:36` |
| 동시 실행 | 프로세스당 1 | `src/ipc/service.ts:39` |
| `goal` | 1~5,000자 | `src/ipc/protocol.ts:12`, `src/workflow/runner.ts:12` |
| 단계 수 | 1~10 | `src/workflow/schema.ts:15` |
| Live 단계 입력 | 목표와 앞 단계 결과를 합친 프롬프트가 UTF-16 10,000자를 넘으면 그 단계는 `Failed` | `src/workflow/executors.ts:14-16` |
| 단계 제한 시간 | 선택, 100~300,000ms. HTTP 한 번의 60초 제한은 따로 있음 | `src/workflow/schema.ts:13`, `src/workflow/step-execution.ts:17-23` |
| `run.list` | 최근 100개 | `src/workflow/sqlite-store.ts:35` |
| `task.revise`의 `feedback` | 1~2,000자. 문맥·시간·보정 한도는 3.13 | [3.13](#313-taskrevise-kan-96), KAN-101부터 |

## 7. 종료 동작

| 상황 | 동작 | 근거 |
| --- | --- | --- |
| stdin EOF | 종료 요청으로 봅니다. **실행 취소가 아닙니다.** 이미 받은 요청을 모두 끝낸 뒤 DB를 닫고, 문제가 없으면 종료 코드 0으로 끝납니다 | `src/ipc/serve.ts:5,19`, `src/ipc/sidecar.ts:24` |
| 응답 쓰기 실패가 있었음 | EOF 처리를 마친 뒤 stderr 한 줄, 종료 코드 1 | `src/ipc/serve.ts:14,20`, `src/ipc/sidecar.ts:21-23` |
| stdout 오류 | 종료 코드 1로 바로 끝납니다. 응답을 못 받았어도 실행은 DB에 저장되어 있을 수 있습니다 | `src/ipc/sidecar.ts:9` |
| 시작 실패(DB) | ready 없이 stderr 한 줄, 종료 코드 1 | `src/ipc/sidecar.ts:21-23` |
| shutdown 메서드 | 없음. 끝내려면 stdin을 닫습니다 | `src/ipc/protocol.ts:5` |
| 강제 종료된 실행 | 기록이 `Running`으로 남습니다. 새 프로세스에서 `run.resume` + `recoverInterrupted: true`로 복구합니다 | `src/workflow/runner.ts:25` |

## 8. 호스트(Rust) 구현 체크리스트

코드에서 바로 따라 나오는 것만 적었습니다.

- stdout은 청크가 아니라 줄 단위로 읽습니다. ready를 받기 전에는 요청을 보내지 않습니다.
- `requestId`는 프로세스마다 겹치지 않게 만들고, 1,000개가 차기 전에 프로세스를 새로 띄웁니다.
- 실행 요청의 `requestId`를 보관해 두었다가 취소할 때 `targetRequestId`로 씁니다.
- 실행 결과는 `ok`가 아니라 `data.run.status`로 판단합니다.
- 응답·이벤트 한 줄의 크기 한도는 호스트가 정합니다.
- `ready.methods`에 KAN-46부터 `task.resume`·`task.resumePlan`, KAN-64부터 `task.approve`, KAN-101부터 `task.revise`가 더해집니다. 메서드 목록을 고정해 비교하지 말고 들어 있는지로 확인합니다.
- `running`으로 남은 `task.run` 기록을 이어할 때는 원래 실행 프로세스가 끝났음을 확인한 뒤에만 `recoverInterrupted: true`를 보냅니다(3.11).
- 한 저장 폴더를 여러 프로세스가 써도 같은 대기 기록의 결정은 Runtime이 하나로 막습니다(3.12). 다만 360초 복구 기준은 Runtime을 345초 안에 끝내는 호스트를 전제로 합니다.
- 연결이 끊겼으면 다시 보내기 전에 `run.list`·`run.get`으로 기록부터 확인합니다. 재시작한 뒤의 중복 방지는 없습니다.

## 9. 기획(GitBook)과 코드의 차이

기획은 GitBook의 05. System Design(도메인 및 실행 모델, 데이터 / 인터페이스 설계), 06. Engineering(구현 구조), 03. Requirements(FR-RUN·FR-ERR)를 2026-12-17에 읽은 내용입니다.

| 항목 | 기획 | 지금 코드(protocol v1) |
| --- | --- | --- |
| 실행 상태 | `CREATED`·`READY`·`RUNNING`·`WAITING_APPROVAL`·`PAUSING`·`PAUSED`·`COMPLETED`·`FAILED`·`CANCELLED` | `Running`·`Completed`·`Failed`·`Attention`·`Cancelled` (`records.ts:15`). 일시 정지 없음 |
| 단계 상태 | `PENDING`·`QUEUED`·`RUNNING`·`WAITING_APPROVAL`·`COMPLETED`·`FAILED`·`CANCELLED`·`BLOCKED`·`SKIPPED`. 선행 실패로 못 돈 단계는 `BLOCKED`(FR-ERR-01) | 선행 실패·취소 뒤 단계도 `Skipped` (`compiler.ts:24,56`). `Queued`·`Blocked` 없음. `task.run` 기록은 `node_runs[].status`에 `queued`·`blocked`를 두고(3.10), 선행 실패는 KAN-40부터 `blocked`와 이벤트 `reason: upstream_failed`로 구분합니다 |
| 병렬 실행 | 의존이 없는 단계는 동시에(FR-RUN-03). 기본 동시 실행 2개, 실행당 Work Step 4개 | `run.start` 계열은 순차 실행만(`compiler.ts:12`). `task.run`은 KAN-40부터 실행당 작업 단계 동시 4개(설정 1~8). 프로세스당 실행 1개(`service.ts:39`). 동시 Run 2개는 호스트 정책(KAN-19) |
| 시도 기록 | 재시도가 이전 시도를 덮지 않음(Attempt) | `task.run`: `execution.json`의 `node_runs[].attempts[]`(KAN-29 ②부터, 3.10). 실패한 시도도 남음. `run.start` 계열: 시도 기록 없음. resume·rerun은 새 실행 기록을 만듦(`runner.ts:91`) |
| 이벤트 | 영속 이벤트는 실행 단위 `sequence`로 저장. 토큰 등 일시 이벤트는 Tauri Channel | `step.status` 하나. `runId`는 모든 실행 메서드(`run.start` 계열은 KAN-29 ②부터), `sequence`·`reason`은 `task.run`(KAN-40부터)·`task.resume`(KAN-46부터)·`task.approve`(KAN-64부터). `run.start` 기록의 `events[]`에는 `{stepId,status}`만 저장 |
| 저장 책임 | Rust Core가 SQLite 소유. Runtime은 IPC로 체크포인트를 보냄 | Runtime이 자기 SQLite에 직접 저장(`sidecar.ts:12`). 코드 주석도 Rust로 옮길 대상이라고 적음(`records.ts:59`) |
| Workflow 형식 | Canonical Workflow: `nodes[]`·`edges[]`(포트 연결), Work Step의 `execution_mode`·`hitl_policy`·`tools[]` 등 | `WorkflowSchema` v1: 순서 있는 `steps[]`, 포트·연결 없음(`schema.ts:4-16`) |
| 인터페이스 이름 | 메서드·이벤트·오류 코드 이름은 정하지 않음(Engineering 단계로 미룸) | 이 문서의 8개 메서드, `step.status`, 오류 코드 13개 |

## 열린 문제

규격을 바꾸는 문제이므로 이 문서에서는 고치지 않습니다. 결정은 총괄과 해당 담당이 합니다.

1. **`Cancelled`에 대응하는 화면 상태가 없습니다.** 기획의 화면 상태 6개에 없습니다. 화면에 "취소됨" 표시를 더할지, 다른 상태로 묶을지 정해야 합니다(프런트 KAN-25).
2. **`Skipped`와 `Blocked`가 구분되지 않습니다.** FR-ERR-01은 선행 실패로 못 돈 단계를 따로 보여 주라고 하지만, 지금은 모두 `Skipped`입니다. → `task.run`은 KAN-40에서 새 상태 값 없이 `reason: upstream_failed`로 구분합니다(총괄 결정 D3). `run.start` 계열은 그대로입니다.
3. **이벤트에 `runId`와 순번이 없습니다.** → `runId`는 KAN-28(`task.run`)·KAN-29 ②(`run.start` 계열)에서 더합니다. `sequence`는 KAN-40에서 `task.run`에만 더합니다(총괄 결정 D4). `run.start` 계열의 순번은 그대로 없습니다.
4. **응답 한 줄의 크기 한도가 없습니다.** 기록이 커지면(10단계 × 결과) 한 줄이 매우 길어집니다. Rust의 읽기 한도와 함께 정해야 합니다(KAN-19).
5. **저장소가 Runtime의 개발용 SQLite입니다.** 앱의 `workspace_query`는 `desktop-tasks` 아래의 작업별 `record.json`과 `runs/<runId>/execution.json`만 읽습니다(`apps/desktop/src-tauri/src/workspace/mod.rs:264,332-345,370`). 그래서 `run.start`로 실행한 기록은 지금 화면 목록에 나오지 않습니다. `task.run` 기록은 `desktop-tasks`에 저장되므로 화면 목록에 보입니다(3.9). 통합 방안 문서에서 다룹니다.
6. ~~**앱 계획을 `run.start`로 보낼 수 없습니다.**~~ KAN-28에서 `task.run`으로 해결했습니다. 앱 계획은 `run.start`가 아니라 `task.run`으로 실행합니다(3.9, [통합 방안](runtime-execution-paths.md)).

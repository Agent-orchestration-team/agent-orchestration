# Runtime Sidecar 계약 (protocol v1)

Jira KAN-27 · GitHub #63. 이 문서는 `develop`의 현재 코드에 있는 Sidecar 규격을 그대로 옮긴 것입니다. 새로 설계한 내용은 없습니다(총괄 결정 2026-12-17: 코어의 Sidecar 연결 KAN-19는 지금의 protocol v1을 기준으로 함). 코어(KAN-19·KAN-20)와 프런트(KAN-25)가 이 문서를 보고 구현합니다.

- 경로는 모두 `packages/agent-runtime/` 기준이고, 줄 번호는 이 문서를 쓴 시점의 `develop` 기준입니다.
- **사실**에는 파일과 줄 위치를 붙였습니다. 위치 없이 "추정"이나 "권장"이라고 적은 문장은 코드로 확인하지 않은 것입니다.
- 규격을 바꿔야 하는 점은 코드를 고치지 않고 [열린 문제](#열린-문제)에 모았습니다.
- 개발 중에 쓰던 상세 메모는 [Runtime IPC 계약 초안](../../packages/agent-runtime/docs/ipc-contract.md)에 있습니다. 두 문서가 다르면 코드가 기준이고, 이 문서를 고칩니다.
- 앱의 현재 실행 경로(`desktop-cli`)와 이 경로의 차이, 그리고 두 경로를 합치는 방안은 [Runtime 실행 경로 비교와 통합 방안](runtime-execution-paths.md)에 있습니다.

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
{"protocolVersion":1,"type":"ready","methods":["run.start","run.get","run.list","run.resume","run.rerun","run.approve","run.cancel","task.run"]}
```

- DB를 연 뒤 보냅니다. DB를 열지 못하면 ready 없이 stderr 한 줄을 쓰고 종료 코드 1로 끝납니다(`src/ipc/sidecar.ts:11-23`).
- `methods`는 `METHODS` 상수 그대로입니다(`src/ipc/protocol.ts:5`). 호스트는 필요한 메서드가 목록에 있는지 확인합니다.

### 2.2 요청 (호스트 → Runtime)

```json
{"protocolVersion":1,"requestId":"req-1","method":"run.list","params":{}}
```

| 필드 | 규격 | 근거 |
| --- | --- | --- |
| `protocolVersion` | 숫자 `1`만 허용 | `src/ipc/protocol.ts:4` |
| `requestId` | 영문·숫자·`_`·`-` 1~64자(`^[a-zA-Z0-9_-]{1,64}$`). 호스트가 만듭니다 | `src/ipc/protocol.ts:3` |
| `method` | 메서드 7개 중 하나 | `src/ipc/protocol.ts:6-27` |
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
{"protocolVersion":1,"type":"event","requestId":"req-1","event":"step.status","stepId":"draft","status":"Running"}
```

- 이벤트 종류는 `step.status` 하나입니다(`src/ipc/protocol.ts:32`, `src/ipc/service.ts:45`).
- `requestId`는 실행을 일으킨 요청의 ID입니다. `run.start` 계열 이벤트에는 `runId`가 없고, `runId`는 그 요청의 최종 응답에서 받습니다. `task.run` 이벤트에는 `runId`가 더 붙습니다([4.4](#44-taskrun의-이벤트-kan-28)).
- 상태 값과 순서는 [4장](#4-단계-상태-이벤트-stepstatus)에 적었습니다.

## 3. 메서드

동시 실행 규칙(`src/ipc/service.ts:38-41`): 실행 메서드는 `run.start`·`run.resume`·`run.rerun`·`run.approve`·`task.run` 다섯입니다. 한 프로세스에서 한 번에 하나만 돌고, 실행 중에 다른 실행 메서드가 오면 `BUSY`입니다. `run.get`·`run.list`·`run.cancel`은 실행 중에도 처리합니다.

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

`mode`는 받지 않습니다. 계획을 만들 때 저장한 `session.json`의 mode를 따릅니다(`src/task/desktop.ts:65`).

```json
{"protocolVersion":1,"requestId":"task-1","method":"task.run","params":{"taskId":"00000000-0000-4000-8000-000000000000","inputs":{"source":"원문 텍스트"}}}
```

응답(성공, 실제 값은 줄임):

```json
{"protocolVersion":1,"type":"response","requestId":"task-1","ok":true,"data":{"artifacts":[{"name":"answer.md","path":".../desktop-tasks/<taskId>/runs/<runId>/answer.md"}],"taskId":"<taskId>","runId":"<runId>","mode":"demo","status":"completed","markdown":"# ...","draft":null,"review":null,"error":null,"issues":[],"recordPath":".../desktop-tasks/<taskId>/runs/<runId>/execution.json"}}
```

- `data` 필드: `artifacts`·`taskId`·`runId`·`mode`·`status`·`markdown`·`draft`·`review`·`error`·`issues`·`recordPath`(`src/task/desktop.ts:87`). 화면의 `validateRun`(`apps/desktop/src/domain/run.ts`)을 고치지 않고 통과합니다(`tests/sidecar-task.test.ts`).
- `data.status`: `completed` · `needs_review` · `failed` · `cancelled`(`src/execution/run.ts` `ExecutionRecord`). `ok: true`여도 실행 결과는 `data.status`와 `data.error`로 판단합니다.
- 저장 위치: sidecar 프로세스 환경의 `AGENT_DESKTOP_TASKS_DIR`, 없으면 cwd 기준 `.local/desktop-tasks`(`src/ipc/sidecar.ts:14-16`, `src/task/desktop.ts:42`). Rust는 `desktop-cli`와 같은 값을 넘깁니다. `workspace_query`가 같은 파일을 읽습니다.
- 실행 메서드입니다. 실행 중 다른 실행 메서드는 `BUSY`, 취소는 `run.cancel`의 `targetRequestId`에 이 요청 ID를 넣습니다.
- 제한 시간: 전체 300초(`src/task/desktop.ts:44`). 시간 초과도 취소와 같이 `status: cancelled`, `error: CANCELLED_OR_TIMEOUT`입니다.
- Live: 실행 전에 `WORKFLOW_PROVIDER`를 검사하고, 틀리면 실행 기록을 만들지 않고 `OPERATION_FAILED`입니다(`src/task/desktop.ts:67`).

오류(`ok: false`):

| 코드 | 언제 |
| --- | --- |
| `INVALID_REQUEST` | `taskId`가 UUID가 아님, 입력 값이 20,000자 초과, 추가 필드 |
| `TASK_NOT_FOUND` | `task.run` 전용. 계획 ID의 폴더·기록이 없음("계획 ID를 찾을 수 없습니다.")(`src/ipc/service.ts:13,18`) |
| `SAVE_ERROR` | `task.run` 전용. 실행 기록 저장 실패(디스크 공간·쓰기 권한)(`src/ipc/service.ts:13,17`) |
| `OPERATION_FAILED` | 저장된 계획이 실행할 수 없는 기록(질문 응답·형식 오류·2MB 초과)이거나 `inputs`에 `user_request`가 있음, Live 설정 오류 |
| `BUSY` | 다른 실행 중 |
| `INTERNAL_ERROR` | 그 밖의 예외 |

준비 검사에서 막히는 계획(필수 입력 없음, 텍스트가 아닌 포트, 도구·사람 작업)은 단계를 실행하지 않습니다. 이벤트 없이 `ok: true`, `data.status: failed`, `data.error`에 첫 사유 코드(`MISSING_INPUT` 등), `data.issues`에 전체 사유가 옵니다(`src/execution/run.ts:62-68`). 화면은 이를 `blocked`로 표시합니다.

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
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"plan","status":"Running"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"plan","status":"Completed"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"draft","status":"Running"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"draft","status":"Failed"}
{"protocolVersion":1,"type":"event","requestId":"start-1","event":"step.status","stepId":"review","status":"Skipped"}
{"protocolVersion":1,"type":"response","requestId":"start-1","ok":true,"data":{"run":{"status":"Failed","...":"..."}}}
```

(마지막 줄의 `run`은 줄였습니다. 실제로는 [3.8](#38-workflowrun-응답의-run)의 전체 기록이 옵니다.)

- 이벤트에는 실패 원인이 없습니다. `error`·`errorCode`는 최종 응답이나 `run.get`의 `steps[]`에서 확인합니다.
- 이벤트에는 순번(sequence)이 없습니다. 한 프로세스의 stdout 순서가 곧 발생 순서입니다.

### 4.3 화면 상태와의 대응

화면이 표시할 상태는 기획(FR-RUN-02)의 Pending·Running·Completed·Attention·Failed·Skipped입니다.

| Runtime 상태 | 화면 상태 | 비고 |
| --- | --- | --- |
| (실행 시작, 이벤트 전) | Pending | `run.start`는 호스트가 보낸 `workflow.steps`로, resume·rerun·approve는 원본 `run.get`의 `steps[].status`로 화면 초기값을 만듭니다(권장) |
| `Running` | Running | |
| `Completed` | Completed | |
| `Attention` | Attention | 승인을 기다리는 단계. 화면은 승인 행동(`run.approve`)을 제공합니다 |
| `Failed` | Failed | 원인은 최종 응답의 `steps[].error`·`errorCode` |
| `Skipped` | Skipped | 앞 단계의 실패·취소로 실행하지 않은 단계 |
| `Cancelled` | **대응하는 상태 없음** | [열린 문제 1](#열린-문제) |

### 4.4 `task.run`의 이벤트 (KAN-28)

- `stepId`는 계획의 **work_step 노드 ID**입니다. Input·Output 노드는 이벤트가 없습니다.
- 새 상태 값은 없습니다. `step.status`의 기존 값만 씁니다(`src/execution/run.ts` `StepStatus`).
- 체크포인트(`runs/<runId>/execution.json`)를 저장한 다음에 이벤트를 보냅니다(`src/execution/run.ts:122,139,145,153,181-182`).
- `task.run` 이벤트에는 실행 ID `runId`가 더 붙습니다. 기존 필드(`requestId`·`event`·`stepId`·`status`)의 이름과 뜻은 그대로입니다(`src/ipc/protocol.ts:31-32`). `run.start` 계열 이벤트에는 아직 없습니다(실행 ID가 `workflow/runner.ts` `executeWorkflow` 안에서 만들어지고 observer에 전달되지 않아, 넣으려면 `workflow/`를 바꿔야 함).
- `Attention`은 "사람이 봐야 함"이라는 뜻으로만 씁니다.

| 경우 | 이벤트 | 실행 기록 `status` |
| --- | --- | --- |
| 단계 시작 | `Running` | `running` |
| 단계 끝(작업, 또는 검토 `pass`) | `Completed` | `running` |
| 검토가 수정 요청, 자동 수정이 이어짐 | 검토 노드 `Completed`, 이어서 작성 노드 `Running`→`Completed`, 검토 노드 `Running`→… | `running` |
| 검토가 수정 요청, 수정 한도를 넘었거나 작성 노드를 찾지 못함 | 검토 노드 `Attention`(사람이 봐야 함) | `needs_review` |
| 실패 | 멈춘 단계 `Failed`, 뒤 단계 각각 `Skipped` | `failed` |
| 취소·시간 초과 | 멈춘 단계 `Cancelled`(실행 중이 아니었으면 다음 단계), 뒤 단계 각각 `Skipped` | `cancelled` |
| 준비 검사에서 막힘 | 없음 | `failed`(error는 사유 코드) |

자동 수정 예시(작성 `write`, 검토 `review`, 수정 1회):

```json
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Completed","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"write","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"write","status":"Completed","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Completed","runId":"<runId>"}
```

취소 예시(첫 단계 실행 중 취소):

```json
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"summarize","status":"Running","runId":"<runId>"}
{"protocolVersion":1,"type":"response","requestId":"cancel-1","ok":true,"data":{"targetRequestId":"task-1","accepted":true}}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"summarize","status":"Cancelled","runId":"<runId>"}
{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"compare","status":"Skipped","runId":"<runId>"}
{"protocolVersion":1,"type":"response","requestId":"task-1","ok":true,"data":{"status":"cancelled","error":"CANCELLED_OR_TIMEOUT","markdown":"","...":"..."}}
```

수정 한도를 넘는 경우 예시(마지막 줄): `{"protocolVersion":1,"type":"event","requestId":"task-1","event":"step.status","stepId":"review","status":"Attention","runId":"<runId>"}` 뒤에 `data.status: needs_review` 응답이 옵니다.

화면 상태 대응은 4.3과 같습니다. `task.run`의 `Attention`은 `needs_review`로 끝나 사람이 초안·검토 의견을 봐야 한다는 뜻이고, `run.start`의 승인 대기와 달리 `run.approve`로 넘길 수 없습니다.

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
| `RUN_NOT_FOUND` | 없는 `runId` | 요청 ID | `src/ipc/service.ts:61,65` |
| `TASK_NOT_FOUND` | `task.run` 전용. 계획 ID의 폴더·기록이 없음 | 요청 ID | `src/ipc/service.ts:13,18` |
| `SAVE_ERROR` | `task.run` 전용. 실행 기록 저장 실패(디스크 공간·쓰기 권한) | 요청 ID | `src/ipc/service.ts:13,17` |
| `OPERATION_FAILED` | Runtime이 거부한 명령: Live 설정 누락, mode 불일치, 상태가 맞지 않음, 기록 저장 실패, 저장된 기록 손상 등 | 요청 ID | `src/ipc/service.ts:91`, `src/workflow/runner.ts:11-12,20-25,44-49,67-72,100`, `src/workflow/sqlite-store.ts:42` |
| `INTERNAL_ERROR` | 그 밖의 예외 | 요청 ID | `src/ipc/service.ts:91-92` |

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
- 연결이 끊겼으면 다시 보내기 전에 `run.list`·`run.get`으로 기록부터 확인합니다. 재시작한 뒤의 중복 방지는 없습니다.

## 9. 기획(GitBook)과 코드의 차이

기획은 GitBook의 05. System Design(도메인 및 실행 모델, 데이터 / 인터페이스 설계), 06. Engineering(구현 구조), 03. Requirements(FR-RUN·FR-ERR)를 2026-12-17에 읽은 내용입니다.

| 항목 | 기획 | 지금 코드(protocol v1) |
| --- | --- | --- |
| 실행 상태 | `CREATED`·`READY`·`RUNNING`·`WAITING_APPROVAL`·`PAUSING`·`PAUSED`·`COMPLETED`·`FAILED`·`CANCELLED` | `Running`·`Completed`·`Failed`·`Attention`·`Cancelled` (`records.ts:15`). 일시 정지 없음 |
| 단계 상태 | `PENDING`·`QUEUED`·`RUNNING`·`WAITING_APPROVAL`·`COMPLETED`·`FAILED`·`CANCELLED`·`BLOCKED`·`SKIPPED`. 선행 실패로 못 돈 단계는 `BLOCKED`(FR-ERR-01) | 선행 실패·취소 뒤 단계도 `Skipped` (`compiler.ts:24,56`). `Queued`·`Blocked` 없음 |
| 병렬 실행 | 의존이 없는 단계는 동시에(FR-RUN-03). 기본 동시 실행 2개, 실행당 Work Step 4개 | 순차 실행만(`compiler.ts:12`), 프로세스당 실행 1개(`service.ts:25`) |
| 시도 기록 | 재시도가 이전 시도를 덮지 않음(Attempt) | 시도 기록 없음. resume·rerun은 새 실행 기록을 만듦(`runner.ts:91`) |
| 이벤트 | 영속 이벤트는 실행 단위 `sequence`로 저장. 토큰 등 일시 이벤트는 Tauri Channel | `step.status` 하나, 순번 없음. 기록의 `events[]`에 `{stepId,status}`만 저장 |
| 저장 책임 | Rust Core가 SQLite 소유. Runtime은 IPC로 체크포인트를 보냄 | Runtime이 자기 SQLite에 직접 저장(`sidecar.ts:12`). 코드 주석도 Rust로 옮길 대상이라고 적음(`records.ts:59`) |
| Workflow 형식 | Canonical Workflow: `nodes[]`·`edges[]`(포트 연결), Work Step의 `execution_mode`·`hitl_policy`·`tools[]` 등 | `WorkflowSchema` v1: 순서 있는 `steps[]`, 포트·연결 없음(`schema.ts:4-16`) |
| 인터페이스 이름 | 메서드·이벤트·오류 코드 이름은 정하지 않음(Engineering 단계로 미룸) | 이 문서의 7개 메서드, `step.status`, 오류 코드 11개 |

## 열린 문제

규격을 바꾸는 문제이므로 이 문서에서는 고치지 않습니다. 결정은 총괄과 해당 담당이 합니다.

1. **`Cancelled`에 대응하는 화면 상태가 없습니다.** 기획의 화면 상태 6개에 없습니다. 화면에 "취소됨" 표시를 더할지, 다른 상태로 묶을지 정해야 합니다(프런트 KAN-25).
2. **`Skipped`와 `Blocked`가 구분되지 않습니다.** FR-ERR-01은 선행 실패로 못 돈 단계를 따로 보여 주라고 하지만, 지금은 모두 `Skipped`입니다. 상태를 더하면 이벤트 상태 값이 늘어납니다(KAN-29와 관련).
3. **이벤트에 `runId`와 순번이 없습니다.** `requestId`로만 실행과 연결됩니다(`task.run` 이벤트에는 KAN-28에서 `runId`를 더함). 영속 이벤트의 `sequence`(기획)와 맞추려면 필드를 더해야 합니다.
4. **응답 한 줄의 크기 한도가 없습니다.** 기록이 커지면(10단계 × 결과) 한 줄이 매우 길어집니다. Rust의 읽기 한도와 함께 정해야 합니다(KAN-19).
5. **저장소가 Runtime의 개발용 SQLite입니다.** 앱의 `workspace_query`는 `desktop-tasks` 아래의 작업별 `record.json`과 `runs/<runId>/execution.json`만 읽습니다(`apps/desktop/src-tauri/src/workspace/mod.rs:264,332-345,370`). 그래서 `run.start`로 실행한 기록은 지금 화면 목록에 나오지 않습니다. `task.run` 기록은 `desktop-tasks`에 저장되므로 화면 목록에 보입니다(3.9). 통합 방안 문서에서 다룹니다.
6. ~~**앱 계획을 `run.start`로 보낼 수 없습니다.**~~ KAN-28에서 `task.run`으로 해결했습니다. 앱 계획은 `run.start`가 아니라 `task.run`으로 실행합니다(3.9, [통합 방안](runtime-execution-paths.md)).

# 이어하기·재시도 설계 (KAN-44)

앱 계획 실행(`task.run`·`agent_task`, 실행 엔진 `executeDraft`)에서 실패하거나 멈춘 실행을 다시 돌리는 방법을 정합니다. 다루는 범위는 다음과 같습니다.

- 병렬 기록 기준 이어하기
- 실패한 단계 다시 실행
- "이 단계부터 다시"
- 확보된 결과로 계속하기(FR-ERR-03)
- 자동 재시도와 단계별 제한 시간

- 기준 코드: `develop` e9eab7f(KAN-42 #86까지). 줄 번호는 이 커밋 기준입니다. 경로는 따로 적지 않으면 `packages/agent-runtime/` 아래입니다.
- 결정: 총괄, 2026-12-17(설계안의 정할 것 10가지 모두 권장안).
- 이 문서는 설계입니다. 코드와 [Runtime Sidecar 계약](runtime-sidecar-contract.md)은 아직 바뀌지 않았습니다. 계약 변경은 구현 PR마다 먼저 올리는 계약 문서 개정으로 합니다.
- 관련 문서: [Runtime Sidecar 계약](runtime-sidecar-contract.md) 3.9·3.10·4.4, [Runtime 실행 경로 비교와 통합 방안](runtime-execution-paths.md)

## 1. 지금 동작

### 1.1 이어하기는 CLI에만 있다

- `resumeExecution`(`src/execution/resume.ts`)을 부르는 곳은 두 곳뿐입니다.
  - 실행 CLI `npm run execute -- --resume`(`src/execution/cli.ts:53`)
  - 사용자 수정의 기록 검증(`src/execution/revise.ts:16`, 모델 호출 없이 재생만)
- 앱 쪽에는 이어하기로 들어오는 길이 없습니다.
  - `desktopTask` 요청은 `plan`·`run` 두 가지입니다(`src/task/desktop.ts:17-20`).
  - Rust `agent_task`의 응답 검사도 `plan`·`run`만 받습니다(`apps/desktop/src-tauri/src/agent_task.rs:149-165`).
  - 화면의 "다시 실행하려면"(`apps/desktop/src/features/Run.tsx:222-223`)은 같은 계획을 처음부터 새로 실행하라는 안내입니다.
- sidecar의 `run.resume`·`run.rerun`은 다른 엔진(`src/workflow/`, 동결)의 기능입니다. 앱 계획에는 쓰지 않습니다.

### 1.2 이어하기가 도는 방식: 위치 순서 재생

- 받는 기록은 `status`가 `running`·`failed`·`cancelled`이고 `snapshot`·`steps`가 있는 기록입니다(`resume.ts:3-7`).
- 저장된 스냅샷(계획·입력·수정 한도)으로 `executeDraft`를 처음부터 다시 돌리면서, 모델 호출 자리에 재생 함수를 넣습니다.
  - 재생 함수는 호출마다 `steps`의 **다음 위치** 기록을 꺼냅니다(`resume.ts:15-32`).
  - 노드 ID나 시도 번호가 다르면 `ResumeError`를 던집니다(23행).
- 실행은 두 번입니다.
  1. 모델 호출 없이 재생만 하는 검사 실행(34-41행)
  2. 기록을 다 쓴 뒤 실제 모델을 부르는 실행(42-50행)
- 결과는 **새 실행 기록**입니다. 새 `id`(`run.ts:65`)에 `resumed_from`·`reused_steps`를 붙이고, 원래 파일은 고치지 않습니다.
- 그 밖에 확인한 것:
  - 이어한 실행은 300초 제한을 새로 받습니다(`cli.ts:35`).
  - 동시 실행 수는 원래 기록 값이 아니라 지금 설정을 씁니다(`resume.ts:35,43` → `run.ts:92`).
  - 이어한 기록의 `node_runs`는 새로 만듭니다. 원래 기록의 실패 시도는 옮기지 않습니다.
  - `running`으로 남은 기록(프로세스가 죽은 기록)도 원래 프로세스가 끝났는지 확인하지 않고 받습니다(`resume.ts:4`).

### 1.3 병렬 기록에서 왜 어긋나나

- `steps`는 **완료된 순서**로 쌓입니다(`run.ts:262`). 그런데 검사 실행의 호출 순서는 계획 순서입니다.
- 뒤 갈래가 먼저 끝난 기록에서는 위치가 어긋납니다.
- 실패 격리(KAN-40) 뒤에도 다른 갈래는 끝까지 돕니다. 그래서 실패 노드보다 늦게 끝난 단계가 `steps`에 들어갑니다. 이런 기록은 동시 1개로 실행했어도 어긋납니다.
- **어긋났는데도 막히지 않는 경우가 있습니다.**
  - 재생 함수가 던진 `ResumeError`를 `runStep`이 단계 실패로 삼킵니다(`step.ts:100-105`, `MODEL_CALL_FAILED`).
  - 그 실행은 부르지도 않은 단계를 "모델 호출에 실패했습니다"로 기록한 채 `failed`로 끝나고 저장됩니다.
- 같은 이유로, 병렬 계획의 `needs_review` 기록은 완료 순서에 따라 사용자 수정이 막힙니다(`revise.ts:16`).

### 1.4 재시도·자동 수정이 시도(Attempt)에 남는 방식

| 경우 | 기록(`node_runs[].attempts[]`) | 이벤트 | 위치 |
| --- | --- | --- | --- |
| 첫 시도 | `cause: initial` | `Running` | `run.ts:212-218,247` |
| 429·5xx(모델 호출 단계) | 그 시도 `failed` + `error`, 새 시도 `cause: retry`, 1초 뒤 다시. 1회까지 | `Running`을 다시 보내지 않음 | `run.ts:56,240-258`, `step.ts:44` |
| 그 밖의 실패 | 시도 `failed`, 후손 `blocked` | `Failed`, 후손 `Skipped` + `upstream_failed` | `run.ts:181-200,260` |
| 취소·전체 시간 초과 | 시도 `cancelled`. 실행 `error`는 `CANCELLED` 또는 `RUN_TIMEOUT`(KAN-42) | `Cancelled`, 나머지 `Skipped` + `cancelled` | `run.ts:103-110,300`, `step.ts:103`, `errors.ts:22` |
| 검토가 수정 요청 | 작성 단계들과 검토의 다음 시도 `cause: revision` | 검토 `Completed` 뒤 다시 `Running` | `run.ts:271-292` |
| 완료 | 시도 `completed` + `step_index`, `steps[]`에 추가 | `Completed` | `run.ts:262-270` |

- 시도 번호(`sequence`)는 실행 하나 안에서만 셉니다. `steps`에는 완료된 시도만 들어갑니다(계약 3.10).

### 1.5 제한 시간

| 층 | 값 | 넘으면 | 위치 |
| --- | --- | --- | --- |
| 모델 요청 하나(응답 읽기 포함) | 60초 | `API_TIMEOUT`, 재시도 없음 | `src/providers/http.ts:36-37,57`, `errors.ts:11` |
| 실행 전체 | 300초 | 실행 `cancelled`, `error: RUN_TIMEOUT` | `src/task/desktop.ts:44`, `errors.ts:22` |
| 한 번 실행 프로세스 감시 | 330초 | `RUNTIME_TIMEOUT` | `src/task/desktop-cli.ts:14` |
| Rust 대기 | 345초 | Rust 오류 | `agent_task.rs:40` |

- 앱 경로의 단계 하나는 모델 호출 하나입니다(`run.ts:241`). 그래서 요청 제한 60초가 사실상 단계 제한입니다.

## 2. 실험

모델 호출 없이 고정 응답으로 돌렸습니다. 완료 순서는 `setImmediate` 횟수로 정해 시간에 기대지 않았습니다. 실험 스크립트는 저장소에 넣지 않았고, 구현 1의 속성 테스트로 옮깁니다. 55e7864와 e9eab7f에서 같은 결과가 나왔습니다.

| # | 질문 | 결과 |
| --- | --- | --- |
| 1 | 무작위 DAG 300개를 지금 이어하기에 넣으면(작업 단계 3~12개, 동시 1~8, 실패 0~2개, 20%는 취소) | 이어할 기록 182개(118개는 원래 실행이 완료됨) 중 `ResumeError` **120**, 완료 **58**, **틀리게 끝남 4**(1.3). 완료된 58개에서 이미 끝난 단계를 다시 부른 경우 0 |
| 1a | 정해진 기록 6개 | 순차 실패, 계획 순서대로 끝난 갈래, 앞 갈래가 끝난 뒤 취소는 이어짐. 뒤 갈래가 먼저 끝난 기록과 실패 격리 뒤 완료가 있는 기록(동시 1개여도)은 `ResumeError` |
| 2 | 같은 182개를 노드 ID 기준 재사용 시험판(약 15줄)으로 이으면 | **182개 모두 완료**. 끝난 단계를 다시 부름 0, 잘못 재사용 0, 쓰이지 않고 남은 저장 결과 0. 단계 호출 1,463번 중 **650번(44%)**을 저장된 결과로 대신함 |
| 2b | 자동 수정 1회 뒤 둘째 검토가 실패한 병렬 기록 | 시험판: 저장된 결과 `[a,b,review,a,b]`를 재사용하고 검토만 새로 부름. 수정 회차 1과 a의 출력 이력이 그대로 재현됨 |
| 2c | 병렬 `needs_review` 기록의 사용자 수정 | a가 먼저 끝난 기록은 됨. b가 먼저 끝난 기록은 `ReviewEditError` |
| 3 | 호출 감싸개에서만 단계 제한(30ms)을 걸면 | 단계가 `failed`·`MODEL_CALL_FAILED`("연결 상태와 설정을 확인하세요")로 잘못 남음. 단계 제한은 엔진 안에서 고유 코드로 해야 함 |

## 3. 정해진 것과 이유

| # | 정한 것 | 이유 |
| --- | --- | --- |
| Q1 | **이어하기 기준을 노드 ID로 바꿉니다.** 저장된 `steps`를 노드별 줄로 나누고, 그 노드의 n번째 호출에 n번째 완료 결과를 돌려줍니다. 재생이 어긋나면 단계 실패가 아니라 실행 전체의 `ResumeError`로 올려, 틀리게 끝나는 경우를 없앱니다. 모델 호출 없는 검사 실행은 유지합니다 | 실험 2: 병렬 기록 182개가 모두 맞게 이어짐. 끝난 단계의 선행은 모두 끝난 단계라 재사용 단계의 입력은 원래와 같음(`run.ts:173,225`) |
| Q2 | **다시 돌리면 새 실행 기록**을 만듭니다. `resumed_from`으로 원래 실행을 가리키고, 다시 돈 노드의 시도 번호는 원래 기록에 이어서 셉니다 | 원래 기록과 결과 파일을 덮지 않음(기획 "Retry와 Partial Re-run은 기존 실행 기록을 덮어쓰지 않는다"). 지금 이어하기와 같은 방식이라 Rust·화면은 실행 폴더가 하나 더 생길 뿐 읽는 방식이 같음 |
| Q3 | **다시 돌리기는 사용자만 시작합니다.** 자동은 지금의 429·5xx 재시도(같은 실행 안)뿐입니다 | Live는 호출마다 사용량이 듦. 실패 원인 대부분(키·잔액·입력 크기)은 사용자가 고쳐야 함 |
| Q4 | **앱이 꺼져 `running`으로 남은 실행**은 앱이 "중단됨"으로 보이고, 사용자가 이어하기를 고릅니다. 호스트는 원래 프로세스가 끝났음을 확인한 뒤 `recoverInterrupted: true`를 보내고, Runtime은 이 표시가 없는 `running` 기록을 거부합니다 | Runtime은 다른 프로세스의 생존을 확인할 수 없음. `workflow/`의 `run.resume`과 같은 규칙(계약 3.4). 기획 FR-ERR-05 |
| Q5 | **"이 단계부터 다시"를 이번 묶음에 넣습니다.** 이어하기 다음 PR로 합니다. 고른 노드와 그 후손을 무효화하고, 나머지 완료 노드는 재사용합니다 | 엔진 동작이 이어하기와 같음(재사용 집합 + 다시 돌릴 집합). 기획 FR-RERUN-02의 영향 범위 조회도 함께 생김 |
| Q6 | **확보된 결과로 계속**은 계획에 '일부 입력 허용' 표시(`task.partial_input`)가 있는 단계에서만, 실패로 끝난 실행에서 사용자가 고를 때만 합니다 | 기획 그대로(Fan-in은 기본적으로 모든 선행이 성공해야 함). 실행 도중 사람을 기다리는 상태는 실행 상태 6개에 없고, 300초 제한·한 번 실행 구조와 얽힘. 실패로 끝낸 뒤 새 실행으로 고르면 지금 구조로 됨 |
| Q7 | **최종 검토도 일부 입력을 받을 수 있게 합니다.** 검토 프롬프트에 빠진 갈래와 이유를 알리고, 결과에 부분 결과 표시를 남깁니다 | 검토는 모든 갈래의 후손이라, 검토가 허용하지 않으면 "계속"이 거의 늘 불가능 |
| Q8 | **단계별 제한 시간은 지금 그대로**(요청당 60초, 전체 300초)입니다. 단계가 여러 번 호출하게 될 때(도구 반복) 엔진 안에 넣고, 코드는 `STEP_TIMEOUT`(`workflow/`와 같은 이름)으로 합니다 | 지금 단계 = 호출 하나(1.5). 감싸개 방식은 오류를 잘못 남김(실험 3) |
| Q9 | **자동 재시도는 기획대로** 최대 2회, 서버가 알려 준 대기 시간(`Retry-After`)으로 맞춥니다. KAN-17이 Provider 오류에 대기 시간을 담아 줄 때 맞춥니다 | 기획 "기본 자동 Retry 최대 2회, Retry-After 우선". 지금은 1회·1초 고정(`run.ts:56`) |
| Q10 | **Runtime은 두 길을 모두 엽니다.** `agent_task`(한 번 실행, `desktop-cli`)와 상주 sidecar(`task.resume`) 둘이 같은 함수를 씁니다. 화면 연결은 KAN-19 진행에 맞춥니다 | 화면이 붙는 시점이 KAN-19 일정에 달려 있음. Runtime 쪽은 요청 종류 하나 추가로 두 길이 열림 |

### 3.1 다시 돌리기의 세 범위

실패 격리 때문에 실패한 단계의 후손은 `blocked`로, 시작하지 않은 채 남습니다. 그래서 "실패한 단계만 다시"는 곧 이어하기입니다. 엔진 동작 하나로 세 범위를 만듭니다.

| 기획 범위 | 재사용 | 다시 도는 것 |
| --- | --- | --- |
| 이 단계(실패·취소한 단계) = 이어하기 | 원래 완료 노드 전부 | 끝나지 않은 노드 전부(실패·차단·취소·미실행·중단) |
| 이 단계부터(완료한 단계 포함) | 원래 완료 노드 중 고른 노드의 후손이 아닌 것 | 고른 노드와 그 후손, 끝나지 않은 노드 |
| 전체 | 없음 | 전부(지금의 `task.run`) |

- 실행 중이던 단계(중단·취소)는 끝나지 않은 것으로 보고 새 시도로 처음부터 다시 돕니다. 그 단계의 출력은 `steps`에 없기 때문입니다(`run.ts:262,274`).
- 지금 앱 경로의 단계는 텍스트 모델 호출뿐이라 다시 돌려도 바깥에 남는 효과가 없습니다.
- 이어하기와 "이 단계부터"는 언제나 원래 기록의 스냅샷(계획·입력)으로 돕니다. 계획이나 입력을 바꾼 뒤 결과를 재사용하는 것(노드별 동일성 판정)은 이 설계에 넣지 않습니다.

### 3.2 확보된 결과로 계속할 때의 동작

- 새 실행에서 사용자가 뺀 실패 노드는 다시 돌지 않고 `skipped`가 됩니다.
- 그 노드의 출력을 받는 단계 중 `partial_input: true`인 단계는 빠진 포트를 비운 채 돕니다.
  - 지금은 필수 포트가 비면 `MISSING_STEP_INPUT`입니다(`run.ts:225`). 이 경우에만 그 검사를 풉니다.
- 허용하지 않은 단계는 계속 `blocked`입니다. 그 뒤 단계 중 일부 입력을 허용하고 작업 단계 입력이 하나라도 남은 단계는 막힌 단계의 포트도 비운 채 돕니다. 그 밖의 후손은 `blocked`입니다(총괄 결정 2026-12-18).
- 최종 검토가 일부 입력으로 돌면:
  - 프롬프트에 빠진 갈래와 이유를 넣습니다.
  - 자동 수정 대상(`writerIds`, `src/execution/node-runs.ts:58-64`)에서 빠진 노드를 뺍니다.
  - 기록에 `partial`을 남깁니다.
- 계획 형식: `task.partial_input: boolean`(기본 `false`).
  - `task`·노드 객체는 `.strict()`라(`src/generator/schema.ts:14-24,31-34`) 스키마·생성 프롬프트·계획 검사·미리보기 문구를 함께 바꿔야 합니다.
  - 선행 작업 단계가 둘 이상인 단계에만 허용합니다.
  - 표시가 없는 옛 계획은 `false`로 봅니다.

## 4. 형식에 더할 것

모두 선택 필드·새 값·새 메서드입니다. 있는 필드의 뜻은 바꾸지 않습니다(protocol v1).

### 4.1 `execution.json`

| 필드 | 뜻 |
| --- | --- |
| `resumed_from` · `reused_steps` | (기존, 뜻 그대로) 원래 실행 ID, 재사용한 완료 시도 수 |
| `resume` *(신규)* | `{ kind: 'resume' \| 'from_step' \| 'partial', from?: string[], excluded?: string[], recovered_interrupted?: true }`. 어떤 선택으로 만든 실행인지 |
| `partial` *(신규)* | `{ excluded: string[] }`. 확보된 결과로 끝난 실행. 결과 화면·보고서가 부분 결과로 표시할 근거 |
| `node_runs[].reused_from` *(신규)* | `{ run_id, step_index }`. 재사용한 결과의 출처(원래 실행과 그 `steps` 위치). 기획 `reused_from_node_run_id` |
| `node_runs[].attempts[].cause` | 새 값 `reused`. 재사용한 노드는 `{cause: 'reused', status: 'completed', step_index}` 시도 하나를 가짐. 그래서 "`steps`의 모든 항목은 어떤 시도의 `step_index`와 이어진다"는 규칙이 유지됨 |
| `node_runs[].attempts[].sequence` | 다시 돈 노드는 원래 기록의 마지막 번호 다음부터 셈. 뜻(그 노드의 시도 번호, 실패 포함)은 같고, 세는 범위가 이어진 실행 사슬로 넓어짐 |
| `node_runs[].skip_reason` *(신규)* | `excluded`: 확보된 결과로 계속에서 사용자가 뺀 노드(`status: skipped`) |

- `steps`는 지금처럼 완료 시도만 담고, 재사용한 결과도 새 기록의 `steps`에 들어갑니다. Rust `workspace_query`(`apps/desktop/src-tauri/src/workspace/mod.rs:152-168`)와 `report.ts`는 바꿀 것이 없습니다.
- `attempts`는 Rust 구조체에 없어 Runtime만 읽습니다.

### 4.2 이벤트 `step.status`

- 이어한 실행의 이벤트는 새 `runId`로 오고, `sequence`는 1부터 셉니다(지금 규칙).
- 재사용한 노드에는 첫 저장 뒤 `Completed` + 새 필드 `reused: true`를 보냅니다.
  - `reason`에 넣지 않는 이유: 계약이 `reason`을 "`Skipped`의 사유"로 정하고 있어 뜻을 바꾸지 않기 위해서입니다.
- 사용자가 뺀 노드에는 `Skipped` + `reason: "excluded"`(새 값)를 보냅니다.

### 4.3 sidecar 메서드와 한 번 실행 경로

| 메서드 | params | 응답 |
| --- | --- | --- |
| `task.resume` *(신규, 실행 메서드)* | `taskId`, `runId`, 선택 `from: string[]`(이 단계부터), `exclude: string[]`(확보된 결과로 계속), `recoverInterrupted: boolean` | `task.run`과 같은 `data`(새 `runId`). 실행 중이면 `BUSY`, 취소는 `run.cancel` |
| `task.resumePlan` *(신규, 조회)* | `taskId`, `runId`, 선택 `from`·`exclude` | `{ reuse: string[], rerun: string[], blocked: string[], canExclude: {node, ok, reason?}[] }`. 모델 호출 없음. 화면이 실행 전에 영향 범위를 보이는 데 씀 |

- 거부: 이어할 수 없는 기록은 `OPERATION_FAILED`(문구는 지금 `ResumeError`의 것)입니다. 계획이 없으면 `TASK_NOT_FOUND`, 실행 기록이 없으면 새 코드 `RUN_NOT_FOUND`입니다.
- `workflow/`의 `run.resume`·`run.rerun` 이름은 쓰지 않습니다. 다른 엔진·다른 기록이라, 같은 이름에 다른 뜻을 얹지 않기 위해서입니다.
- 한 번 실행 경로: `desktopTask` 요청에 `action: 'resume'`(params는 `task.resume`과 같음)을 더합니다. 화면이 이 길을 쓰려면 Rust `validate_reply`(`agent_task.rs:149-165`)에 `resume` 갈래가 필요합니다(dev-desktop).

## 5. 구현 순서

작업 하나에 PR 하나입니다. 분량은 테스트를 뺀 코드 줄 수 추정입니다. 각 Runtime PR은 계약 문서 개정을 먼저 담습니다.

| # | 제목(초안) | 담당 | 선행 | 닿는 팀원 영역 |
| --- | --- | --- | --- | --- |
| R1 | 노드 ID 기준 이어하기와 틀리게 끝나는 경우 제거 | dev-runtime | 없음 | 없음(CLI·사용자 수정만 바뀜) |
| R2 | `task.resume`·`task.resumePlan`과 한 번 실행 `resume` | dev-runtime | R1 | 코어 KAN-19·20(새 메서드·이벤트 필드) |
| R3 | 이 단계부터 다시 | dev-runtime | R2 | 프런트(영향 범위 표시) |
| A1 | 계획 형식의 일부 입력 허용 표시 | dev-ai | 없음(R4 앞) | 생성 프롬프트·계획 검사·미리보기 |
| R4 | 확보된 결과로 계속 | dev-runtime | R2, A1 | 프런트(부분 결과 표시) |
| C1 | 중단된 실행 식별과 이어하기 확인 | 코어(KAN-19 담당) | R2 | Rust·상주 sidecar |
| D1 | 화면에서 이어하기 부르기 | dev-desktop | R2(R3·R4가 있으면 함께) | Rust `agent_task`, 화면 |
| F1 | 재사용·부분 결과·중단됨 표시 | 프런트(KAN-25 담당), 문구는 디자인 | R2 | UI 설계 명세(KAN-31) |
| A2 | 자동 재시도 2회와 서버 대기 시간 | dev-ai(KAN-17) → dev-runtime | KAN-17 | Provider 오류 분류 |

단계별 제한 시간(Q8)은 작업을 만들지 않습니다. 단계가 여러 번 호출하게 되는 작업(도구 반복)에 "엔진 단계 제한, `STEP_TIMEOUT`"을 완료 조건으로 넣습니다.

### 완료 조건 초안

**R1 노드 ID 기준 이어하기** (분량 80~120줄)
- [ ] `resume.ts` 재생을 노드별 줄로 바꾼다. 재생 불일치는 `ResumeError`로 실행 전체를 멈추고, 단계 실패로 기록하지 않는다
- [ ] 새 기록에 `node_runs[].reused_from`, 재사용 시도 `cause: reused`, 다시 돈 노드의 이어 세는 `sequence`를 남긴다
- [ ] 무작위 DAG 속성 테스트(원래 실행 → 이어하기, 실패·취소·자동 수정 섞음): 끝난 단계를 다시 부르지 않음, 재사용 출력이 같음, 남는 저장 결과 없음, 시도 번호가 이어짐, 끝까지 감
- [ ] 지금 틀리게 끝나는 기록 유형을 고정 예시로 두고, 바뀐 코드가 완료하거나 `ResumeError`로 막음을 확인한다
- [ ] 병렬 `needs_review` 기록의 사용자 수정이 완료 순서와 상관없이 된다
- [ ] 순차 계획의 이어하기·사용자 수정 결과가 지금과 같다(같은 입력으로 나란히 비교)

**R2 `task.resume`·`task.resumePlan`** (120~180줄)
- [ ] 계약 문서 개정: 3.10 필드, 4.4 `reused`·`excluded`, 새 메서드 절, 5장 `RUN_NOT_FOUND`
- [ ] sidecar `task.resume`·`task.resumePlan`, `desktopTask` `action: 'resume'`이 같은 함수를 쓴다. 응답은 `task.run`과 같은 필드이고, 화면 `validateRun`을 고치지 않고 통과한다
- [ ] `running` 기록은 `recoverInterrupted: true` 없이는 거부한다
- [ ] 재사용 노드에 `Completed` + `reused: true` 이벤트를 보낸다
- [ ] Demo 고정 응답으로 `task.run`(실패) → `task.resumePlan` → `task.resume`을 sidecar 끝까지 확인한다. 저장 N번째 뒤 예외로 "프로세스 죽음"을 흉내 내 `running` 기록 이어하기를 확인한다

**R3 이 단계부터 다시** (60~100줄)
- [ ] `from`의 노드와 그 후손만 다시 돌고 나머지 완료 노드는 재사용한다(`resume.kind: from_step`)
- [ ] `task.resumePlan`이 다시 돌 노드를 실행 전에 돌려준다
- [ ] 완료된 실행에서 중간 노드를 골랐을 때 다른 갈래가 재사용됨을 테스트한다

**A1 일부 입력 허용 표시** (dev-ai 추정)
- [ ] `task.partial_input: boolean`(기본 false)을 스키마·생성 프롬프트에 더한다
- [ ] 계획 검사: 선행 작업 단계가 둘 이상인 단계에만 허용한다. 최종 검토도 허용한다
- [ ] 미리보기에 일부 입력 허용 단계를 표시하고, 표시가 없는 옛 계획이 그대로 통과함을 확인한다

**R4 확보된 결과로 계속** (100~150줄)
- [ ] `exclude`로 뺀 노드는 `skipped`·`skip_reason: excluded`, 이벤트는 `Skipped` + `reason: "excluded"`
- [ ] `partial_input` 단계는 빠진 포트를 비운 채 돌고, 허용하지 않은 단계는 `blocked`로 남는다
- [ ] 최종 검토 프롬프트에 빠진 갈래와 이유를 넣고, 자동 수정 대상에서 뺀 노드를 제외하며, 기록에 `partial`을 남긴다
- [ ] `task.resumePlan`의 `canExclude`가 고를 수 있는지와 막히는 이유를 돌려준다

**C1 중단된 실행 식별** (코어)
- [ ] 앱(또는 상주 sidecar) 시작 때 `status: running`으로 남은 실행 기록을 찾아 "중단됨"으로 구분한다
- [ ] 원래 프로세스가 끝났음을 확인한 경우에만 `recoverInterrupted: true`로 이어하기를 보낸다
- [ ] 같은 원래 실행을 동시에 두 번 잇지 않게 막는다

**D1 화면에서 이어하기 부르기** (dev-desktop)
- [ ] `agent_task`에 `resume` 갈래(요청·응답 검사)를 더하거나, KAN-19·20 뒤 상주 sidecar의 `task.resume`을 부른다(KAN-19 진행에 맞춤)
- [ ] 실패·취소·중단된 실행에서 이어하기를 부르고, 새 실행 화면으로 이어진다

**F1 표시** (프런트·디자인)
- [ ] UI 설계 명세에 "재사용됨"·"부분 결과"·"중단됨" 문구와 상태 모양을 더한다(조작·흐름은 정하지 않음)
- [ ] 단계 카드가 `reused` 이벤트와 기록의 `reused_from`을 완료로 보이고, 결과 화면이 `partial`을 표시한다

**A2 자동 재시도 2회와 서버 대기 시간**
- [ ] Provider 오류가 서버가 알려 준 대기 시간을 담는다(KAN-17)
- [ ] 실행 엔진이 429·5xx를 최대 2회 다시 시도하고, 대기 시간이 있으면 그 값, 없으면 지수 백오프로 기다린다. 시도마다 `cause: retry`

### 검증 방법

- Demo 고정 응답만 씁니다(Live 없음).
- 순서는 `setImmediate` 횟수나 테스트가 여는 문으로 정하고, 시간에 기대지 않습니다.
- 무작위 DAG 속성 테스트는 KAN-40의 `tests/parallel-run.test.ts` 생성기를 넓힙니다.

## 6. 팀원 작업에 주는 영향

| 작업 | 맞출 것 |
| --- | --- |
| 코어 KAN-19 상주 sidecar | `running`으로 남은 기록 처리(C1), `ready.methods`에 `task.resume`·`task.resumePlan` |
| 코어 KAN-20 이벤트 전달 | 새 필드 `reused`, 새 `reason: "excluded"`. 모르는 필드는 그대로 넘기면 됨 |
| 코어 KAN-21 Rust SQLite | 저장 계약 초안에 기획 열 `runs.parent_run_id`, `node_runs.reused_from_node_run_id`, `attempts.sequence`를 넣어 두면, 옮길 때 `resumed_from`·`reused_from`·이어 세는 `sequence`가 그대로 들어감 |
| 프런트 KAN-25 | F1. UX(버튼·흐름)는 보류 중이므로 정보와 상태 표시만 |
| dev-ai | A1, KAN-17(A2) |
| dev-desktop | D1 |

## 7. 기획(GitBook)과 다른 점

| 항목 | 기획 | 이 설계 |
| --- | --- | --- |
| 사용자 Retry | 같은 NodeRun에 새 Attempt | 새 Run(`resumed_from`) + 시도 번호를 이어 셈. 원래 기록을 덮지 않기 위해 |
| Resume | Checkpoint 기준으로 이어서 실행. 새 Run인지는 적혀 있지 않음 | 새 Run |
| Partial Re-run | 새 Run + `parent_run_id` + `reused_from_node_run_id` | 같은 모양. 이름은 `resumed_from`·`node_runs[].reused_from` |
| Partial Input 선택 | 실패 시 사용자가 Retry / 확보된 결과로 계속 / Workflow 수정 중 선택 | 같음. 선택은 실행 도중 대기가 아니라 실패로 끝난 뒤 새 실행으로 |
| Pause(FR-ERR-04) | 일시 정지·재개 | 범위 밖. 취소 + 이어하기로 대신 |
| Checkpoint 저장 | Run Snapshot과 분리, Rust SQLite가 소유 | 지금처럼 `execution.json`이 둘을 겸함. KAN-21 뒤 옮김 |
| Timeout | 고급 제어의 사용자 설정 | 지금 값 유지(Q8) |
| Mutating Action | 결과가 불확실하면 자동 재실행 안 함 | 앱 경로에 아직 없음. 도구 단계가 들어오면 이어하기 때 사용자 확인 필요 |

## 8. 확인하지 못한 것

- Live 단계 시간. 전체 300초가 실제 계획에서 얼마나 자주 걸리는지 모릅니다.
  - 순차 5단계 예시 계획이 단계마다 60초를 다 쓰면 300초에 닿는다는 것은 계산일 뿐입니다.
- 실제 프로세스 강제 종료 뒤의 파일 상태. `atomicWrite`라 마지막 저장 파일이 온전하다는 것은 코드로만 봤습니다(`src/execution/store.ts`).
- 옛 스냅샷이 지금 계획 검사(KAN-39 규칙)에 막히는 경우가 얼마나 되는지.
- 노드 ID 기준 시험판은 재사용 규칙만 확인했습니다. 재생 불일치를 실행 전체 오류로 올리는 부분과 4장의 기록 필드는 만들지 않았습니다(R1에서 확인).

## 9. 열린 문제

- **도구 단계와 이어하기**: 바깥에 효과를 남기는 도구 단계가 앱 경로에 들어오면, 실행 중 끊긴 그 단계를 자동으로 다시 돌리면 안 됩니다. 도구 단계 도입 작업에서 정합니다.
- **화면의 시도 이력**: 한 노드의 이력이 `resumed_from` 사슬의 여러 실행에 나뉩니다. 이어서 보일지는 KAN-25·KAN-31에서 정합니다.

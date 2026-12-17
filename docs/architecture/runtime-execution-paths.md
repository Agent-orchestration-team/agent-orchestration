# Runtime 실행 경로 비교와 통합 방안

Jira KAN-27 · GitHub #63. Runtime에는 계획을 실행하는 경로가 두 개 있습니다. 이 문서는 두 경로를 비교하고, 하나로 합치는 방안을 선택지와 권장안으로 냅니다. **총괄 결정(2026-12-17): B안으로 KAN-28을 하고 KAN-29에서 C안으로 넘어간다.** 이 결정에 맞춰 KAN-28(앱 계획을 sidecar로 실행)과 KAN-29(병렬 실행, Run·NodeRun·Attempt)의 완료 조건을 정합니다.

- 경로는 모두 `packages/agent-runtime/` 기준이고, 줄 번호는 이 문서를 쓴 시점의 `develop` 기준입니다.
- **사실**에는 파일과 줄 위치를 붙였습니다. "추정", "권장", "예상"이라고 적은 문장은 코드로 확인하지 않은 판단입니다.
- Sidecar 규격(protocol v1)은 [Runtime Sidecar 계약](runtime-sidecar-contract.md)에 있습니다.

## 1. 두 경로

| | 앱 경로(지금 화면이 쓰는 길) | Sidecar 경로 |
| --- | --- | --- |
| 호출 | Rust `agent_task`가 요청마다 Node 프로세스를 새로 띄워 JSON 하나를 주고받음(`apps/desktop/src-tauri/src/agent_task.rs:19-44`) | 한 번 띄운 Node 프로세스와 JSON 한 줄씩 계속 주고받음(`src/ipc/sidecar.ts`, `src/ipc/serve.ts`) |
| 진입점 | `src/task/desktop-cli.ts` → `src/task/desktop.ts` | `src/ipc/sidecar.ts` → `src/ipc/service.ts` |
| 계획 | `src/generator/`가 요청에서 계획 초안(노드·포트·연결)을 만듦(`src/task/session.ts:6-8`) | 계획을 만들지 않음. 호출자가 `WorkflowSchema`를 넘김(`src/ipc/protocol.ts:11-14`) |
| 실행 | `src/execution/run.ts`의 `executeDraft` | `src/workflow/runner.ts` + `src/workflow/compiler.ts`(LangGraph `StateGraph`) |
| 앱에서 쓰는지 | 씀 | 안 씀. Rust에 sidecar를 띄우는 코드가 없음(`agent_task.rs:37-39`는 `desktop-cli.ts`만 실행) |

## 2. 비교

### 2.1 Workflow 형식

| 항목 | 앱 경로: 계획 초안(`DraftResponseSchema`) | Sidecar 경로: `WorkflowSchema` v1 |
| --- | --- | --- |
| 정의 위치 | `src/generator/schema.ts:25-37` | `src/workflow/schema.ts:4-16` |
| 버전 | `schema_version: "0.1"` | `schemaVersion: 1` |
| 구조 | `nodes[]`(input 1·work_step·output 1, 4~30개) + `edges[]`(포트끼리 연결, 최대 200개) | 순서 있는 `steps[]`(1~10개). 연결 정보 없음 |
| 단계 입출력 | 노드마다 `input_ports`·`output_ports`(`name`·`type`·`description`·`required`·`fields`). 값은 연결된 포트로만 전달(`src/execution/run.ts:73-78`) | 포트 없음. 앞 단계 결과 전체를 다음 단계에 넘김(`src/workflow/compiler.ts:40`, `src/workflow/executors.ts:14`) |
| 단계 지시 | `task`: `kind`(`work`·`final_review`)·`purpose`·`instructions`·`completion_criteria`·`requirement_refs`·`prerequisites`·`required_tools` 등(`src/generator/schema.ts:14-24`) | `agent`(`planner`·`writer`·`reviewer`)의 고정 지시문(`src/agents.ts`) + 목표 문장 |
| 모델 선택 | 실행 전체에 공급자 하나(`WORKFLOW_PROVIDER`, `src/task/desktop.ts:33-38`) | 단계마다 `provider`(`openai`·`gemini`·`claude`) |
| 요청·목표 길이 | 요청 최대 20,000자(`src/generator/schema.ts:41`) | `goal` 최대 5,000자(`src/ipc/protocol.ts:12`) |
| 그래프 제약 | 실행 순서가 하나로 정해지는 순차 그래프만 통과(`src/generator/validate.ts:109` `NON_SEQUENTIAL_GRAPH`), 최종 검토 1개 필수(`:112`) | 순차만(`src/workflow/compiler.ts:12`) |

### 2.2 실행 방식

| 항목 | 앱 경로 | Sidecar 경로 |
| --- | --- | --- |
| 순서 결정 | 선행 노드가 모두 끝난 노드를 하나씩 고름(`src/execution/run.ts:67-71`). 검증에서 순차만 허용하므로 결과적으로 순차 | 정의 순서대로 노드를 이음(`src/workflow/compiler.ts:64-67`) |
| 모델 호출 | 노드마다 지시·입력·출력 형식을 담은 JSON 프롬프트 1회, 구조화 출력(`src/execution/run.ts:95-113`) | Agent 실행 1회 또는 도구 루프(`src/workflow/executors.ts:11-21`) |
| 결과 검증 | 출력 포트별 문자열, 최종 검토는 `pass`·`needs_revision` 판정(`src/execution/run.ts:80-83,118`) | 비어 있지 않은 텍스트(`src/workflow/compiler.ts:43`) |
| 문맥 한도 | 단계 프롬프트 40,000자, 넘으면 `CONTEXT_LIMIT`(`src/execution/run.ts:14,109`) | 단계 프롬프트 10,000자(`src/workflow/executors.ts:16`) |
| 실행 전 검사 | 준비 검사(텍스트 포트만, 도구·사람 작업 불가, 필수 입력)(`src/execution/run.ts:53-59`, `src/execution/readiness.ts`) | Live 공급자 설정 검사(`src/workflow/executors.ts:6-10`) |
| 제한 시간 | 전체 300초(`src/task/desktop.ts:42`), Rust 345초 뒤 강제 종료(`agent_task.rs:40,83`) | 단계별 선택 `timeoutMs`(`src/workflow/step-execution.ts`). 전체 제한 없음 |
| 진행 알림 | 없음. 끝난 뒤 한 번 응답 | `step.status` 이벤트(`src/ipc/service.ts:31`) |
| Demo | 고정 계획 + 고정 단계 응답(`src/task/desktop.ts:20-32,68-71`) | 고정 단계 응답(`src/workflow/executors.ts:22-29`) |

### 2.3 저장소

| 항목 | 앱 경로 | Sidecar 경로 |
| --- | --- | --- |
| 위치 | OS 앱 데이터 폴더의 `desktop-tasks/`(Rust가 `AGENT_DESKTOP_TASKS_DIR`로 전달, `agent_task.rs:24,33`) | SQLite 파일(`AGENT_RUNTIME_DB` 또는 `.local/agent-runtime.sqlite`, `src/ipc/sidecar.ts:12`) |
| 구조 | `<taskId>/record.json`·`session.json`·`plan.md`, `<taskId>/runs/<runId>/execution.json`·`answer.md`·`draft.md`·`review.md`(`src/task/desktop.ts:46-50,73-84`) | `workflow_runs(run_id, updated_at, record)` 한 테이블에 실행 기록 JSON(`src/workflow/sqlite-store.ts:17-19`) |
| 실행 기록 형식 | `ExecutionRecord`: `status`는 `checked`·`running`·`completed`·`needs_review`·`failed`·`cancelled`, `steps[]`는 시도마다 한 줄(`attempt`·`node_id`·`outputs`·`verdict`·`issues`)(`src/execution/run.ts:20-34`) | `WorkflowRun`: `status`는 `Running`·`Completed`·`Failed`·`Attention`·`Cancelled`, `steps[]`는 단계마다 한 줄(`src/workflow/records.ts:7-25`) |
| 쓰기 | 임시 파일에 쓴 뒤 rename(`src/execution/store.ts:9-27`), 노드마다 체크포인트(`src/execution/run.ts:38-41`) | 단계 상태가 바뀔 때마다 한 행 갱신(`src/workflow/runner.ts:97-111`) |
| 화면 조회 | `workspace_query`가 이 파일들을 읽음(`apps/desktop/src-tauri/src/workspace/mod.rs:264,332-345,370`) | 화면에서 읽는 길 없음 |

### 2.4 지원 기능

| 기능 | 앱 경로 | Sidecar 경로 |
| --- | --- | --- |
| 검토·자동 수정 | 있음. 최종 검토가 `needs_revision`이면 작성 노드부터 다시 돌림(기본 2회), 넘으면 `needs_review`(`src/execution/run.ts:123-134`) | 없음. `reviewer`는 의견만 냄 |
| 사용자 수정 지시 | 엔진에 있음(`src/execution/revise.ts`), **앱에는 연결 안 됨**(CLI `src/execution/cli.ts:53`만) | 없음 |
| 이어하기 | 엔진에 있음(`src/execution/resume.ts`), **앱에는 연결 안 됨**(CLI만) | `run.resume`(`src/workflow/runner.ts:18-38`) |
| 부분 재실행 | 없음 | `run.rerun`(`src/workflow/runner.ts:40-63`) |
| 승인 게이트 | 없음. 계획 전체를 실행 전 확인 창에서 한 번 승인(화면 동작) | 단계별 `reviewBefore` + `run.approve`(`src/workflow/runner.ts:65-85`) |
| 실행 중 취소 | 없음(시간 초과만) | `run.cancel`(`src/ipc/service.ts:32-37`) |
| 도구 사용 | 없음(준비 검사에서 막음, `src/execution/readiness.ts:16`) | `steps[].tools`로 도구 루프(`src/workflow/executors.ts:17`) |
| 입력 자료 | 입력 포트별 텍스트(최대 20,000자) | 없음(목표 문장만) |

**정리(사실)**: 앱 경로는 계획의 품질(포트로 나눈 입력, 단계별 지시, 검토·자동 수정, 큰 입력)을 갖고 있고, sidecar 경로는 실행 제어(진행 이벤트, 취소, 이어하기, 재실행, 승인)를 갖고 있습니다. 서로 상대가 가진 것을 갖고 있지 않습니다.

## 3. 통합 방안

### 3.1 지켜야 할 것

1. 지금 앱 연결이 깨지지 않습니다. `agent_task`(plan·run)의 응답 형식과 화면 검증(`apps/desktop/src/domain/plan.ts`, `run.ts`)이 그대로 동작합니다.
2. 이미 저장된 `desktop-tasks` 기록을 계속 읽습니다(`workspace_query`).
3. 코어와 프런트는 sidecar protocol v1에 맞춰 만들고 있으므로, 통로는 protocol v1을 유지합니다(총괄 결정 2026-12-17). 바꿔야 하면 메서드를 더하는 방식으로 합니다. 0.10.0~0.12.0에 `run.resume`·`run.rerun`·`run.approve`·`run.cancel`을 버전 그대로 더했고, 호스트는 `ready.methods`로 확인합니다(`packages/agent-runtime/docs/ipc-contract.md`).
4. 기획의 방향(노드·포트·연결 그래프, 병렬 실행, Run·NodeRun·Attempt)에서 멀어지지 않습니다.

### 3.2 선택지

#### A. `WorkflowSchema`를 기준으로 삼기(앱 계획을 변환)

앱이 만든 계획 초안을 `WorkflowSchema` v1로 바꿔 지금의 `run.start`로 실행합니다.

- 옮기는 순서: ① 변환기(노드 → 단계, `task` → agent·목표) ② Rust가 sidecar로 `run.start` ③ 화면 결과를 `WorkflowRun`에서 만듦.
- 앱 연결 응답: run 결과의 모양이 `WorkflowRun`으로 바뀝니다. 지금의 `agent_task(run)` 응답(`taskId`·`runId`·`markdown`·`draft`·`review`·`artifacts`·`issues`)을 다시 만들어야 합니다.
- 기존 기록: 새 실행은 SQLite에 쌓여 `workspace_query`에 보이지 않습니다. 이전 `desktop-tasks` 실행은 이어하기·재실행할 수 없습니다.
- 잃는 것(사실 기반 판단): 포트별 입력, 단계별 지시(`instructions`·`completion_criteria`), 검토·자동 수정, 20,000자 요청(목표는 5,000자), 40,000자 단계 문맥(10,000자). `WorkflowSchema`에 이것들을 담을 필드가 없습니다(`src/workflow/schema.ts:4-16`).
- 비용: 작음(예상). 다만 앱의 실행 품질이 떨어집니다.

#### B. 앱 실행 엔진을 기준으로 삼고 sidecar 통로에 올리기

`executeDraft`(앱 경로)를 그대로 쓰고, sidecar 프로세스가 앱 계획 실행 요청도 받게 합니다. 저장소는 `desktop-tasks` 파일 그대로입니다.

- 옮기는 순서:
  1. protocol v1에 앱 계획 실행 메서드를 더합니다(예: `task.run`, params는 지금 `desktop-cli`의 `{taskId, inputs}`). `ready.methods`에 넣습니다.
  2. `executeDraft`의 체크포인트(`src/execution/run.ts:38-41`, 노드 시작과 끝에서 호출)를 `step.status` 이벤트로 바꿔 보냅니다. `stepId`는 계획의 `node.id`입니다.
  3. `run.cancel`이 이 실행에도 듣도록 `AbortSignal`을 연결합니다(`executeDraft`는 이미 `signal`을 받음, `:36,68`).
  4. 응답 data는 지금 `desktop-cli` run 응답과 같은 필드로 보냅니다. 화면의 `validateRun`을 그대로 씁니다.
  5. 뒤이어 `resume.ts`·`revise.ts`를 같은 통로로 노출합니다(엔진은 이미 있음).
- 앱 연결 응답: 형식을 바꾸지 않습니다. `agent_task(plan)`은 그대로 두고, run은 sidecar로 옮겨도 같은 응답을 돌려줄 수 있습니다.
- 기존 기록: 저장 구조가 같아 그대로 읽고, 이전 실행도 이어하기 대상이 될 수 있습니다.
- 남는 문제: `workflow/`(sidecar의 지금 실행 엔진)와 실행 엔진 두 벌이 당분간 같이 있습니다. 상태 이름이 다릅니다(`needs_review`·`running` 등 소문자 실행 상태와, 단계 이벤트 `Running`·`Completed`). 검토·자동 수정 때 같은 노드에 `Running`이 다시 오는 것을 화면이 받아야 합니다. 병렬 실행(KAN-29)은 `executeDraft`를 고쳐야 합니다.
- 비용: 중간(예상).

#### C. 형식을 새로 하나로 합치기(Canonical Workflow)

기획의 Canonical Workflow처럼 노드·포트·연결 그래프를 단일 형식으로 정하고(계획 초안을 바탕으로 `WorkflowSchema` v2), LangGraph 컴파일러(`src/workflow/compiler.ts`)가 이 그래프를 병렬로 실행하게 고치며, Run·NodeRun·Attempt 기록을 새로 만듭니다.

- 옮기는 순서: ① 형식 v2 ② 그래프 컴파일러(병렬·Fan-in) ③ 기록 모델과 저장(Rust 소유 여부 결정 포함) ④ 앱 경로 교체 ⑤ 이전 형식 읽기 유지.
- 앱 연결 응답: 새 기록에서 지금 응답을 만들어야 합니다.
- 기존 기록: `ExecutionRecord`와 `WorkflowRun` v1을 읽는 길을 따로 남겨야 합니다.
- 비용: 큼(예상). KAN-28과 KAN-29를 한꺼번에 하는 것과 같습니다.

### 3.3 권장안: B를 먼저, C를 목표로

**총괄 결정(2026-12-17): B안으로 KAN-28을 하고 KAN-29에서 C안으로 넘어간다.** 아래 권장안이 그대로 채택되었습니다.

**권장: 형식은 앱 계획(노드·포트·연결)을 기준으로 하고, 통로는 sidecar protocol v1을 기준으로 합니다.** KAN-28은 B로 하고, KAN-29에서 C로 넘어갑니다.

이유:

- 앱 계획 형식이 기획의 Canonical Workflow(노드·포트·연결)에 가깝습니다. `WorkflowSchema` v1에는 연결이 없어 병렬(FR-RUN-03)을 표현할 수 없습니다(`src/workflow/schema.ts:8-15`). A로 가면 KAN-29에서 형식을 다시 바꿔야 합니다(판단).
- B는 지켜야 할 것 1·2·3을 모두 지킵니다. 응답 형식도 저장 구조도 바뀌지 않고, protocol은 메서드를 더하는 방식으로 v1을 유지합니다.
- B만으로 코어(KAN-19·20)와 프런트(KAN-25)가 기다리는 진행 이벤트와 취소가 앱 계획에도 생깁니다.
- sidecar의 이어하기·재실행·승인 규칙(새 실행 기록과 `parentRunId`, 상태 검사)은 KAN-29의 기록 모델을 설계할 때 그대로 가져갈 수 있습니다(판단).

결정된 안의 옮기는 순서:

| 순서 | 작업 | 이슈 | 형식·기록 영향 |
| --- | --- | --- | --- |
| 1 | 이 문서와 계약 문서 확정, 총괄이 안을 고름(2026-12-17 B→C로 결정) | KAN-27 | 없음 |
| 2 | sidecar에 앱 계획 실행 메서드 추가, 노드 체크포인트 → `step.status`, `run.cancel` 연결 | KAN-28 | protocol v1에 메서드 하나 추가. 응답·저장 구조 그대로 |
| 3 | Rust가 sidecar를 상주시켜 2를 호출, 이벤트를 화면으로 | KAN-19·20(코어) | `agent_task` 유지, 새 명령 추가 |
| 4 | 화면이 이벤트로 단계 상태 표시 | KAN-25(프런트) | 없음 |
| 5 | 그래프 실행기를 병렬로, Run·NodeRun·Attempt 기록 | KAN-29 | 새 기록 형식. `execution.json` 읽기 유지 |
| 6 | `WorkflowSchema` v1 경로(`workflow/`)를 새 실행기로 흡수하거나 CLI 전용으로 남김 | 미정 | v1 기록 읽기 유지 여부 결정 |

### 3.4 함께 정할 것

- **저장 책임**: 기획은 Rust Core가 SQLite를 소유한다고 적지만, 지금 두 경로 모두 Node가 직접 저장합니다(파일, SQLite). 권장안 B는 파일 저장을 유지하므로 당장은 바꾸지 않습니다. KAN-29 전에 정해야 합니다.
- **상태 이름**: 실행 상태(`needs_review` 등)와 단계 이벤트 상태(`Running` 등)를 어떻게 맞출지. B에서 `needs_review`는 마지막 검토 노드를 `Attention`으로 보내는 방법이 있습니다(판단, 계약 문서의 열린 문제 1·2와 함께 정함).
- **`workflow/` 경로의 앞날**: 개발 CLI(`npm run workflow`)와 테스트가 이 경로를 씁니다. 흡수할지, CLI 전용으로 남길지.

## 4. 이 문서가 정하지 않는 것

- protocol v1에 더할 메서드의 이름과 params의 최종 모양(KAN-28에서, 이 계약 문서를 고쳐 확정).
- KAN-28·KAN-29의 구현. 이 작업에서는 시작하지 않습니다.

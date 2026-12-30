# Sidecar 단계 상태 이벤트 및 실행 취소 연동 규격 (KAN-20 → KAN-25)

이 문서는 KAN-20(#56)에서 추가한 Rust 백엔드 → 프런트엔드(KAN-25) 이벤트 전달 형식과 Tauri 명령 계약을 정의합니다.
기존 `agent_task`, `workspace_query`, `receive_user_input` 명령 및 `desktop-tasks` 저장 구조, `packages/agent-runtime/src/ipc/protocol.ts`(v1)는 변경하지 않았습니다.

## 1. 단계 상태 이벤트 (`sidecar://step-status`)

- 전달 방식: Tauri Event (`app.emit("sidecar://step-status", payload)`)
  - 상주 `SidecarManager`의 단일 `step.status` 수신 훅에서 발행하므로, 프런트엔드(KAN-25)는 단일 리스너로 구독할 수 있습니다.
  - 권한: `capabilities/default.json`에 `core:event:allow-listen`, `core:event:allow-unlisten`을 명시했습니다(`core:default`에도 포함).
- 이벤트 이름: `"sidecar://step-status"`
- 페이로드 (`camelCase`):
  - 전체 필드 규격, 선택 필드(`runId`, `sequence`, `reason`, `reused`), 상태 전이·동시 실행 규칙은 [`docs/architecture/runtime-sidecar-contract.md`](./runtime-sidecar-contract.md)의 **2.4절**과 **4.4절**을 따릅니다.
  - Rust 백엔드는 Sidecar IPC 봉투 필드인 `protocolVersion`, `type`, `event` **세 필드를 제외**하고, 나머지 필수·선택 필드와 알 수 없는 추가 필드를 버리지 않고 그대로 패스스루(`#[serde(flatten)]`)해 발행합니다.
  - `develop`의 화면 코드(#133 `advanceProgress`)를 연결할 때는 `sidecar://step-status` 페이로드에 `protocolVersion`, `type`, `event` 세 필드가 포함되지 않으므로 주의해야 합니다.
  - 실제 emit 예시:
    ```json
    {"requestId":"…","runId":"…","sequence":1,"status":"Running","stepId":"summarize"}
    ```
  - `stepId`는 앱 계획(`task.run`)에서 **작업 단계(`work_step`)의 노드 ID**입니다(`Input`·`Output` 노드는 이벤트를 발행하지 않습니다).
- 순서 보장: Sidecar stdout 리더 스레드가 수신한 순서 그대로 동기 발행합니다.
  - 예: Demo 계획 실행 시 `summarize` → `compare` → `recommend` → `write` → `review` 순서로 각 단계의 `Running` → `Completed` 이벤트가 도착하며, `runId`와 1부터 증가하는 `sequence`가 함께 전달됩니다.
- 화면 처리 규칙 (계약 2.3 · 3.7 · 4.1 · 5장):
  - `Pending`은 이벤트로 오지 않습니다(계약 4.1).
  - 한 번 형식·JSON 검사를 통과한 `requestId`는 실패(`BUSY`, `NOT_RUNNING`, `RUN_NOT_FOUND` 등)하더라도 같은 Sidecar 프로세스에서 재사용할 수 없습니다(계약 5장).
  - `run.cancel`이 `accepted: true`를 반환해도 마지막 단계 완료와 겹치면 최종 실행 상태가 `completed`일 수 있습니다(계약 3.7).
  - 명령 응답 성공(`ok: true` / Tauri resolve)과 실행 성공은 별개입니다. 실제 결과는 응답의 `run.status` 및 `run.error`로 판단합니다(계약 2.3 · 3.9).

## 2. Tauri 명령 계약

> 앱 전역 명령(`generate_handler!`)으로 등록되어 `platform/backend.ts`에서만 호출하고 응답을 `src/domain/`에서 검증하는 기존 규칙을 따릅니다.

### `sidecar_run_start`

Runtime `task.run`(계약 3.9)을 호출합니다. `mode`는 요청에서 받지 않으며 저장된 계획(`session.json`)의 모드를 따릅니다.

- 요청 인자 (`{ request }`, `deny_unknown_fields`):

```json
{
  "request": {
    "requestId": "optional-client-id",
    "taskId": "00000000-0000-4000-8000-000000000000",
    "inputs": { "source": "원문 텍스트" }
  }
}
```

  - `requestId`: 선택. 생략 시 Rust가 `sc-auto-<seq>` 형식으로 자동 생성합니다. 직접 지정할 경우 `/^[a-zA-Z0-9_-]{1,64}$/` 규칙을 따라야 하며, 충돌 방지를 위해 예약 접두사 `sc-auto-`는 사용할 수 없습니다.
  - `taskId`: UUID. 계획 생성 응답의 `taskId`.
  - `inputs`: 입력 포트 이름(최대 100자) → 텍스트(최대 20,000자) 객체. 생략 시 `{}`.
- 성공 응답:

```json
{
  "requestId": "sc-auto-1",
  "run": {
    "artifacts": [{ "name": "answer.md", "path": ".../desktop-tasks/<taskId>/runs/<runId>/answer.md" }],
    "taskId": "<taskId>",
    "runId": "<runId>",
    "mode": "demo",
    "status": "completed",
    "markdown": "# ...",
    "draft": null,
    "review": null,
    "error": null,
    "issues": [],
    "recordPath": ".../desktop-tasks/<taskId>/runs/<runId>/execution.json"
  }
}
```

  - `run`에는 `requestId`가 포함되지 않으며, 기존 `agent_task` 실행 응답과 같은 필드를 유지해 화면의 `validateRun`(`apps/desktop/src/domain/run.ts`)을 그대로 통과합니다.
  - 명령이 성공하더라도 `run.status`가 `failed`·`cancelled`·`needs_review`·`waiting_approval`일 수 있으므로 항상 `run.status`와 `run.error`로 결과를 판단합니다.

### `sidecar_run_cancel`

- 요청 인자 (`{ request }`, `deny_unknown_fields`):

```json
{
  "request": {
    "targetRequestId": "sc-auto-1"
  }
}
```

  - `targetRequestId`: 선택. 생략 시 현재 실행 중이거나 직전에 `TIMEOUT`으로 끝난 요청 ID를 대상으로 합니다.
  - Sidecar가 아직 준비되지 않은 상태(유휴 또는 기동 중)에서는 프로세스를 스폰하거나 기동을 기다리지 않고 즉시 `NOT_RUNNING` 오류를 반환합니다(재시도 가능).
  - Sidecar 세션이 사용 가능한 상태에서는 로컬 `TIMEOUT` 이후에도 자체 거부하지 않고 Runtime(`run.cancel`)으로 전달해 Runtime 응답을 그대로 따릅니다.
- 성공 응답:

```json
{
  "targetRequestId": "sc-auto-1",
  "accepted": true
}
```

  - `accepted: true`는 취소 신호를 전달했다는 뜻입니다. 실제 종료 상태는 진행 중이던 `sidecar_run_start` 응답의 `run.status`와 `sidecar://step-status` 이벤트로 확인하며, 마지막 단계 완료와 겹치면 `completed`일 수 있습니다(계약 3.7).

## 3. 공통 오류 형식

```json
{
  "code": "NOT_RUNNING",
  "message": "해당 요청은 현재 실행 중이 아닙니다."
}
```

주요 `code`: `INVALID_REQUEST`, `BUSY`, `NOT_RUNNING`, `FRAME_TOO_LARGE`, `INVALID_UTF8`, `INVALID_JSON`, `INVALID_PROTOCOL`, `DATA_DIR_UNAVAILABLE`, `SPAWN_FAILED`, `IO_ERROR`, `PROCESS_EXITED`, `TIMEOUT`, `SHUTDOWN`, `TASK_JOIN_ERROR`, 또는 Runtime 원격 오류 코드(`DUPLICATE_REQUEST`, `SESSION_LIMIT`, `TASK_NOT_FOUND`, `SAVE_ERROR`, `OPERATION_FAILED`, `INTERNAL_ERROR` 등).

## 4. 상태 전이 및 정리 규칙

- 한 번에 하나의 `sidecar_run_start`만 활성 상태(`active_request_id`)로 허용됩니다. 실행 중 중복 시작 시 `BUSY`로 즉시 거부합니다.
- `sidecar_run_start`가 완료·취소(`cancelled`)·오류·비정상 종료·타임아웃·앱 종료(`shutdown`) 어느 경로로 끝나든 RAII 가드로 활성 상태가 자동 해제됩니다.
- `TIMEOUT`이 발생해도 Sidecar 세션이 살아 있으면 `sidecar_run_cancel`이 요청을 Runtime으로 전달합니다(직전 타임아웃 ID는 ID 생략 취소용으로 보관되며 다음 시작 또는 종료 시 초기화됩니다).
- 취소 수락 뒤에도 `sidecar_run_start`가 종료될 때까지 활성 상태를 유지하고, 종료 직후 해제되어 다음 `sidecar_run_start`가 정상 실행됩니다.

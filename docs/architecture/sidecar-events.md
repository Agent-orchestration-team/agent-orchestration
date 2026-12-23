# Sidecar 단계 상태 이벤트 및 실행 취소 연동 규격 (KAN-20 → KAN-25)

이 문서는 KAN-20(#56)에서 추가한 Rust 백엔드 → 프런트엔드(KAN-25) 이벤트 전달 형식과 Tauri 명령 계약을 정의합니다.
기존 `agent_task`, `workspace_query`, `receive_user_input` 명령 및 `desktop-tasks` 저장 구조, `packages/agent-runtime/src/ipc/protocol.ts`(v1)는 변경하지 않았습니다.

## 1. 단계 상태 이벤트 (`sidecar://step-status`)

- 전달 방식: Tauri Event (`app.emit("sidecar://step-status", payload)`)
  - 상주 `SidecarManager`의 단일 `step.status` 수신 훅에서 발행하므로, 프런트엔드(KAN-25)는 단일 리스너로 구독할 수 있습니다.
  - 권한: `capabilities/default.json`에 `core:event:allow-listen`, `core:event:allow-unlisten`을 명시했습니다(`core:default`에도 포함).
- 이벤트 이름: `"sidecar://step-status"`
- 페이로드 (`camelCase`):

```json
{
  "requestId": "req-1",
  "stepId": "plan",
  "status": "Running"
}
```

| 필드 | 타입 | 설명 |
| --- | --- | --- |
| `requestId` | `string` | 이 이벤트를 발생시킨 `sidecar_run_start` 요청 ID (`/^[a-zA-Z0-9_-]{1,64}$/`) |
| `stepId` | `string` | `workflow.steps[].id` |
| `status` | `string` | Protocol v1 `StepResult.status` (`Pending` \| `Running` \| `Completed` \| `Failed` \| `Skipped` \| `Attention` \| `Cancelled`) |

- 순서 보장: Sidecar stdout 리더 스레드가 수신한 순서 그대로 동기 발행합니다.
  - 예: `content-tools.json` Demo 실행 시 `plan: Running` → `plan: Completed` → `draft: Running` → `draft: Completed` → `review: Running` → `review: Completed`.

## 2. Tauri 명령 계약

> 앱 전역 명령(`generate_handler!`)으로 등록되어 `platform/backend.ts`에서만 호출하고 응답을 `src/domain/`에서 검증하는 기존 규칙을 따릅니다.

### `sidecar_run_start`

- 요청 인자 (`{ request }`, `deny_unknown_fields`):

```json
{
  "request": {
    "requestId": "optional-client-id",
    "mode": "demo",
    "goal": "목표 텍스트",
    "workflow": { "schemaVersion": 1, "id": "...", "name": "...", "steps": [] }
  }
}
```

  - `requestId`: 선택. 생략 시 Rust가 `req-<seq>` 형식으로 자동 생성합니다. 지정할 경우 `/^[a-zA-Z0-9_-]{1,64}$/` 규칙을 따라야 합니다.
  - `mode`: `"demo"` 또는 `"live"`
  - `goal`: 공백만 있지 않은 문자열 (세부 길이/스키마 검증은 Runtime `protocol.ts` v1 기준)
  - `workflow`: Runtime `WorkflowSchema` v1 객체
- 성공 응답:

```json
{
  "requestId": "req-1",
  "run": { "recordVersion": 1, "runId": "...", "status": "Completed", "steps": [], "events": [] }
}
```

### `sidecar_run_cancel`

- 요청 인자 (`{ request }`, `deny_unknown_fields`):

```json
{
  "request": {
    "targetRequestId": "req-1"
  }
}
```

  - `targetRequestId`: 선택. 생략 시 현재 실행 중인 Sidecar 요청을 취소합니다. 지정한 ID가 현재 실행 중인 요청과 다르면 `NOT_RUNNING` 오류를 반환합니다(유휴 상태에서 불필요하게 Sidecar를 스폰하지 않음).
- 성공 응답:

```json
{
  "targetRequestId": "req-1",
  "accepted": true
}
```

  - `accepted: true`는 취소 요청이 수락되었음을 뜻합니다. 실제 종료 상태(`run.status === "Cancelled"`)는 진행 중이던 `sidecar_run_start` 응답과 `sidecar://step-status` 이벤트로 확인합니다.

## 3. 공통 오류 형식

```json
{
  "code": "NOT_RUNNING",
  "message": "해당 요청은 현재 실행 중이 아닙니다."
}
```

주요 `code`: `INVALID_REQUEST`, `BUSY`, `NOT_RUNNING`, `FRAME_TOO_LARGE`, `INVALID_UTF8`, `INVALID_JSON`, `INVALID_PROTOCOL`, `DATA_DIR_UNAVAILABLE`, `SPAWN_FAILED`, `IO_ERROR`, `PROCESS_EXITED`, `TIMEOUT`, `SHUTDOWN`, `TASK_JOIN_ERROR`, 또는 Runtime 원격 오류 코드(`DUPLICATE_REQUEST`, `SESSION_LIMIT`, `OPERATION_FAILED`, `INTERNAL_ERROR` 등).

## 4. 상태 전이 및 정리 규칙

- 한 번에 하나의 `sidecar_run_start`만 활성 상태(`active_request_id`)로 허용됩니다. 실행 중 중복 시작 시 `BUSY`로 즉시 거부합니다.
- `sidecar_run_start`가 완료·취소(`Cancelled`)·오류·비정상 종료·타임아웃·앱 종료(`shutdown`) 어느 경로로 끝나든 RAII 가드로 활성 상태가 자동 해제됩니다.
- 취소 수락 뒤에도 `sidecar_run_start`가 종료될 때까지 활성 상태를 유지하고, 종료 직후 해제되어 다음 `sidecar_run_start`가 정상 실행됩니다.

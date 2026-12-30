# 데스크톱 통합 구조

```text
Home ──요청·모드·첨부──▶ store.generatePlan ──▶ agent_task(plan) ──▶ Node 24 desktop-cli
                                               plan → planTask → Demo 또는 Provider → Workflow 검증 → 계획 저장
     ◀── validatePlan: draft(taskId·inputs·blockers) │ needs_clarification │ failed
Workflow 미리보기 ──▶ workspace_query(get_workflow) ──▶ record.json·session.json·plan.md 읽기
     ──자료·승인──▶ store.runPlan ──▶ agent_task(run) ──▶ 저장된 모드·계획 → 준비 검사
                                               → 순차 텍스트 작업 → 최종 검토 → execution.json·Markdown 저장
     ◀── validateRun: completed │ needs_review │ blocked │ failed + runId
실행 결과 ──▶ workspace_query(get_run·get_artifact)
Workflows·Runs·Artifacts·사이드바·검색 ──▶ workspace_query(list_*)
Settings ──▶ receive_user_input ──▶ Rust reception (ID·원문 대조)
```

## 화면 계층 (`apps/desktop/src`)

| 폴더 | 역할 |
| --- | --- |
| `app/` | 앱 셸(`App.tsx`), 화면 경로(`routes.ts`), 상태 저장소(`store.ts`), 그래프 배치 기억(`useGraphLayout.ts`) |
| `components/` | 타이틀바·창 제어·사이드바, 업무 입력창과 실행 모드 선택, React Flow 기반 Workflow 그래프, Markdown 렌더러, 공통 UI |
| `features/` | Home, Workflow 미리보기·승인, 실행 결과·흐름, Workflows·Runs·Artifacts 목록, Settings |
| `domain/` | Runtime 응답 검증(`plan.ts`, `run.ts`), 저장 기록 응답 검증과 조회 훅(`workspace.ts`), Rust 수신 계약(`userInput.ts`, `coreResponse.ts`, `useTransmission.ts`), 첨부 처리 |
| `platform/` | Tauri 명령 호출(`backend.ts`), 데스크톱 판별, 브라우저 미리보기 데이터, 뒤로·앞으로 이동 기록 |

화면은 Tauri 명령을 `platform/backend.ts`로만 호출합니다. 데스크톱이 아니면 같은 함수가 `browserDemo.ts`로 응답합니다. 이 미리보기 자료(`browserDemo.fixture.json`)는 `packages/agent-runtime`의 Demo 모드 출력에서 만들었고 파일을 쓰지 않습니다.

화면 상태는 Zustand 저장소 하나에 있습니다. 계획 생성·실행은 한 번에 하나만 진행되며(`job`), 진행 중에도 다른 화면으로 이동할 수 있습니다. 끝나면 `revision`을 올려 열린 목록과 상세를 다시 조회합니다. 사용자가 그 화면에 머물러 있으면 결과 화면으로 이동하고, 아니면 알림만 띄웁니다. 경로는 History API로 기록해 뒤로·앞으로 이동과 새로고침 후 복원을 지원합니다.

그래프 카드 배치는 계획 ID별로 `localStorage`에 기억하는 보기 설정입니다. 저장된 계획 파일은 바꾸지 않습니다. 실행 화면의 단계 상태는 저장된 `steps`에서 계산합니다(시도 기록이 있으면 완료, 검토 판정이 `needs_revision`이면 수정 필요, 기록이 없으면 미실행).

## Rust와 Runtime

Rust는 한 번에 AI 요청 하나를 받습니다. 블로킹 작업 풀에서 자식 프로세스를 띄우고 stdin/stdout으로 JSON 한 건을 교환합니다. 입력 제한은 1 MB, 출력 제한은 8 MB입니다. 입력 쓰기와 출력 읽기를 분리하여 자식이 입력을 읽지 않는 경우에도 345초 제한이 적용됩니다. Runtime에는 300초 실행 제한과 330초 watchdog이 있습니다. 종료 시 프로세스를 회수하고 성공 응답의 작업 종류·상태·ID 및 렌더링에 필요한 필드 형태를 검사합니다.

상주형 Runtime 통로(Sidecar protocol v1)의 규격은 [Runtime Sidecar 계약](runtime-sidecar-contract.md)에, 앱 실행 경로와의 비교와 통합 방안은 [Runtime 실행 경로 비교와 통합 방안](runtime-execution-paths.md)에 있습니다. 실패하거나 멈춘 실행의 이어하기·다시 실행·확보된 결과로 계속하기는 [이어하기·재시도 설계](resume-retry-design.md)에 있습니다. 실행 중 승인(사람 확인)은 [실행 중 승인 설계](approval-design.md)에 있습니다. 계획의 이름 바꾸기·복제·삭제와 편집한 계획의 저장은 [계획 관리](plan-management.md)에 정했습니다(아직 코드에 없음).

단계 하나가 실행될 때의 문맥 구성·출력 계약·Provider 공통 계약·Agent Loop와 Tool Gateway 경계는 [에이전트 내부 설계](agent-internals.md)에, 편집 상태 화면·Node Inspector·실행 중 단계 상태 표시의 화면 기준은 [UI 설계 명세](../design/ui-spec.md)에 있습니다.

Node는 `.env`를 읽어 FactChat 또는 직접 Provider를 선택합니다. 데스크톱 실행 경로는 텍스트 전용이며 Runtime의 별도 CLI 도구 기능은 노출하지 않습니다.

Rust가 OS 앱 데이터 폴더(`AGENT_WORKSPACE_DATA_DIR`로 덮어쓰기 가능)의 `desktop-tasks` 위치를 `AGENT_DESKTOP_TASKS_DIR` 환경 변수로 Runtime에 넘기고, Runtime은 그 아래에 계획·모드·실행 기록을 분리해 저장합니다. 임시 파일을 같은 폴더에 쓴 뒤 rename하며 Windows의 일시적 잠금만 제한적으로 재시도합니다. `workspace_query`는 같은 폴더를 고정된 디렉터리 핸들 기준으로 읽기만 합니다. Workflow 그래프의 각 단계는 `id`·`name`·`type`과 함께 입출력 포트 요약(`name`·`description`·`required`·`type`)과 작업 요약(`kind`·`purpose`·`instructions`·`partial_input`)을 반환합니다. 두 요약이 없는 이전 기록도 그대로 읽고, `partial_input`이 없는 이전 기록은 `false`로 읽습니다. 계획 조회(`get_workflow`)와 실행 기록 조회(`get_run`)의 실행 당시 그래프가 같은 요약을 씁니다. 응답 계약과 테스트 자료는 [Workspace 검증 기록](../validation/workspace-data-integration.md)을 참고하세요.

## 창

`tauri.conf.json`은 기본 창 테두리를 끄고(`decorations: false`) 앱 타이틀바를 사용합니다. Windows·Linux에서는 웹 타이틀바의 창 제어 버튼이 닫기·최소화·확대를 호출합니다. macOS는 `tauri.macos.conf.json`의 Overlay 타이틀바에서 시스템 신호등 버튼을 유지하고, `macos_chrome.rs`가 버튼을 웹 타이틀바 높이에 맞춰 다시 배치합니다. 권한은 `capabilities/default.json`의 창 이동·닫기·최소화·확대·전체 화면으로 제한합니다.

React와 Rust 앱의 소스는 `apps/desktop`에 있습니다. `agent_task`와 `workspace_query`는 Rust의 프로젝트 루트에서 `packages/agent-runtime`을 찾으므로 독립 설치본을 지원하려면 이 개발 경로 대신 앱과 함께 배포한 Runtime을 실행하는 구성이 필요합니다.

# 개발 진행 상황

최종 갱신 **2026-12-16 · Asia/Seoul**. 이 문서는 현재 구현 상태의 기준 문서다. 대화 기록이 없는 에이전트도 [제품 개요](overview.md), [README](../../README.md), [통합 아키텍처](../architecture/integrated-architecture.md)와 함께 읽고 이어서 작업한다.

## 현재 위치

디자인 프로토타입의 앱 셸·화면 구조를 팀 Runtime과 Rust 명령에 연결한 데스크톱 앱([PR #11](https://github.com/Agent-orchestration-team/agent-orchestration/pull/11)). 2026-12-16에 PR·이슈 템플릿, Jira 키 검사, 병렬 CI와 함께 `main`에 반영했다.

| 구분 | 상태 | 구현 방식 / 한계 |
| --- | --- | --- |
| Home → 계획 생성 → Workflow 미리보기 → 승인 → 실행 결과 | 구현·검증 | `agent_task(plan/run)` → Node Runtime. Linux 디버그 빌드에서 Demo 전체 흐름 확인 |
| Workflows·Runs·Artifacts·사이드바·검색 | 구현·검증 | `workspace_query`로 OS 앱 데이터 폴더의 `desktop-tasks` 조회 |
| 단계 상세(목적·작업 지시·입출력) | 구현·검증 | `workspace_query`가 포트·작업 요약을 반환. 이전 기록도 읽음 |
| 텍스트 첨부·필수 자료 파일 불러오기 | 구현·검증 | TXT·MD·CSV·JSON, 요청 전체 20,000자 |
| Settings 연결 확인 | 구현·검증 | `receive_user_input` ID·원문 대조 |
| 브라우저 미리보기 | 고정 예시 | Runtime Demo 출력을 고정한 자료. 파일 저장·Live 없음 |
| Demo 모드 | 고정 예시 | Runtime 고정 응답. 실제 AI 답변 아님 |
| Live 모드 | 이전 UI에서만 검증 | 팀 Windows에서 FactChat 검증 기록. 새 화면에서는 미검증 |
| macOS 창(신호등 버튼 재배치) | 일부 확인 | `pnpm tauri dev`로 창이 열리고 앱 데이터 폴더의 기존 기록을 불러옴. 신호등 버튼 배치와 Demo 실행은 미확인 |
| Windows 창(웹 창 제어) | 미검증 | 테두리 없는 창의 이동·최대화 확인 필요 |
| 실시간 단계 진행·실행 중 취소·그래프 편집 | 미구현 | 실행이 끝난 뒤 기록으로 표시 |
| 독립 설치본(Runtime·Node 동봉) | 미구현 | 현재 빌드 시점 소스 경로와 시스템 Node 사용 |

## 개발 운영

- 작업 하나 = Jira KAN 이슈 하나 = GitHub 이슈 하나. 이름 규칙과 PR 양식은 [.github/CONTRIBUTING.md](../../.github/CONTRIBUTING.md).
- Jira KAN 스페이스는 2026-12-16에 새로 만들었다(상태: 할 일·진행 중·완료). 이전 커밋·PR에 남은 KAN 키는 이전 스페이스 번호라 지금 이슈와 관계없다.

## 최신 사용자 UX 결정

- 화면 디자인은 개인 프로토타입이 기준이다(따뜻한 회백색 바탕, 앱 자체 타이틀바, 아이콘 레일 사이드바, Input 파랑·Work Step 보라·Output 초록). 팀 앱의 다크 테마와 채팅형 화면은 사용하지 않는다.
- 입력창의 모델 선택은 Demo/Live 실행 모드 선택으로 바꿨다. 실제 모델은 `packages/agent-runtime/.env`에서 정한다.
- 그래프는 저장된 계획을 읽기 전용으로 보여 주고 카드 배치만 이 컴퓨터에 기억한다.
- 실행은 항상 실행 전 확인 창에서 승인한 뒤에 시작한다.

## 검증

2026-12-15 Linux 검증 컨테이너(Node 22, Rust 1.97 대체): 프런트엔드 190개, Runtime 275개, Rust 단위 15개·Workspace IPC 2개 통과. 수신 IPC 1개는 변경 전부터 실패(ACL `Plugin not found`). 상세는 [디자인·기능 통합 검증](../validation/product-integration.md).

2026-12-16 macOS(Node 26.15, Rust 1.99.1), 폴더 구조 변경(Runtime을 `packages/agent-runtime`으로 이동, [PR #18](https://github.com/Agent-orchestration-team/agent-orchestration/pull/18)) 후: 프런트엔드 190개, Runtime 275개, Rust 단위 15개·Workspace IPC 2개 통과. 문서 상대 링크 깨짐 0개. Tauri 창 실행과 Live 호출은 이 변경에서 확인하지 않았다.

2026-12-16 macOS, 실행 기록 위치 변경(소스 폴더 → OS 앱 데이터 폴더, [PR #20](https://github.com/Agent-orchestration-team/agent-orchestration/pull/20)) 후: 프런트엔드 190개, Runtime 275개, Rust 단위 16개(앱 데이터 폴더 결정 테스트 추가)·Workspace IPC 2개 통과. Runtime `desktop-cli`가 `AGENT_DESKTOP_TASKS_DIR`로 받은 폴더에 Demo 계획을 저장하는 것을 직접 확인했다. Tauri mock IPC로 실제 기록을 읽는 선택 검사(`WDI_VERIFY_EXISTING`)는 변경 전 `main`에서도 같은 ACL 오류(`Plugin not found`)로 실패한다. Tauri 창 실행은 확인하지 않았다.

2026-12-16 macOS, `pnpm tauri dev`: 빌드 오류 없이 창(Agent Workspace)이 열렸고, 앱 데이터 폴더로 옮긴 기존 기록을 Workflow 화면에 불러왔다. 화면 구성은 접근성 트리로만 확인했다. 신호등 버튼 배치와 Demo 계획→승인→실행 흐름은 아직 확인하지 않았다.

2026-12-16 macOS(Node 26.15), Live 설정 오류 전달과 Demo 실행 분리(KAN-2): `desktop-cli`가 계획 생성의 `CONFIG_MISSING`·`CONFIG_INVALID`·`CONFIG_UNSUPPORTED`를 `error`로 그대로 전달하고(그 외는 `RUNTIME_ERROR`), Demo 실행은 `WORKFLOW_PROVIDER` 값과 무관하게 동작한다. Live 실행의 `WORKFLOW_PROVIDER`는 trim한 뒤 실행 기록 저장 전에 검사한다. 보고서 비밀정보 가림은 trim한 키 값도 가린다. Runtime 281개 통과(Demo·Live 실행 2개, 공백 키 가림 1개, `desktop-cli` 프로세스 테스트 3개 추가). Live 호출과 Tauri 창은 이 변경에서 확인하지 않았다.

2026-12-16 macOS arm64(Rust 1.99.1), Tauri mock IPC 테스트 origin 수정(KAN-1): 테스트 요청 URL을 OS별 로컬 origin(Windows·Android `http://tauri.localhost`, 그 외 `tauri://localhost`)으로 바꾼 뒤 `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` 전체가 통과했다(단위 16개, 수신 IPC 1개, Workspace IPC 2개). Workspace IPC는 이제 오류 내용을 단언한다(잘못된 ID는 `INVALID_ID`, 알 수 없는 action·허용되지 않는 필드는 인자 오류, ACL 거부 없음). 이전 origin으로 되돌리면 `workspace_query not allowed. Plugin not found`로 실패하는 것을 확인했다. CI Rust 작업도 전체 `cargo test`로 되돌렸고, PR #32의 CI(ubuntu-latest)에서 같은 테스트(단위 16개, 수신 IPC 1개, Workspace IPC 2개)가 통과했다.

2026-12-16 macOS arm64(Rust 1.99.1), 데이터 폴더·Node 경로·폴더 읽기 오류 정리(KAN-4): `AGENT_WORKSPACE_DATA_DIR`의 상대 경로를 앱 작업 디렉터리 기준 절대 경로로 바꿔 Rust와 Runtime이 같은 폴더를 쓰게 했고, 빈 `AGENT_NODE_PATH`는 설정하지 않은 것으로 처리한다. Unix 폴더 목록 읽기 오류는 목록 끝으로 처리하지 않고 `UNREADABLE`로 돌려준다. 폴더를 열지 못한 경고의 `file` 값은 `record.json`·`execution.json` 대신 `desktop-tasks` 기준 폴더 경로(`<task>/`, `<task>/runs/`, `<task>/runs/<run>/`)다. `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --test workspace_ipc`: 단위 19개(새 테스트 3개)·Workspace IPC 2개 통과. 폴더 읽기 오류(errno) 경로는 테스트로 재현하지 못했다.

## 다음 순서

1. macOS에서 창 버튼 배치와 Demo 계획→승인→실행 흐름 확인. 이어서 Windows 확인.
2. 새 화면에서 Live 계획 생성·실행·검토 필요 결과 확인.
3. Node 24·Rust 1.99.1 환경에서 전체 검증 재실행.
4. 제출처 확정 후 표시명·식별자 결정, Runtime 동봉 독립 설치본 구성과 깨끗한 환경 검증.

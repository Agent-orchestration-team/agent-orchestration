# 개발 진행 상황

최종 갱신 **2026-12-30 · Asia/Seoul**. 이 문서는 현재 구현 상태의 기준 문서다. 대화 기록이 없는 에이전트도 [제품 개요](overview.md), [README](../../README.md), [통합 아키텍처](../architecture/integrated-architecture.md)와 함께 읽고 이어서 작업한다.

## 현재 위치

디자인 프로토타입의 앱 셸·화면 구조를 팀 Runtime과 Rust 명령에 연결한 데스크톱 앱([PR #11](https://github.com/Agent-orchestration-team/agent-orchestration/pull/11)). 2026-12-16에 PR·이슈 템플릿, Jira 키 검사, 병렬 CI와 함께 `main`에 반영했다.

| 구분 | 상태 | 구현 방식 / 한계 |
| --- | --- | --- |
| Home → 계획 생성 → Workflow 미리보기 → 승인 → 실행 결과 | 구현·검증 | `agent_task(plan/run)` → Node Runtime. Linux 디버그 빌드에서 Demo 전체 흐름 확인 |
| Workflows·Runs·Artifacts·사이드바·검색 | 구현·검증 | `workspace_query`로 OS 앱 데이터 폴더의 `desktop-tasks` 조회 |
| 단계 상세(목적·작업 지시·입출력) | 구현·검증 | `workspace_query`가 포트·작업 요약을 반환. 이전 기록도 읽음 |
| 텍스트 첨부·필수 자료 파일 불러오기 | 구현·검증 | TXT·MD·CSV·JSON, 요청 전체 20,000자. 실행 단계 문맥(입력 합계+작업 지시) 40,000자 |
| Settings 연결 확인 | 구현·검증 | `receive_user_input` ID·원문 대조 |
| 브라우저 미리보기 | 고정 예시 | Runtime Demo 출력을 고정한 자료. 파일 저장·Live 없음 |
| Demo 모드 | 고정 예시 | Runtime 고정 응답. 실제 AI 답변 아님 |
| Live 모드 | 이전 UI에서만 검증 | 팀 Windows에서 FactChat 검증 기록. 새 화면에서는 미검증. Claude·Gemini 직접 연결은 계획 생성과 단계 실행을 지원하지만 모의 HTTP로만 확인했다(KAN-17·100) |
| macOS 창(신호등 버튼 재배치) | 일부 확인 | 빌드본과 `pnpm tauri dev` 창에서 Demo 계획→승인→실행 통과(KAN-7). 승인 대기 표시, 그래프 편집·되돌리기, 재시작 뒤 편집본 복원도 확인(KAN-65, `780c487`). 신호등 버튼 배치와 그 뒤 들어온 화면(KAN-24·25·77·80·81)은 미확인 |
| Windows 창(웹 창 제어) | 구현·검증 | 이동·최대화·최소화·닫기·크기 조절·Snap과 Demo 흐름을 실제 창에서 확인(KAN-26, `f3c94c1`). 글자 대비(KAN-80)와 사이드바(KAN-81) 변경은 미확인 |
| 실시간 단계 진행 | 화면만 구현(고정 예시) | 단계 상태와 진행률은 브라우저 미리보기의 고정 예시 이벤트로만 움직인다(KAN-25). 실제 앱은 단계 이벤트를 아직 받지 않아 실행이 끝난 뒤 기록으로 표시한다 |
| 실행 중 취소 | 미구현 | Runtime sidecar에는 있으나(KAN-28) 앱에서 부르는 길이 없다 |
| 실행 중 승인 | 일부 구현 | 승인 지점 앞에서 멈춘 실행을 보이고, 단계별로 승인·거절해 새 실행으로 잇는다(KAN-65·77). 계획에 승인 지점을 붙이는 생성 규칙이 없어(KAN-75) 앱에서 만든 계획에는 승인 지점이 나오지 않는다 |
| 그래프 편집과 단계 설정 | 편집본에서 지원 | 단계와 연결을 추가·삭제하고 최대 50건까지 되돌린다. 이름·목적·작업 지시와 입력 출처를 편집한다. 편집본은 이 컴퓨터에 자동 저장한다. 출력과 결과 보존은 읽기 전용이며 실행에는 저장된 원본을 쓴다. |
| 독립 설치본(Runtime·Node 동봉) | 미구현 | 현재 빌드 시점 소스 경로와 시스템 Node 사용 |

## 개발 운영

- 작업 하나 = Jira KAN 이슈 하나 = GitHub 이슈 하나. 이름 규칙과 PR 양식은 [.github/CONTRIBUTING.md](../../.github/CONTRIBUTING.md).
- Jira KAN 스페이스는 2026-12-16에 새로 만들었다(상태: 할 일·진행 중·완료). 이전 커밋·PR에 남은 KAN 키는 이전 스페이스 번호라 지금 이슈와 관계없다.
- 작업 브랜치는 `develop`에서 갈라 `develop`으로 PR을 열고, `main`에는 `develop`→`main` 통합 PR로 올린다. 여러 PR이 동시에 열려 있을 때는 작업 PR에서 이 문서를 고치지 않고, 병합된 뒤 문서 PR 하나로 모아 갱신한다(2026-12-16 결정. 같은 자리를 고쳐 병합마다 충돌했다).

## 최신 사용자 UX 결정

- 화면 디자인은 개인 프로토타입이 기준이다(따뜻한 회백색 바탕, 앱 자체 타이틀바, 아이콘 레일 사이드바, Input 파랑·Work Step 보라·Output 초록). 팀 앱의 다크 테마와 채팅형 화면은 사용하지 않는다.
- 입력창의 모델 선택은 Demo/Live 실행 모드 선택으로 바꿨다. 실제 모델은 `packages/agent-runtime/.env`에서 정한다.
- 단계 설정을 바꾸면 이 컴퓨터에 편집본을 자동 저장한다. 저장된 원본 계획과 실행 기록은 읽기 전용으로 유지한다.
- 실행은 항상 실행 전 확인 창에서 승인한 뒤에 시작한다.
- 새 업무 시작은 요청과 첨부를 함께 비운다. AI 작업이 진행 중이면 Home으로 이동만 하고 입력과 첨부는 그대로 둔다(Workflows의 요청 예시 카드도 같다).

## 검증

2026-12-15 Linux 검증 컨테이너(Node 22, Rust 1.97 대체): 프런트엔드 190개, Runtime 275개, Rust 단위 15개·Workspace IPC 2개 통과. 수신 IPC 1개는 변경 전부터 실패(ACL `Plugin not found`). 상세는 [디자인·기능 통합 검증](../validation/product-integration.md).

2026-12-16 macOS(Node 26.15, Rust 1.99.1), 폴더 구조 변경(Runtime을 `packages/agent-runtime`으로 이동, [PR #18](https://github.com/Agent-orchestration-team/agent-orchestration/pull/18)) 후: 프런트엔드 190개, Runtime 275개, Rust 단위 15개·Workspace IPC 2개 통과. 문서 상대 링크 깨짐 0개. Tauri 창 실행과 Live 호출은 이 변경에서 확인하지 않았다.

2026-12-16 macOS, 실행 기록 위치 변경(소스 폴더 → OS 앱 데이터 폴더, [PR #20](https://github.com/Agent-orchestration-team/agent-orchestration/pull/20)) 후: 프런트엔드 190개, Runtime 275개, Rust 단위 16개(앱 데이터 폴더 결정 테스트 추가)·Workspace IPC 2개 통과. Runtime `desktop-cli`가 `AGENT_DESKTOP_TASKS_DIR`로 받은 폴더에 Demo 계획을 저장하는 것을 직접 확인했다. Tauri mock IPC로 실제 기록을 읽는 선택 검사(`WDI_VERIFY_EXISTING`)는 변경 전 `main`에서도 같은 ACL 오류(`Plugin not found`)로 실패한다. Tauri 창 실행은 확인하지 않았다.

2026-12-16 macOS, `pnpm tauri dev`: 빌드 오류 없이 창(Agent Workspace)이 열렸고, 앱 데이터 폴더로 옮긴 기존 기록을 Workflow 화면에 불러왔다. 화면 구성은 접근성 트리로만 확인했다. 신호등 버튼 배치와 Demo 계획→승인→실행 흐름은 아직 확인하지 않았다.

2026-12-16 macOS(Node 26.15), Live 설정 오류 전달과 Demo 실행 분리(KAN-2): `desktop-cli`가 계획 생성의 `CONFIG_MISSING`·`CONFIG_INVALID`·`CONFIG_UNSUPPORTED`를 `error`로 그대로 전달하고(그 외는 `RUNTIME_ERROR`), Demo 실행은 `WORKFLOW_PROVIDER` 값과 무관하게 동작한다. Live 실행의 `WORKFLOW_PROVIDER`는 trim한 뒤 실행 기록 저장 전에 검사한다. 보고서 비밀정보 가림은 trim한 키 값도 가린다. Runtime 281개 통과(Demo·Live 실행 2개, 공백 키 가림 1개, `desktop-cli` 프로세스 테스트 3개 추가). Live 호출과 Tauri 창은 이 변경에서 확인하지 않았다.

2026-12-16 macOS arm64(Rust 1.99.1), Tauri mock IPC 테스트 origin 수정(KAN-1): 테스트 요청 URL을 OS별 로컬 origin(Windows·Android `http://tauri.localhost`, 그 외 `tauri://localhost`)으로 바꾼 뒤 `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` 전체가 통과했다(단위 16개, 수신 IPC 1개, Workspace IPC 2개). Workspace IPC는 이제 오류 내용을 단언한다(잘못된 ID는 `INVALID_ID`, 알 수 없는 action·허용되지 않는 필드는 인자 오류, ACL 거부 없음). 이전 origin으로 되돌리면 `workspace_query not allowed. Plugin not found`로 실패하는 것을 확인했다. CI Rust 작업도 전체 `cargo test`로 되돌렸고, PR #32의 CI(ubuntu-latest)에서 같은 테스트(단위 16개, 수신 IPC 1개, Workspace IPC 2개)가 통과했다.

2026-12-16 macOS(Node 26.15.0), Provider 오류 분류·응답 크기 제한(KAN-3): OpenAI 직접 연결의 미완료 응답이 `MODEL_INCOMPLETE`, 거절 응답이 `MODEL_REFUSAL`로 분류된다. 실행용 HTTP 호출(`providers/http.ts`의 `post()`, OpenAI·Gemini·FactChat·도구 루프 공통)은 응답을 1MB까지만 읽고, 오류 응답 본문 취소가 실패해도 원래 HTTP 상태 오류를 유지한다(계획 생성 `generator/provider.ts`도 같게 수정). Runtime 286개 통과(회귀 테스트 5개 추가, KAN-2 병합 후). 모의 응답 검증이며 Live 호출은 하지 않았다.

2026-12-16 macOS(Node 26.15), 요청·입력 길이 한도 정렬(KAN-10): 계획 생성기의 요청 최대 길이를 12,000자에서 20,000자로, 실행 단계 문맥 한도(`STEP_CONTEXT_CHARS`)와 `runModel` 프롬프트 한도를 10,000자에서 40,000자로 올렸다. 20,000자 요청으로 만든 계획의 Demo 실행과 20,000자 입력 하나를 받는 단계가 `CONTEXT_LIMIT` 없이 끝나고, 입력 합계가 40,000자를 넘으면 지금처럼 `CONTEXT_LIMIT`로 중단하는 것을 테스트로 확인했다. Runtime 284개(KAN-2 병합 후), 프런트엔드 190개, 프런트엔드 타입 검사 통과. 40,000자 프롬프트가 Live 모델의 실제 문맥 한도 안에 드는지는 확인하지 않았다(미실행).

2026-12-16 macOS arm64(Rust 1.99.1), 데이터 폴더·Node 경로·폴더 읽기 오류 정리(KAN-4): `AGENT_WORKSPACE_DATA_DIR`의 상대 경로를 앱 작업 디렉터리 기준 절대 경로로 바꿔 Rust와 Runtime이 같은 폴더를 쓰게 했고, 빈 `AGENT_NODE_PATH`는 설정하지 않은 것으로 처리한다. Unix 폴더 목록 읽기 오류는 목록 끝으로 처리하지 않고 `UNREADABLE`로 돌려준다. 폴더를 열지 못한 경고의 `file` 값은 `record.json`·`execution.json` 대신 `desktop-tasks` 기준 폴더 경로(`<task>/`, `<task>/runs/`, `<task>/runs/<run>/`)다. `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --test workspace_ipc`: 단위 19개(새 테스트 3개)·Workspace IPC 2개 통과. 폴더 읽기 오류(errno) 경로는 테스트로 재현하지 못했다.

2026-12-16 macOS(Node 26.15, pnpm 10.34.9), Dialog·첨부·접근성 정리(KAN-5): Dialog가 열린 채 부모가 다시 그려져도 `showModal`/`close`가 다시 호출되지 않고, 읽기에 실패한 첨부는 거부 목록에 들어가며, 허용된 파일이 없으면 추가 설명 요청 안내를 지우지 않는다. 필요한 자료 입력과 파일 버튼을 label에서 분리했고(입력 이름은 설명 그대로), Settings 오류 문구를 입력에 연결했고, 실행 이력 표의 빈 머리글에 이름을 줬다. `pnpm test` 196개(새 6개, 변경 전 코드에서는 6개 모두 실패), `pnpm test:typecheck`, `pnpm build` 통과. jsdom 검증이라 Tauri 창의 포커스 동작과 화면 낭독기는 확인하지 않았다.

2026-12-16 macOS(Node 26.15, pnpm 10.34.9), 응답 검증·오류 안내 정리(KAN-6): 화면이 `mode`·노드 `type`을 문자열인지 확인한 뒤 비교하고, 읽을 수 없는 시각은 목록 전체를 실패시키지 않고 '시각 미확인'으로 보여 준다. Rust `agent_task` 오류 문구 8개와 `DATA_DIR_UNAVAILABLE`, Runtime `STRUCTURED_OUTPUT_UNSUPPORTED`를 구체적으로 안내한다. 결과 문서는 불러오는 중과 조회 실패를 표시하고(실패하면 저장된 단계 출력을 대신 보여 줌), 결과물 내려받기는 내용을 받기 전에만 비활성이다. 계획 생성 실패·추가 설명 요청은 Home이 아닌 화면에서만 알림으로 띄운다. 모드를 알 수 없는 기록은 세 곳 모두 `MODE UNKNOWN`으로 표시한다. `pnpm test` 195개(새 5개, 변경 전 코드에서는 5개 모두 실패), `pnpm test:typecheck`, `pnpm build` 통과. Tauri 창에서는 확인하지 않았다.

2026-12-16 macOS arm64(Rust 1.99.1), CI 다중 OS·clippy(KAN-8): CI의 Rust 작업이 `cargo clippy -D warnings`를 함께 돌리고, macOS·Windows 러너에서 `cargo check --all-targets`로 OS 전용 코드를 컴파일한다(clippy는 ubuntu에서만). 기존 clippy 경고 4개 중 3개를 정리하고 1개(`visit_run` 인자 8개)는 사유와 함께 허용했다. PR #41 CI 6개 작업 통과.

2026-12-16 macOS(Node 26.15.0), 도구 루프 OpenAI 거절 응답 분류(KAN-12): 도구 루프(`providers/tool-session.ts`)의 OpenAI 경로에서 거절 응답이 빈 답변 실패("최종 답변이 비어 있습니다.") 대신 거절 오류로 전달되어 `MODEL_REFUSAL`로 분류된다. 거절과 함께 온 도구 호출은 실행하지 않는다. Runtime 290개 통과(회귀 테스트 1개 추가). 모의 응답 검증이며 Live 호출은 하지 않았다.

2026-12-16 macOS(Node 26.15, pnpm 10.34.9), 스토어 구독 정리(KAN-9): 화면마다 필요한 스토어 필드만 구독하고 그래프를 메모이제이션해, 입력창에 글자를 칠 때 Sidebar와 그래프가 다시 그려지지 않는다(Home 요청 9글자 입력에 Sidebar 9회, Workflow 자료 10글자 입력에 그래프 10회이던 추가 렌더 → 0회, jsdom 렌더 횟수 테스트). `pnpm test` 203개, `pnpm test:typecheck`, `pnpm build` 통과.

2026-12-16 macOS(Node 26.15), 응답 크기 초과 오류 분류(KAN-11): 모델 응답이 1MB 한도를 넘으면 실행 실패가 `MODEL_CONNECTION_ERROR` 대신 `MODEL_RESPONSE_TOO_LARGE`와 원인 문구로 기록된다. 화면은 기존 `MODEL_` 안내(모델 연결 설정 또는 모델 응답 확인)를 보여 준다. Runtime 291개 통과. Live 호출은 확인하지 않았다.

2026-12-17 macOS 27.3 arm64, WebView 콘텐츠 보안 정책(KAN-7, [PR #40](https://github.com/Agent-orchestration-team/agent-orchestration/pull/40)): `tauri.conf.json`의 `csp`를 명시 정책으로 바꿨다(스크립트·스타일은 앱 자체 출처만, Tauri IPC 허용). 빌드본(`pnpm tauri build --debug --no-bundle --ci`)의 실제 창에서 Home→Demo 계획→그래프→실행 승인→결과 Markdown 표시까지 통과했고, 관찰 코드를 넣은 진단 빌드에서 CSP 위반·IPC 폴백 경고·JS 오류는 각 0건이었다. `pnpm tauri dev --no-watch`의 실제 창에서도 Demo 실행이 통과했다. 개발 모드는 창이 Vite를 직접 읽어 CSP가 적용되지 않는다. Windows·Linux 실제 창은 확인하지 않았다. 상세는 [Tauri CSP 검증](../validation/tauri-csp.md).

2026-12-17, Runtime 계약·통합 방안 문서(KAN-27, [PR #66](https://github.com/Agent-orchestration-team/agent-orchestration/pull/66)): Sidecar protocol v1 계약을 [Runtime Sidecar 계약](../architecture/runtime-sidecar-contract.md)에, 앱 경로와 sidecar 경로의 비교와 통합 선택지를 [Runtime 실행 경로 비교와 통합 방안](../architecture/runtime-execution-paths.md)에 적었다. 총괄은 B안으로 KAN-28을 하고 KAN-29에서 C안으로 넘어가기로 정했다(2026-12-17). 코드는 바꾸지 않았다.

2026-12-17 macOS(Node 26.15.0), 생성 평가 조건과 준비 검사 채점(KAN-30, [PR #69](https://github.com/Agent-orchestration-team/agent-orchestration/pull/69)): `evaluate:generation`에 구조 보정 최대 횟수 옵션(`--max-repairs 0~5`)을 더하고 보고서에 `max_repairs`를 기록한다. `compare:generation`은 한도가 다른 보고서를 비교하면 조건이 다르다고 표시한다. 사례 파일은 100개까지 받는다. 사례의 선택 필드 `readiness_checks`로 준비 검사 판정·이유 코드를 채점해 판정 일치율, 이유 코드별 정밀도·재현율, 과잉 차단률을 분모와 함께 낸다(채점 버전 3, 버전이 다르면 비교하지 않음). Runtime 302개 통과(평가 테스트 10개 추가, 병합 뒤 `develop` CI). DEMO·테스트로만 확인했고 Live 평가는 하지 않았다.

2026-12-17, 에이전트 내부 설계 문서(KAN-32, [PR #72](https://github.com/Agent-orchestration-team/agent-orchestration/pull/72)): [에이전트 내부 설계](../architecture/agent-internals.md)에 단계 실행의 문맥 구성·출력 계약·Provider 공통 계약·Agent Loop와 Runtime·Tool Gateway 경계의 설계 기준을 적었다. 총괄 결정 9개(D1~D9, 2026-12-17)를 9장 "결정된 것"에 담당 작업과 함께 반영했다. KAN-15~18이 이 문서를 따른다. 코드는 바꾸지 않았고 Live 호출은 하지 않았다.

2026-12-17, UI 설계 명세(KAN-31, [PR #73](https://github.com/Agent-orchestration-team/agent-orchestration/pull/73)): [UI 설계 명세](../design/ui-spec.md)에 편집 상태 화면·Node Inspector·실행 중 단계 상태 표시·확인 창과 오류 화면의 구성·모양·문구 기준을 적었다. KAN-22~25가 화면 표시에서 이 문서를 따른다. 범위는 UI로 좁혔고(총괄 결정 2026-12-17), 조작 방식 같은 UX는 정하지 않고 보류 목록으로 남겼다. 총괄 결정 5개는 8장 "결정된 것"에 반영했다. 화면 코드는 바꾸지 않았고 실기 확인은 하지 않았다.

2026-12-17, 앱 계획의 sidecar 실행(KAN-28, [PR #67](https://github.com/Agent-orchestration-team/agent-orchestration/pull/67)): sidecar protocol v1에 `task.run`을 더해 앱 계획을 같은 실행 엔진·`desktop-tasks` 저장·`agent_task` 응답 형식으로 실행하고, 단계 진행 이벤트와 실행 중 취소를 받을 수 있다. 단계 이벤트에는 실행 ID(`runId`)가 들어간다. `task.run` 전용 오류 코드는 계획 없음 `TASK_NOT_FOUND`, 저장 실패 `SAVE_ERROR`다. 검토 단계는 자동 수정이 이어지는 동안 완료로, 사람이 봐야 할 때(`needs_review`)만 확인 필요로 보낸다. 요청 한 줄 한도는 1,000,000바이트. 계약 문서에 `task.run`을 반영했다. Rust·화면 연결은 아직 없다(KAN-19·20·25). Runtime 311개, 데스크톱 203개 통과. Live 미실행.

2026-12-17, 기록 모델과 실행기(KAN-29, [PR #77](https://github.com/Agent-orchestration-team/agent-orchestration/pull/77)·[PR #78](https://github.com/Agent-orchestration-team/agent-orchestration/pull/78)): 계약 문서(#77)에 실행 기록과 이벤트의 `runId`·`sequence`·`reason`, 병렬 `task.run`을 적었다. 실행기를 준비 큐 방식으로 바꾸고 실행 기록에 단계별 실행(NodeRun)·시도(Attempt) 기록을 더했다(#78). 동시 실행 수는 1로 고정해 동작은 전과 같다. 예전 경로 이벤트에 실행 ID를 넣었다. Runtime 322개 통과. Live 미실행.

2026-12-17, 병렬 실행(KAN-40, [PR #79](https://github.com/Agent-orchestration-team/agent-orchestration/pull/79)): 앱 계획 실행에서 의존 없는 단계를 동시에(기본 4, 설정 1~8) 돌린다. 한 갈래의 실패는 그 후손만 막고, 이벤트에 순번이 붙으며, 429·5xx는 1회 다시 시도한다. 최종 검토가 수정을 요청하면 검토 직전 작업을 모두 다시 돌린다. Runtime 335개, 데스크톱 203개 통과. Live 미실행.

2026-12-17, 병렬 계획 허용(KAN-39, [PR #76](https://github.com/Agent-orchestration-team/agent-orchestration/pull/76)): 계획 검사가 병렬 갈래가 있는 비순환 그래프를 받는다. 새 검사 코드 `UNREACHABLE_NODE`·`NOT_REVIEWED`를 더하고 `NON_SEQUENTIAL_GRAPH`를 없앴으며, `REVIEW_RESULT_MISSING`·`REVIEW_NOT_LAST`·`BOUNDARY_ORDER`의 뜻을 바꿨다. 생성 프롬프트 0.2.0, 미리보기는 의존 묶음을 표시한다. KAN-40 병합 뒤 병합했고, 병렬 테스트가 모두 실제 계획 검사를 거치는 실행 진입점으로 돌도록 바꿔 테스트 전용 진입점(`executeUncheckedPlanForTests`)을 없앴다. Demo·고정 응답 테스트로 갈래 3개 계획이 앱 경로에서 검사·저장·병렬 실행·완료되는 것, 자동 수정에서 검토 직전 갈래가 모두 다시 도는 것, 새 코드로 막힌 계획이 모델 호출 없이 실행되지 않는 것을 확인했다. Runtime 343개, 데스크톱 203개 통과. Live 미실행. 앱 화면은 새 검사 코드를 일반 문구로 보여 준다.

2026-12-17, 병렬 계획 검사 코드의 화면 문구(KAN-43, [PR #85](https://github.com/Agent-orchestration-team/agent-orchestration/pull/85)): 계획 생성이 검증에 실패했을 때 나오는 확인 항목에 새 코드 `UNREACHABLE_NODE`·`NOT_REVIEWED`의 문구를 넣고, 뜻이 바뀐 `BOUNDARY_ORDER`·`REVIEW_NOT_LAST`·`REVIEW_RESULT_MISSING`의 문구를 맞췄다. 이제 이 코드들은 일반 문구가 아니라 코드별 확인 항목으로 나온다. 프런트엔드 205개 통과(KAN-42 병합 커밋 CI). 실제 창에서 문구는 확인하지 않았다.

2026-12-17, 사용자 취소와 시간 초과 구분(KAN-42, [PR #86](https://github.com/Agent-orchestration-team/agent-orchestration/pull/86)): 앱 계획 실행이 멈추면 Runtime이 사용자 취소(`CANCELLED`)와 전체 300초 제한 시간(`RUN_TIMEOUT`)을 나눠 보내고, 화면은 취소일 때 「취소됨」 문구를 보인다. 예전 기록의 `CANCELLED_OR_TIMEOUT`은 계속 읽힌다. 단계 이벤트는 둘을 가르지 않고(둘 다 `Cancelled`, 뒤 단계 `Skipped` + `reason: "cancelled"`) 실행 결과의 오류 코드만 나뉜다. [UI 설계 명세](../design/ui-spec.md) 5.1의 해당 문장을 이 기준으로 고쳤다. Runtime 347개, 프런트엔드 205개 통과. 고정 응답 자동 테스트로 확인했고, 실제 앱 창에서 「취소됨」 문구는 확인하지 않았다. Live 미실행.

2026-12-17, 이어하기·재시도 설계 문서(KAN-44, [PR #87](https://github.com/Agent-orchestration-team/agent-orchestration/pull/87)): [이어하기·재시도 설계](../architecture/resume-retry-design.md)에 병렬 기록 기준(노드 ID) 이어하기, 이 단계부터 다시, 확보된 결과로 계속, 자동 재시도의 설계 기준을 적었다. 총괄 결정 10개(2026-12-17)를 반영했고, 설계 5장의 구현 작업 9개 가운데 6개는 새 작업 KAN-45~50으로 등록했고, 나머지 3개는 팀원 몫으로 2026-12-18에 등록했다: C1 중단된 실행 식별(KAN-52, 코어 KAN-19와 같은 자리), F1 재사용·부분 결과·중단됨 표시(KAN-53, 프런트 KAN-25와 같은 자리), A2 자동 재시도 2회(KAN-54, KAN-17 뒤). 코드는 바꾸지 않았다.

2026-12-17, 계획 단계의 일부 입력 허용 표시(KAN-48, [PR #94](https://github.com/Agent-orchestration-team/agent-orchestration/pull/94)): 계획 형식의 작업 단계에 `task.partial_input`(기본 `false`)을 더했다. 선행 작업 단계가 둘 이상인 단계(최종 검토 포함)에만 켤 수 있고, 아니면 계획 검사가 `PARTIAL_INPUT_NOT_FAN_IN`으로 막는다. 생성 프롬프트 0.3.0, 미리보기는 "일부 입력 허용"을 표시하고, 화면은 새 검사 코드의 문구를 보인다. 실행에서 이 표시를 쓰는 것은 KAN-49다. 앱 화면의 단계 상세에는 아직 나오지 않는다(Rust `workspace_query`가 이 값을 넘기지 않음). Runtime 359개, 데스크톱 205개 통과(KAN-45 병합 커밋 `cb49532` 검사의 Runtime·프런트엔드 작업 로그. 이 실행 전체는 macOS 컴파일 작업이 다음 병합으로 취소돼 `cancelled`로 끝났다). 자동 테스트(고정 응답)와 Demo 실행으로 확인했고, 실제 앱 창은 확인하지 않았다. Live 미실행.

2026-12-17, 노드 ID 기준 이어하기(KAN-45, [PR #95](https://github.com/Agent-orchestration-team/agent-orchestration/pull/95)): 이어하기가 저장된 단계를 순서가 아니라 노드 ID로 찾아 재사용해 병렬 실행 기록도 이어지고, 위치 재생이 어긋나 거짓 실패로 끝나던 경우가 없어졌다. 어긋난 기록은 모델을 부르기 전에 `ResumeError`로 멈춘다. 새 기록에 재사용 출처(`reused_from`)·`cause: reused`·이어 세는 시도 번호를 남기고, [Runtime Sidecar 계약](../architecture/runtime-sidecar-contract.md) 3.10에 이 필드를 적었다. 순차 계획 결과는 예전과 같다. Runtime 호출 경로는 KAN-46, Rust·화면 연결은 KAN-50이다. Runtime 359개, 프런트엔드 205개 통과(`cb49532` 검사의 Runtime·프런트엔드 작업 로그. 이 실행 전체는 macOS 컴파일 작업이 다음 병합으로 취소돼 `cancelled`로 끝났다). Live 미실행.

2026-12-17, 앱 이어하기 명령(KAN-46, [PR #96](https://github.com/Agent-orchestration-team/agent-orchestration/pull/96)): 상주 sidecar에 `task.resume`(실행)과 `task.resumePlan`(조회, 모델 호출 없음)을 더하고, 한 번 실행 경로에 `resume` 동작을 더했다. 실패·취소된 실행과, 사용자가 확인한 중단된 실행(`recoverInterrupted`)을 이어한다. 재사용한 단계는 `Completed` + `reused: true` 이벤트로 알린다. 앱 화면에서 부르는 길은 아직 없다(KAN-50). Runtime 364개, 프런트엔드 205개 통과(병합 커밋 `8805c4b` 검사). Live 미실행.

2026-12-18, 이 단계부터 다시(KAN-47, [PR #97](https://github.com/Agent-orchestration-team/agent-orchestration/pull/97)): 끝난 실행에서도 단계를 골라 그 단계와 뒤 단계만 다시 돌리고(`from`), 나머지는 저장된 결과를 쓴다. 다시 돌리지 않는 단계는 마지막으로 완료한 결과(자동 수정 뒤 결과)를 쓴다(총괄 결정 2026-12-17). `task.resumePlan`이 실행 전에 다시 돌 단계를 돌려준다. 앱 화면에서 부르는 길은 아직 없다(KAN-50). Runtime 370개, 프런트엔드 205개 통과(병합 커밋 `fe13572`의 검사는 다음 병합으로 취소돼, 그 뒤 처음 끝까지 돈 문서 PR #99 병합 커밋 `97511c2` 검사 값). Live 미실행.

2026-12-18, 확보된 결과로 계속(KAN-49, [PR #100](https://github.com/Agent-orchestration-team/agent-orchestration/pull/100)): 실패로 끝난 실행에서 실패한 단계를 빼고(`exclude`) 이어서 실행한다. 일부 입력 허용(`partial_input`) 단계만 빠진 입력을 비운 채 돌고, 막힌 단계 뒤의 일부 입력 허용 단계도 돈다(총괄 결정 2026-12-18). 허용하지 않은 단계는 `blocked`로 남는다. 최종 검토가 막히면 모델을 부르기 전에 거부한다(`canExclude`). 기록에 부분 결과 표시(`partial`)를 남긴다. `from`과 `exclude`는 함께 받지 않는다. 앱 화면에서 부르는 길은 아직 없고(KAN-50), 부분 결과의 화면 표시도 아직 없다(프런트 몫, KAN-53). Runtime 382개 통과(병합 커밋 `6770764`의 검사는 다음 병합으로 취소돼, 그 뒤 처음 끝까지 돈 KAN-57 병합 커밋 `1f64480` 검사 값. KAN-57은 Runtime을 바꾸지 않았다). Live 미실행.

2026-12-18, 단계 상세의 일부 입력 허용 표시(KAN-57, [PR #109](https://github.com/Agent-orchestration-team/agent-orchestration/pull/109)): 앱의 계획 조회(Rust `workspace_query`)가 단계의 `partial_input`을 넘기고, 화면의 단계 상세가 켜진 단계에 「일부 입력 허용」 한 줄을 보인다. 실행 기록 보기에서도 같은 값이 넘어온다. KAN-48 문단의 "단계 상세에는 아직 나오지 않는다"는 이 작업으로 해결됐다. 프런트엔드 207개, Rust 단위 20개·수신 IPC 1개·Workspace IPC 2개 통과(병합 커밋 `1f64480` 검사). 실제 macOS 창(디버그 빌드)에서 표시를 작업자가 확인했다. 이 확인은 격리 폴더의 Demo 계획·실행 기록(`record.json`·`execution.json`)에 `partial_input: true`를 직접 넣어 읽기·표시를 본 것이고, 실제 합류 계획을 만들고 실행하는 흐름과 Windows 창은 확인하지 않았다. Live 미실행.

2026-12-18, 이어하기 재생 중 취소 기록과 손상된 계획 거부(KAN-55, [PR #107](https://github.com/Agent-orchestration-team/agent-orchestration/pull/107)): 이어하기가 저장된 결과를 다시 쓰는 도중 취소되면 그 시도가 `cause: reused`와 원래 시도 번호를 유지한다. `reused_from`은 가장 최근에 완료된 재사용 시도의 출처만 가리킨다. 계획의 노드·연결 목록에 객체가 아닌 항목이 있는 손상된 스냅샷은 읽기 전에 `ResumeError`로 거부한다. KAN-45 리뷰 후속 수정이고 화면·Rust는 바뀌지 않았다. Runtime 385개 통과(병합 커밋 `ef7d3af` 검사). Live 미실행.

2026-12-18, 손상된 실행 기록의 이어하기 오류 코드(KAN-56, [PR #108](https://github.com/Agent-orchestration-team/agent-orchestration/pull/108)): `task.resume`·`task.resumePlan`이 손상된 `execution.json`(깨진 JSON, 객체가 아닌 값, 문자열 `id`가 없는 기록)을 만나면 `OPERATION_FAILED`를 돌려준다. 그 계획 아래에 실행 기록 파일이 없거나, 파일 안의 실행 ID가 요청한 실행 ID와 다르면 `RUN_NOT_FOUND`다. KAN-46 리뷰 후속 수정이고 화면·Rust는 바뀌지 않았다. Runtime 386개 통과(병합 커밋 `f65a704` 검사). Live 미실행.

2026-12-18, UI 설계 명세에 이어하기 표시 추가(KAN-59, [PR #113](https://github.com/Agent-orchestration-team/agent-orchestration/pull/113)): [UI 설계 명세](../design/ui-spec.md) 5.5에 재사용됨·뺀 단계·일부 입력·부분 결과·중단됨·이어한 실행의 문구와 모양을 적고, 5.1의 건너뜀 원인을 이벤트 `reason`과 기록 `node_runs` 기준으로 고쳤다. UI 결정 D6~D11은 총괄이 2026-12-18에 확정했고, 같은 날 Runs 목록의 이어한 실행은 원래 실행 번호 없이 「이어한 실행」으로만 보이도록 다시 정했다. 문서만 바뀌었고 화면 구현은 KAN-53(#102)이다. 조작 방식·흐름은 정하지 않았다(11장). 병합 커밋 `46924b7`의 검사는 다음 병합으로 취소됐고, 문서만 바뀌어 테스트 수는 적지 않는다.

2026-12-18, 실행 기록 조회가 이어하기 정보를 넘김(KAN-60, [PR #115](https://github.com/Agent-orchestration-team/agent-orchestration/pull/115)): `workspace_query`의 `get_run`이 `execution.json`의 `resumed_from`·`resume`·`partial`·`node_runs`를 기록의 이름 그대로 화면에 넘긴다. 목록 줄은 참일 때만 붙는 `resumed`·`hasPartial`만 받는다(실행이 많은 목록의 응답 크기 제한 때문). 형식이 어긋난 값은 그 값만 빼고 나머지 기록을 읽는다. 화면 표시는 바뀌지 않았고 KAN-53(#102)의 선행이다. UI 설계 명세 5.5 머리와 10장 C8을 이 기준으로 고쳤다(KAN-61). 프런트엔드 209개, Runtime 386개, Rust 단위 22개·수신 IPC 1개·Workspace IPC 4개 통과(병합 커밋 `f3c94c1` 검사). 고정 기록 테스트로 확인했고, 실제 Runtime이 만든 기록, 실제 앱 창, Windows에서는 확인하지 않았다. Live 미실행.

2026-12-22, `develop`·`main` 검사가 뒤 병합에 취소되지 않음(KAN-66, [PR #125](https://github.com/Agent-orchestration-team/agent-orchestration/pull/125)): 병합 커밋마다 CI 결과가 남는다. 이 아래 문단의 테스트 개수는 따로 적지 않으면 그 작업의 `develop` 병합 커밋 검사 로그에서 읽은 값이다. `d18921c`(KAN-26)·`dde750f`(KAN-15)·`388a76c`(KAN-80)의 실행은 macOS 컴파일 작업이 러너를 배정받지 못해 전체가 `failure`로 끝났고, 나머지 작업은 모두 통과했다.

2026-12-22, 실행 중 승인 설계 문서(KAN-62, [PR #119](https://github.com/Agent-orchestration-team/agent-orchestration/pull/119)): [실행 중 승인 설계](../architecture/approval-design.md)에 앱 계획 실행이 단계 앞에서 승인을 기다리고, 승인·거절한 뒤 새 실행으로 잇는 방법과 구현 순서를 적었다. 정할 것 10가지(Q1~Q10)는 총괄이 2026-12-18에 권장안대로 정했다. 코드는 바꾸지 않았고, 구현은 아래 KAN-65 묶음이다.

2026-12-22, 보안·권한 설계 문서(KAN-67, [PR #127](https://github.com/Agent-orchestration-team/agent-orchestration/pull/127)): [보안·권한 설계](../architecture/security-design.md)에 Tool Gateway의 자리(Rust), 정책 판정(ALLOW·ASK·DENY)과 승인 범위, Secret, 작업 폴더 제한, 외부 전송 검사, 감사 기록과 구현 순서 S1~S11을 적었다. 문서만 바뀌었고 구현은 시작 전이라, 앱 실행 경로의 도구는 지금처럼 막혀 있다.

2026-12-22, Windows의 Runtime 테스트 실패 수정(KAN-68, [PR #140](https://github.com/Agent-orchestration-team/agent-orchestration/pull/140)): Windows에서 동적 import 경로 때문에 실패하던 Runtime 테스트 9개를 고쳤다. 테스트 코드만 바꿨다. Windows 로컬에서 385개 통과·1개 건너뜀(작업자 기록), `develop` 검사(`105f6b5`, Ubuntu)에서 386개 통과. 상세는 [검증 기록](../validation/windows-runtime-import.md).

2026-12-22, Windows 창 제어와 Demo 실기 확인(KAN-26, [PR #131](https://github.com/Agent-orchestration-team/agent-orchestration/pull/131)): 2026-12-20에 `f3c94c1` 디버그 빌드의 실제 Windows 창에서 이동·최대화·복원·최소화·닫기·크기 조절·Snap과 Demo 계획→승인→5/5 완료→`answer.md` 표시를 확인했다. 앱 요청의 CSP 차단과 IPC 폴백 경고는 0건이었다. 제품 코드는 바꾸지 않았다. Live 미실행. 상세는 [검증 기록](../validation/windows-window-controls.md).

2026-12-22, Workflow 그래프 편집(KAN-22, [PR #132](https://github.com/Agent-orchestration-team/agent-orchestration/pull/132)): Workflow 미리보기에서 단계와 연결을 추가·삭제·변경할 수 있다. 자기 연결·중복·순환·Output에서 나가는 연결은 막고 이유를 보인다. Input·Output·최종 검토는 삭제할 수 없다. 편집본은 원본과 분리되고, 실행에는 저장된 원본 계획을 쓴다. 이때는 화면을 떠나면 편집본이 사라졌고, 자동 저장은 KAN-23에서 더했다. 프런트엔드 218개 통과(`75da8b8`). Windows Tauri Demo에서 편집 전환·단계 조작·중복 연결 안내·배치 초기화와 원본 파일 불변을 확인했다. Windows 창의 포트 드래그와 마우스 재연결은 확인하지 않았다. 상세는 [검증 기록](../validation/workflow-graph-editor.md).

2026-12-23, Windows CI의 Runtime 검사(KAN-78, [PR #159](https://github.com/Agent-orchestration-team/agent-orchestration/pull/159)): CI가 Windows 러너에서도 Runtime 타입 검사와 테스트를 돌린다. 386개 중 385개 통과·1개 건너뜀(`54670c1`). 필수 검사로는 지정하지 않았다.

2026-12-23, Windows Rust 테스트 시작 오류 수정(KAN-69, [PR #145](https://github.com/Agent-orchestration-team/agent-orchestration/pull/145)): Windows에서 Rust 라이브러리 테스트가 시작하자마자 `0xc0000139`로 끝나던 문제를 링커 설정(Common Controls v6 매니페스트)으로 고쳤다. Windows 로컬에서 단위 22개·수신 IPC 1개·Workspace IPC 4개 통과(작업자 기록). 상세는 [검증 기록](../validation/windows-rust-test.md).

2026-12-23, 공통 Provider 계약과 Claude 직접 연결(KAN-17, [PR #144](https://github.com/Agent-orchestration-team/agent-orchestration/pull/144)): 모델 연결의 요청·응답·오류 형식을 하나로 맞추고, 오류를 문구가 아니라 코드로 분류한다. `AI_BACKEND=direct`로 두고 `CLAUDE_API_KEY`와 `CLAUDE_MODEL`을 넣으면 채팅과 단계 실행을 Anthropic에 직접 연결할 수 있다. 계획 생성과 도구 호출은 Claude 직접 연결로 할 수 없고 호출 전에 막으므로, 이 연결만으로는 앱에서 새 계획을 만들 수 없다. Runtime 400개 통과(`cf50294`). 모의 HTTP 검증이며 Live 미실행.

2026-12-23, 실행 단계 Context Builder(KAN-15, [PR #147](https://github.com/Agent-orchestration-team/agent-orchestration/pull/147)): 단계 문맥 조립을 `src/execution/context.ts`로 분리했다. 문맥 한도(40,000자)를 넘으면 `CONTEXT_LIMIT` 진단에 입력별 길이와 출처가 남는다. 포트별 출력 목표 글자 수가 포트 상한 20,000자를 넘지 않게 고쳤다. Runtime 414개 통과(`dde750f`). Live 미실행. 상세는 [실행 단계 Context Builder](../../packages/agent-runtime/docs/step-context.md).

2026-12-23, Workflow 편집 되돌리기와 자동 저장(KAN-23, [PR #148](https://github.com/Agent-orchestration-team/agent-orchestration/pull/148)): 단계·연결·배치 변경을 한 세션에서 최대 50건까지 실행 취소·다시 실행할 수 있다. 마지막 변경 500ms 뒤 편집본과 배치를 이 컴퓨터의 localStorage에 저장하고, 앱을 다시 열면 복원한다(되돌리기 이력은 비움). 저장에 실패하면 편집 내용을 화면에 두고 다시 시도할 수 있다. 프런트엔드 227개 통과(`3b8029d`). Windows Tauri Demo에서 되돌리기와 재시작 뒤 복원을 확인했다. 로컬에서 Runtime 테스트와 동시에 돌린 프런트엔드 테스트가 두 번 일부 실패했고(226/227, 225/227) 원인은 확인하지 못했다. 상세는 [검증 기록](../validation/workflow-undo-autosave.md).

2026-12-23, 실행 중 승인 묶음(KAN-65, [PR #157](https://github.com/Agent-orchestration-team/agent-orchestration/pull/157)): 실행 전 확인이 붙은 단계 앞에서 실행이 승인을 기다리며 끝나고, 승인하거나 거절하면 새 실행으로 이어진다. 화면은 기다리는 단계, 요청 내용, 거절의 영향, 결정한 뒤의 실행을 보인다. 이 묶음에는 승인·거절 버튼이 없었고 KAN-77에서 더했다. 계획에 승인 지점을 붙이는 생성 규칙(KAN-75)은 아직 없어, 앱에서 만든 계획에는 승인 지점이 나오지 않는다. 프런트엔드 271개, Runtime 470개(Windows는 468개 통과·2개 건너뜀), Rust 단위 28개·수신 IPC 1개·Workspace IPC 8개 통과(`bee34b0`). macOS 실제 앱 창(`780c487` 디버그 빌드, 시험용 승인 기록과 Demo)에서 표시와 편집을 확인했다. 연결을 끄는 도중의 카드 강조와 되돌리기 버튼의 마우스오버 안내는 앱 창에서 보지 못했다. 이 묶음의 Windows 실제 앱 창 확인과 Live는 미실행. 묶음에 든 작업은 다음과 같다.

- KAN-63([PR #122](https://github.com/Agent-orchestration-team/agent-orchestration/pull/122)): 계획의 작업 단계에 실행 전 확인 표시(`task.hitl_policy`, `task.hitl_reason`)를 둘 수 있다. 한 계획에 3개까지다. 생성 응답 스키마에는 넣지 않아 모델이 이 표시를 붙이면 거부한다.
- KAN-64([PR #128](https://github.com/Agent-orchestration-team/agent-orchestration/pull/128)): 승인 지점 앞에서 실행이 `waiting_approval`로 기록되고 끝난다. 승인과 관계없는 갈래는 끝까지 돈다. `task.approve`(sidecar)와 `agent_task`의 `approve`가 새 실행을 만들고, 끝난 단계는 다시 부르지 않는다. 같은 대기 기록은 한 번만 결정할 수 있다(결정 표식 `desktop-tasks/<taskId>/approvals/`).
- KAN-70([PR #141](https://github.com/Agent-orchestration-team/agent-orchestration/pull/141)): [UI 설계 명세](../design/ui-spec.md) 5.6에 승인 대기, 승인 요청, 결정 기록, 거절한 뒤의 실행 표시를 적었다. UI 결정 D12~D21은 총괄이 2026-12-22에 확정했다.
- KAN-72([PR #142](https://github.com/Agent-orchestration-team/agent-orchestration/pull/142)): 거절한 단계를 빼고 확보된 결과로 새 실행을 잇는다. 최종 검토까지 막히면 모델을 부르지 않고 `cancelled`와 `APPROVAL_REJECTED`로 끝낸다. 조회 응답은 이미 결정한 기록인지(`approvalDecided`)와 거절의 영향(`reject_impact`)을 알려 준다.
- KAN-74([PR #151](https://github.com/Agent-orchestration-team/agent-orchestration/pull/151)): 승인 대기 때문에 큐에서 빠진 뒤 단계가 대기 기록에 `queued`가 아니라 `pending`으로 남는다. 화면 표시와 실행 결과는 같다.
- KAN-76([PR #156](https://github.com/Agent-orchestration-team/agent-orchestration/pull/156)): 목록·계획·결과·실행 흐름에 「승인 대기」, 확인 이유, 받을 자료, 거절의 영향과 결정한 뒤의 실행을 보인다. 끝난 실행의 단계 상태는 `node_runs[]`에서 읽는다. 상세는 [검증 기록](../validation/approval-display.md).
- KAN-73([PR #149](https://github.com/Agent-orchestration-team/agent-orchestration/pull/149)): 명세의 승인 화면을 거절 구현에 맞추고 D22~D24(결정한 대기 기록, 일부만 거절한 실행, 건너뛴 카드의 원인 문구)를 확정했다.

2026-12-23, Windows CI의 Rust 검사(KAN-79, [PR #161](https://github.com/Agent-orchestration-team/agent-orchestration/pull/161)): CI가 Windows 러너에서도 Rust 단위·IPC 테스트를 돌린다. 단위 28개·수신 IPC 1개·Workspace IPC 8개 통과(`6540ae5`). 필수 검사로는 지정하지 않았다.

2026-12-28, Workflow 실행 중 단계 상태와 진행률(KAN-25, [PR #133](https://github.com/Agent-orchestration-team/agent-orchestration/pull/133)): 실행 중 화면의 그래프 카드와 Steps 목록에 단계 상태를 배지와 아이콘으로 보이고, 진행률과 현재 위치, 수정 횟수, 재검토, 건너뛴 이유를 함께 보인다. 지금은 브라우저 미리보기의 고정 예시 이벤트로만 움직인다. 실제 앱의 단계 이벤트 연결은 KAN-20 이후 범위다. 프런트엔드 292개 통과(`7ad32b1`). Windows Tauri Demo에서는 단계 이벤트 없이 실행해 결과까지 확인했다. 실행 중 화면의 승인 대기 표시와 188px 카드의 배지 줄바꿈은 단계 이벤트를 연결한 뒤 확인한다. Live 미실행. 상세는 [검증 기록](../validation/workflow-step-status.md).

2026-12-25 Windows, [Node Inspector 검증](../validation/node-inspector.md) (KAN-24). Edge 고정 예시와 Tauri Demo에서 편집·저장·키보드 조작을 확인했다. 앱을 다시 열었을 때 세 필드가 복원됐고 원본 파일은 그대로였다.

2026-12-29, 글자와 포커스 표시의 대비(KAN-80, 명세 [PR #169](https://github.com/Agent-orchestration-team/agent-orchestration/pull/169)·화면 [PR #170](https://github.com/Agent-orchestration-team/agent-orchestration/pull/170)): 배지·보조 글자·오류 문구와 포커스 색을 [UI 설계 명세](../design/ui-spec.md) 7.1에 맞췄다. 계산값과 브라우저 미리보기(고정 예시)에서 글자 4.5:1, 포커스 3:1을 넘는다. 남은 미달은 명세가 예외로 둔 건너뛴 카드의 머리와 이름, 명세에 색이 없는 빈 화면의 장식 기호 `◇`다. 실행 단위와 계획의 「실패」 아이콘은 ×다. 명세에 함께 정한 「확인 필요」로 끝난 최종 검토의 「일부 입력」 표시(D29)는 화면에 아직 없다. 프런트엔드 306개 통과(`388a76c`). 실제 앱 창(macOS·Windows)은 확인하지 않았다. 상세는 [대비 검증](../validation/ui-contrast.md).

2026-12-29, 실행 중 승인·거절 제출(KAN-77, [PR #166](https://github.com/Agent-orchestration-team/agent-orchestration/pull/166)): 승인을 기다리는 단계마다 승인이나 거절을 고르고, 고른 단계만 한 번에 제출한다. 거절이 있으면 영향을 다시 보여 주고 확인받는다. 처리되면 새 실행으로 이동하고 원래 기록은 그대로 남는다. 결과가 불명확하거나 저장에 실패하면 기록을 다시 조회할 때까지 다시 제출할 수 없다. 브라우저 미리보기에서는 제출할 수 없다. 프런트엔드 317개 통과(`7fffeb1`). Windows Tauri 창에서 승인 지점을 직접 넣은 Demo 계획으로 승인과 거절을 확인했다(최초 구현 때, 리뷰 반영 뒤에는 다시 하지 않음). macOS 앱 창, 화면 낭독기 음성, Live는 미실행. 상세는 [검증 기록](../validation/approval-actions.md).

2026-12-29, Structured Output 틀(KAN-16, [PR #146](https://github.com/Agent-orchestration-team/agent-orchestration/pull/146)): 모델에게 정해진 형식의 답을 요청하고 검사하는 코드를 `src/providers/structured.ts`로 모았다. 연결마다 요청 방식(strict·relaxed·prompt)을 표로 정하고, 받은 답은 어느 연결이든 로컬에서 검증한다. 형식을 요청할 수 없는 연결은 호출 전에 막는다. 학교 Gateway의 Claude로 계획을 만들 때만 예외로 형식을 지시문에 적어 보낸다(총괄 승인 2026-12-23). Gemini 직접 연결의 구조화 출력은 아직 지원하지 않는다(KAN-18). Runtime 492개 통과(`bcd88b4`, Windows는 490개 통과·2개 건너뜀). 모의 HTTP 검증이며 Live 미실행. 상세는 [Structured Output 틀](../../packages/agent-runtime/docs/structured-output.md).

2026-12-29, 펼친 사이드바의 내용(KAN-81, [PR #173](https://github.com/Agent-orchestration-team/agent-orchestration/pull/173)): 사이드바를 펼친 상태에서도 안의 내용이 누른 메뉴를 따른다. 전에는 어느 메뉴를 눌러도 Workflows 목록이 그대로였다. Workflow 목록과 아래쪽 「새 업무 시작」 버튼은 이제 Workflows 메뉴에서만 보인다. 프런트엔드 318개, Runtime 492개, Rust 단위 28개·수신 IPC 1개·Workspace IPC 8개 통과(`1722840`). 브라우저 미리보기(Chromium·WebKit)로 확인했고, 실제 앱 창(macOS·Windows)은 확인하지 않았다.

2026-12-30, Claude·Gemini 직접 연결로 계획 만들기(KAN-100): `AI_BACKEND=direct`에서 `WORKFLOW_PROVIDER`를 `claude`나 `gemini`로 두고 본사 키와 모델을 넣으면 계획을 만들 수 있다. 받은 계획은 기존 검증과 보정을 그대로 거친다. 지원하지 않는 모델은 호출 전에 막는다. 병합 전인 KAN-18의 Gemini 요청 형식을 필요한 만큼 가져와 Gemini 단계 실행도 함께 열렸다. 도구 호출은 Claude 직접 연결로 아직 할 수 없다. Runtime 549개 중 547개 통과·2개 건너뜀(Windows). 모의 HTTP 검증이며 Live 미실행. Claude가 계획 스키마를 복잡도 한도로 거절하는지는 실제 키로 확인해야 한다. 상세는 [검증 기록](../validation/direct-plan-generation.md).

## 다음 순서

1. macOS에서 창 버튼 배치 확인(Demo 계획→승인→실행 흐름은 KAN-7에서 확인). Windows 창 제어와 Demo 흐름은 KAN-26에서 확인했다. 그 뒤 들어온 화면은 실제 앱 창에서 본다: macOS는 실행 중 화면(KAN-25)과 승인·거절 제출(KAN-77), macOS와 Windows 모두 글자 대비와 포커스(KAN-80), 사이드바(KAN-81).
2. 새 화면에서 Live 계획 생성·실행·검토 필요 결과 확인. Claude·Gemini 직접 연결의 계획 생성(KAN-100)도 실제 키로 확인한다.
3. Node 24·Rust 1.99.1 환경에서 전체 검증 재실행. 단계 설정은 macOS에서도 키보드 조작과 편집본 복원을 확인한다.
4. 화면과 Runtime 사이에 남은 연결: 실제 앱의 단계 이벤트와 실행 중 취소(KAN-19·20), 계획에 승인 지점을 붙이는 생성 규칙(KAN-75), 화면에서 이어하기 부르기와 결과 표시(KAN-50·53).
5. 제출처 확정 후 표시명·식별자 결정, Runtime 동봉 독립 설치본 구성과 깨끗한 환경 검증.

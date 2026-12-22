# Windows 창 제어와 Demo 실기 검수

2026-12-20 KST · KAN-26 · [GitHub #61](https://github.com/Agent-orchestration-team/agent-orchestration/issues/61) · **실기 확인 완료 · 필수 검사 미통과**

기준은 `develop`의 `f3c94c1ece376aac987adb08c46a9f46044ff571`이다. 일반 창 이동, 창 버튼과 Demo 결과 표시를 확인했다. 사용자가 오른쪽 테두리 조절, 마우스 Snap과 콘솔 기록 구간을 추가로 확인했다.

## 환경과 실행 조건

- Windows 26H2 26300.10251, WebView2 159.0.4402.55, Node 24.22.3, npm 11.21.3, pnpm 10.34.9, Rust 1.99.1
- [CSP 검증 기록](tauri-csp.md)에 따라 `pnpm tauri build --debug --no-bundle --ci`로 빌드했다. 실행마다 별도 임시 폴더를 `AGENT_WORKSPACE_DATA_DIR`로 지정하고 실제 Windows 창에서 Demo를 사용했다.
- 최초 검수한 실행 파일 SHA-256은 `BAE51212B14208B64CE323C588E12CEA31766348B6FE30E47C88BF08291E29FA`이다. 이후 Cargo 검사가 실행 파일을 교체했다. 창 이동 재검수 전 Tauri 빌드를 다시 생성했다. 새 실행 파일의 SHA-256은 837A24605C08B1B12A7529604A98B1BCE3C68E2B58E481B468A285DD7FA9B462이다.

## 실기 결과

화면과 Windows UI 자동화에서 관찰한 결과를 요약했다. 화면 좌표와 창 크기는 각 관찰 시점의 값이다.

| 항목 | 판정 | 조작과 관찰 |
| --- | --- | --- |
| AC-1 최대화·복원 | 통과 | 빈 타이틀바 더블클릭으로 1536×816과 1442×864 사이를 전환했다. |
| AC-1 이동 | 통과 | 창을 줄인 뒤 빈 타이틀바를 끌었다. 크기 1389×1102를 유지하며 좌상단이 (531, 0)에서 (276, 234)로 이동했다. |
| AC-2 창 버튼 | 통과 | 확대·복원 버튼을 확인했다. 최소화 후 Minimized, 재활성화 후 Normal을 관찰했다. 닫기 버튼 클릭 후 앱과 해당 WebView2 프로세스가 종료됐다. |
| AC-3 크기 조절 | 통과 | 왼쪽 테두리를 끌어 너비가 1818에서 1431로 바뀌었다. 자동 조작에서 변화가 없던 오른쪽 테두리는 사용자가 직접 끌어 너비 변경을 확인했다. |
| AC-3 Snap | 통과 | 작업 영역 1920×1020에서 Win+Left와 Win+Right로 좌우 배치 및 복원을 확인했다. 사용자가 마우스로 창을 화면 왼쪽 끝까지 끌어 Snap 동작을 확인했다. |
| AC-4 Demo | 통과 | 개념 설명 예시로 계획을 생성하고 승인했다. 5/5 단계 완료와 answer.md 표시를 확인했다. 격리 폴더에 plan.md 7348바이트와 answer.md 175바이트가 생성됐다. |
| AC-5 CSP·IPC | 통과 | 앱 요청의 CSP 차단 0건, `IPC custom protocol failed` 경고 0건. 콘솔에서 차단된 5건은 모두 DevTools의 작업공간 자동 탐색 요청(`/.well-known/appspecific/com.chrome.devtools.json`)이므로 앱 요청 판정에서 제외했다. 사용자가 Preserve log를 켜고 새로고침부터 Demo 5/5 완료 및 answer.md 표시까지 확인했다. |
| AC-6 환경·증거 | 기록 완료 | 환경과 조작 결과를 기록했다. 사용자가 제공한 콘솔 캡처 3장을 대조했다. |

차단된 요청 5건은 모두 tauri.localhost의 /.well-known/appspecific/com.chrome.devtools.json 경로였다. [DevTools 작업공간 자동 탐색 경로](https://developer.chrome.com/docs/devtools/automatic-workspaces)와 일치한다. ipc.localhost는 connect-src 허용 목록에 포함되어 검색된 문구로, 같은 메시지를 중복 집계하지 않았다.

## 로컬 회귀 검사

- 통과한 검사는 프런트엔드 타입 검사·테스트 209건·빌드, Runtime check, Rust clippy와 check다.
- **Runtime 테스트 실패** ([KAN-68 · #129](https://github.com/Agent-orchestration-team/agent-orchestration/issues/129)) — 저장소 루트에서 `npm.cmd --prefix packages/agent-runtime test` 실행 시 386건 중 376건 통과, 9건 실패, 1건은 상태 미확인이다. 첫 실패는 `tests/resume-from.test.ts`의 완료 실행 재실행 사례다. `ERR_UNSUPPORTED_ESM_URL_SCHEME`에 `c:`가 표시됐다. resume-from 1건, resume-partial 1건, sidecar-task 4건, task-resume 3건이 공통으로 fileURLToPath로 변환한 Windows 절대 경로를 import(screenRun)에 전달한다. 이 경로의 드라이브 문자가 오류에 표시된 스킴과 일치한다.
- **Rust 테스트 실행 실패** ([KAN-69 · #130](https://github.com/Agent-orchestration-team/agent-orchestration/issues/130)) — 앱 종료 후 `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` 실행 시 컴파일은 성공했으나 테스트 실행 파일 시작 단계에서 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`가 재현됐다. 단위·IPC 테스트는 실행되지 않았다. 앱 실행 중 발생했던 파일 교체 오류(os error 5)는 앱 종료 후 재현되지 않았다.

Rust 라이브러리 테스트 실행 파일에서 Common Controls v6 매니페스트를 찾지 못했다. 이 파일이 요구하는 TaskDialogIndirect는 System32의 comctl32.dll에 없고 WinSxS의 v6에는 있었다. 실제 로드한 DLL과 실패한 진입점은 미확인이다. 원인을 조사하는 단계에서는 두 검사를 다시 실행하지 않고 기존 실패 출력과 소스 및 실행 파일을 대조했다. 이번 검수에서는 제품 코드와 테스트를 변경하지 않았다.

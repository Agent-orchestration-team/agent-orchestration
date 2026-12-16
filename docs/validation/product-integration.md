# 디자인·기능 통합 검증

2026-12-15 · 기준 `5a90515`(폴더 정리) · 브랜치 `feat/product-integration`.

디자인 프로토타입의 앱 셸·화면 구조를 가져오고, 계획 생성·실행·저장 조회는 팀 Runtime과 Rust 명령을 그대로 사용하도록 연결했다. `packages/agent-runtime`의 코드는 바꾸지 않았다. Rust는 `workspace_query`가 단계의 포트·작업 요약을 함께 반환하도록 확장했고, 창 설정과 macOS 창 버튼 배치를 추가했다.

## 환경

Linux x86_64 검증 컨테이너 · Node.js 22.23.5 · pnpm 10.34.9 · Rust stable 1.97.0 · WebKitGTK 4.1 · Xvfb. 프로젝트가 요구하는 Node 24·Rust 1.99.1을 이 컨테이너에 설치할 수 없어 위 버전으로 대신 실행했다. 팀 개발 환경(Node 24·Rust 1.99.1)에서 같은 명령을 다시 실행해야 한다.

## 결과

| 확인 | 결과 |
| --- | --- |
| `pnpm test` | 8개 파일, 190개 테스트 통과. 유지한 입력·수신·Markdown·전송 테스트 159개와 새 테스트 31개(응답 검증·경로·첨부·그래프 배치·단계 상태, Home→계획→자료 입력→승인→결과, 생성 중 잠금, 추가 설명, Live 선택·브리지 오류, 첨부 포함 요청, 목록·상세·뒤로 가기·결과물 미리보기, 조회 실패 재시도, Settings 수신 확인). |
| `pnpm test:typecheck`, `pnpm build` | 통과. |
| `npm --prefix packages/agent-runtime run check`, `npm --prefix packages/agent-runtime test` | 타입 검사 통과, 275개 테스트 통과. |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` | 단위 15개 통과(새 테스트: 포트·작업 요약 반환과 이전 기록 호환). 격리된 Runtime이 Demo 계획·실행을 저장하고 Rust가 다시 읽는 기존 테스트도 통과. Workspace IPC 2개 통과. 수신 IPC 1개는 `receive_user_input not allowed. Plugin not found`로 실패했다. 같은 컨테이너에서 변경 전 `5a90515`도 같은 오류로 실패하며, 이전 macOS 검증 기록과 같은 기존 문제다. |
| `pnpm tauri build --debug --no-bundle --ci` | Linux 디버그 실행 파일 생성. 새 창 설정과 권한 목록이 Tauri 빌드 검사를 통과했다. |
| 실제 데스크톱 실행(Xvfb) | 빌드한 앱에서 요청 예시 → 시작하기 → Rust → Node Demo 계획 저장 → `workspace_query`로 그래프·단계 목적 표시 → 실행 승인 → 실행 기록·`answer.md` 저장 → 결과 화면 표시까지 확인했다. |
| 브라우저 미리보기(Chromium) | 1440×900, 1100×720에서 Home, 실행 모드 메뉴, Live 실패 안내, 계획 미리보기, 단계 선택, 실행 확인, 실행 결과, 실행 흐름, Workflows·Runs·Artifacts·Settings, 사이드바 펼침, 검색, 새로고침 후 경로 복원을 확인했다. 콘솔 오류 없음. |

## 남은 확인

- **macOS**: `macos_chrome.rs`(시스템 신호등 버튼 재배치)는 디자인 프로토타입에서 macOS로 검증한 코드를 옮겼지만 이 크레이트(edition 2024)에서는 macOS 빌드를 하지 못했다. macOS에서 `pnpm tauri dev`로 빌드와 버튼 동작(닫기·최소화·Option 확대·전체 화면)을 확인해야 한다.
- **Windows**: 창 테두리를 끄고 웹 타이틀바의 창 버튼을 사용한다. 드래그 이동·최대화·최소화와 기존 Windows 데모·Live 흐름을 다시 확인해야 한다.
- **Live 모드**: 실제 Provider 호출은 이번에 실행하지 않았다. 응답 처리 경로는 바뀌지 않았지만 새 화면에서 계획 생성·실행·검토 필요 결과를 한 번씩 확인해야 한다.
- 독립 설치본, 수신 IPC 테스트의 ACL 문제는 후속 작업이다.

# 폴더 이동 검증

2026-12-15 · 팀 기준 `9c4eff5` · macOS ARM64 · Node.js 24.19.0 · pnpm 10.34.9 · Rust 1.99.1.

| 확인 | 결과 |
| --- | --- |
| `pnpm install --frozen-lockfile --ignore-scripts` | 새 Workspace 설치 통과. 기존 프런트엔드 의존성의 버전을 유지했다. |
| `pnpm test`, `pnpm test:typecheck`, `pnpm build` | 프런트엔드 17개 파일, 345개 테스트 통과. 타입 검사 및 Vite 빌드 통과. |
| `npm --prefix packages/agent-runtime run check`, `npm --prefix packages/agent-runtime test` | Runtime 타입 검사와 테스트 275개 통과. |
| `cargo test --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml` | 단위 14개와 Workspace IPC 2개 통과. 단위 테스트에서 격리된 Runtime으로 데모 계획·실행을 저장하고 Rust에서 다시 읽었다. 수신 IPC 1개는 macOS에서 `receive_user_input not allowed. Plugin not found`로 실패했다. 동일 환경의 변경 전 `9c4eff5`에서도 같은 실패를 재현했고 Workspace IPC 2개는 양쪽 모두 통과했다. |
| `pnpm tauri build --debug --no-bundle --ci` | 루트 명령에서 앱의 `beforeBuildCommand`가 실행됐고 macOS 디버그 실행 파일이 생성됐다. |

이번 검증은 소스 폴더 이동, 개발 빌드, 합성 기록을 대상으로 한다. 독립 설치본·Windows 실행·실제 Provider 호출은 후속 검증 범위다.

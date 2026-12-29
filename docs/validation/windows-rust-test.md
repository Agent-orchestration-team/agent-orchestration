# Windows Rust 테스트 시작 오류 검증

2026-12-22 · [KAN-69 / #130](https://github.com/Agent-orchestration-team/agent-orchestration/issues/130) · Windows MSVC, Rust 1.99.1, Node.js 24.22.3, pnpm 10.34.9

## 재현과 원인

기준 커밋 `8b6e3a49765645514792b3ae576aa72070541a16`에서 앱을 종료하고 저장소 루트에서 다음 명령으로 확인했다.

```powershell
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --no-run -vv
```

컴파일은 성공했지만 라이브러리 테스트 실행 파일이 시작할 때 `0xc0000139`로 종료됐다. 기존 `rustc-link-arg-tests` 설정은 IPC 통합 테스트 두 개에 적용됐지만 라이브러리의 `--test` 링크에는 매니페스트 인자가 없었다. 리소스와 로드 모듈을 대조한 결과는 다음과 같다.

| 대상 | 수정 전 Common Controls | 수정 후 |
| --- | --- | --- |
| 라이브러리 테스트 | 매니페스트 없음, 5.82 | 6.0 |
| Reception·Workspace IPC | 6.0 | 6.0 |

라이브러리가 가져오는 `TaskDialogIndirect`는 확인한 5.82에서 제공하지 않고 6.0에서 제공했다. 이 심볼이 직접 실패한 진입점인지는 추정이다. Windows MSVC에서 링커가 Common Controls v6 매니페스트를 한 번 삽입하도록 바꾼 뒤 시작 오류가 사라졌다. 앱의 매니페스트는 이전과 같이 v6 의존성 하나를 포함하며 요청 실행 수준을 추가하지 않는다.

## 후속 검사

- 경로 재정의 테스트에서 고정된 `/tmp` 대신 OS 임시 경로를 사용하고 두 결과를 검증하기 전에 기존 환경 변수를 복원했다.
- 격리 저장·조회 테스트의 Node 사용자 정보 조회 오류는 실행 환경을 확인한 뒤 같은 테스트를 변경 없이 재실행해 통과했다.
- 위 첫 명령으로 단위 22건, Reception IPC 1건, Workspace IPC 4건이 통과했다. 자식 프로세스의 중복 결과는 제외했다. 기존 사용자 기록을 읽는 선택 검사는 설정하지 않았다.
- 같은 manifest에서 `cargo check --locked --all-targets`와 `cargo clippy --locked --all-targets -- -D warnings`가 통과했다.
- `pnpm tauri build --debug --no-bundle --ci` 성공 후 격리된 Windows Demo 홈 표시와 Alt+F4 정상 종료를 확인했다. Live 호출은 하지 않았다.
- 프런트엔드 타입 검사·테스트 209건·빌드와 Runtime 타입 검사가 통과했다. 기준 커밋에서 Runtime 테스트는 376건 통과, [#129](https://github.com/Agent-orchestration-team/agent-orchestration/issues/129)의 Windows 동적 import 오류 9건 실패, 기존 Ctrl+C 1건 제외였다. [#140](https://github.com/Agent-orchestration-team/agent-orchestration/pull/140) 병합 이후의 develop은 이 로컬 검사에 포함되지 않았다.

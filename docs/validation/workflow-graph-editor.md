# Workflow 그래프 편집 검증

2026-12-20 KST · KAN-22 · [GitHub #58](https://github.com/Agent-orchestration-team/agent-orchestration/issues/58)

## 2026-12-22 리뷰 후 재검증

- Windows Tauri Demo에서 확대 후 단계를 추가하고 삭제해도 화면 위치와 배율이 유지됐다. 브라우저에서는 단계 수가 7 → 8 → 7로 바뀌는 동안 배율 1.02051과 이동 좌표가 같았다. Demo 원본 파일 3개의 해시도 유지됐다.
- Input·Output·최종 검토 단계는 삭제 버튼이 비활성화되며 Delete와 Backspace로도 삭제되지 않는다. Output은 연결 도착 목록에만 표시된다.
- Chrome에서 연결을 끌 때 유효한 도착 포트만 강조됐다. Tauri에서 포트 드래그는 별도로 확인하지 않았다.
- 캔버스 입력란의 Delete 보호와 연결 중간의 `+` 삽입 처리를 각각 제거하면 해당 테스트가 실패했고, 복원 후 두 테스트가 통과했다.
- 타입 검사와 빌드, 프런트엔드 테스트 11개 파일 218건이 통과했다. 아래의 Runtime 9건 실패와 Rust 테스트 시작 오류는 같은 증상으로 재현됐다. Rust IPC 테스트는 실행되지 않았다.

## 2026-12-20 최초 검증 대상

검증 대상은 `develop`의 `f3c94c1ece376aac987adb08c46a9f46044ff571`에 그래프 편집 구현과 테스트를 적용한 변경본이다. Windows에서 프런트엔드 검사는 통과했다. Runtime과 Rust 공통 검사는 실패했다.

## 편집본의 수명과 실행 대상

Workflow 미리보기에서 **편집**을 선택하면 현재 계획과 배치를 복사한다. **편집 마치기**는 원본 보기로 돌아가며, 같은 화면에서 **편집본 열기**로 작업을 이어갈 수 있다. **편집본 버리기**를 확인하거나 화면을 벗어나면 편집본이 사라진다. 자동 저장과 실행 연동은 포함하지 않는다. 실행 승인 시에는 저장된 원본 계획을 사용한다.

## 실기와 회귀 검사

Windows · Node.js 24.22.3 · pnpm 10.34.9. 격리된 Tauri Demo 창에서 같은 크기(1536×816)로 변경 전후를 비교했다. Live 호출은 수행하지 않았다.

| 항목 | 확인 방법과 결과 |
| --- | --- |
| AC-1 편집 전환 | 실기에서 편집 시작, 마치기, 다시 열기, 버리기를 확인했다. |
| AC-2~3 단계 편집 | 실기에서 추가·이동·삭제와 배치 초기화를 확인했다. 컴포넌트 테스트에서 Input, Work Step, Output 추가와 키보드 삭제, 폼 입력 보호, 삭제한 단계에 연결된 선의 제거를 확인했다. |
| AC-4~5 연결 | 실기에서 중복 안내를 확인했다. 연결 추가·변경·삭제는 컴포넌트 테스트로, 자기 연결·중복·순환·Output 발신 차단 및 교체 시 기존 연결 제외는 단위 테스트로 확인했다. 마우스 재연결은 실기에서 확인하지 않았다. |
| AC-6~7 원본 보호 | 실기에서 원본 실행 안내를 확인했고 격리 데이터 파일 3개의 해시가 유지됐다. 컴포넌트 테스트에서 원본 그래프와 저장된 배치가 유지되고 실행 요청에 편집본이 포함되지 않음을 확인했다. |
| AC-8 표시 | Canvas와 Steps에서 편집본 표시와 선택 상태를 확인했다. 배치 초기화 시 연결되지 않은 추가 단계가 검토 카드와 겹치는 문제를 수정하고 회귀 테스트를 추가했다. |
| AC-9 실행 기록 | 코드 및 회귀 테스트에서 실행 기록에 편집·단계 추가 버튼과 연결 가능한 핸들이 없음을 확인했다. Windows 실기에서 실행 기록을 별도로 조작하지 않았다. |

## AC-10 로컬 검사 결과

- `pnpm test:typecheck`, `pnpm test`(11개 파일, 214건), `pnpm build` 통과.
- `npm --prefix packages/agent-runtime run check` 통과. `npm --prefix packages/agent-runtime test`는 376건 통과, 9건 실패, 1건 건너뜀. 오류는 `ERR_UNSUPPORTED_ESM_URL_SCHEME`으로 [KAN-68 · #129](https://github.com/Agent-orchestration-team/agent-orchestration/issues/129)의 증상과 일치한다.
- `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml`은 라이브러리 테스트 실행 파일이 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`로 시작하지 못했다. 후속 IPC 검사는 미실행이다. [KAN-69 · #130](https://github.com/Agent-orchestration-team/agent-orchestration/issues/130)과 같은 증상이다.
- 같은 매니페스트에서 Rust `cargo clippy --locked --all-targets`(경고를 오류로 처리)와 `cargo check --locked --all-targets`는 통과했다.

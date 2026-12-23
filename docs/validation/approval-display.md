# 실행 중 승인 화면 표시 검증 (KAN-76)

2026-12-23 · 기준 `c70870c`(묶음 브랜치 `feat/KAN-65-approval`) · 화면 기준은 UI 명세 4.1(D13)·5.1·5.2(D24)·5.6·6장(PR #149의 `1fcb731`).

승인 대기, 승인 요청 내용, 결정한 뒤의 실행을 화면에 보인다. 승인·거절 버튼은 없다(KAN-77).

## 실제 / 고정 예시 / 미확인

| 구분 | 내용 |
| --- | --- |
| Runtime이 만든 기록 | 테스트는 `apps/desktop/tests/fixtures/`의 `approval-waiting-reply.json`·`approval-rejected-reply.json`을 `decode()`를 거쳐 화면에 그린다. Runtime이 쓴 기록을 등록된 `workspace_query`로 읽은 응답이다 |
| 고정 예시 | 고정 기록에 없는 조합은 위 응답의 값을 바꿔 만들었다. 아래 그림도 단계 이름·이유·일부 상태를 바꾼 기록을 브라우저 미리보기에 넣어 찍었다. 넣는 코드는 저장소 밖에 두었고 커밋하지 않았다 |
| 미확인 | 실제 Tauri 창(macOS·Windows), Live 실행. 승인 지점이 있는 계획은 Demo에서 나오지 않는다 |

## 자동 검사

Node 24.24.0 · pnpm 10.34.9 · npm 11.21.3 · Rust 1.99.1 · macOS arm64. Ubuntu·Windows의 Rust 검사는 CI로만 본다.

| 명령 | 결과 |
| --- | --- |
| `pnpm test` | 12개 파일, 249개 통과(새 테스트 35개: `step-status.test.ts`, `approval.test.tsx`) |
| `pnpm test:typecheck` | 통과 |
| `pnpm build` | 통과 |
| `npm --prefix packages/agent-runtime ci --ignore-scripts` | 통과 |
| `npm --prefix packages/agent-runtime run check` | 통과 |
| `npm --prefix packages/agent-runtime test` | 441개 통과, 실패 0, 건너뜀 0 |
| `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml` | 37개 통과(단위 28, reception IPC 1, workspace IPC 8), 실패 0 |
| `cargo clippy --locked --all-targets --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings` | 통과 |
| `cargo check --locked --all-targets --manifest-path apps/desktop/src-tauri/Cargo.toml` | 통과 |

`approval.test.tsx`가 확인하는 조합: 결정함과 거절·뺀 단계가 함께 있는 대기 기록, `approvalDecided` 없음, `node_runs`·`approval_request` 없음, `pending`·`queued`·`blocked`가 섞인 대기 기록, 일부 입력으로 기다리는 단계의 빠진 자료, 결과물이 없는 부분 기록, 앞서 뺀 단계만 남은 거절 종료 기록, 20,000자 자료, 같은 포트 이름의 자료를 받는 두 단계를 오갈 때의 접힘, 사이드바의 결정한 기록.

## 브라우저 미리보기 (Chrome headless)

| 확인 | 결과 |
| --- | --- |
| 승인 지점이 없는 Demo 계획·실행 | 변경 전 빌드와 7개 장면을 픽셀로 비교했다. 5개는 같고, 확인 창과 실행 흐름은 11개·57개 픽셀이 최대 2단계(255 중) 달랐다. 변경 전 빌드끼리 비교해도 같은 두 장면이 달라, 그리기 오차로 본다 |
| 좁은 카드(188px) | 「승인 대기」 아이콘과 문구, 「완료」+「승인함」이 한 줄에 들어간다. 세 줄 이유가 있는 카드는 기본 배치에서 아래 카드의 윗변과 살짝 겹친다(카드 사이 간격 160px은 지금 값 그대로) |
| 좁은 Inspector(260px)에 20,000자 자료 두 개 | 접힌 상태와 펼친 상태 모두 가로로 넘치지 않는다. 펼친 상자는 높이 378px(창 높이 760px의 절반) 안에서 스크롤하고 글자는 20,000자가 모두 있다. 「거절하면」은 Inspector를 스크롤하면 보인다(내용 높이 2,202px, 보이는 높이 462px) |
| 지표 여섯 개, 창 폭 840px | 한 줄에 들어간다 |
| 건너뛴 카드(D24) | 머리와 제목만 투명도 0.45이고 원인 한 줄·배지는 1이다(계산된 스타일로 확인). 원인 한 줄의 대비는 `#9b8e7c`와 카드 바탕 `#fffefc`로 계산해 3.18:1이다. 함께 흐리게 했을 때는 1.58:1이었다. 4.5:1에는 못 미치며 명세 10장 C1에서 다룬다 |
| 사이드바 최근 실행 | 결정한 기록은 「승인 대기 · 결정함」으로 보인다. 문구는 한 줄이고(`white-space: nowrap`) 메뉴 안에 들어간다(문구 오른쪽 끝 308px, 메뉴 오른쪽 끝 327px). 그만큼 실행 제목이 더 짧게 잘린다(너비 123px → 93px) |

Demo 7개 장면은 첫 커밋(`11a2d23`)에서 비교했다. 그 뒤의 변경(건너뛴 카드, 요청 상자, 사이드바의 결정한 기록)은 이 장면들에 나오지 않아 다시 비교하지 않았다.

## 변경 전후

같은 고정 기록을 기준 커밋 `c70870c`의 화면 코드와 이 PR의 화면 코드에 넣어 찍었다(Chrome headless, 1280×860).

| 화면 | 변경 전 | 변경 후 |
| --- | --- | --- |
| Runs 목록 | ![변경 전 Runs 목록](approval-display/before-runs.png) | ![변경 후 Runs 목록](approval-display/runs.png) |
| 승인 대기 결과 화면 | ![변경 전 승인 대기 결과 화면](approval-display/before-waiting-result.png) | ![변경 후 승인 대기 결과 화면](approval-display/waiting-result.png) |
| 승인 대기 실행 흐름과 요청 상자 | ![변경 전 승인 대기 실행 흐름](approval-display/before-waiting-flow.png) | ![변경 후 승인 대기 실행 흐름](approval-display/waiting-flow.png) |
| 거절한 단계를 빼고 계속한 실행 | ![변경 전 거절한 단계를 빼고 계속한 실행](approval-display/before-rejected-flow.png) | ![변경 후 거절한 단계를 빼고 계속한 실행](approval-display/rejected-flow.png) |

## 그 밖의 그림

| 화면 | 그림 |
| --- | --- |
| 실행 전 확인 창 | ![실행 전 확인 창](approval-display/confirm.png) |
| 이미 결정한 기록 | ![이미 결정한 기록](approval-display/decided-flow.png) |
| 거절·뺀 단계가 있는 채 기다린 기록(결정함) | ![지표 여섯 개](approval-display/six-metrics.png) |
| 승인한 단계 | ![승인한 단계](approval-display/approved-flow.png) |
| 거절로 끝난 실행 | ![거절로 끝난 실행](approval-display/rejected-end.png) |
| 좁은 Inspector의 「거절하면」 | ![좁은 Inspector](approval-display/narrow-reject-impact.png) |
| 사이드바 최근 실행 | ![사이드바 최근 실행](approval-display/sidebar.png) |

## 남은 확인

- 실기 확인 필요: 실제 Tauri 창에서 카드 안 아이콘이 알아보이는지, 긴 자료를 펼쳤을 때 안팎 스크롤이 읽기 불편하지 않은지.
- 세 줄 이유가 있는 카드가 아래 카드의 윗변과 겹치는 것: 테스트로 확인 예정. 묶음 브랜치의 실제 앱 창 확인에서 가림과 선택에 문제가 있는지 본다.

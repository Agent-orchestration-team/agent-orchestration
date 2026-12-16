<!--
PR 작성 규칙 (사람·에이전트 공통, 자세한 내용은 .github/CONTRIBUTING.md)
- 제목: `[KAN-번호] 타입: 요약` (예: `[KAN-123] fix(graph): 노드 드래그 경고 수정`). 브랜치 이름에도 KAN-번호가 있어야 한다. 없으면 CI가 실패한다.
- 이 PR이 실제로 바꾼 것과 검증한 결과만 쓴다.
- 해결하지 못한 문제, 재현하지 못한 현상, 남은 작업은 Jira·GitHub 이슈로 만들고 아래 "이슈"에 번호만 적는다.
- 직접 실행하지 않은 검증은 통과로 적지 않는다. 실행하지 못했으면 "미실행"과 이유를 쓴다.
- 해당 없는 섹션은 지우지 말고 "해당 없음"이라고 쓴다.
- 이 주석은 지워도 된다.
-->

## 개요

<!-- 무엇을, 왜 바꿨는지 1~3문장. -->

## 이슈

<!--
처리하는 이슈: Jira 키와 GitHub 이슈를 함께 적는다. `Closes #번호`가 있어야 머지할 때 GitHub 이슈가 닫힌다.
관련만 있는 이슈: 관련 KAN-번호 / Refs #번호
-->

- 처리: KAN- / Closes #
- 관련:

## 변경 사항

<!-- 커밋이나 영역별로 나눠서. 화면·Runtime·Rust·문서 중 어디를 바꿨는지 드러나게 쓴다. -->

-

## 검증

<!--
실행한 명령과 결과를 적는다. CI가 돌리는 세 가지는 로컬에서도 확인한다.
CI 밖의 확인(Tauri 창, macOS/Windows, Live 모드 등)은 환경과 결과를 함께 적는다.
-->

- [ ] 프런트엔드: `pnpm test`, `pnpm test:typecheck`, `pnpm build`
- [ ] Runtime: `npm --prefix packages/agent-runtime run check`, `npm --prefix packages/agent-runtime test`
- [ ] Rust: `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml`, `cargo clippy --locked --all-targets --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings`
- 추가 확인:

## 화면 변경

<!-- UI를 바꿨으면 전후 스크린샷이나 짧은 영상. 아니면 "해당 없음". -->

## 체크리스트

- [ ] PR 제목과 브랜치 이름에 KAN-번호가 있다.
- [ ] Tauri 명령은 `apps/desktop/src/platform/backend.ts`로만 호출했다.
- [ ] Runtime·Rust 응답은 `apps/desktop/src/domain/`의 검증을 거친 뒤 화면에 쓴다.
- [ ] `agent_task`·`workspace_query`·`receive_user_input` 형식이나 저장 구조를 바꿨다면 Rust·Runtime·화면 검증을 함께 고쳤다.
- [ ] 기능 작업이면 `docs/product/status.md`를 갱신했다.
- [ ] 해결하지 못한 문제와 남은 작업은 Jira·GitHub 이슈로 만들었다.

# Agent Workspace 개발 지침

앱 코드는 `apps/desktop/`, Node Runtime은 `agent-runtime/`에서 관리한다. 루트 실행 명령과 현재 디렉터리 구조는 [README](README.md)를 참고한다. 프런트엔드는 `src/app`(셸·경로·상태), `src/components`, `src/features`(화면), `src/domain`(응답 검증·입력 규칙), `src/platform`(Tauri 호출·브라우저 미리보기)으로 나눈다. Tauri 명령은 `platform/backend.ts`를 통해서만 호출하고, Runtime·Rust 응답은 `domain/`의 검증을 거친 뒤 화면에 쓴다. 화면 디자인의 출처와 기준은 `docs/archive/prototype/`에 있다. 현재 제품 설명은 `docs/product/`, 검증 결과는 `docs/validation/`, 과거 구현 기록은 `docs/archive/`, 제출 자료 안내는 `submission/`에 둔다.

이 프로젝트의 UI 설계·개선·접근성·디자인 점검 작업에서는 로컬에 `.agents/skills/orchestration-design/SKILL.md`가 있으면 해당 스킬을 읽고 요청에 맞는 참조 문서를 선택한다. 설치되어 있지 않은 환경에서는 현재 프로젝트의 소스와 문서를 기준으로 개발·빌드·테스트를 진행한다.

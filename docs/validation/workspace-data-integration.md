# Workspace Data Integration 구현 및 검증 결과

2026년 11월 30일 · Windows 개발 앱 · 브랜치 `feat/workspace-data-integration` · 기준 커밋 `44a36fc2979e755fe3924e04d1ecb8ae3f2882af`

> `workspace_query`의 Rust 조회 계약과 검증은 현재도 유효하다. 아래의 화면 파일(`src/pages/…`, `AgentTaskPanel` 등)은 2026-12-15 화면 통합 이전 구조이며, 현재 화면은 [디자인·기능 통합 검증](product-integration.md)을 참고한다.

## 결과

데스크톱 Workspace에서 저장된 계획 52건, 실행 25건, Markdown 결과물 22개를 실제 IPC로 조회했다. 모든 항목을 개별 상세 조회하고 새 Tauri 앱 컨텍스트에서 반복했다. Windows 앱을 재시작한 뒤 기존 결과물의 Markdown을 열고 해당 실행과 원래 계획까지 이동했다. 기존 사용자 데이터 203개 파일의 경로·내용 해시는 조회 전후 동일했다. 추가 Live LLM 호출은 0건이다.

각 목록에서 경고가 한 건씩 반환됐다. 동일한 과거 실패 생성 기록의 노드 연결이 유효하지 않은 사례다. 실패 상태와 요청은 유지하며 잘못된 그래프만 생략하고 `REJECTED_GRAPH`로 표시한다. 별개의 데이터 손상 세 건을 뜻하지 않는다.

## 공식 기획과 적용 범위

공식 개요에서 Guidance, Orchestration, Workspace의 역할을 확인했다. 이번 변경은 Workspace의 계획·실행 상태·중간 결과·최종 산출물을 동일 업무 맥락에서 조회하는 부분에 대응한다. [공식 개요](https://cprtmchzh.gitbook.io/orchestration)

요구사항 및 Product PoC 하위 문서는 접근이 거부되었다. 공식 요구사항 ID 대응과 Product PoC 범위 매핑은 **미완료**다. 아래 WDI 식별자는 사용자 지시서의 상세기능 ID다. [요구사항](https://cprtmchzh.gitbook.io/orchestration/03.-requirements) · [프로젝트 계획](https://cprtmchzh.gitbook.io/orchestration/07.-project-plan/undefined-1)

## 저장 모델과 IPC

기존 Desktop Runtime의 작업 디렉터리를 기준으로 `packages/agent-runtime/.local/desktop-tasks/<taskId>/`를 읽는다. Task 디렉터리명이 Desktop Task ID다. 생성기의 내부 `run_id`와 실제 실행의 `execution.json.id`는 다른 식별자다.

| 저장 파일 | 사용하는 데이터 |
|---|---|
| `record.json` | 요청, 생성 시각·상태·모드, 목표와 Workflow 그래프 |
| `session.json` | 실행 모드. 세션을 읽을 수 없으면 생성 기록의 모드를 확인하며 둘 다 불명확하면 Unknown |
| `plan.md` | 저장된 계획 원문. 누락되면 계획 상세에 경고 |
| `runs/<runId>/execution.json` | 실행 상태·갱신 시각·단계별 시도·검토·오류·출력. 계획명과 노드명은 실행 snapshot 우선 |
| `runs/<runId>/{answer,draft,review}.md` | 실제로 열 수 있는 최종 답변, 초안, 검토 문서. 복합키는 Task ID, Run ID, 파일명 |

React는 `invoke("workspace_query", {request})`를 사용한다. Rust는 요청을 동작별로 역직렬화하고 블로킹 파일 읽기를 별도 작업에서 수행한다. 목록·상세 응답은 `{items,warnings}`다. 경고에는 코드, 파일 구분, 해당 식별자만 포함한다. 상세 조회 실패는 안전한 오류 코드로 전달한다.

| 동작 | 필수 인자 | 반환 |
|---|---|---|
| `list_workflows` / `get_workflow` | 없음 / taskId | 계획 요약 목록 / 계획·Markdown·그래프와 관련 실행 요약 |
| `list_runs` / `get_run` | 없음 / taskId, runId | 실행 요약 목록 / 단계·시도·출력·검토·오류와 snapshot 그래프 |
| `list_artifacts` / `get_artifact` | 없음 / taskId, runId, name | 실제 파일 요약 목록 / 선택한 파일의 UTF-8 Markdown |

기록의 running은 ‘실행 중으로 기록됨’으로 표시한다. 기존 화면 스타일, Navigation Rail, 테마, 공통 Markdown Renderer를 사용한다. 데스크톱의 기본 목록과 사이드바는 실제 저장 데이터를 조회한다. Guidance 예시와 일반 브라우저의 기존 데모 탐색은 예시로 유지한다. Review 승인·반려, Settings 확장, 신규 DB, 복구·재저장, 폴링은 적용하지 않았다.

## 상세기능 36개

| ID | 기능 | 상태 | 적용 내용 |
|---|---|---|---|
| WDI-D-000 | 저장 루트 | 구현 | 기존 Desktop writer의 프로젝트 상대 루트를 사용한다. |
| WDI-D-001 | 읽기 전용 | 구현 | 기록과 결과 파일을 읽고 요약·상세 응답을 구성한다. |
| WDI-D-002 | IPC | 구현 | 등록된 workspace_query 명령으로 여섯 조회를 제공한다. |
| WDI-D-100 | 요청·식별자 | 구현 | 동작별 필드와 UUID v4, 결과물 파일명 허용 목록을 검사한다. |
| WDI-D-101 | 저장 데이터 검증 | 구현 | 일반 파일, 크기, UTF-8, JSON 필드, 실행 ID와 그래프 참조를 확인한다. |
| WDI-D-102 | DTO 변환 | 구현 | 목록은 요약, 상세는 해당 계획·실행·결과물의 본문을 투영한다. |
| WDI-W-000 | 목록 수신 | 구현 | list_workflows가 Task별 저장 기록을 조회한다. |
| WDI-W-001 | 요약 | 구현 | 실제 제목, Task ID, 생성 모드, 상태, 시각을 반환한다. |
| WDI-W-002 | 화면 연결 | 구현 | 데스크톱 My Workflows와 사이드바에 저장 계획을 표시한다. |
| WDI-W-100 | 상세 수신 | 구현 | get_workflow에 Task ID를 전달한다. |
| WDI-W-101 | 계획 내용 | 구현 | 요청, 목표, plan.md, 노드와 포트 연결을 읽는다. |
| WDI-W-102 | 미리보기 | 구현 | 기존 Canvas/Steps에 저장된 노드와 연결을 표시한다. |
| WDI-R-000 | 목록 수신 | 구현 | 각 Task의 runs 하위 기록을 조회한다. |
| WDI-R-001 | 요약 | 구현 | 저장 상태·갱신 시각·실행 당시 계획명과 파일 목록을 구성한다. |
| WDI-R-002 | 화면 연결 | 구현 | 실행 이력 표와 상태별 집계를 실제 목록으로 계산한다. |
| WDI-R-100 | 상세 수신 | 구현 | Task ID와 Run ID가 일치하는 execution.json을 읽는다. |
| WDI-R-101 | 실행 내용 | 구현 | 단계, 시도, 검토 판정, 이슈, 포트별 출력, 실패 코드를 표시한다. |
| WDI-R-102 | 상세 화면 | 구현 | 실행 상세의 타임라인과 결과 패널에 연결한다. |
| WDI-A-000 | 목록 수신 | 구현 | 각 실행 디렉터리에 실제 존재하는 허용 파일을 열어 확인한다. |
| WDI-A-001 | 요약 | 구현 | 파일명·Markdown 형식·Task/Run 관계를 제공한다. |
| WDI-A-002 | 화면 연결 | 구현 | 결과물 카드에 실제 저장 파일을 표시한다. |
| WDI-A-100 | 상세 수신 | 구현 | Task ID, Run ID, 허용 파일명의 조합을 사용한다. |
| WDI-A-101 | 본문 검증 | 구현 | 크기와 파일 유형, UTF-8 및 NUL 바이트를 검사한다. |
| WDI-A-102 | 본문 출력 | 구현 | 기존 MarkdownContent로 렌더링한다. |
| WDI-L-000 | 계획과 실행 | 구현 | Task 폴더를 기준으로 같은 Task의 복수 실행을 연결한다. |
| WDI-L-001 | 실행과 결과물 | 구현 | Run 폴더에서 확인한 파일만 연결한다. |
| WDI-L-002 | 관계 검증 | 구현 | 폴더와 실행 기록의 ID, 응답의 요청 ID·파일명 일치를 검사한다. |
| WDI-L-100 | Home 연결 | 구현 | 저장된 계획·실행·결과물로 해당 대화에서 이동한다. |
| WDI-L-101 | 계획 상세 연결 | 구현 | 계획 상세에 관련 실행과 해당 결과물 버튼을 제공한다. |
| WDI-L-102 | 상호 이동 | 구현 | 실행에서 결과물로, 결과물에서 해당 실행으로 이동한다. |
| WDI-S-000 | 페이지 진입 | 구현 | 화면과 조회 키가 바뀌면 다시 조회한다. |
| WDI-S-001 | 저장 후 갱신 | 구현 | Home과 AgentTaskPanel에서 계획·실행 요청이 끝나면 조회를 갱신한다. |
| WDI-S-002 | 재시작 | 구현 | 앱을 열면 디스크에 남은 정보를 다시 읽는다. |
| WDI-S-100 | 화면 상태 | 구현 | 로딩·정상·빈 목록·오류 상태를 구분한다. |
| WDI-S-101 | 부분 손상 | 구현 | 읽을 수 있는 기록을 유지하고 누락·손상된 항목에 경고를 제공한다. |
| WDI-S-102 | 비동기 일관성 | 구현 | 현재 요청 키와 갱신 번호를 적용하고 이전 요청의 늦은 응답을 폐기한다. |

## 테스트 명령과 결과

프로젝트 루트에서 Windows Node 24 환경 스크립트를 사용했다. 실제 데이터 확인용 환경 변수는 테스트 프로세스에만 적용했다.

| 명령 | 결과 |
|---|---|
| `scripts\dev-env.cmd pnpm test` | Frontend 16개 파일, 332개 통과 |
| `scripts\dev-env.cmd pnpm exec tsc -p tsconfig.test.json --noEmit` | 성공 |
| `scripts\dev-env.cmd pnpm build` | 제품 TypeScript 검사와 Vite 빌드 성공 |
| `scripts\dev-env.cmd npm --prefix packages/agent-runtime run check` | Runtime TypeScript 검사 성공 |
| `scripts\dev-env.cmd npm --prefix packages/agent-runtime test` | 총 275개 중 274개 통과, 실패 0개. 기존 Windows 조건으로 CLI Ctrl+C 테스트 1개 건너뜀 |
| `scripts\dev-env.cmd cargo check --locked --offline --manifest-path src-tauri/Cargo.toml` | 성공 |
| `$env:WDI_VERIFY_EXISTING='1'` 설정 후 `scripts\dev-env.cmd cargo test --locked --offline --manifest-path src-tauri/Cargo.toml -- --nocapture` | Rust 단위·통합 17개 통과. 실제 로컬 기록 조회와 격리된 오프라인 Demo writer 연동 포함 |
| `scripts\dev-env.cmd pnpm tauri dev --no-watch` | Windows 앱에서 Home, 재시작 후 기존 계획, 실제 결과물 목록·Markdown 상세·실행 상세·계획 미리보기 확인 |

## 검증 항목 30개

PASS는 아래에 명시한 환경과 경로에서 수행한 검증에 한한다. 합성 React IPC, 격리 디스크와 실제 Demo writer, 기존 사용자 기록을 읽은 등록 Tauri 명령, Windows 창에서 확인한 결과를 구분한다.

| ID | 검증 항목 | 결과 | 실제 검증 범위 |
|---|---|---|---|
| WDI-T01 | 저장 루트 | PASS | 기존 203개 파일의 루트에 실제 등록 명령으로 접근했다. |
| WDI-T02 | Workflow 목록 | PASS | 실제 52개. 합성 및 실제 Tauri IPC 검사. |
| WDI-T03 | Workflow 상세 | PASS | 52건 각각 Task ID로 상세 호출. 합성 사례에서 요청·목표·계획 Markdown 일치. |
| WDI-T04 | Run 목록 | PASS | 실제 25개. 합성 사례에서 목록에 steps 본문 미포함 확인. |
| WDI-T05 | Run 상세 | PASS | 25건 각각 상세 호출. 합성 사례에서 실행 당시 snapshot 제목과 시도를 확인. |
| WDI-T06 | 최종 검토 | PASS | pass와 needs_revision이 다른 실행에서 보존됨을 Rust 테스트로 확인. |
| WDI-T07 | Artifact 목록 | PASS | 실제 22개. 파일 누락 시 목록에서 사라지는 사례도 확인. |
| WDI-T08 | Artifact 본문 | PASS | 합성 파일의 UTF-8 Markdown 본문과 반환 문자열 동일. Windows 화면에서 기존 answer.md도 확인. |
| WDI-T09 | Workflow–Run | PASS | 같은 Task의 실행 2개 연결 및 다른 Task와의 불일치 차단. |
| WDI-T10 | Run–Artifact | PASS | 복합키와 실제 파일 일치. Windows 창에서 결과물 → 실행 → 계획 이동. |
| WDI-T11 | Home 링크 | PASS | React 통합 테스트에서 계획·실행 링크와 전달된 ID 확인. |
| WDI-T12 | 생성 후 갱신 | PASS | Home 완료 후 사이드바 목록 재요청과 신규 계획 표시. 격리된 Demo writer로 실제 저장도 검증. |
| WDI-T13 | 실행 후 갱신 | PASS | 승인 뒤 재조회·실행·결과물 연결. 격리된 Demo writer의 출력도 실제 조회. |
| WDI-T14 | 재시작 후 조회 | PASS | 실제 앱 재시작 후 사이드바와 저장된 Markdown을 다시 열었다. 별도 Tauri 앱 컨텍스트 2곳에서 전체 목록·상세를 반복 확인. |
| WDI-T15 | 빈 저장소 | PASS | 빈 목록을 반환하고 없는 디렉터리를 생성하지 않는지 확인. |
| WDI-T16 | 계획 본문 누락 | PASS | plan.md 누락 시 계획 식별자 유지 및 파일 경고 확인. |
| WDI-T17 | 실행 손상 | PASS | 손상된 execution.json과 정상 형제 Run을 섞어 부분 결과와 경고 확인. |
| WDI-T18 | 결과물 누락 | PASS | 삭제한 합성 answer.md를 목록에서 제외하고 상세 MISSING 확인. |
| WDI-T19 | Demo·Live·Unknown | PASS | 합성 세션과 오래된 기록으로 세 모드 확인. Live는 저장된 값 읽기만 검증. |
| WDI-T20 | 복수 실행 | PASS | 같은 Task 아래 서로 다른 두 Run 조회. |
| WDI-T21 | 식별자 검증 | PASS | 잘못된 UUID, 임의 파일명, 부모 불일치, 허용되지 않은 필드 거부. |
| WDI-T22 | 루트 경계 | PASS | 상위·절대 경로 및 Windows junction 차단. Unix 전용 분기는 Windows에서 미실행. |
| WDI-T23 | 비정상 IPC | PASS | 잘못된 복합키, 파일명, 본문형, 그래프 참조, 경고형 거부. |
| WDI-T24 | 응답 경합 | PASS | 페이지 이동 전 요청을 뒤늦게 완료해도 새 화면을 덮어쓰지 않음. |
| WDI-T25 | 용량 제한 | PASS | 단일 파일과 직렬화된 응답의 2,000,000바이트 한도를 각각 검사. |
| WDI-T26 | 원본 불변 | PASS | 합성 전체 바이트와 실제 203개 파일 경로·내용 해시의 전후 일치 확인. |
| WDI-T27 | 기존 AI 회귀 | PASS | Runtime 및 AgentTaskPanel·Interactive Workflow·Execution Chat 테스트. 실제 Live 호출은 미수행. |
| WDI-T28 | User Input 회귀 | PASS | 기존 Frontend 입력·전송 및 Rust 수신·IPC 테스트 통과. |
| WDI-T29 | 기존 UI 유지 | PASS | 기존 레이아웃·테마·탐색 테스트와 Windows 앱에서 상세 이동 확인. 전 해상도의 픽셀 비교는 미수행. |
| WDI-T30 | Provider 미호출 | PASS | 조회 경로는 Rust 파일 읽기로 종결된다. 격리 Demo 연동에서도 fetch를 차단했다. |

## 데이터 보호와 한계

- 경로 대신 식별자를 받고 허용된 파일명만 사용한다. Windows에서는 각 디렉터리 핸들을 유지하고 reparse point를 거부한다. 파일은 읽기 핸들로 조회한다. Unix 구현은 디렉터리 FD 상대 열기와 O_NOFOLLOW를 사용하며 이번 검증 플랫폼은 Windows다.
- 파일당 2,000,000바이트, 전체 응답 2,000,000바이트 한도를 적용한다. 조회당 디렉터리·탐색 항목과 경고 수도 제한한다. 한도 초과는 사용자에게 오류로 표시한다. 조회로 사용자 파일을 생성하거나 수정하지 않는다.
- 실제 저장 데이터는 계획·세션·계획 Markdown 각 52개, 실행 기록 25개, 최종 답변 21개, 초안 1개다. 정렬한 상대 경로와 각 파일의 SHA-256을 결합한 해시가 검사 전후 동일했다. 실제 인증정보, 요청 원문, 실행 ID 및 산출물 원문은 이 문서에 기재하지 않았다.
- Windows에서는 열려 있는 파일 교체가 잠시 지연될 수 있다. 격리 파일로 읽기 핸들이 기존 내용을 끝까지 읽고 닫힌 뒤 기존 writer의 제한된 재시도 방식으로 새 내용이 반영되는지 확인했다.
- 실제 GUI에서 새 Live 생성·승인·실행은 미검증이다. 새 Demo 쓰기는 격리된 저장소에서만 검증했다. 설치본, macOS 및 Linux, 전체 해상도 시각 비교는 미검증이다. 개발 앱은 기존 Runtime과 같은 프로젝트 상대 저장 루트에 의존한다.

## 변경 파일

| 파일 | 변경 이유 |
|---|---|
| `src-tauri/src/workspace/mod.rs` | 요청·저장 모델 검증, 여섯 조회, 관계와 DTO 투영 |
| `src-tauri/src/workspace/store.rs` | 플랫폼별 읽기 전용 경로 경계, 파일 열기·크기·인코딩 검사 |
| `src-tauri/src/lib.rs` | 새 Tauri 명령 등록 |
| `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` | Unix 파일 디스크립터 상대 접근에 기존 잠금 파일의 libc를 직접 의존성으로 지정 |
| `src/features/workspace/query.ts` | 조회 계약, IPC 응답 검증, 비동기 갱신 |
| `src/pages/StoredWorkspace.tsx` | 실제 목록·상세·경고·관계 이동 |
| `src/pages/WorkspacePages.tsx`, `src/pages/workspaceDemo.ts` | 기존 페이지와 실제 ID 라우트 연결 |
| `src/pages/WorkflowPreview.tsx` | 기존 Canvas·Steps에 저장 그래프 표시 |
| `src/app/App.tsx`, `src/layouts/AppLayout.tsx` | 갱신 번호 공유, 실제 저장 계획 사이드바 |
| `src/pages/MainPage.tsx`, `src/features/agent-task/AgentTaskPanel.tsx` | 요청 완료 후 갱신, Home 메시지에서 관련 상세 이동 |
| `src-tauri/src/workspace/tests.rs` | 격리 저장소, 실제 Demo writer, 경계·오류·동시 교체 검증 |
| `src-tauri/tests/workspace_ipc.rs` | 등록 명령 호출, 선택적 실제 로컬 기록 전체 상세·재조회 검증 |
| `tests/workspace-data.test.tsx` | React 응답 경합·오류·새 기록 갱신·관계 이동 검증 |
| `docs/integration/workspace-data-integration.md` | 구현 범위, 판정 근거, 재현 절차 |

기준 커밋에서 기존 파일 10개 수정, 신규 파일 8개(이 문서 포함)다. 스테이징·커밋·푸시·PR은 수행하지 않았다.

## Windows 시연 확인 순서

1. 프로젝트 루트에서 `scripts\dev-env.cmd pnpm tauri dev`로 앱을 연다. My Workflows에 기존 저장 계획이 표시되는지 확인한다.
2. 결과물에서 저장된 Markdown 한 건을 열고 **실행 상세 → 관련 계획**을 선택한다. Run의 시도·검토와 Workflow의 저장 본문·관련 실행을 확인한다.
3. 새 데이터 시연에는 Home에서 **Workflow Demo · 고정 예시**를 선택한다. 계획 생성, **Workflow 실행 → 실행 승인** 후 메시지의 저장 기록 링크를 연다. 이 단계는 정상적인 Demo 쓰기로 새 로컬 기록을 만든다.
4. 앱을 다시 열고 같은 업무의 계획, 실행, 결과물이 표시되는지 확인한다.

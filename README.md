# Agent Workspace

Agent Workspace는 자연어로 요청한 업무를 **실행 전 계획, 단계별 작업, 검토 가능한 결과물**로 연결하는 캡스톤 디자인 프로젝트입니다. 사용자는 한 작업 공간에서 Workflow의 목적과 필요한 자료를 확인하고 실행 여부를 결정합니다. 현재 Windows 데스크톱 개발 앱에서 키 없이 데모 계획을 생성하고, 실행 결과를 Markdown 문서로 저장하는 흐름까지 검증했습니다.

[설치 및 첫 실행](#설치-및-첫-실행) · [사용 방법](#사용-방법) · [테스트와 검증](#테스트와-검증) · [등록·공모전 준비](submission/README.md)

## 주요 기능과 개발 상태

| 영역 | 상태 | 현재 사용할 수 있는 기능 |
|---|---|---|
| 입력 수신 확인 | UI 연동 완료 | 글자·숫자 포함 여부와 UTF-8 8,192바이트 제한을 검사합니다. UUID v4와 원문을 Rust에 전달하고 응답 ID·원문을 대조합니다. 요청별 수신·거부·오류·미확인 상태를 채팅 기록에 표시합니다. |
| Workspace | UI 연동 완료 | 탐색 레일과 접이식 사이드바로 페이지를 전환하고 Light/Dark 테마를 선택합니다. 화면 이동 중에도 입력 초안과 대화 기록을 유지합니다. |
| AI 계획·실행 | 데모 연동 검증 완료 | Runtime이 고정 예시로 계획을 생성·검증합니다. 사용자가 필수 자료를 채우고 실행하면 텍스트 작업을 순차 수행해 답변이나 검토 의견을 표시합니다. |
| 실제 AI 모드 | Windows Home 실계정 검증 완료 | FactChat으로 계획을 생성하고 승인된 작업을 실행합니다. 설정·인증·호출 오류는 실패 상태로 전달합니다. |
| Markdown 출력 | UI 연동 완료 | 계획·답변·검토 의견에 제목, 목록, GFM 표와 코드를 적용합니다. 긴 본문은 줄바꿈하고 표·코드는 내부에서 스크롤합니다. 사용자 채팅 원문은 일반 텍스트로 표시합니다. |
| 실행 기록·결과물 | 데스크톱 조회 연동 | 저장된 계획·실행·Markdown 결과물을 Workflows, Runs, Artifacts에서 조회합니다. Guidance와 일반 브라우저에는 데모 데이터가 표시됩니다. |
| Runtime 확장 기능 | 내부 구현 / 데스크톱 UI 미연동 | 별도 CLI에 실행 재개·취소와 지속 실행 sidecar가 있습니다. 데스크톱 앱은 요청마다 Node 프로세스를 시작합니다. |

## 시스템 아키텍처

Home의 업무 채팅은 요청 모드에 따라 두 IPC 명령 중 하나를 호출합니다. Home에서 생성된 계획 아래의 실행 승인과 별도 AI 계획·실행 탭은 같은 `agent_task(run)` 명령을 사용합니다.

```text
입력 수신 확인
  React 입력 폼 → Tauri IPC: receive_user_input → Rust 입력 검증
  Rust 수신 응답 → React 응답 검증 → 요청별 채팅 기록

AI 계획·실행
  계획 생성 클릭 → Tauri IPC: agent_task(plan) → Rust → Node Runtime
    → 고정 데모 또는 AI Provider → Workflow 검증·계획 저장 → Markdown 미리보기
  사용자 확인·실행 클릭 → Tauri IPC: agent_task(run) → Rust → Node Runtime
    → 저장된 계획과 추가 자료 검사 → 순차 실행·최종 검토 → 실행 기록·결과물 저장
    → React에 답변, 검토 필요 상태 또는 오류 표시
```

Rust 브리지는 Node 자식 프로세스와 표준 입력·출력으로 JSON을 교환합니다. 동시에 하나의 AI 요청을 처리하며 프로세스 시간 제한, 응답 크기와 형식을 검사합니다. [통합 아키텍처](docs/architecture/integrated-architecture.md)

## 기술 스택

| 영역 | 기술 |
|---|---|
| Frontend | React 19.2, TypeScript 5.9, Vite 8 |
| 데스크톱 / Core | Tauri 2, Rust 1.99.1, Serde JSON |
| AI Runtime | Node.js 24, TypeScript, Agent Runtime 0.32.0, Zod 스키마 검증 |
| AI Provider | OpenAI 직접 연결, FactChat Gateway를 통한 OpenAI·Gemini·Claude 연결 |
| 문서 출력 | react-markdown, remark-gfm |
| 테스트 | Vitest, React Testing Library, Node 테스트 러너, Cargo 및 Tauri IPC 테스트 |
| 패키지 관리 | Frontend는 pnpm, Runtime은 npm, Rust는 Cargo. 각 lockfile을 독립적으로 사용합니다. |

## 프로젝트 구조

```text
agent-orchestration/
├── apps/desktop/
│   ├── src/                   React 화면과 기능
│   ├── src-tauri/             Rust IPC, 저장 기록 조회, 앱 설정과 아이콘
│   └── tests/                 프런트엔드 검증과 테스트 자료
├── agent-runtime/             Node 계획 생성·실행, 스키마, 예제와 테스트
├── docs/
│   ├── product/               제품 개요와 확인된 지원 범위
│   ├── architecture/          현재 실행·저장 경계
│   ├── validation/            검증 결과와 재현 범위
│   └── archive/               과거 PoC, 초기 설계 및 통합 기록
├── submission/               등록·공모전 제출본을 만들기 위한 안내
└── scripts/                  Windows 개발 명령 실행
```

루트의 `pnpm dev`, `pnpm build`, `pnpm test`, `pnpm tauri`는 `apps/desktop`에서 실행합니다. `agent-runtime`은 자체 npm 잠금 파일을 사용하고 실행 기록은 `agent-runtime/.local/desktop-tasks`에 저장합니다. `pnpm build`는 프런트엔드 빌드입니다. 설치본만으로 Runtime까지 배포하는 작업은 [제품 개요](docs/product/overview.md)에서 상태를 확인하세요.

## 필수 개발 환경

Windows x64에서는 Git, **Node.js 24.x**, **pnpm 10.34.9**, npm, rustup과 **Rust/Cargo 1.99.1 (MSVC)**, Visual Studio C++ 데스크톱 빌드 도구, Windows SDK, WebView2 Runtime이 필요합니다. npm 버전은 고정하지 않았으며 통합 검증에 사용한 버전은 11.21.3입니다. API 키는 실제 AI 모드에서만 필요합니다. 다른 운영체제에서의 데스크톱 통합 실행은 미검증입니다.

## 설치 및 첫 실행

1. PowerShell에서 아래 자리표시자를 팀 저장소의 Clone URL로 바꿔 실행합니다.

   ```powershell
   git clone "<협업 저장소 Clone URL>" Agent-Workspace-App
   cd Agent-Workspace-App
   ```

2. 프로젝트 루트에서 도구 버전을 확인합니다. 이후 명령도 같은 폴더에서 실행합니다.

   ```powershell
   .\scripts\dev-env.cmd node --version
   .\scripts\dev-env.cmd pnpm --version
   .\scripts\dev-env.cmd npm --version
   rustc --version
   cargo --version
   ```

   `dev-env.cmd`는 프로젝트 전용 Node가 있으면 우선 사용하고, 새 클론에서는 PATH의 Node가 24.x인지 확인합니다. Rust 버전은 루트의 `rust-toolchain.toml`을 따릅니다.

3. 두 lockfile로 의존성을 설치하고 앱을 시작합니다. 데모는 환경 파일 없이 실행할 수 있습니다.

   ```powershell
   .\scripts\dev-env.cmd pnpm install --frozen-lockfile --ignore-scripts
   .\scripts\dev-env.cmd npm --prefix agent-runtime ci --ignore-scripts
   .\scripts\dev-env.cmd pnpm tauri dev
   ```

   **Agent Workspace Integrated** 창이 열리면 Home에서 시작합니다. Tauri가 Vite 개발 서버(기본 포트 1420)도 함께 실행합니다.

## 사용 방법

1. **Home → 업무 채팅**의 기본 모드는 **Workflow Demo**입니다. 요청을 전송하면 계획이 대화에 추가됩니다. 필요한 자료를 입력하고 **Workflow 실행 → 실행 승인**을 누르면 같은 대화에서 답변을 확인할 수 있습니다. **Runtime 저장 정보**를 펼치면 실제 결과물 경로가 표시됩니다. **Workflow Live**는 실제 Provider를 호출합니다. 추가 설명이 필요하면 원래 요청과 답을 함께 새로 제출하세요. **Core 수신 확인** 모드에서 자연어를 입력하고 **전송**을 누릅니다. 사용자 말풍선과 Rust Core 수신 상태가 같은 요청에 연결됩니다.
2. **AI 계획·실행**을 선택합니다. **실행 모드**를 **데모 — API 키 없이 고정 응답**으로 두고 **요청**을 작성한 뒤 **계획 생성**을 누릅니다.
3. Markdown 계획에서 목적·실행 순서·필요한 자료를 확인합니다. 추가 설명을 요청하면 원래 요청을 보완해 계획을 다시 생성합니다. 필수 자료 입력란이 있으면 채웁니다.
4. **이 계획으로 실행**을 눌러 작업을 시작합니다. 완료되면 **답변**과 실행 ID가 표시됩니다. 검토가 필요하면 **실행 결과**에서 제공된 초안과 의견을 확인합니다.

계획은 `agent-runtime/.local/desktop-tasks/<taskId>/`의 `plan.md`와 `record.json`에서 확인할 수 있습니다. 실행마다 그 아래 `runs/<runId>/execution.json`이 저장됩니다. 완료 답변은 `answer.md`, 검토가 필요한 경우 제공된 초안과 의견은 `draft.md`, `review.md`에 저장됩니다.

## 실제 AI 설정

API 설정은 Node Runtime이 읽는 `agent-runtime/.env`에 둡니다. 예시 파일을 처음 한 번 복사한 뒤 계정에서 사용할 키와 모델 ID를 입력합니다.

```powershell
if (!(Test-Path agent-runtime/.env)) { Copy-Item agent-runtime/.env.example agent-runtime/.env }
notepad agent-runtime/.env
```

| 연결 방식 | 설정 |
|---|---|
| FactChat | `AI_BACKEND=factchat`, `FACTCHAT_API_KEY`, `WORKFLOW_PROVIDER`(`openai`, `gemini`, `claude` 중 하나). 기본 `FACTCHAT_BASE_URL`은 `https://factchat-cloud.mindlogic.ai/v1/gateway`입니다. |
| OpenAI 직접 연결 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`을 설정합니다. |

FactChat에서는 키를 설정한 뒤 아래 `models` 명령으로 모델 ID를 조회해 선택한 Provider의 `OPENAI_MODEL`, `GEMINI_MODEL` 또는 `CLAUDE_MODEL`에 입력합니다. 데스크톱 경로에서 `WORKFLOW_MODEL`을 지정하면 계획 생성과 실행에 해당 모델을 우선 사용합니다.

```powershell
.\scripts\dev-env.cmd npm --prefix agent-runtime run models
.\scripts\dev-env.cmd npm --prefix agent-runtime run doctor
```

Home의 **AI 계획·실행 → 실행 모드 → 실제 AI**를 선택합니다. 계획 생성과 실행은 각각 API를 호출하므로 계정 사용량이 발생할 수 있습니다. [FactChat 설정 가이드](agent-runtime/docs/factchat.md)

## 테스트와 검증

```powershell
.\scripts\dev-env.cmd pnpm test
.\scripts\dev-env.cmd pnpm test:typecheck
.\scripts\dev-env.cmd pnpm build
.\scripts\dev-env.cmd npm --prefix agent-runtime run check
.\scripts\dev-env.cmd npm --prefix agent-runtime test
.\scripts\dev-env.cmd cargo check --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
.\scripts\dev-env.cmd cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

팀의 Windows 개발 앱에서 Tauri 데모 실행과 실제 FactChat 계획·승인·실행을 검증했습니다. 검증 환경과 날짜는 이전 보고서에서 확인할 수 있습니다. [채팅 실행 검증 보고서](docs/archive/poc/workflow-chat/interactive-workflow-message-test-results.md) · [통합 검증 결과](docs/archive/integration/integration-test-results.md)

## 관련 문서

- [저장된 Workspace 검증](docs/validation/workspace-data-integration.md) · [과거 통합 기록](docs/archive/integration/integration-report.md)
- [등록·공모전 준비용 폴더 이동 검증](docs/validation/product-layout.md)
- [과거 FE–Core API 초안](docs/archive/poc/user-input/fe-core-api-contract.md) · [과거 Markdown 렌더링 검증](docs/archive/poc/user-input/markdown-rendering-test-results.md)
- [AI Runtime 사용 안내](agent-runtime/README.md) · [Workflow 생성기](agent-runtime/docs/workflow-generator.md)

## 현재 제한과 후속 범위

데스크톱 실행기는 텍스트 작업을 순차 처리합니다. 웹 검색·외부 도구 실행·PDF 출력, 복수 Workflow 병렬 실행, UI에서의 실행 중 취소는 후속 범위입니다. 저장한 이력을 다시 탐색하는 UI, 스트리밍 응답, 배포용 Node 번들과 설치 패키지도 후속 대상입니다. 현재 브리지는 빌드 시점의 소스 경로에서 Runtime을 찾으므로 프로젝트를 이동한 후에는 새 위치에서 다시 빌드해야 합니다.

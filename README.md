# Agent Workspace

Agent Workspace는 자연어로 요청한 업무를 **실행 전 계획, 단계별 작업, 검토 가능한 결과물**로 연결하는 데스크톱 애플리케이션입니다. 사용자는 요청을 입력하고, Runtime이 만든 Workflow를 그래프로 확인하고, 필요한 자료를 채운 뒤 승인해야 실행됩니다. 실행이 끝나면 답변·초안·검토 의견과 단계별 기록이 로컬에 남고 언제든 다시 열 수 있습니다.

[설치 및 첫 실행](#설치-및-첫-실행) · [사용 방법](#사용-방법) · [실제 AI 설정](#실제-ai-설정) · [테스트와 검증](#테스트와-검증)

![Workflow 미리보기](docs/product/screenshots/workflow-preview.png)

## 주요 기능

| 화면 | 기능 |
|---|---|
| Home | 업무 요청 입력, TXT·MD·CSV·JSON 텍스트 자료 첨부, Demo/Live 실행 모드 선택, 요청 예시. 계획 생성 중에는 경과 시간을 표시하고 중복 요청을 막습니다. 추가 설명이 필요하면 Runtime의 질문을 보여 주고 요청 원문을 유지합니다. |
| Workflow 미리보기 | 저장된 계획을 Input·Work Step·Review·Output 카드와 방향 연결선으로 표시합니다. Canvas/Steps 전환, 카드 드래그 배치(보기 전용), 단계별 목적·작업 지시·입출력 자료, 계획 전문(Plan)을 확인합니다. |
| 실행 승인 | 필수 자료를 입력하거나 텍스트 파일에서 불러옵니다. 실행 전 확인 창에서 모드(Live는 사용량 발생), 요청, 전송할 자료를 확인하고 승인합니다. |
| 실행 결과 | 결과 문서(answer.md 또는 draft.md + review.md), 결과물 미리보기와 다운로드, 실행 당시 계획 Snapshot 위의 단계 상태, 단계별 시도·검토 판정·출력을 확인합니다. |
| Workflows · Runs · Artifacts | 로컬에 저장된 계획·실행·결과물 목록과 검색, 같은 계획을 새 자료로 다시 실행. 사이드바와 Workspace 검색에서 바로 열 수 있습니다. |
| Settings | 기본 실행 모드, Rust Core 수신 확인(데스크톱 연결 점검), 저장 위치와 지원 범위. |

창은 앱 자체 타이틀바를 사용합니다. 뒤로·앞으로 이동, 사이드바 펼치기, 검색이 타이틀바에 있고 macOS에서는 시스템 신호등 버튼을 타이틀바 높이에 맞춰 배치합니다.

## 시스템 아키텍처

```text
React (apps/desktop/src)
  Home ──요청·모드──▶ agent_task(plan) ─┐
  Workflow ─자료·승인─▶ agent_task(run) ─┼─▶ Rust (src-tauri) ─stdin/stdout JSON─▶ Node Runtime (packages/agent-runtime)
  목록·상세 화면 ────▶ workspace_query ──┤      한 번에 1개 요청 · 시간/크기 제한       Demo 고정 응답 또는 AI Provider
  Settings ─────────▶ receive_user_input ┘                                            계획 검증 · 순차 실행 · 최종 검토
                                         ◀── 앱 데이터 폴더 desktop-tasks/ 의 계획·실행·Markdown 결과물 읽기
```

Rust는 Node 자식 프로세스와 JSON 한 건을 주고받고, 응답 형식·ID·크기를 검사합니다. `workspace_query`는 Runtime이 저장한 폴더를 읽기 전용으로 조회합니다. 화면은 Rust 응답을 다시 검증한 뒤 표시합니다. 자세한 내용은 [통합 아키텍처](docs/architecture/integrated-architecture.md)에 있습니다.

## 기술 스택

| 영역 | 기술 |
|---|---|
| Frontend | React 19.2, TypeScript 5.9, Vite 8, React Flow(@xyflow/react) 12, Zustand 5, lucide-react |
| 데스크톱 / Core | Tauri 2, Rust 1.99.1, Serde JSON, macOS 창 제어(objc2) |
| AI Runtime | Node.js 24, TypeScript, Agent Runtime 0.32.0, Zod 스키마 검증 |
| AI Provider | OpenAI·Claude·Gemini 직접 연결(Claude·Gemini는 모의 HTTP로만 검증), FactChat Gateway를 통한 OpenAI·Gemini·Claude 연결 |
| 문서 출력 | react-markdown, remark-gfm |
| 테스트 | Vitest, React Testing Library, Playwright, Node 테스트 러너, Cargo 및 Tauri IPC 테스트 |
| 패키지 관리 | Frontend는 pnpm, Runtime은 npm, Rust는 Cargo. 각 lockfile을 독립적으로 사용합니다. |

## 프로젝트 구조

```text
agent-orchestration/
├── apps/desktop/                 데스크톱 앱
│   ├── src/
│   │   ├── app/                  앱 셸, 화면 경로, 상태 저장소
│   │   ├── components/           타이틀바·사이드바·입력창·Workflow 그래프·Markdown
│   │   ├── features/             Home, Workflow, Run, Library(Workflows·Runs·Artifacts), Settings
│   │   ├── domain/               Runtime·Rust 응답 검증, 입력 검사, 첨부 처리
│   │   └── platform/             Tauri 명령 호출, 브라우저 미리보기 데이터, 화면 이동 기록
│   ├── src-tauri/                Rust 명령(agent_task·workspace_query·receive_user_input), 창 설정, 아이콘
│   └── tests/                    프런트엔드 단위·화면 테스트
├── packages/
│   └── agent-runtime/            Node Runtime: 계획 생성·실행 엔진, 스키마, 예제, Runtime 테스트
├── docs/
│   ├── product/                  제품 개요, 지원 범위, 화면 캡처
│   ├── architecture/             실행·저장 구조
│   ├── validation/               검증 결과
│   └── archive/                  과거 PoC, 통합 이력, 디자인 프로토타입 기록
└── scripts/                      Windows 개발 명령 실행(dev-env.cmd)
```

루트의 `pnpm dev`, `pnpm build`, `pnpm test`, `pnpm tauri`는 `apps/desktop`에서 실행됩니다. `agent-runtime`은 자체 npm 잠금 파일을 사용하고 실행 기록은 OS 앱 데이터 폴더의 `desktop-tasks`에 저장합니다.

## 필수 개발 환경

Git, **Node.js 24.x**, **pnpm 10.34.9**, npm, rustup과 **Rust/Cargo 1.99.1**이 필요합니다. Windows는 Visual Studio C++ 데스크톱 빌드 도구, Windows SDK, WebView2 Runtime이, macOS는 Xcode Command Line Tools가 필요합니다. API 키는 Live 모드에서만 필요합니다.

## 설치 및 첫 실행

1. 저장소를 받고 프로젝트 루트로 이동합니다.

   ```powershell
   git clone "<협업 저장소 Clone URL>" agent-orchestration
   cd agent-orchestration
   ```

2. 두 lockfile로 의존성을 설치하고 앱을 시작합니다. Demo 모드는 환경 파일 없이 실행할 수 있습니다. Windows에서는 각 명령 앞에 `.\scripts\dev-env.cmd`를 붙이면 Node 24 여부를 먼저 확인합니다.

   ```powershell
   pnpm install --frozen-lockfile --ignore-scripts
   npm --prefix packages/agent-runtime ci --ignore-scripts
   pnpm tauri dev
   ```

   **Agent Workspace** 창이 열리면 Home에서 시작합니다. Tauri가 Vite 개발 서버(포트 1420)도 함께 실행합니다.

3. Runtime 없이 화면만 확인하려면 `pnpm dev`로 Vite를 실행하고 브라우저에서 <http://localhost:1420>을 엽니다. 이 **브라우저 미리보기**는 Runtime의 Demo 출력에서 만든 고정 자료를 사용하며 기록을 현재 탭에만 보관합니다. Live 모드와 파일 저장은 데스크톱 앱에서만 동작합니다.

## 사용 방법

1. **Home**에서 업무 요청을 입력합니다. 필요한 텍스트 자료는 클립 버튼으로 첨부합니다. 입력창 오른쪽에서 **Demo · 고정 예시** 또는 **Live · 실제 AI**를 고르고 **시작하기**(또는 Enter)를 누릅니다.
2. 계획이 만들어지면 **Workflow 미리보기**로 이동합니다. 카드를 선택해 단계의 목적과 작업 지시, 주고받는 자료를 확인하고, **Plan** 탭에서 계획 전문을 읽습니다. Runtime이 추가 설명을 요청하면 Home에 질문이 표시됩니다. 답을 요청에 덧붙여 다시 시작하세요.
3. **필요한 자료**가 있으면 입력하거나 텍스트 파일에서 불러옵니다. **Workflow 실행 → 실행 승인**을 누르면 실행이 시작됩니다. 실행은 최대 약 5분이 걸릴 수 있고, 그동안 다른 화면으로 이동해도 계속됩니다.
4. 완료되면 **실행 결과**가 열립니다. 결과 문서와 결과물을 확인하고, **실행 흐름 보기**에서 단계별 시도와 검토 판정을 살펴봅니다. 같은 계획은 Workflows에서 다시 열어 새 자료로 실행할 수 있습니다.

계획은 앱 데이터 폴더의 `desktop-tasks/<taskId>/`에 `record.json`, `session.json`, `plan.md`로 저장됩니다. 앱 데이터 폴더는 macOS `~/Library/Application Support/com.capstone.agentworkspace.integrated/`, Windows `%APPDATA%\com.capstone.agentworkspace.integrated\`, Linux `~/.local/share/com.capstone.agentworkspace.integrated/`이고, 개발·테스트에서는 `AGENT_WORKSPACE_DATA_DIR`로 바꿀 수 있습니다. 이전 버전의 기록은 `packages/agent-runtime/.local/desktop-tasks/` 안의 폴더를 새 위치로 옮기면 그대로 보입니다.

실행마다 그 아래 `runs/<runId>/execution.json`과 `answer.md`(완료) 또는 `draft.md`·`review.md`(검토 필요)가 저장됩니다.

## 실제 AI 설정

API 설정은 Node Runtime이 읽는 `packages/agent-runtime/.env`에 둡니다. 예시 파일을 처음 한 번 복사한 뒤 계정에서 사용할 키와 모델 ID를 입력합니다.

```powershell
if (!(Test-Path packages/agent-runtime/.env)) { Copy-Item packages/agent-runtime/.env.example packages/agent-runtime/.env }
notepad packages/agent-runtime/.env
```

| 연결 방식 | 설정 |
|---|---|
| FactChat | `AI_BACKEND=factchat`, `FACTCHAT_API_KEY`, `WORKFLOW_PROVIDER`(`openai`, `gemini`, `claude` 중 하나). 기본 `FACTCHAT_BASE_URL`은 `https://factchat-cloud.mindlogic.ai/v1/gateway`입니다. |
| OpenAI 직접 연결 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`을 설정합니다. |
| Claude 직접 연결 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=claude`, `CLAUDE_API_KEY`, `CLAUDE_MODEL`을 설정합니다. |
| Gemini 직접 연결 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL`을 설정합니다. |

FactChat에서는 키를 설정한 뒤 `models` 명령으로 모델 ID를 조회해 선택한 Provider의 `OPENAI_MODEL`, `GEMINI_MODEL` 또는 `CLAUDE_MODEL`에 입력합니다. `WORKFLOW_MODEL`을 지정하면 계획 생성과 실행에 해당 모델을 우선 사용합니다.

```powershell
npm --prefix packages/agent-runtime run models
npm --prefix packages/agent-runtime run doctor
```

Home 입력창의 실행 모드를 **Live**로 바꾸거나 Settings에서 기본 모드를 바꿉니다. 계획은 생성할 때의 모드로 저장되고 실행도 같은 모드로 진행합니다. 계획 생성과 실행은 각각 API를 호출하므로 계정 사용량이 발생할 수 있습니다. [FactChat 설정 가이드](packages/agent-runtime/docs/factchat.md)

## 테스트와 검증

```powershell
pnpm test
pnpm test:typecheck
pnpm build
npm --prefix packages/agent-runtime run check
npm --prefix packages/agent-runtime test
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo clippy --locked --all-targets --manifest-path apps/desktop/src-tauri/Cargo.toml -- -D warnings
```

핵심 흐름(요청 입력 → 계획 → 실행 승인 → 결과 → Runs·Artifacts에서 다시 열기)은 실제 브라우저로 끝까지 돌리는 E2E 테스트가 확인합니다. 첫 명령은 테스트용 Chromium을 받으며, 처음 한 번과 Playwright 버전이 바뀌었을 때만 필요합니다.

```powershell
pnpm test:e2e:install
pnpm test:e2e
```

화면을 새로 빌드해 포트 4317에서 창 없이 돌립니다. 실패하면 `pnpm --dir apps/desktop exec playwright show-report`로 화면 사진과 단계별 기록(trace)을 봅니다. PR 검사에서 실패했을 때는 그 실행의 `e2e-report` 첨부 파일을 내려받아 압축을 풀고, 같은 명령 뒤에 그 폴더의 절대 경로를 붙여 엽니다.

이 테스트는 브라우저 미리보기의 고정 자료(Demo)를 쓰므로 **Tauri 창, Rust, Runtime, 실제 모델 호출은 확인하지 않습니다.**

최근 결과는 [통합 검증 기록](docs/validation/product-integration.md)에 있습니다. 이전 Windows 데모·Live 검증 기록은 [과거 통합 검증](docs/archive/integration/integration-test-results.md)에 보존되어 있습니다.

## 관련 문서

- [개발 진행 상황](docs/product/status.md) · [제품 개요와 지원 범위](docs/product/overview.md) · [통합 아키텍처](docs/architecture/integrated-architecture.md)
- [통합 검증 기록](docs/validation/product-integration.md) · [저장된 Workspace 조회 검증](docs/validation/workspace-data-integration.md) · [폴더 이동 검증](docs/validation/product-layout.md)
- [디자인 프로토타입 기록](docs/archive/prototype/README.md) · [과거 PoC와 통합 이력](docs/archive/README.md)
- [AI Runtime 사용 안내](packages/agent-runtime/README.md) · [Workflow 생성기](packages/agent-runtime/docs/workflow-generator.md)

## 현재 제한과 후속 범위

데스크톱 실행기는 텍스트 작업을 순차 처리합니다. 실행 진행은 끝난 뒤 기록으로 표시되며 실시간 단계 진행, 실행 중 취소, 웹 검색·외부 도구 실행·PDF 출력, 여러 Workflow 병렬 실행은 후속 범위입니다. 그래프는 저장된 계획을 보여 주는 읽기 전용 화면이며 카드 배치만 이 컴퓨터에 기억합니다. 현재 브리지는 빌드 시점의 소스 경로에서 Runtime과 시스템 Node를 사용하므로, 독립 설치본으로 배포하려면 Runtime 동봉 작업이 필요합니다.

# Workflow Chat Output 구현 및 검증

2026-11-29 · Windows x64 · Node 24 · React 19 / TypeScript 5.9 / Tauri 2 / Agent Runtime 0.32.0. 협업 저장소 main의 97c1e9c에서 깨끗한 작업 트리를 확인하고 feat/workflow-chat-output을 생성했다.

## Home에서 생성하는 계획

Home의 **업무 채팅**에서 Workflow Demo(기본), Workflow Live 또는 Core 수신 확인을 선택한다. 데모는 Runtime의 고정 예시이고 Live는 Provider를 호출한다. 별도 AI 계획·실행 패널에서는 기존 방식으로 계획을 확인하고 실행할 수 있다.

- 기존 입력 폼이 UTF-8 8,192바이트 및 글자/숫자 정책을 검사하고 UUID v4 요청을 만든다.
- Core 모드는 기존 useTransmission/receive_user_input과 10초 미확인 정책을 사용한다.
- Workflow 모드는 사용자 원문·제출 모드·생성 시각을 캡처하고 생성 중 turn을 추가한다. 요청은 기존 agent_task의 payload { action: "plan", request: rawText, mode }이다. FE는 원문을 그대로 전달한다. Runtime의 기존 스키마는 수신한 문자열의 앞뒤 공백을 정규화한다.
- Rust는 BUSY 가드와 작업 스레드에서 Node 자식 프로세스를 관리한다. 기존 제한은 Runtime 작업 300초, CLI watchdog 330초, Rust 345초다. 채팅은 invoke가 종료될 때까지 가드를 유지한다.
- draft와 needs_clarification에서 요청 당시 모드·UUID 작업 ID·비어 있지 않은 Markdown·입력 필드 배열을 검사한다. 추가 질문은 markdown 필드에 들어 있다. 실행 결과 및 잘못된 응답은 실패로 처리한다. 실패 응답의 알려진 코드나 안전한 브리지 오류만 화면에 표시한다.
- 응답에는 FE 요청 ID가 없다. 호출 당시 보관한 requestId로 같은 turn을 갱신하며 Runtime의 taskId는 별도로 보관한다. 사용자/응답 DOM ID는 동일한 requestId에서 파생한다. 모드·화면 이동과 관계없이 MainPage의 세션 기록을 유지하며 앱을 닫으면 사라진다.
- 사용자 말풍선은 일반 텍스트, 계획과 추가 질문은 기존 MarkdownContent로 표시한다. 사용자가 대화 끝을 따라가는 중일 때만 새 응답으로 스크롤한다.

## 상세기능 매핑

아래 30개는 구현 완료다. Live 모드의 구현과 실계정 검증은 아래 테스트 표에서 구분한다.

| 분류 | 상세 ID와 구현 경로 |
|---|---|
| I | I-000 기존 입력 폼, I-001 기존 검증, I-002 원문 전달, I-100 세 가지 모드, I-101 UUID v4, I-102 비활성 버튼·제출 가드 |
| G | G-000 plan payload, G-001 Tauri 호출, G-002 기존 Generator, G-100 비동기 호출, G-101 대기 turn·진행 표시, G-102 IPC/Runtime/Provider 오류 및 시간 제한 |
| R | R-000 unknown 응답 수신, R-001 구조 검사, R-002 taskId 보관, R-100 draft 분류, R-101 needs_clarification 분류, R-102 실패·미지원 상태 처리 |
| M | M-000 Core/Workflow 타입, M-001 원문 등록, M-002 대기 메시지, M-100 완료 시 교체, M-101 requestId로 갱신, M-102 여러 요청 누적 |
| O | O-000 발신자·결과별 출력, O-001 공통 Markdown, O-002 Demo/Live 및 실행 전 상태, O-100 오류 및 질문, O-101 내부 스크롤, O-102 읽기 위치 유지 |

## 변경 파일

| 경로 | 변경 이유 |
|---|---|
| src/features/agent-task/requestPlan.ts (신규), AgentTaskPanel.tsx (같은 폴더) | 기존 패널과 채팅이 계획 요청 계약 공유 |
| src/features/workflow-chat/workflowReply.ts, WorkflowMessage.tsx (신규) | 응답 검증·상태 분류와 채팅 출력 |
| src/pages/MainPage.tsx, src/app/App.tsx | 기본 모드, 호출 가드, 요청별 기록 관리, Home 탭 명칭 |
| src/features/user-input/chatEntry.ts | 기존 Core turn과 Workflow turn의 유니언 |
| src/features/user-input/components/{UserInputForm,UserInputRequestForm,SubmissionResult,ChatConversation}.tsx | 기존 폼의 모드 선택, 원문/결과 출력, 숨겨진 채팅창 스크롤 처리 |
| src/styles/global.css | 긴 문서의 너비와 Markdown 내부 번호 목록 보존 |
| tests/workflow-chat.test.tsx (신규) | 모드, 원문, 응답 검증, 오류, 중복, 탐색 및 기록 연동 |
| tests/{chat-ui,output,transmission,user-input,markdown,workspace,workspace-redesign}.test.tsx | 기존 수신 확인 시나리오에서 Core 모드 명시 |
| README.md, 이 문서 | 사용법과 검증 근거 |

## 검증 결과

프로젝트 루트에서 scripts/dev-env.cmd로 실행했다.

| 명령 | 결과 |
|---|---|
| pnpm test --maxWorkers=4 | 14파일 **311 통과**, 실패 0. 기존 292 + 신규 19 |
| pnpm exec tsc --noEmit -p tsconfig.test.json | 통과 |
| pnpm build | 통과 |
| npm --prefix packages/agent-runtime run check | 통과 |
| npm --prefix packages/agent-runtime test | 267개 중 **266 통과**, 실패 0, Windows CLI 시그널 검사 1개 기존 skip |
| git diff --check | 통과 |
| pnpm tauri dev --config .cache/qa.json | Windows 개발 앱에서 실제 IPC 및 Demo 확인. 로컬 QA용 포트 사용 |

| 테스트 | 판정 및 근거 |
|---|---|
| WC-T01~03 | 통과. 유효 입력·공백·이모지/기호·UTF-8 경계 및 초과·원문 IPC payload 검사 |
| WC-T04 | 통과. 실제 Rust → Node Demo 생성, 응답의 taskId로 plan.md 존재 확인 |
| WC-T05 | Live 요청 계약과 응답 처리는 Mock 통과. 실계정 생성은 호출 승인 부재로 미검증 |
| WC-T06~10 | 통과. 실제 앱/Mock의 대기→갱신, Markdown·두 건 누적·ID 연결·중복 차단. 기존 Enter 동작을 유지하며 폼 제출 경로도 검사 |
| WC-T11 | Mock 통과. needs_clarification Markdown 질문과 새 요청 안내 |
| WC-T12~14 | Mock 통과. BUSY·일반 IPC 실패·잘못된 응답·Runtime 시간 초과 후 복구. Core 10초가 지나도 대기 상태와 가드가 유지됨. 실제 장시간 타임아웃 강제 재현은 미실행 |
| WC-T15 | 실제 WebView 통과. 1440px/640px에서 긴 계획 두 건이 누적되어도 가로 넘침 없음. 640px의 보조 fixture에서 긴 URL과 12열 표·3,000자 코드 내부 스크롤, 새 계획 수신 후 기존 읽기 위치 유지 확인 |
| WC-T16~18 | 통과. 위험 HTML·링크·이미지 차단, Demo→Live 및 Live 실패→Demo 기록 보존. Mock에서 plan 외 호출 없음, 실제 데모 두 건에서 runs 미생성 확인 |
| WC-T19~20 | 기존 Core·독립 AI 패널 회귀 통과. 실제 앱 Core 정상 수신, 별도 패널의 계획 생성, 채팅 복귀 후 기록 보존 확인. 별도 패널 실행 클릭 경로는 기존 자동화로 검증 |

실제 Windows 앱은 WebView를 자동 조작해 확인했다. 데모 계획 ID 65213d25-a09b-42d5-9739-fcdcded415df 및 384aa658-dc35-487a-b61d-9741aff3b9b9의 계획 파일과 화면을 대조했다. QA 스크립트·캐시 및 로컬 생성 기록은 Git 변경 대상에서 제외했다. Rust 및 Runtime 구현은 변경하지 않았다.

## 재현 절차와 후속 범위

1. 프로젝트에서 PowerShell로 `.\scripts\dev-env.cmd pnpm tauri dev`를 실행한다.
2. Home → 업무 채팅에서 기본 Workflow Demo로 자연어를 전송한다. 우측 원문, 좌측 생성 중 상태에 이어 고정 데모 표시·Markdown 계획·계획 ID가 보여야 한다.
3. 두 번째 요청을 입력한 뒤 설정으로 이동했다가 돌아온다. 두 계획과 각 원문이 그대로 있어야 한다.
4. 요청 모드를 Core 수신 확인으로 바꾸고 전송한다. 기존 계획 아래에 해당 요청의 Core 수신 상태가 추가되어야 한다.
5. AI 계획·실행 탭에서 데모 계획을 생성한 뒤 업무 채팅으로 돌아온다. 별도 패널과 채팅 기록이 각각 유지되어야 한다.
6. 실제 AI는 계정 설정 및 API 사용 승인이 있는 환경에서 Workflow Live를 선택해 확인한다.

채팅은 계획 생성까지 제공한다. 추가 자료 입력·실행 버튼·실행 결과 연결·자동 다중 턴·영구 대화 기록은 Interactive Workflow Message 후속 범위다.

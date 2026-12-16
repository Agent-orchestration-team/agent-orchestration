# Home 채팅에서 Workflow 실행하기

2026-11-29 · Windows Tauri 개발 앱 · Node 24 · Agent Runtime 0.32.0

## A. 기존 구현과 계약

작업 디렉터리는 Agent-Workspace-App이다. 시작 시 feat/interactive-workflow-message의 작업 트리는 깨끗했고, HEAD 6b9bcc0에 선행 Workflow Chat Output이 있었다. 기존 프런트엔드 311개 테스트를 먼저 실행했다. Home과 별도 AI 계획·실행 화면은 같은 plan 호출을 사용했다. 채팅은 요청 ID·원문·모드·생성 시각·계획 Markdown·Task ID를 보관했지만 inputs는 형식 검사 후 버렸다. 별도 패널은 텍스트 자료를 입력받아 저장된 계획을 실행할 수 있었다.

- 계획 요청은 `agent_task({payload:{action:"plan",request,mode}})`이다. draft와 needs_clarification은 실제 taskId, mode, markdown, inputs를 반환한다. 생성 실패는 failed다. requestId는 프런트엔드 식별자다.
- 실행 요청은 `agent_task({payload:{action:"run",taskId,inputs}})`이다. inputs는 이름과 문자열 값의 사전이다. Runtime이 session.json에서 모드를 읽고 record.json의 요청과 Workflow를 재검증한다. user_request는 저장된 원문으로 채우며 별도 자료로 덮어쓸 수 없다.
- 실행 응답에는 taskId, runId, mode, status, markdown, draft, review, error, issues, recordPath가 있다. 완료는 completed, 재검토는 needs_review다. 실행 준비 검사에서 막히면 Runtime은 failed와 readiness 문제를 반환한다. CLI가 실행 ID 할당 전에 실패하면 status와 안전한 오류 코드만으로 실패를 처리할 수 있다.
- 텍스트 외 포트, 도구, 사람의 작업 같은 제한은 기존 assessReadiness가 판정한다. 과거 응답은 자료형을 생략했고 결과 파일 중 execution.json 경로만 알려줬다. 이 두 가지를 해결하기 위해 계획 응답에 inputs[].type과 blockers를, 실행 응답에 artifacts를 추가했다. artifacts에는 실제 파일 쓰기가 성공한 뒤에만 name과 path를 넣는다. 예전 응답에 목록이 없으면 확인 가능한 실행 기록 경로만 표시한다.
- Rust는 요청마다 Node 자식 프로세스 하나를 시작하고 동시에 하나의 AI 요청을 허용한다. Runtime 작업 제한 300초, CLI 감시 330초, Rust 345초다. 프런트엔드는 기존 IPC의 최종 응답을 기다린다. 모델별 진행 이벤트는 없다.

## B. 실행과 화면 동작

1. Home이 메모리에 보존하는 각 대화 항목에 입력값, 승인 대기 여부, 실행 요청 ID와 결과를 연결한다. 화면 이동은 Home을 숨기므로 대기 중인 요청도 같은 항목에 남는다. 앱을 닫거나 새로고침하면 채팅 기록은 초기화된다.
2. 실행 가능한 draft에는 실제 자료 설명과 필수·선택 여부가 표시된다. 필수 공백이나 미지원 포트가 있으면 실행을 막는다. 선택 자료가 비면 생략하고 유효한 자료의 공백과 줄바꿈은 그대로 보낸다. 추가 설명·생성 실패에는 실행 버튼이 없다.
3. **Workflow 실행**에서 현재 계획 ID 및 생성 당시 모드를 확인하고 **실행 승인**을 눌러야 run을 호출한다. Live는 사용량을 안내한다. 취소하면 자료가 보존된다. Home의 동기 가드는 동시에 새 계획·실행 요청이 나가는 것을 막고, 같은 Task ID는 실패한 경우에도 다시 제출하지 않는다. 별도 패널과의 충돌은 Rust의 BUSY 정책으로 처리한다.
4. 실행 요청 ID가 일치하는 메시지만 갱신한다. 실제 taskId, runId, mode, 상태별 본문·오류·파일 메타데이터를 확인하고 응답을 표시한다. 완료에는 최종 Markdown, 검토 필요에는 미완료 초안·검토 의견, 차단에는 사유가 나온다. 서버 원시 예외는 채팅에 노출하지 않는다.
5. 최종 파일과 실행 기록 경로는 **Runtime 저장 정보**에 표시한다. 상태에 따라 answer.md, draft.md, review.md가 존재할 수 있다. 기존 Markdown 렌더러·테마·스크롤 정책을 사용하며 파일 경로는 텍스트로 표시한다.

## C. 상세기능 구현 현황

각 행의 세 ID는 왼쪽부터 오른쪽으로 구현 항목과 대응한다.

| 상세기능 ID | 구현 항목 | 상태 |
|---|---|---|
| IWM-P-000 / 001 / 002 | 계획 데이터 / Task ID / 생성 모드 보존 | 모두 완료 |
| IWM-P-100 / 101 / 102 | 계획 검증 / 실행 가능 판정 / 기존 본문 유지 | 모두 완료 |
| IWM-I-000 / 001 / 002 | 입력 정의 / 텍스트 UI / 필수·선택 | 모두 완료 |
| IWM-I-100 / 101 / 102 | 계획별 값 / 유효성 검사 / 승인 시 확정 | 모두 완료 |
| IWM-C-000 / 001 / 002 | 제어 영역 / 버튼 상태 / 제한 사유 | 모두 완료 |
| IWM-C-100 / 101 / 102 | 확인 / 최종 승인 / 취소 | 모두 완료 |
| IWM-E-000 / 001 / 002 | 저장 계획 요청 / Runtime 실행 / 중복 차단 | 모두 완료 |
| IWM-E-100 / 101 / 102 | 응답 수신 / 상태별 검증 / 예외 처리 | 모두 완료 |
| IWM-M-000 / 001 / 002 | 실행 메시지 / 대기 / 결과 갱신 | 모두 완료 |
| IWM-M-100 / 101 / 102 | 계획별 상태 / 요청·실행 ID 연결 / 기록 유지 | 모두 완료 |
| IWM-O-000 / 001 / 002 | 실행 중 / Markdown 결과 / 완료·검토·오류·차단 | 모두 완료 |
| IWM-O-100 / 101 / 102 | 저장된 Artifact / 안전한 오류 / 반응형 레이아웃 | 모두 완료 |

## D. 변경 파일

| 변경 | 파일 | 역할 |
|---|---|---|
| 신규 | src/features/agent-task/requestRun.ts | 두 화면이 공유하는 실행 요청 |
| 신규 | src/features/workflow-chat/WorkflowExecution.tsx, executionReply.ts(같은 디렉터리) | 입력·확인·결과 UI, 응답 검증 |
| 수정 | src/pages/MainPage.tsx, src/features/user-input/chatEntry.ts | 대화별 상태, 실행 승인 및 동시 요청 가드 |
| 수정 | src/features/user-input/components/ChatConversation.tsx, SubmissionResult.tsx(같은 디렉터리) | 계획 밑에 실행 제어와 결과 배치 |
| 수정 | src/features/workflow-chat/workflowReply.ts, WorkflowMessage.tsx(같은 디렉터리) | 입력 메타데이터 보존, 실행 이후에도 유효한 계획 제목 |
| 수정 | src/features/agent-task/AgentTaskPanel.tsx, src/styles/global.css | 공통 호출 재사용, 기존 테마에 맞춘 컨트롤 |
| 수정 | packages/agent-runtime/src/task/desktop.ts, packages/agent-runtime/tests/desktop.test.ts | 실제 자료형·차단 사유·저장 결과 반환 및 파일 대조 |
| 신규 | tests/interactive-workflow.test.tsx, 이 문서 | 회귀 검사 및 검증 기록 |
| 수정 | README.md | Home 실행 방법과 검증 상태 |

## E. 검증 결과

| 명령 또는 환경 | 결과 |
|---|---|
| .\scripts\dev-env.cmd pnpm test | PASS. 시작 전 311개, 변경 후 기존 311개와 신규 17개 모두 통과(15파일, 총 328개) |
| .\scripts\dev-env.cmd pnpm exec tsc --noEmit -p tsconfig.test.json | PASS |
| .\scripts\dev-env.cmd pnpm build | PASS. 앱 타입 검사와 Vite 빌드 |
| .\scripts\dev-env.cmd npm --prefix packages/agent-runtime run check | PASS |
| .\scripts\dev-env.cmd npm --prefix packages/agent-runtime test | PASS. 266 통과, 1 기존 Windows CLI 신호 테스트 건너뜀, 0 실패 |
| git diff --check | PASS |
| .\scripts\dev-env.cmd pnpm tauri dev --no-watch --config .cache/qa.json | PASS. 실제 Windows WebView를 조작해 Home에서 Demo와 승인된 Live 각 1건 생성·실행 |
| Rust | 기존 브리지로 두 모드 모두 실행. Rust 소스 변경 없음. 별도 Rust 단위 테스트 미실행 |

| ID | 판정 | 검증 근거 |
|---|---|---|
| IWM-T01 | PASS | 두 모드 실제 계획·세션·화면의 Task ID 대조 |
| IWM-T02 | PASS | 생성 응답 검증 및 draft 전용 제어. 잘못된 ID·상태 거부 |
| IWM-T03 | PASS | 실제 계약 형태의 필수 원문·선택 비고 입력란(Mock IPC) |
| IWM-T04 | PASS | 필수 공백·줄바꿈 입력 차단 |
| IWM-T05 | PASS | 정상 추가 자료 입력 시 실행 가능 |
| IWM-T06 | PASS | 실제 Demo 및 Live에서 추가 자료 없는 계획 실행 |
| IWM-T07 | PASS | 확인 화면을 연 시점에 실제 runs 디렉터리 없음 |
| IWM-T08 | PASS | 실제 창에서 취소 후 다시 확인. 자동 검사에서 값 보존·호출 수 대조 |
| IWM-T09 | PASS | 원래 taskId 및 공백·줄바꿈을 보존한 inputs 대조 |
| IWM-T10 | PASS | 실제 Demo 최종 검토 pass, 실행 5단계, answer.md 175바이트 |
| IWM-T11 | PASS | FactChat gpt-5.4-mini. 계획 생성 1회, 실행 2단계, 최종 검토 pass |
| IWM-T12 | PASS | 실제 두 실행에서 pending DOM 상태 running 관찰 |
| IWM-T13 | PASS | 승인 버튼 연속 클릭에 run 1회, 완료·실패 이후 재실행 버튼 없음 |
| IWM-T14 | PASS | A 실행 중 B 실행 비활성, 생성 폼 중복 제출 차단, BUSY 거부 메시지 처리 |
| IWM-T15 | PASS | 실제 답변의 렌더링 텍스트와 저장 Markdown 내용 대조 |
| IWM-T16 | PASS | 표시된 실제 파일명·기록과 해당 실행 폴더 대조. Runtime 테스트는 반환한 경로로 파일을 읽어 원문 비교 |
| IWM-T17 | PASS | 모의 needs_review에서 초안·검토 의견 표시 |
| IWM-T18 | PASS | 오류 이후 계획·자료 보존 및 실행 차단. 준비 차단 코드와 Provider 오류 분기 |
| IWM-T19 | PASS | 잘못된 상태·ID·모드·본문·경로·Artifact 형태 등 오류 처리 |
| IWM-T20 | PASS | Live로 전환한 뒤 이전 Demo 계획 승인 시 Demo 표시, mode 없는 run 계약 확인 |
| IWM-T21 | PASS | 같은 자료 키를 가진 두 계획의 값과 상태 독립 확인 |
| IWM-T22 | PASS | 실행 중 설정으로 이동하고 복귀해 원래 계획에 결과 표시 |
| IWM-T23 | PASS | 모의 필수 file_ref 계획에서 실행 버튼 비활성 |
| IWM-T24 | PASS | 기존 Markdown 보안 테스트 통과. 실제 창의 두 완료 메시지에서 640/1440px 가로 넘침 없음 |
| IWM-T25 | PASS | 기존 FE 311개와 Runtime 회귀 검사. Core·별도 패널·탐색·테마 포함 |

실제 WebView에서는 두 실행 모두 생성 → Markdown → 확인 취소 → 재확인 → 승인 → 실행 중 → 완료 → 저장 정보 펼치기를 거쳤다. Live 최종 답변은 노트북·전원·시연 앱 세 항목이었고 answer.md는 34바이트였다. 화면에 누적된 두 계획과 결과 및 테마 전환도 확인했다. 개발 창을 사람이 직접 조작한 별도 검수는 NOT TESTED다. 실제 과금 계정에서 인증 실패·시간 초과·재검토를 강제로 유발한 검증도 NOT TESTED다. 해당 분기는 자동 테스트와 기존 Runtime 정책을 근거로 한다.

## F. 수동 검증 가이드

1. 프로젝트 루트에서 `.\scripts\dev-env.cmd pnpm tauri dev`를 실행한다. **Home → 업무 채팅**에서 Workflow Demo로 요청을 전송한다.
2. 예시 요청은 “노트북, 전원, 시연 앱을 한국어 Markdown 목록 세 줄로 작성하고 검토해 줘. 이 요청의 자료만 사용해 줘.”이다. 계획 아래에 ID와 **Workflow 실행**이 표시되는지 확인한다.
3. 추가 자료가 있으면 필수값을 공백으로 두어 비활성을 확인한 뒤 실제 텍스트를 입력한다. **Workflow 실행 → 취소**에서 자료가 유지되어야 한다. 다시 확인한 뒤 **실행 승인**을 누른다.
4. 실행 중에는 다른 계획 실행이나 새 요청 전송이 차단돼야 한다. 완료 후 원래 계획과 답변이 함께 남는지 확인한다. **Runtime 저장 정보**의 경로를 파일 탐색기에서 열고 answer.md 내용을 대조한다.
5. Live 시연은 Workflow Live를 선택한 뒤 같은 절차로 진행한다. 이번 실계정 검증에서는 예시 요청에 “작성·최종 검토의 prerequisites는 빈 배열로 두고 결과는 텍스트 포트로 전달해 줘. 최종 검토 출력에는 확인된 목록 전체를 담아 줘.”를 명시했다. 모델이 질문하면 원래 요청과 답을 함께 새로 제출한다.

저장 위치는 packages/agent-runtime/.local/desktop-tasks/<taskId>/runs/<runId>/ 이다. 최종 완료 시 answer.md, 부분 결과가 있으면 draft.md와 review.md, 실행 상태와 단계별 기록은 execution.json에서 확인한다.

## G. 시연 가능 범위와 제한

Windows 개발 앱의 자연어 입력부터 실제 검토·결과 저장까지 Demo와 Live 모두 시연 가능하다. Live는 계정 한도와 네트워크, 생성된 계획의 검증 결과에 의존한다. 시연 전에 해당 PC의 Runtime 접근 상태를 확인한다. 현재 검증에서 시연을 가로막는 오류는 발견되지 않았다.

이번 범위는 텍스트 실행이다. 파일 첨부, 파일 열기, 중간 진행률, 실행 취소·재실행, 채팅 영구 저장, 독립 Artifacts 페이지 연동은 제외했다. 실제 Runtime은 없는 Task·손상된 세션 등 일부 초기 오류를 같은 RUNTIME_ERROR로 반환하므로 원인을 세분할 수 없는 경우에는 저장된 계획과 실행 환경을 확인하도록 안내한다.

## H. Git

feat/interactive-workflow-message에서 로컬 변경으로 검증했다. 커밋·푸시·PR 생성 및 원격 변경은 수행하지 않았다. 환경 파일, QA 캐시, 실행 기록은 Git 추적 대상에서 제외되어 있다.

# 팀 합의 항목 정리 (AI/Agent 담당 기준)

작성 기준: 2026-12-03, Agent Runtime v0.58.13. 아래 판단은 프로젝트 PDF만 근거로 했고, PDF에 없는 것은 "열림"으로 남겼습니다.

## 근거 자료와 확정 수준

| 약칭 | 자료 | 확정 수준 |
|---|---|---|
| GitBook | Agent Workspace · Orchestration 채팅 기록 아카이브(2026.11.02, 69쪽). GitBook 본문을 재구성한 것 | 제품 사양. 이 문서의 기준 |
| 범위 문서 | 캡디 · AI Agent 개발 범위(2026.11.17, 18쪽) | AI 답변 기록. 제안이며 팀 확정 전 |
| 방향 문서 | AI/Agent 개발 방향과 자체 학습 전략(2026.11.24, 14쪽) | AI 답변 기록. 수치는 스스로 "제안 목표"라고 밝힘 |

## 요약

| # | 항목 | 상태 | 담당(GitBook §22.6) |
|---|---|---|---|
| 1 | 스케줄러 한도 | 결정됨 | Lead |
| 2 | 변경 제안 승인 경로 | 방향 결정, 데이터 형태 열림 | Lead + Frontend |
| 3 | Canonical Schema 정렬 | 방향 결정, 필드 이름 열림 | Lead + Agent/AI + Core |
| 4 | Rust Core 비밀·저장 | 방향 결정, 전달 방식 열림 | Lead + Core + Agent/AI |
| 5 | IPC·Runtime-UI 연동 | 전송 방식 결정, 메시지 목록 열림 | Lead + Core |
| 6 | 평가 세트 규모·통과 기준 | 방식 결정, 수치 열림 | 팀 |
| 7 | ExecutionEvent 계약 | 구조 결정, 이름·페이로드 열림 | Lead + Frontend |
| 8 | 임베딩 모델 | 지금은 불필요 | 해당 없음 |
| 9 | 보고서·Artifact 내보내기 | PDF에 확정 형식 없음 | Lead + Frontend + Core |
| 10 | 생성기 표 지시문·완료 기준 문구 | PDF에 결정 없음 | 생성기 담당 |

## 1. 스케줄러 한도 — 결정됨
- **PDF**: 초기 안전 기본값은 동시 Run 2개, Run당 Work Step 4개입니다. 설정 가능한 정책이고 고정 제품 규칙이 아닙니다. 대기열은 FIFO이고, 승인 대기(WAITING_APPROVAL)는 슬롯을 점유하지 않으며, 충돌 가능한 변경 도구는 필요하면 직렬화합니다. Provider별 동시 실행·요청 제한은 Adapter가 맡습니다(GitBook §18.9).
- **구현**: 에이전트의 `--concurrency`는 1~4이고 기본값은 1입니다. 상한 4는 PDF와 같습니다. 승인 대기 단계가 슬롯을 놓는 것은 실행으로 확인했습니다. 동시 1개에서 한 단계가 승인을 기다리는 동안 나머지 단계가 이어서 완료됩니다.
- **남은 일**: 동시 Run 2개는 Runtime Lead의 스케줄러 소관입니다. Runtime이 에이전트를 부를 때 `concurrency: 4`를 넘기면 PDF 기본값과 같아집니다.

## 2. 변경 제안 승인 경로 — 방향 결정, 데이터 형태 열림
- **PDF**: 에이전트는 워크플로를 직접 바꾸지 않고 변경 제안을 반환하며, 승인·검증 경로를 거칩니다(범위 문서 11). 사용자 쪽 흐름은 구조 영향이 큰 AI 변경에 변경 Preview를 제공하고, 수정은 Editor에서 Validation을 거칩니다(GitBook §6.4). 워크플로 수정 이력 UI와 Run Diff는 확장 범위입니다(§15.8).
- **구현**: 규칙 기반 `proposals`(`change_input`, `add_tool` 등)를 보고서에 담고 워크플로는 건드리지 않습니다.
- **열린 질문**: 프런트가 Preview에 그리려면 제안에 어떤 필드가 필요한지 정해야 합니다. 현재 형태(`stepId`, `kind`, 사유, 안내문)를 v1로 제시합니다.

## 3. Canonical Schema 정렬 — 방향 결정, 필드 이름 열림
- **PDF**: 노드는 Input / Work Step / Output으로 제한합니다. Work Step은 `execution_mode`(auto/model/agent), `agent_config`, `hitl_policy`, `tools[]`를 가집니다(§16.1). Canonical Schema에는 실행 상태와 LangGraph 내부 필드가 없습니다(GitBook §12.1, §16.1). 범위 문서 4는 "검토·Agent 역할을 기존 타입 설정으로 표현할지 정식 타입으로 확장할지"를 팀 합의 사항으로 남겼는데, GitBook이 "노드는 세 종류로 제한"을 이미 정했으므로 설정으로 표현하는 쪽이 사양과 맞습니다.
- **구현**: 새 노드 타입을 만들지 않았습니다. 최종 검토는 Work Step입니다.
- **열린 질문**: `agent_config` 안의 필드 이름이 PDF에 없습니다. 에이전트가 쓰는 옵션을 이렇게 매핑하자고 제안합니다.

| 에이전트 옵션 | 제안 `agent_config` 필드 |
|---|---|
| `maxRepairs` | `max_repairs` |
| 모델 검토(`--llm-review`) | `model_review: { enabled, scope, max_calls }` |
| `maxModelCalls`, `maxTokens`, `maxDurationMs` | `limits: { model_calls, tokens, duration_ms }` |
| `concurrency` | Workflow 수준 `run_policy.concurrency` (Work Step 설정이 아님) |

## 4. Rust Core 비밀·저장 — 방향 결정, 전달 방식 열림
- **PDF**: 설정에는 `secret_ref`만 둡니다. 비밀은 Rust Secret Manager가 Tauri Stronghold로 관리하고 Provider 호출은 Sidecar에서 합니다(§17.7, §18.8). 비밀 원문은 Workflow Snapshot, Run/NodeRun, 실행·보안 로그, Artifact, Cloud Sync에 저장하지 않으며, Debug Build도 마스킹을 해제하지 않습니다(§19.6). 실행 상태는 SQLite, Artifact 파일은 파일 시스템, Checkpoint는 IPC로 Rust Persistence에 저장합니다(§18.6·§18.7).
- **구현**: 개발용으로 환경 변수의 API 키를 읽습니다. v0.58.13부터 `workflow:agent`의 보고서와 화면 출력에서 키 값을 가립니다. 이전에는 `request --agent`만 가렸습니다.
- **열린 질문**: Sidecar가 호출 시점에 비밀 값을 어떻게 받는지입니다. 호출마다 IPC로 `secret_ref`를 풀어 받는 안과, Sidecar 시작 시 주입하는 안이 있습니다. 범위 문서 5는 "안전한 저장소에서 자격증명 참조"라고만 적었습니다. 전자가 노출 시간이 짧아서 제안합니다.

## 5. IPC·Runtime-UI 연동 — 전송 방식 결정, 메시지 목록 열림
- **PDF**: React→Rust는 Tauri Command, Rust→React는 Channel, Rust↔Sidecar는 지속 stdin/stdout NDJSON입니다. React와 Sidecar는 직접 통신하지 않고, 양측 계약 테스트를 함께 갱신합니다(§18.2, §19.7). IPC Contract는 Lead와 Core의 공동 설계입니다(§22.6). 범위 문서 18은 통합 때 확인할 항목(이벤트 순서·중복 처리, 부분 결과와 확정 결과 구분, 승인 후 재개, 취소 전달, Sidecar 재시작 후 복구)을 나열합니다.
- **구현**: Sidecar와 NDJSON 입출력은 이미 있습니다(`docs/ipc-contract.md`).
- **열린 질문**: 에이전트 실행용 메시지(시작, 재개, 질문 답변, 도구 승인, 취소)의 이름과 페이로드입니다. 에이전트 쪽 입력은 이미 `answers`, `toolApprovals`, `approvedGates`, `acceptedReviews`, `resume`으로 정리돼 있어 이 이름을 그대로 쓰면 됩니다.

## 6. 평가 세트 규모·통과 기준 — 방식 결정, 수치 열림
- **PDF**: 단일 종합 점수가 아니라 시나리오별 수용 기준 충족으로 판정합니다(GitBook §23.7). 초기 규모는 대표 과제 20~30개를 여러 번 반복하는 안이고, 숫자와 통과 기준은 팀이 확정해야 한다고 범위 문서 17이 명시합니다. 튜닝에 쓴 과제와 최종 평가용 과제는 분리합니다. 방향 문서는 초기 20~40개 사례, 목표 300개, 의도 정확도 95% 이상 같은 수치를 적었지만 스스로 "제안 목표이며 확정 기준이 아님"이라고 밝혔습니다.
- **구현**: `evaluate:agent`가 시나리오 16개를 시나리오별 통과/실패로 판정합니다(모델 호출 없음). `probe:review`와 `probe:repair`가 모델 검토와 보완을 실모델로 시험합니다.
- **제안**: 작업 기본값을 "대표 과제 20~30개 × 3회 반복, 시나리오별 수용 기준"으로 두고, 비율 수치는 임시값으로 표시합니다. 승인 없는 금지 작업 0건과 스키마 유효성 100%는 안전 규칙이라 임시값이 아니라 고정으로 제안합니다(GitBook §23.4에서 거부·DENY 작업은 실행되면 안 된다고 정함).
- **열린 질문**: 사람 평가를 누가 하는지, 튜닝용과 최종용 분리를 어떻게 나눌지입니다.

## 7. ExecutionEvent 계약 — 구조 결정, 이름·페이로드 열림
- **PDF**: 영속 이벤트(실행 이력·복구·감사, Run별 sequence로 순서 보존)와 일시 이벤트(내용 조각, 토큰 스트리밍, 진행률. DB에 기본 저장하지 않고 Channel로만 전달)를 구분합니다(GitBook §18.5). 범위 문서 4는 이벤트가 종류, 순서, 실행·노드·호출 식별자를 가져야 한다고 적었습니다. Runtime Event Contract는 Lead와 Frontend의 공동 설계입니다(§22.6).
- **구현**: 에이전트의 추적(`trace`) 이벤트는 모두 영속 이벤트이고 Run별 `seq`를 가지며, 스트리밍 조각은 포함하지 않습니다. v0.58.13부터 모든 이벤트에 `runId`가 붙어 보고서 없이 이벤트만 받는 쪽도 실행을 구분할 수 있습니다. 호출 식별자(`callId`)는 아직 없습니다.
- **열린 질문**: 이벤트 이름과 페이로드를 제품 이벤트 이름으로 어떻게 대응시킬지입니다. 현재 이름은 `run.start`, `step.start`, `step.attempt`, `step.review`, `step.repair`, `step.done`, `step.attention`, `step.failed`, `step.skipped`, `limit`, `run.end` 등입니다.

## 8. 임베딩 모델 — 지금은 불필요
- **PDF**: 고정 Guidance가 소수인 PoC는 명시적 ID 조회와 태그 검색부터 시작해도 됩니다(범위 문서 8). 자연어 Task로 Provided Guidance를 자동 추천하는 것은 초기 후순위이고, 초기에는 수동 지정한 Reference와 Pattern부터 검증합니다(방향 문서 STEP 5, GitBook §13.5).
- **판단**: 임베딩 모델과 Provider는 지금 정하지 않습니다. Guidance가 수십 건 이상으로 늘거나 자동 추천이 일정에 들어갈 때 다시 봅니다.

## 9. 보고서·Artifact 내보내기 — PDF에 확정 형식 없음
- **PDF**: Result는 사용자에게 보이는 최종 결과이고, Artifact는 보존·열람·재사용할 산출물이며, Source는 근거입니다. Artifact 파일은 파일 시스템에 저장하고 메타데이터(`type`, `name`, `file_path`, `mime_type` 등)는 SQLite에 둡니다(§15.8, §16.3). 예시 산출물로 `report.docx`와 `comparison.xlsx`가 나옵니다. 범위 문서 14는 파일 생성이 필요하면 도구를 호출하고, 생성된 파일의 존재·형식을 확인하며, "파일을 만들었다"는 모델의 문장을 성공으로 취급하지 말라고 합니다. Artifact Versioning은 확장 범위입니다.
- **판단**: 에이전트가 사용자용 보고서 형식(HTML 등)을 직접 만들 필요는 없습니다. 보고서는 Result와 Artifact 경로를 따릅니다. docx·xlsx 같은 형식은 PDF에서 예시일 뿐이라 Core와 Frontend가 정해야 합니다. 에이전트의 실행 보고서(JSON)는 개발·진단용 기록입니다.
- **구현 예정**: 파일을 만드는 도구가 연결되면 생성된 파일의 존재와 형식 확인을 완료 조건에 넣습니다.

## 10. 생성기 표 지시문·완료 기준 문구 — PDF에 결정 없음
- **현상(실모델 시험)**: 생성기가 붙이는 "모든 행에 원문 근거" 기준이 자료에 없어서 "자료 부족"으로 표시한 행과 충돌합니다. `probe:repair` 10회 중 3회에서 이 때문에 검토가 근거 칸 처리에 관한 의견을 냈고, 한 번은 보완이 한 번 더 들었습니다. 표 지시문의 "첫 열 값 하나당 한 행" 규칙은 첫 열이 중복되는 표(예: `category`)에서 행을 합치는 문제가 있습니다.
- **PDF**: 두 문구 모두 결정이 없습니다. 방향 원칙만 있습니다. 자료에 근거한 단계와 모델이 추가한 단계를 구분하고(범위 문서 6), 필수 자료가 부족하면 완료로 처리하지 않고 자료를 요청합니다(범위 문서 13).
- **제안 문구**: "원문 근거가 필요한 행에는 원문 인용을 쓴다. 자료에 없어 '자료 부족'으로 표시한 행은 근거 칸에 '자료에 언급 없음'이라고 적어도 된다." 표 지시문은 "첫 열이 고유 키(서비스·이름·ID)일 때만 한 값당 한 행, 아니면 항목마다 한 행"으로 나누자고 제안합니다. 생성기 담당과 합의한 뒤 적용합니다.

## PDF와 충돌 가능성을 점검한 곳
- **반려된 결과 본문**: GitBook §19.6은 실행 로그에 Prompt/Response 전문을 기본 저장하지 않는다고 정합니다. v0.58.4부터 반려된 결과의 앞 600자를 시도 기록에 남기던 것을 v0.58.13에서 기본 꺼짐으로 바꿨습니다. 검토 의견(메타데이터)은 항상 남기고, CLI의 로컬 개발 보고서에서만 본문 발췌를 켭니다(`keepRejectedText`). 시도 기록이 제품에서 영속 로그가 되는 경우의 보존 범위는 Core와 정해야 합니다.
- **오류 분류**: `failure.ts`의 9개 범주(PROVIDER, TOOL, VALIDATION, PERMISSION, NETWORK, TIMEOUT, PERSISTENCE, RUNTIME, USER_INPUT)가 §19.4와 같습니다.

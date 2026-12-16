# 엑스포 Live Workflow 연결과 리허설

2026-11-29 · Agent Runtime 0.32.0 · Windows 데스크톱 개발 환경

## 연결 선택

시연은 학교 FactChat과 모델 하나로 시작한다. 학교 키가 접근 가능한 모델 중 Chat Completions와 strict JSON Schema를 모두 지원해야 한다. 계정별 모델 ID·권한·잔액·응답 시간은 첫 리허설에서 확인한다.

| 연결 | 설정·인증 | 데스크톱 계획 생성 / 구조화 실행 / 최종 검토 |
|---|---|---|
| FactChat의 OpenAI·Gemini·Claude | `AI_BACKEND=factchat`, 공용 `FACTCHAT_API_KEY`를 Bearer로 전송. `WORKFLOW_PROVIDER=openai`, `gemini`, `claude` 중 선택 | 세 경로 모두 기존 구현 사용. 학교에서 활성화한 모델의 기능 확인 필요 |
| OpenAI 직접 | `AI_BACKEND=direct`, `WORKFLOW_PROVIDER=openai`, `OPENAI_API_KEY`, `OPENAI_MODEL`. Bearer, 고정 주소 `https://api.openai.com/v1/responses` | 세 경로 모두 기존 구현 사용. 별도 OpenAI API 접근 권한과 사용 예산 필요 |
| Gemini 직접 | `AI_BACKEND=direct`, `GEMINI_API_KEY`, `GEMINI_MODEL`. 고정 Google v1beta generateContent 주소와 `x-goog-api-key` | 일반 채팅 가능. 데스크톱 생성기와 구조화 실행에서 미지원 |
| Claude 직접 및 그 밖의 공급자 | Runtime에 해당 직접 연결 어댑터 없음 | 현재 시연 대상에서 제외 |

설정 순서는 아래와 같다.

1. 학교 AI,ble에 로그인하고 왼쪽 아래 **API Gateway → API 키 생성**에서 본인 키를 발급한다. [공식 인증 안내](https://docs.mindlogic.ai/docs/dcu-ac/api-gateway/getting-started/authentication)
2. `packages/agent-runtime/.env`에 직접 입력한다. 비밀값이 없는 원본은 [설정 템플릿](../../../packages/agent-runtime/.env.example)이다. `FACTCHAT_API_KEY`만 먼저 채우고 `AI_BACKEND=factchat`, `FACTCHAT_BASE_URL=https://factchat-cloud.mindlogic.ai/v1/gateway`, `WORKFLOW_PROVIDER=openai`를 사용한다. 기존 설정 파일은 보존한다.
3. 외부 호출 승인 후 프로젝트 루트에서 `.\scripts\dev-env.cmd npm --prefix packages/agent-runtime run models`로 계정의 모델을 조회한다. 이 명령은 생성 요청 없이 Bearer 인증으로 `GET /v1/gateway/models/?type=llm`을 사용한다. 응답의 OpenAI 계열 `id`를 `OPENAI_MODEL`에 그대로 저장한다. 다른 계열이면 `WORKFLOW_PROVIDER`와 `GEMINI_MODEL` 또는 `CLAUDE_MODEL`을 함께 변경한다. [공식 모델 목록 안내](https://docs.mindlogic.ai/docs/dcu-ac/api-gateway/getting-started/models)
4. `WORKFLOW_MODEL`은 비워 둔다. 데스크톱은 설정된 경우 이 ID를 **생성·실행·최종 검토 모두**에 우선 적용한다. 실행은 매번 현재 설정을 다시 로드하므로 계획과 실행 사이에 설정을 유지한다. `.\scripts\dev-env.cmd npm --prefix packages/agent-runtime run doctor`로 사용할 계열의 설정 상태를 확인한다. 나머지 계열은 비워 둘 수 있다. doctor는 키의 유효성이나 모델별 기능을 확인하지 않는다.

## 실행 경로와 비용

Home의 **Workflow Live**와 **AI 계획·실행 → 실제 AI**가 같은 `requestPlan`을 사용한다. Tauri는 원문·모드·동작을 받아 Rust에서 Node 24 자식 프로세스를 실행한다. 작업 폴더는 `agent-runtime`이고 Node가 `--env-file-if-exists=.env`로 키를 읽는다. React와 IPC에는 API 키 필드가 없다. 학교 연결은 `POST /v1/gateway/chat/completions/`로 시스템 지시, 요청 문맥, strict JSON Schema를 전송한다. Runtime이 응답의 구조와 노드·포트 연결을 검사하고 계획 또는 추가 질문을 Markdown으로 반환한다. Live 오류는 실패로 처리한다.

Home은 계획만 만든다. 별도 계획·실행 화면은 자체 계획 ID를 사용하며 명시적으로 실행할 때만 단계별 모델 호출을 시작한다. 일반적으로 계획 1회 + 모델 작업 노드당 1회(최종 검토 포함)다. 두 화면에서 같은 요청을 검증하면 계획 생성 비용이 두 번 발생한다. 생성은 구조 보정 최대 2회, 일시적 API 오류 재시도 전체 1회까지여서 최대 4회 요청할 수 있다. 실행 중 검토가 수정을 요구하면 최대 2회의 수정 라운드가 추가된다. FactChat의 데스크톱 생성·실행은 요청당 출력 상한 16,384토큰이다. 실제 비용은 계정·모델·입출력량에 따르며 생성 기록의 `stats`에서 호출 수와 반환된 사용량을 확인할 수 있다.

모델 조회 30초, 개별 모델 요청 60초, 계획 생성 전체 120초, 데스크톱 작업 300초, CLI 감시 330초, Rust 345초다. 401/403은 키·권한, 400/404는 모델 ID·요청 형식·strict Schema 지원, 429는 잔액·한도를 확인한다. 응답 거절·잘림·검증 실패는 실행 성공으로 처리하지 않는다.

## 검증 기록과 승인 후 순서

| ID | 11월 29일 결과 | 실계정 리허설의 판정 기준 |
|---|---|---|
| LLM-01 | 로컬 통과. 템플릿에서 처음 생성한 .env로 doctor가 factchat을 읽음 | 키·모델 입력 후 doctor 재실행 |
| LLM-02 | 설정 규칙 자동 테스트 통과. 실제 선택 모델 미지정 | 선택 계열이 설정 있음으로 표시 |
| LLM-03 | 대기 | 모델 목록 요청 인증 성공 |
| LLM-04 | 모의 HTTP 테스트 통과. 실제 목록 미조회 | 계정에서 반환한 모델 ID 기록 |
| LLM-05 | 대기 | 선택한 모델에 짧은 1문장 요청 후 텍스트 수신 |
| LLM-06 | 대기 | Home의 Workflow Live에서 draft 생성 |
| LLM-07 | 자동 테스트 통과. 실응답 대기 | 같은 계획의 record.json에서 validation.passed 확인 |
| LLM-08 | Demo plan.md 실제 저장·반환값 일치. Live 대기 | Live plan.md가 비어 있지 않고 해당 계획과 일치 |
| LLM-09 | Home Live의 IPC·응답 표시 모의 테스트 통과 | Tauri Home의 해당 요청 아래에 실제 Markdown 표시 |
| LLM-10 | 패널의 Live 계획·실행 경로 코드 확인 | 실제 AI 모드에서 계획 ID 확인 후 실행 버튼 선택 |
| LLM-11 | Demo 실행 통과. Live 대기 | 동일 작업 ID의 실행이 최종 검토를 거쳐 completed |
| LLM-12 | Demo answer.md 실제 저장·반환값 일치. Live 대기 | 같은 실행 ID의 answer.md 내용이 화면과 일치 |
| LLM-13 | 키 누락 시 Live 중단 및 네트워크 시도 0회 확인. 모의 Provider 오류 테스트 통과 | 실제 오류 발생 시 안전한 실패 표시 확인. 오류 유도를 위한 유료 호출은 생략 가능 |
| LLM-14 | Demo 계획→실행→파일 저장 통과 | 기존 Demo 시연 가능 |
| LLM-15 | 프런트엔드 전체 311개 통과 | 기존 입력·전송·수신·출력 회귀 포함 |

Runtime 전체 267개 중 266개 통과, 1개 건너뜀, 실패 0개. 실계정 호출 0회. 실제 설정 파일은 Git 제외 대상이며 추적되는 템플릿에는 키가 비어 있다.

승인 후에는 모델 목록을 한 번 조회하고, `.\scripts\dev-env.cmd npm --prefix packages/agent-runtime run chat -- openai "확인이라고만 답하세요."`로 짧은 응답을 확인한다. 이후 `.\scripts\dev-env.cmd pnpm tauri dev`로 앱을 열어 Home과 별도 화면에 각각 **“제공 자료만 사용해 엑스포 준비 목록을 세 줄로 작성하고 검토해 줘. 자료: 노트북, 전원, 시연 앱.”**을 한 번씩 보낸다. 추가 질문이면 질문 내용을 기록하고 필요한 정보를 보충한다. 별도 화면의 **이 계획으로 실행**을 눌러 실행 ID와 답변을 확인한다. 산출물은 `packages/agent-runtime/.local/desktop-tasks/<taskId>/plan.md` 및 `runs/<runId>/answer.md`다. needs_review인 경우 초안·검토 의견과 상태를 기록한다.

## 실계정 리허설 결과 (2026-11-29)

같은 날 위 사전 점검 이후 학교 FactChat 계정으로 검증했다. 모델 조회 인증 성공(LLM-03~04), 69개 ID 반환, `gpt-5.4-mini` 단일 응답 `OK` 수신(LLM-05, 0.9초). 데스크톱 두 화면 모두 프로젝트의 Live 모드와 실제 Tauri IPC를 사용했다.

| 경로 | 결과 | 근거 |
|---|---|---|
| Home 업무 채팅 (LLM-06~09) | 통과 | 계획 ebe64b49-93b8-4c0d-bdf1-eaf7855738fa. live/draft, 구조 검사 통과, 채팅 Markdown 표시, plan.md 5,918바이트. 생성 모델 호출 2회 |
| AI 계획·실행 첫 시도 | 실패 차단 확인 | 계획 c66aab68-8949-4df5-a606-aafb9e472828. 최초 응답과 보정 2회에서 모두 final_review가 최상위 필수 입력이 아닌 포트를 선행조건으로 참조했다. INVALID_PREREQUISITE → VALIDATION_FAILED. 화면에 실패 표시, 실행 버튼 없음 |
| AI 계획·실행 재시도 (LLM-10~11) | 통과 | 요청에 추가 선행조건 없음과 단계 간 텍스트 전달을 명시했다. 계획 341c203f-556f-41eb-afb6-fe074f825202. 생성 모델 호출 2회, 구조 검사 통과. 실행 49ba27c0-efb3-45c5-8e70-9ac4bcebdb6a. 작성 및 최종 검토 2단계, completed, 검토 pass, 미해결 항목 0개, 재작성 0회 |
| 최종 Markdown (LLM-12) | 통과 | 같은 실행의 answer.md(34바이트)에 노트북·전원·시연 앱 세 항목이 Markdown 목록으로 저장됐다. 화면의 답변 완료 상태와 렌더링된 목록을 대조했다 |

산출물은 로컬의 `packages/agent-runtime/.local/desktop-tasks/<계획 ID>/runs/<실행 ID>/answer.md`에서 확인한다. 이번 Workflow 검증에서 생성은 3건 중 2건 통과했으며 생성 모델 호출은 총 7회였다. 세 생성 기록이 보고한 토큰 합계는 34,016이며 실행 및 앞선 단일 응답은 이 합계에서 제외했다. 실제 과금액은 조회하지 않았다. LLM-13은 위 로컬·모의 오류 검사와 실제 계획 검증 오류 차단까지 확인했다. 실계정 인증 오류와 시간 초과는 강제로 유발하지 않았다.

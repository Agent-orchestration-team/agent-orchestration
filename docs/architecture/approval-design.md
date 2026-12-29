# 실행 중 승인 설계 (KAN-62)

앱 계획 실행(`task.run`·`agent_task`, 실행 엔진 `executeDraft`)에 실행 중 승인(사람 확인)을 넣는 방법을 정합니다. 다루는 범위는 다음과 같습니다.

- 단계 승인 지점을 계획에 표시하는 법
- 승인을 기다리는 동안의 상태·이벤트
- 승인·거절 뒤의 실행
- 기록·이벤트·메서드 형식

- 기준 코드: `develop` f3c94c1(KAN-60 #115까지). 줄 번호는 이 커밋 기준입니다. 경로는 따로 적지 않으면 `packages/agent-runtime/` 아래입니다.
- 결정: 총괄, 2026-12-18. 설계안의 정할 것 10가지(Q1~Q10)를 모두 권장안대로 정했습니다.
- 이 문서는 설계입니다. 코드와 [Runtime Sidecar 계약](runtime-sidecar-contract.md)은 아직 바뀌지 않았습니다. 계약 변경은 구현 작업(R1)에서 코드와 함께 합니다.
- 표시:
  - [코드] 코드에서 직접 확인한 사실
  - [실험] 2장의 실험 결과
  - [추정] 확인하지 못한 판단
  - [기획] GitBook 기획서(2026-12-18에 읽음)
- 화면의 조작 방식과 흐름은 정하지 않습니다. 화면이 승인 대기를 보이는 데 필요한 값만 적습니다(총괄 결정 2026-12-17).
- 관련 문서:
  - [Runtime Sidecar 계약](runtime-sidecar-contract.md) 3.6·3.10·3.11·4장
  - [이어하기·재시도 설계](resume-retry-design.md)
  - [에이전트 내부 설계](agent-internals.md) 6.2·D8

## 0. 요지

- **지금은 승인 지점에서 기록을 `waiting_approval`로 남기고 실행을 끝냅니다.** 승인하면 이어하기와 같은 틀로 새 실행을 만듭니다(Q1).
- 이유는 앱이 요청마다 Runtime을 새로 띄우는 구조라는 데 있습니다. 실행 중에 승인을 들여보낼 길이 없고, 프로세스는 345초 뒤 끝납니다(1.5).
- 무작위 계획 300개로 이 방식을 흉내 냈습니다. 결과와 모델 호출 수가 승인 지점 없는 실행과 모두 같았습니다(실험 2).
- 상주 sidecar(KAN-19)가 생긴 뒤에 "실행 중 승인"을 더합니다. 기록 형식은 바꾸지 않습니다.
- 승인 지점은 **단계 실행 전**입니다. 이번 범위는 단계 승인만이고, 도구 승인(정책 ASK)은 대기 상태와 이름만 같이 씁니다(8장).

## 1. 지금 동작

### 1.1 예전 `workflow/` 경로의 승인 [코드]

| 항목 | 동작 | 근거 |
| --- | --- | --- |
| 승인 지점 표시 | 단계 정의의 `reviewBefore: true`(선택) | `src/workflow/schema.ts:12` |
| 멈추는 방식 | 그 단계에 오면 실행하지 않고 끝냅니다. 단계는 `Attention`, 실행도 `Attention`입니다. 이벤트는 `Attention` 하나이고 `Running`은 없습니다. 뒤 단계는 `Pending`으로 남고 이벤트도 없습니다 | `src/workflow/compiler.ts:31-35,67`, `src/workflow/records.ts:51` |
| 승인 | `run.approve {runId, mode, stepId}`. 원본이 `Attention`이고 `stepId`가 기다리는 단계와 같아야 합니다 | `src/workflow/runner.ts:65-74`, `src/ipc/service.ts:80-83` |
| 승인 뒤 실행 | 원본을 고치지 않고 새 기록(`parentRunId`)을 만듭니다. 앞 단계 결과는 완료로 넘기고, 기다리던 단계부터 돕니다 | `runner.ts:76-85` |
| 기록 필드 | `approvedSteps`(이 실행 사슬에서 승인한 단계, 최대 10개)와 `approval: {stepId, approvedAt}`(이번 실행을 만든 승인) | `records.ts:16-17`, `runner.ts:83-84` |
| 승인 이어받기 | resume은 승인을 그대로 이어받습니다. rerun은 다시 돌리는 단계와 그 뒤의 승인을 지웁니다 | `runner.ts:37,62` |
| 다른 명령 | `run.resume`은 `Attention` 기록을 거부합니다("approve 명령을 사용하세요"). `run.cancel`의 대상도 아닙니다 | `runner.ts:23`, 계약 3.7 |
| 중복·권한·거절 | 같은 원본을 두 번 승인하면 기록이 두 갈래로 생깁니다(막는 일은 호스트 몫). 승인자 확인과 권한 검사, 거절은 없습니다 | 계약 3.6, `docs/ipc-contract.md:79` |
| 쓰는 곳 | 개발 CLI와 sidecar `run.approve`뿐입니다. 데스크톱 화면과 Rust에는 `approve`·`reviewBefore`가 없습니다 | `apps/desktop/src`, `apps/desktop/src-tauri/src`에서 검색 결과 없음 |

### 1.2 앱 경로에 없는 것 [코드]

- 계획 형식의 `task`(`src/generator/schema.ts:14-27`)에 승인 표시가 없습니다.
  - 사람에 관한 필드는 `prerequisites[].kind: "human"` 하나입니다.
  - 이것은 "사람의 작업이 필요함"이라는 뜻이라 준비 검사가 실행을 막습니다(`HUMAN_ACTION_REQUIRED`, `src/execution/readiness.ts:20`).
  - 승인과는 다릅니다. 승인은 실행은 하되 진행 전에 사람이 확인하는 것입니다.
- 실행 기록 상태는 6개뿐입니다(`src/execution/run.ts:27`).
- 단계 기록 상태(`node_runs[].status`)는 9개이고 대기 상태가 없습니다(`src/execution/node-runs.ts:5`).
- 스케줄러에는 "멈춰 두기"가 없습니다.
  - 준비된 단계가 없는데 줄이 남으면 `DEPENDENCY_ERROR`입니다(`src/execution/scheduler.ts:51`).
  - 그래서 대기 단계의 후손은 실패 격리처럼 줄에서 빼야 합니다(`queue.drop`, `run.ts:219`).
- 이어하기의 기록 검사는 상태를 5개 값만 받습니다(`src/execution/resume.ts:7`). 새 상태의 기록은 `ResumeError`가 됩니다[실험 2].

### 1.3 `Attention`의 지금 뜻과 승인 대기

| | 앱 경로 `task.run`의 `Attention` | `workflow/`의 `Attention` | 승인 대기(이 설계) |
| --- | --- | --- | --- |
| 언제 | 최종 검토가 수정을 요청했는데 자동 수정 한도를 넘었거나 작성 단계를 찾지 못함(`run.ts:313-317`) | `reviewBefore` 단계에 도착 | 승인 지점 단계가 실행할 준비가 됨 |
| 그 단계 | 이미 돌았음 | 돌지 않았음 | 돌지 않았음 |
| 실행 상태 | `needs_review` | `Attention` | `waiting_approval` |
| 다음 행동 | 사용자 수정(`src/execution/revise.ts`), `from` 다시 돌리기 | `run.approve` | `task.approve` |

- 셋 다 "사람이 봐야 함"입니다(계약 4.4). 화면은 앞의 둘과 승인 대기를 구분할 값이 있어야 합니다(4.2).
- [UI 명세](../design/ui-spec.md) 9장 "「확인 필요」의 뜻" 행은 기획을 "승인 대기 등 사람 개입"으로, 지금 동작을 검토 한도 초과뿐으로 적었습니다(`ui-spec.md:527`). 단계 배지의 CSS 이름은 이미 `.status.waiting_approval`입니다(`ui-spec.md:257`).

### 1.4 실행 전 확인 창과 실행 중 승인 [코드]

- 실행 전 확인 창의 「실행 승인」(`apps/desktop/src/features/Workflow.tsx:286-332`)은 계획 전체에 대한 동의입니다. 실행을 시작하는 요청을 보낼 뿐 Runtime 기록에는 남지 않습니다. 이 설계는 이것을 바꾸지 않습니다.
- 실행 중 승인은 실행이 시작된 뒤 **특정 단계 앞**에서 멈추고, 그 단계의 입력(앞 단계 결과)을 보고 하는 판단입니다.
- UI 명세의 노드 설정에는 「사람 확인」 칸이 이미 있습니다. 지금은 비활성이고 "실행 중 승인은 아직 지원하지 않습니다"라고 적혀 있습니다(`ui-spec.md:211`, 범위 밖 `ui-spec.md:569`).

### 1.5 앱이 Runtime을 부르는 방식 [코드]

| 항목 | 내용 | 근거 |
| --- | --- | --- |
| 한 번 실행 경로(지금 화면) | Rust `agent_task`가 요청마다 Node(`desktop-cli`)를 띄웁니다. 요청 JSON 하나를 쓰고 응답 JSON 하나를 읽습니다 | `apps/desktop/src-tauri/src/agent_task.rs:28-40,53-83` |
| 실행 중 입력 | `desktop-cli`는 stdin을 EOF까지 읽은 **뒤에** 실행합니다. 실행 중에 승인을 보낼 길이 없습니다 | `src/task/desktop-cli.ts:18-21` |
| 제한 시간 | Runtime 전체 300초(`src/task/desktop.ts:58`), CLI 감시 330초(`desktop-cli.ts:14`), Rust 345초 뒤 kill(`agent_task.rs:40,83`) | |
| 동시 실행 | Rust는 앱 프로세스 안에서 `agent_task`를 한 번에 하나만 돌립니다. 실행 중에 또 오면 구조화된 코드가 아니라 한국어 오류 문자열 "이미 AI 작업이 실행 중입니다."를 돌려줍니다 | `agent_task.rs:10,25-26` |
| 상주 sidecar | 한 프로세스에서 실행 메서드는 하나만 돕니다. 다른 실행 메서드는 구조화된 오류 코드 `BUSY`입니다. 화면 연결은 KAN-19입니다 | `src/ipc/service.ts:42-43` |
| Rust 응답 검사 | 실행 응답의 `status`가 `completed`·`needs_review`·`cancelled`이거나, `failed`이면서 `error`가 있을 때만 받습니다 | `agent_task.rs:143-145,158-163` |
| Rust 기록 목록 | 실행 기록 `status`가 6개 값이 아니면 `INVALID_RECORD`입니다. 목록 조회에서는 그 기록의 행만 빠지고 경고 1건이 붙으며, 같은 계획의 다른 기록은 그대로 읽힙니다(코드 리뷰의 합성 기록 검증). 그 실행 하나를 여는 조회(`get_run`)는 오류가 됩니다(코드로만 확인, 따로 실행하지 않음) | `apps/desktop/src-tauri/src/workspace/mod.rs:404-415,433-446` |
| 단계 기록 | `node_runs[].status`는 Rust와 화면 모두 문자열로 받습니다. 새 값도 거부하지 않습니다 | `workspace/mod.rs:208-218`, `apps/desktop/src/domain/workspace.ts:26` |
| 화면 응답 검사 | `validateRun`은 `completed`·`needs_review`·`failed`·`cancelled` 형태만 받습니다 | `apps/desktop/src/domain/run.ts:61-104`, 실험 3 |
| 화면 조회 검사 | `workspace_query` 응답의 실행 행 `status`를 6개 값으로 검사합니다. 한 행이라도 벗어나면 그 페이지 전체가 `INVALID_RESPONSE`입니다(코드 리뷰의 합성 응답 검증) | `apps/desktop/src/domain/workspace.ts:82-95`(상태 목록 87줄) |
| 단계 제한 시간 | 실행 엔진에 단계 전용 타이머는 없습니다. Provider HTTP 요청 하나에 60초 제한이 있습니다(이어하기 설계 Q8) | `src/providers/http.ts:36` |

## 2. 실험

develop f3c94c1의 코드를 그대로 불러, 고정 응답으로만 돌렸습니다(모델 호출 없음). 실험 스크립트는 저장소에 넣지 않았고, 2번은 R1의 무작위 그래프 테스트로 옮깁니다.

| # | 질문 | 결과 |
| --- | --- | --- |
| 1 | 승인 지점을 "호출 함수 안에서 승인을 기다림"으로 흉내 내, 프로세스를 붙잡고 기다리면 | 동시 1에서는 기다리는 단계가 자리를 붙잡아 독립 갈래도 시작하지 못했습니다. 동시 4에서는 독립 갈래가 끝까지 돌았습니다. 기다린 시간이 전체 제한 시간에 들어가 `cancelled` + `RUN_TIMEOUT`이 됐습니다(제한을 줄여 흉내). 기다리는 중의 체크포인트는 실행·단계 모두 `running`이었습니다. 이 기록을 이어하면 승인 지점부터 다시 돕니다. 중단된 실행과 구분할 표시가 없었습니다 |
| 2 | "멈춘 기록 → 승인 = 이어하기"를 지금 `resumeExecution`으로 흉내 낸 무작위 계획 300개(작업 단계 3~12개, 동시 1~8, 승인 지점 1~2개, 91개는 검토가 한 번 수정 요청) | 승인 사슬 끝의 상태·출력이 승인 지점 없는 실행과 **300/300 같았습니다**. 모델 호출 수도 **300/300 같았고**, 끝난 단계를 다시 부른 경우는 0입니다. 첫 기록이 멈출 때 승인 지점과 무관한 단계는 모두 끝나 있었습니다(덜 끝난 경우 0). 기록 사슬 길이는 2개 248, 3개 52였습니다. 이어한 실행들이 단계 1,539개를 재사용하고 1,426개를 새로 불렀습니다. 자동 수정이 승인 지점 단계를 다시 돌린 계획은 42개였습니다. 상태만 `waiting_approval`로 바꾼 기록은 지금 이어하기가 300/300 거부했습니다 |
| 3 | 승인 대기 응답 후보를 지금 화면 `validateRun`이 어떻게 읽나 | `waiting_approval`은 형식 오류였습니다. `cancelled` + `APPROVAL_REQUIRED`는 "실패"와 일반 문구로 읽혔습니다. 초안 없는 `needs_review`와 `running`은 형식 오류였습니다. 어느 것도 승인 대기로 보이지 않았습니다 |

**실험의 한계**

- 실험 2는 승인 대기를 "승인 전이면 호출 함수가 오류를 냄", 곧 실패로 흉내 냈습니다.
  - 그래서 기다리던 단계에 실패한 시도가 하나 남고, 후손은 `blocked`가 됩니다.
  - 실제 설계는 시도를 만들지 않고, 후손은 `pending`입니다(4.1).
  - 이 실험은 "대기 단계의 후손을 줄에서 빼고 나머지는 계속"이 실패 격리와 같은 길로 된다는 근거로만 씁니다. 엔진 변경 뒤에 실제 대기 상태로 다시 확인합니다(5장 검증 방법).
- Rust 쪽(`agent_task` 응답 검사, `workspace_query` 기록 검사)은 cargo를 돌리지 않고 코드로만 읽었습니다.
- 실험 1의 시각(ms)은 실행할 때마다 조금씩 다릅니다. 순서와 결과 상태는 같습니다.

## 3. 정해진 것과 이유

| # | 정한 것 | 이유 | 고르지 않은 것 |
| --- | --- | --- | --- |
| Q1 | **지금은 승인 지점에서 기록을 `waiting_approval`로 남기고 실행을 끝냅니다.** 승인하면 그 기록을 이어하는 새 실행을 만듭니다. 상주 sidecar(KAN-19) 뒤에 "실행 중인 기록에 대한 승인"을 더합니다 | 지금 화면 경로에서 되는 방식은 이것뿐입니다(1.5). 결과와 호출 수가 승인 지점 없는 실행과 같았습니다(실험 2). 제한 시간·`BUSY`·앱 종료 문제가 없습니다(3.1). 이어한 실행은 새 기록이라는 규칙([이어하기 설계](resume-retry-design.md) Q2)도 그대로 지켜집니다 | 프로세스를 켜 둔 채 기다림. 실행 중 입력을 받을 길이 없고, 기다린 시간이 300초에 들어가며, 앱이 꺼지면 중단된 실행과 구분되지 않습니다(실험 1) |
| Q2 | **승인 지점은 단계를 실행하기 전입니다.** 단계가 실행할 준비가 되면(앞 단계가 모두 끝남), 모델을 부르기 전에 멈춥니다 | 기획 FR-HITL-01("실행 전에")과 같습니다. 도구 승인도 "행동 전"이라 같은 틀이 됩니다. 승인 전 모델 호출이 없습니다(NFR-SEC-02). "결과를 보고 다음 진행"은 다음 단계에 승인 지점을 두면 됩니다 | 결과를 다음 단계로 넘기기 전, 또는 둘 다. 후속이 여럿이면 "후속마다 실행 전"과 같고, 마지막 단계 뒤에는 뜻이 없으며, 상태가 두 갈래가 됩니다 |
| Q3 | **사용자가 요청에 개입을 적었을 때만 계획 생성기가 승인 지점을 붙입니다**("중간에 확인", "보내기 전에 확인" 등). 계획 수정으로 바꿀 수 있습니다 | 짐작으로 붙이면 실행이 예고 없이 멈춥니다. 준비 검사가 사람 작업·도구를 키워드로 짐작하지 않는 원칙(`readiness.ts:9`)과 같습니다 | 생성기가 판단해 붙임. 생성기는 붙이지 않고 사용자만 설정(노드 설정 화면이 생길 때까지 쓸 길이 없음) |
| Q4 | **실행 상태에 새 값 `waiting_approval`을 더합니다.** 이 값을 읽는 네 곳(Rust 두 곳, 화면 두 곳)의 검사를 이 값을 만드는 변경과 같은 작업에서 고칩니다(4.5, 5장) | 기존 값을 다시 쓰면 뜻이 섞입니다. 그런데도 고치지 않은 화면에서는 승인 대기로 보이지 않습니다(실험 3). 저장 구조와 응답 형식을 바꾸는 변경은 Rust·Runtime·화면 검증을 함께 고친다는 저장소 규칙(`AGENTS.md`)을 따릅니다 | `cancelled` + `APPROVAL_REQUIRED`(화면은 "실패"로 보임). `needs_review`(초안·검토가 없어 형식 오류) |
| Q5 | **단계 이벤트는 기존 `Attention`에 `reason: "approval"`을 붙입니다** | KAN-40 D3("새 상태 값 없이 `reason`으로 구분")와 같습니다. `Attention`은 원래 "사람이 봐야 함"입니다(계약 4.4) | 새 이벤트 상태 값(예: `WaitingApproval`) |
| Q6 | **같은 실행 사슬에서 한 단계는 한 번만 묻습니다.** 다만 다시 돌리기처럼 그 단계의 입력이 바뀌면 다시 묻습니다(3.2) | 승인은 "그 단계가 그때 받은 입력"에 대한 것입니다. 실험 2에서 42/300 계획이 자동 수정으로 승인 지점 단계를 다시 돌렸습니다. 매번 물으면 자동 수정 중에 다시 멈춥니다. `workflow/`도 승인을 이어받습니다(`runner.ts:37`) | 돌 때마다 물음 |
| Q7 | **거절하면 그 단계를 빼고 확보된 결과로 계속합니다.** 최종 검토까지 막히면 모델을 부르지 않고 실행을 끝냅니다(3.3) | 기획의 "거부 → 해당 Branch 중단"과 같습니다. KAN-49의 막힘 계산(`exclusionPlan`)을 그대로 씁니다. 지금 순차 계획에서는 실행 전체를 끝내는 것과 결과가 같습니다 | 실행 전체를 끝냄. 거절 없이 승인만 둠 |
| Q8 | **승인하면서 그 단계에 고칠 점을 적는 "수정 요청"은 이번에 넣지 않습니다** | 단계 지시를 바꾸는 것은 계획 수정(FR-EDIT)과 겹칩니다. 거절 뒤 계획 수정이나 `from`으로 할 수 있습니다 | 수정 요청을 넣음 |
| Q9 | **같은 대기 기록에 두 번째 결정이 오면 Runtime이 거부합니다**(`OPERATION_FAILED` "이미 결정한 승인입니다") | 원래 기록을 고치지 않습니다. 같은 저장 폴더를 쓰는 두 프로세스 사이도 Runtime이 결정 표식 파일을 배타 생성해 하나만 남깁니다(3.4) | 두 갈래를 허용하고 앱이 막음(지금 이어하기와 `run.approve`의 방식) |
| Q10 | **예전 `workflow/` 경로(`run.approve`)는 계속 동결합니다.** 앱 승인이 완성되고 KAN-19·20이 `task.*`만 쓰는 것이 확인되면, 걷어 낼지 따로 정합니다 | 앱 승인은 그 코드에 기대지 않고 뜻만 옮겨 옵니다(3.5). 걷어 내는 것은 protocol v1 "더하기만"에 어긋나고 KAN-19가 쓰는지 확인되지 않았습니다 | 이번에 앱 엔진으로 흡수, 이번에 걷어 냄 |

권장대로 정하면서 함께 정해진 것:

- 메서드 이름 `task.approve`와 4장의 필드 이름
- 승인자 기록 없음
  - 앱은 로컬 1인용이고 사용자 확인 장치가 없습니다.
  - 요청을 보낼 수 있는 쪽은 계획도 바꿀 수 있습니다(`docs/ipc-contract.md:79`).
  - 결정과 시각만 남깁니다.
- 실패와 승인 대기가 함께 있으면 실행은 `failed`
  - 실패는 사람이 고쳐야 결과에 닿습니다. [추정]
  - 기다리던 단계는 `waiting_approval`로 기록에 남습니다. 실패를 이어하는 실행이 그 단계에 다시 오면 다시 묻습니다.
- 계획당 승인 지점 3개 이하
  - 승인 지점마다 실행 기록이 하나씩 더 생깁니다(실험 2에서 2개면 기록 3개까지).

### 3.1 기다리는 동안

- **단계:** 승인 지점 단계가 실행할 준비가 되면 다음 순서로 처리합니다.
  1. `node_runs[].status: waiting_approval`로 두고 시도는 만들지 않습니다.
  2. 기록을 저장합니다.
  3. `Attention` + `reason: "approval"`을 보냅니다. `Running`은 오지 않습니다.
- **후손:**
  - `pending` 그대로 둡니다. 실패가 아니므로 `blocked`가 아니고, 이벤트도 없습니다(`workflow/`와 같음).
  - 줄에서는 뺍니다.
  - 지금 `finish()`는 끝날 때 `pending`·`queued`를 `skipped`로 바꿉니다(`run.ts:127`). 승인 대기로 끝날 때는 바꾸지 않게 합니다.
- **자리:**
  - 대기 단계는 동시 실행 자리를 쓰지 않습니다. 기획의 "WAITING_APPROVAL은 Slot을 점유하지 않는다"와 같습니다.
  - 의존이 없는 갈래는 끝까지 돕니다(FR-HITL-02).
  - 돌 단계가 남지 않으면 실행을 `waiting_approval`로 끝냅니다. 이때 `completed_at`을 남기고 `current_node`는 `null`로 둡니다.
- **제한 시간:**
  - 기다리는 시간은 프로세스 밖입니다.
  - 승인으로 만든 새 실행은 이어하기처럼 새 300초를 받습니다.
  - 앱 경로에는 단계 전용 타이머가 없고, Provider HTTP 요청 하나에 60초 제한만 있습니다(`src/providers/http.ts:36`, 이어하기 설계 Q8). 대기는 시도 밖이고 요청도 보내지 않으므로 어느 제한에도 들어가지 않습니다.
- **중단된 실행과의 구분:**
  - 중단된 실행(KAN-52)은 `status: running`, `completed_at: null`입니다.
  - 승인 대기는 `status: waiting_approval`이고 `completed_at`이 있습니다.
- **한계:** 다른 갈래가 아직 돌고 있으면, 실행이 끝난 **뒤에야** 승인할 수 있습니다. 오래 걸리는 갈래가 있으면 승인이 늦어집니다. KAN-19 뒤의 실행 중 승인으로 줄입니다(Q1).

### 3.2 승인

- 새 실행은 기다리던 기록을 그냥 이어하는 것에 승인 목록을 더한 것입니다.
  - 완료 결과는 노드 ID로 재사용합니다(KAN-45).
  - 승인한 단계는 그냥 돕니다. 시도의 `cause`는 `initial`이고 번호는 이어서 셉니다.
- 기다리던 기록은 고치지 않습니다. 그 기록은 `waiting_approval`로 남고, 화면은 실행 사슬의 마지막 기록을 보면 됩니다.
- 기다리던 단계 중 일부만 결정해도 됩니다. 남은 단계는 새 실행에서 모델 호출 없이 다시 `waiting_approval`이 됩니다.
- 승인 이어받기:

| 새 실행 | 승인 이어받기 |
| --- | --- |
| 승인으로 만든 실행, 그 기록의 그냥 이어하기(`task.resume`) | 이어받습니다 |
| `from`(이 단계부터 다시) | 다시 도는 단계(고른 단계와 후손)의 승인은 지웁니다(`workflow/`의 rerun과 같음, `runner.ts:62`) |
| `exclude`(확보된 결과로 계속) | 새로 도는 단계(뺀 단계의 후손)의 승인은 지웁니다 |
| 사용자 수정(`reviseExecution`) | 계획이 수정 전용 계획으로 바뀌어(`revise.ts:38-46`) 승인 지점이 없습니다 |
| 자동 수정(같은 실행 안) | 다시 묻지 않습니다(Q6) |

### 3.3 거절

- 거절한 단계는 `skipped` + `skip_reason: "rejected"`가 됩니다. 이벤트는 `Skipped` + `reason: "rejected"`입니다.
- 후손은 KAN-49와 같은 규칙(`exclusionPlan`, `src/execution/partial.ts`)으로 처리합니다.
  - 일부 입력을 허용하고(`partial_input: true`) 살아 있는 작업 단계 입력이 하나 이상 남은 합류 단계는, 빠진 포트를 비운 채 돕니다(`src/execution/partial.ts:36`).
  - `partial_input: true`여도 작업 단계 입력이 모두 빠졌으면 `blocked`입니다. 그 밖의 단계도 `blocked`(`Skipped` + `upstream_failed`)입니다.
- 최종 검토까지 막히면 모델을 부르지 않고 실행을 `cancelled` + `error: "APPROVAL_REJECTED"`로 끝냅니다. 지금 순차 계획은 늘 이 경우입니다.
  - 사람이 멈춘 것이라 실패보다 취소에 가깝습니다.
  - 화면 `validateRun`은 `cancelled` + 오류 코드를 지금도 받습니다(실험 3).
- 그 기록을 다시 그냥 이어해도 거절은 이어받습니다. KAN-49의 "뺀 단계는 이어받음"과 같습니다.
- 거절은 KAN-49 `exclude`로 바로 보내지 않습니다. `exclude`는 실패한 단계만 받기 때문입니다(`resume.ts:105-106`). 새 이유 `rejected`로 더하고 막힘 계산만 같은 함수를 씁니다.
- R2(KAN-72)에서 정한 것(자세한 규칙은 계약 3.10 「거절」):
  - 최종 검토까지 막히면 함께 승인한 단계와 결정하지 않은 단계도 돌지 않고, 다시 묻지 않고 끝냅니다. 끝난 단계의 결과는 새 기록에 남습니다.
  - `from`과 `exclude`에서 거절을 지우는 규칙은 승인과 같습니다(3.2 표). 다시 도는 단계의 거절만 지우고 다시 묻습니다.
  - 거절한 단계를 빼고 이어 간 실행은 `partial.rejected`를 남깁니다. `APPROVAL_REJECTED`로 끝난 실행은 결과가 없으므로 남기지 않습니다.
  - 기다리는 단계마다 그 단계만 거절했을 때의 영향을 `approval_request.reject_impact`에 남깁니다. 여러 단계를 함께 거절한 영향은 넘기지 않습니다.

### 3.4 두 번째 결정과 다른 명령

- 이미 결정했는지는 그 계획의 `runs/*/execution.json`으로 판단합니다. `resumed_from`이 그 대기 기록이고 `resume.kind`가 `approval`인 기록이 있으면 이미 결정한 것입니다.
  - 읽기만 하므로 원래 기록을 고치지 않습니다.
- **실행 기록 조회만으로는 한 프로세스 안에서만 지켜집니다.**
  - Rust `agent_task`의 실행 중 가드는 앱 프로세스 안의 `AtomicBool`입니다(`agent_task.rs:10,25-26`). sidecar의 `active`(`src/ipc/service.ts:42-45`)도 자기 프로세스 안에서만 실행을 하나로 줄입니다. [코드]
  - 앱에는 단일 실행(single instance) 장치가 없습니다(`src-tauri/src/lib.rs`에 관련 설정 없음). 앱을 두 개 띄우면 두 앱이 같은 저장 폴더(`AGENT_DESKTOP_TASKS_DIR`)를 씁니다(`agent_task.rs:24-33`). 한 번 실행 경로와 상주 sidecar도 같은 폴더를 쓸 수 있습니다(`src/ipc/sidecar.ts:15-16`). [코드]
  - 그래서 두 프로세스가 같은 대기 기록을 동시에 확인하면, 둘 다 "결정 없음"으로 보고 새 기록을 하나씩 만들 수 있습니다. 메서드가 아직 없어 재현하지 않았습니다. [추정]
- **정한 방식: Runtime이 결정 표식 파일을 배타 생성해 프로세스가 달라도 결정을 하나만 남깁니다(R1).**
  - 위치: `desktop-tasks/<taskId>/approvals/<대기 실행 ID>.json`
  - `task.approve`는 결정 유효성 검사(4.4)와 재사용 검사(모델 호출 없음)를 통과한 뒤, 새 실행 기록을 만들기 **전에** 이 파일을 배타 생성합니다(`open(…, 'wx')`, 이미 있으면 실패). Runtime은 실행 기록 임시 파일에 이미 같은 방식을 씁니다(`src/execution/store.ts:13`).
  - 파일이 이미 있으면 `OPERATION_FAILED` "이미 결정한 승인입니다"(360초 안이면 "결정을 처리하는 중입니다", 아래)입니다. 실행 기록 조회(위)는 표식이 없는 옛 방식의 확인으로 함께 둡니다.
  - 내용은 `{run_id, decided_at, approved, rejected?}`입니다. `run_id`는 이 결정으로 만들 새 실행 ID, `approved`는 승인한 노드 ID입니다(R1에서 `approved`를, R2에서 거절한 노드 ID `rejected`를 더함).
  - **첫 저장 커밋(R1, PR #128 리뷰):** 새 실행은 첫 저장 직전에 표식이 아직 자기 `run_id`인지 확인하고 `approvals/<대기 실행 ID>.commit.json`(`{run_id}`)을 배타 생성한 뒤에야 저장합니다. 표식은 아래 복구로 바뀔 수 있어도 커밋은 대기 기록마다 하나만 생기므로, 이어지는 기록은 하나입니다. 커밋이 있으면 기록이 아직 없어도 결정한 것으로 봅니다.
  - 배타 생성은 같은 컴퓨터의 로컬 폴더에서 원자적으로 동작합니다. 네트워크 폴더에서의 보장은 확인하지 않았습니다. [추정]
- 이 방식이 "원래 기록은 고치지 않는다"(3.2)와 어긋나지 않는 이유:
  - 대기 실행의 `execution.json`과 실행 폴더(`runs/<id>/`)에는 아무것도 쓰지 않습니다. 표식은 계획 폴더 아래의 새 파일입니다.
  - Rust 조회는 계획 폴더에서 `record.json`과 `runs/`만 읽습니다(`workspace/mod.rs:318-345,395`). 그래서 `approvals/`는 목록·파일 목록에 나오지 않습니다. 실행 폴더 안에 두면 산출물 파일 목록에 섞일 수 있어 그 자리는 고르지 않았습니다(`workspace/mod.rs:470-494`).
  - 다만 `desktop-tasks` 저장 구조에 폴더가 하나 더해지므로, 저장 구조를 바꾸는 작업 규칙대로 R1이 계약 문서(3.9)와 Rust 읽는 쪽 테스트를 함께 고칩니다.
- 표식을 만든 뒤 새 기록을 처음 저장하기 전에 요청이 끝나는 경우(R1에서 정함, 계약 3.12):
  - 살아 있는 요청이 표식·커밋 파일 쓰기(`write`·`sync`·`close`)나 첫 저장에 실패하면, 자기가 만든 파일만(장치·inode로 확인) 지우고 끝납니다. 결정하지 않은 상태로 돌아가 같은 대기 기록을 다시 승인할 수 있습니다.
  - 프로세스가 끝나 표식만 남으면, 360초 안에는 처리 중으로 보고 새 결정을 거부합니다. 360초가 지나면 버려진 결정으로 보고, 다음 승인 요청이 **만료로 판단한 그 표식 파일만** `approvals/<대기 실행 ID>.<밀리초>.<임의 8자>.abandoned.json`으로 옮긴 뒤 새 결정을 받습니다. 360초는 Runtime 300초 제한과 Rust 345초 프로세스 종료보다 깁니다.
  - 커밋까지 남고 기록이 없으면 결정한 것으로 봅니다.
  - 어느 경우든 그 대기 기록에 `from`으로 다시 시작할 수 있습니다(3.4 아래 명령 표). 새 기록이 한 번이라도 저장된 뒤에 끝나면 중단된 실행(KAN-52)으로 남아 그냥 이어하기로 잇습니다.
- 고르지 않은 방식: "호스트가 앱 단일 실행을 보장하는 것을 A2의 앞 조건으로 둠". Rust 플러그인과 설정 변경이 따로 필요하고, 상주 sidecar(KAN-19)와 한 번 실행 경로를 함께 쓰는 경우는 여전히 남습니다. 표식은 R1 안에서 파일 하나로 되고, 어느 프로세스 조합에도 같게 동작합니다.
- 이것은 총괄이 정한 Q9("두 번째 결정은 Runtime이 거부")를 프로세스 사이까지 넓힌 것이고 뒤집지 않습니다.
- 앞뒤 관계: 표식은 R1에 들어가고, A2(승인 지점을 실제로 켜는 작업)는 R1 뒤에만 합칩니다(5장). 그래서 승인 지점이 켜지기 전에 단일 결정이 보장됩니다.
- `waiting_approval` 기록에 다음 명령이 오면 이렇게 처리합니다.
  - `task.resume`(그냥 이어하기): 거부합니다. 승인을 건너뛰는 길이 되기 때문입니다. `workflow/`의 `run.resume`이 `Attention`을 거부하는 것과 같습니다.
  - `from`: 받습니다. 다시 도는 단계의 승인 지점에서 다시 묻습니다.
  - `exclude`: 거부합니다. 실패한 실행에서만 씁니다.
  - `run.cancel`: 실행 중이 아니므로 `NOT_RUNNING`입니다.

### 3.5 `workflow/`에서 옮기는 뜻

| `workflow/` | 앱 경로 |
| --- | --- |
| `reviewBefore` | `task.hitl_policy: "before_run"` |
| 실행 `Attention` | `waiting_approval` |
| `approvedSteps` | `approvals[]` |
| `approval` | `resume.approved` + `approvals[].decided_at` |
| `run.approve` | `task.approve` |

## 4. 형식에 더할 것

모두 더하기만 합니다. 기존 필드와 값의 뜻은 그대로입니다.

### 4.1 계획 형식 (`generator/`, dev-ai)

| 필드 | 뜻 |
| --- | --- |
| `task.hitl_policy` | `"none"` \| `"before_run"`. 선택 필드이고 스키마 기본값은 두지 않습니다. 읽을 때는 `hitlPolicy()`로 읽고, 필드가 없으면 `"none"`입니다(옛 기록 포함). 생성 응답 스키마(`responseJsonSchema()`)와 생성 경로의 검사는 A2(KAN-75)에서 이 필드를 받습니다(4.6). KAN-48의 `partial_input`처럼 보내는 응답 스키마의 필수 필드입니다. `hitl_reason`도 보내는 스키마에서는 필수이고, 엄격 모드는 모든 필드를 요구하므로 이유가 없으면 `null`입니다. 저장하는 계획에는 `null`을 두지 않고 필드를 뺍니다. 이름은 기획의 `hitl_policy`를 따랐고, 나중에 `"risk_based"` 등을 더할 수 있게 문자열로 둡니다 |
| `task.hitl_reason` | 선택, 문자열 1~400자(앞뒤 공백은 잘라 냄). 왜 확인하는지 적는 한 줄이고, 안에 줄바꿈이 있으면 스키마 오류입니다. `hitl_policy: "before_run"`인 단계에만 둡니다. 화면이 승인 대기를 보일 때 씁니다 |

- 계획 검사 규칙은 세 가지입니다(KAN-63 PR #122의 구현과 같음).
  - 작업 단계에만 둡니다. Input·Output 노드의 `task`는 `null`입니다.
  - 한 계획에 3개 이하로 둡니다(`APPROVAL_POINT_LIMIT`).
  - `hitl_reason`은 `before_run` 단계에만 둡니다. 묻지 않는 단계에 있으면 쓰지 않고 두는 대신 거부합니다(`APPROVAL_REASON_WITHOUT_POINT`).
- 단계 모델에게 보내는 프롬프트에는 두 필드를 싣지 않습니다. 표시는 사용자를 위한 것이고, 표시가 있는 계획과 없는 계획이 같은 프롬프트를 보내게 하기 위해서입니다(PR #122의 `execution/step.ts`).
- 실행은 언제나 실행 당시의 스냅샷을 따릅니다. 승인 대기 중에 계획을 고쳐도 그 실행 사슬의 승인 지점은 바뀌지 않습니다.
- 사람이 해야 하는 작업(`prerequisites.kind: "human"`)을 승인 지점으로 바꾸지 않습니다.

### 4.2 `execution.json`

| 필드 | 뜻 |
| --- | --- |
| `status: "waiting_approval"` | 새 값. 승인을 기다리며 끝난 실행 |
| `node_runs[].status: "waiting_approval"` | 새 값. 승인을 기다리는 단계. 시도(`attempts`)는 빈 배열 |
| `node_runs[].approval_request` | 대기 단계에만 둡니다. `{requested_at, reason, input_refs, missing?, reject_impact?}`(`reject_impact`는 R2, 3.3). `reason`은 계획의 `hitl_reason`(없으면 `null`)입니다. `input_refs`는 그 단계가 승인 뒤 받을 포트마다 값이 같은 기록의 어디에 있는지입니다(4.4): `{node_id, port}`(Input 노드의 포트, 값은 `snapshot.inputs[port]`) 또는 `{node_id, port, step_index}`(작업 단계의 출력, 값은 `steps[step_index].outputs[port]`). 값은 복사하지 않습니다(R1, PR #128 리뷰). `missing`은 일부 입력으로 도는 단계의 빈 포트 `{port, source_node, reason}`입니다(KAN-49 `missing_inputs`와 같은 모양) |
| `node_runs[].skip_reason: "rejected"` | 새 값. 거절한 단계(`status: skipped`) |
| `approvals[]` | 이 실행 사슬의 결정 `{node_id, decision: "approved" \| "rejected", decided_at, asked_in}`. `asked_in`은 그 단계가 기다리던 실행 ID입니다. 이어받은 것과 이번에 한 것을 함께 적습니다. 나중에 도구 승인과 구분할 `kind: "step"`(도구는 `"tool"`) 자리를 둡니다 |
| `partial.rejected[]` | 거절한 단계를 빼고 이어 간 실행의 거절한 단계(R2, 3.3) |
| `resume.kind: "approval"`, `resume.approved[]`, `resume.rejected[]` | 승인으로 만든 실행과 이번 결정(고른 것이 있는 쪽만). `resumed_from`은 기다리던 실행 ID입니다 |

### 4.3 이벤트 `step.status`

| 경우 | 이벤트 |
| --- | --- |
| 승인 지점에 도착 | `Attention` + `reason: "approval"`(저장 뒤). 검토 한도 초과의 `Attention`에는 지금처럼 `reason`이 없습니다 |
| 승인으로 만든 실행 | 재사용 단계는 `Completed` + `reused: true`(KAN-46 그대로), 승인한 단계는 `Running` → … |
| 거절 | 거절한 단계 `Skipped` + `reason: "rejected"`, 막힌 단계 `Skipped` + `upstream_failed`. 첫 저장 뒤, 다른 이벤트보다 먼저 계획 순서로(KAN-49 `excluded`와 같은 자리) |

- `reason`은 지금 `Skipped`에만 붙습니다. `Attention`에 붙는 것은 새 조합이라 계약에 적습니다(R1).

### 4.4 sidecar 메서드와 한 번 실행 경로

- 새 메서드 **`task.approve`** `{taskId, runId, approve?: [노드 ID], reject?: [노드 ID]}`를 더합니다. `approve`와 `reject` 중 하나 이상이 있어야 합니다.
  - 실행 메서드입니다. `BUSY`·`run.cancel`·300초 규칙은 `task.resume`과 같습니다.
  - 응답 `data`는 `task.run`과 같은 필드입니다.
  - 결정의 유효성은 아래 표대로 봅니다.
- `desktopTask`의 `approve` 동작 하나로 두 경로를 함께 엽니다. 한 번 실행 경로(`agent_task` → `desktop-cli`)와 상주 sidecar입니다(KAN-46과 같음).
- `ready.methods`에 `task.approve`가 더해집니다. 호스트는 메서드 목록을 고정 비교하지 않습니다(계약 8장).
- `task.resume`에 매개변수를 더하지 않는 이유가 있습니다. 계약 3.11의 상태 표와 오류 문구가 "이어하기"를 전제로 하고, 호스트가 승인을 별도 행동으로 다루기 쉽기 때문입니다.
| 요청 | 처리 |
| --- | --- |
| `approve`·`reject`가 둘 다 없거나, 있는 배열이 비어 있음 | `INVALID_REQUEST`(형식 검사. `from`·`exclude`의 빈 배열과 같음) |
| 노드 ID 형식이 틀림, 추가 필드 | `INVALID_REQUEST` |
| 같은 배열 안에 같은 노드가 두 번 | 한 번으로 셉니다(`from`·`exclude`와 같음, `src/execution/resume.ts:92,96`) |
| 한 노드가 `approve`와 `reject` 양쪽에 있음 | `INVALID_REQUEST`. 기록을 읽지 않고도 모순을 알 수 있기 때문입니다(`from`+`exclude`를 함께 준 경우와 같은 자리, `protocol.ts:11`) |
| 계획 폴더가 없음 / 그 계획에 `runId` 기록이 없음 | `TASK_NOT_FOUND` / `RUN_NOT_FOUND`(`task.resume`과 같음) |
| 원래 기록이 `waiting_approval`이 아님, 다시 읽을 수 없는 기록 | `OPERATION_FAILED` |
| 그 기록에서 기다리지 않는 노드(계획에 없음, 다른 상태)를 줌 | `OPERATION_FAILED`. 결정은 하나도 적용하지 않습니다 |
| 이미 결정한 기록(3.4) | `OPERATION_FAILED` "이미 결정한 승인입니다" |
| 기다리는 단계 중 일부만 결정 | 받습니다. 결정하지 않은 단계는 새 실행에서 모델 호출 없이 다시 `waiting_approval`이 됩니다(3.2). 이 새 기록은 따로 결정을 받습니다 |

- 한 번 실행 경로(`agent_task` → `desktop-cli`)에서는 지금처럼 이 오류들이 모두 `failed` + `RUNTIME_ERROR`로 화면에 옵니다(`src/task/desktop-cli.ts:7-11`). 오류 코드를 화면까지 나누는 것은 이 설계에서 바꾸지 않습니다.
- 미리보기 메서드는 만들지 않습니다. 기다리는 단계와 그 입력·사유는 기록의 `node_runs[].approval_request`로 알 수 있습니다.
- 대기 단계의 입력을 앞 단계 `steps`만으로는 알 수 없습니다.
  - 첫 작업 단계나 원문·자료를 직접 받는 단계는 Input 노드의 값을 받습니다. 그 값은 `snapshot.inputs`에 있습니다(`src/execution/run.ts:165,172`).
  - 포트 조합은 계획의 연결(`source_port` → `target_port`)로 정해집니다(`run.ts:252-257`).
  - 일부 입력으로 도는 단계는 빈 포트가 있습니다(`run.ts:259-260`).
  - 그래서 Runtime이 대기로 둘 때 같은 조합 코드로 포트마다 값의 자리를 찾아 `approval_request.input_refs`에 저장합니다. Rust와 화면이 연결 규칙을 다시 구현하지 않게 하기 위해서입니다. 값은 같은 기록의 `snapshot.inputs`와 `steps`에 이미 있으므로 가리키기만 합니다.
  - 처음 설계는 값을 복사했습니다. R1 리뷰에서 승인 지점 3개가 같은 원본과 앞 단계 출력을 읽는 계획의 대기 기록이 읽는 쪽 한도 2,000,000바이트를 넘어 목록·상세에서 사라지는 것을 재현해, 참조로 바꿨습니다. 이제 승인 표시로 늘어나는 크기는 단계마다 수백 바이트입니다(승인 지점 3개에 R1 1,458바이트, `reject_impact`를 더한 R2 1,935바이트, 계약 3.10). 승인 표시가 없는 같은 계획의 기록에 이 정도 여유가 있으면 대기 기록도 읽힙니다.
  - Rust `get_run`은 참조와 함께 그 실행의 Input 값(`inputs`)과 `steps`를 넘기므로, 화면은 같은 응답 안에서 값을 찾습니다(4.5).

### 4.5 protocol v1 "더하기만"과 읽는 쪽

- 기존 필드 `status`(실행 기록·응답)에 새 값을 더하면, 지금 읽는 쪽 네 곳이 거부합니다.
  - Rust `agent_task` 응답 검사(`agent_task.rs:158-163`)
  - Rust `workspace_query` 기록 검사(`workspace/mod.rs:433-446`). 목록에서는 그 행만 빠지고 경고가 붙으며, 다른 행은 읽힙니다(코드 리뷰의 합성 기록 검증). 그 실행 하나를 여는 조회는 오류입니다(코드로만 확인).
  - 화면 `validateRun`(`apps/desktop/src/domain/run.ts:61-104`)
  - 화면 `workspace_query` 응답 검사의 실행 상태 목록(`apps/desktop/src/domain/workspace.ts:87`). 한 행만 벗어나도 페이지 전체가 `INVALID_RESPONSE`입니다.
- 그래서 **이 값을 만들고 저장하고 응답으로 내보내기 시작하는 변경과, 네 곳이 이 값을 받게 하는 변경을 한 작업(R1, 개발 에이전트 하나, PR 하나)에 둡니다.** 저장 구조와 `agent_task`·`workspace_query` 응답 형식을 바꾸는 변경은 Rust·Runtime·화면 검증을 함께 고친다는 저장소 규칙(`AGENTS.md`)을 따른 것입니다.
- 같은 작업에서 조회 응답에 화면이 쓸 값을 넘깁니다.
  - Rust `get_run`의 `node_runs[]`에 `approval_request`(`input_refs` 포함)를 넘깁니다(KAN-60과 같은 방식). 참조가 가리키는 값을 찾을 수 있게 그 실행의 Input 값 `inputs`(기록의 `snapshot.inputs`)도 넘깁니다. 단계 출력은 이미 `steps`로 넘어갑니다.
  - `approvals[]`, `resume.kind: "approval"`, `resume.approved`·`rejected`도 넘깁니다.
  - 계획 그래프의 `task`에 `hitl_policy`·`hitl_reason`을 넘깁니다. 지금 Rust `Task`는 `kind`·`purpose`·`instructions`·`partial_input`만 넘깁니다(`workspace/mod.rs:89-100`).
  - 화면 `decode`가 이 필드들을 검사합니다. 승인 대기를 **보여 주는** 일은 프런트 작업(F1)입니다. 이 작업은 "오류 없이 읽힌다"까지입니다.
- R2(거절)가 새로 내는 값은 `skip_reason: "rejected"`(Rust·화면 모두 문자열로 받음, `workspace/mod.rs:214`, `workspace.ts:77`)와 `cancelled` + `APPROVAL_REJECTED`(지금도 받음, 실험 3)입니다. 읽는 쪽 수정은 필요 없을 것으로 봅니다. 그래도 R2 작업이 네 곳의 테스트로 확인합니다. → R2(KAN-72)에서 확인했습니다. 이 두 값은 고치지 않고 읽혔습니다. 다만 `workspace_query`와 화면 `decode`에는 `resume.rejected`·`partial.rejected`·`reject_impact`와, 대기 기록이 이미 결정됐는지 알리는 `approvalDecided`를 더했습니다(화면 명세 KAN-70의 C13·C14).

### 4.6 승인 지점이 실제로 켜지는 조건

- **정한 방식: A1은 계획 스키마(`DraftResponseSchema`)와 계획 검사만 `hitl_policy`를 받게 합니다. 생성 경로는 표시를 뺀 스키마(`GeneratedDraftSchema`)를 쓰며, 이 스키마를 응답 스키마로 보내고 모델 응답도 이 스키마로 검사합니다. 생성 경로에 표시를 여는 것은 A2 하나입니다.** → A2(KAN-75)에서 열었습니다. 이제 `GeneratedDraftSchema`는 두 필드를 받고 `hitl_policy`가 빠진 응답은 거부해 보정하며, 아래의 생성 경로 거부는 A2 전까지의 동작입니다.
  - 생성 경로: 모델 응답에 `hitl_policy`·`hitl_reason`이 있으면 다른 모르는 필드처럼 `SCHEMA_INVALID`로 거부하고 보정(repair)으로 보냅니다. 그래서 실행 가능한 계획으로 저장되지 않습니다.
  - 계획 스키마로 읽는 것: 저장된 계획, 옛 기록, 테스트용 계획입니다.
  - KAN-63 PR #122가 이렇게 구현했습니다(`generator/schema.ts`의 `GeneratedDraftSchema`, `generator/normalize.ts`의 `validateDraft(…, GeneratedDraftSchema)`). 이 문서를 쓴 시점에 #122는 `develop`에 합쳐지지 않았습니다.
- 이유:
  - 생성 요청은 응답 스키마를 그대로 Provider에 보냅니다(`src/generator/provider.ts:55-61`). A1이 응답 스키마에 `before_run`을 열면, 프롬프트(A2)가 없어도 모델이 그 값을 낼 수 있습니다. 그러면 R1 전에 저장된 계획에 승인 지점이 생깁니다. 병합 순서만으로는 이것을 막지 못합니다.
  - 응답 스키마에서 빼는 것만으로도 부족합니다. Provider 어댑터는 모델이 돌려준 JSON을 거르지 않고 그대로 넘깁니다(`src/generator/provider.ts:69-90`). 모델이 스키마를 어기거나 Provider가 엄격 모드를 지키지 않으면 필드가 들어올 수 있습니다. 그래서 생성 경로의 로컬 검사가 이 필드를 거부해야 합니다.
  - 지금 앱에서 계획은 생성 응답으로만 만들어집니다(계획 수정 `draft_revision`도 같은 생성기를 탑니다, `src/generator/generate.ts:48`). 생성 경로의 응답 스키마와 로컬 검사가 둘 다 표시를 받지 않으면, 실제 계획에 `before_run`이 나올 길이 없습니다. 실행 쪽에 따로 켜고 끄는 설정을 두지 않아도 됩니다.
  - A2는 R1(읽는 쪽 포함)·R2·F1 뒤에만 합칩니다. 그 전까지 `before_run`은 테스트가 손으로 만든 계획에만 나옵니다.
- 고르지 않은 방식: "R1 전에는 실행이 표시를 무시함". 표시를 무시한 실행은 사용자가 요청한 확인 없이 끝까지 돕니다. 계획 화면에 보이는 표시와 실행이 어긋나므로 고르지 않았습니다.
- 저장 파일을 손으로 고쳐 `before_run`을 넣는 경우는 막지 않습니다. 이것은 다른 계획 필드와 같습니다. R1 전의 Runtime은 이 필드를 읽지 않으므로 그냥 돕니다.

## 5. 구현 순서

작업 하나에 PR 하나입니다. 작업 등록은 이 문서에서 하지 않습니다.

| 순서 | 작업 | 담당 역할 | 내용 | 앞 작업 | 분량 [추정] |
| --- | --- | --- | --- | --- | --- |
| 1 | A1 계획 형식 표시(KAN-63, PR #122) | dev-ai | `task.hitl_policy`·`hitl_reason`을 계획 스키마(`DraftResponseSchema`)와 계획 검사(4.1의 세 규칙)에 더하고 `hitlPolicy()`로 읽습니다. **생성 경로는 표시를 뺀 `GeneratedDraftSchema`를 응답 스키마로 보내고, 모델 응답도 이 스키마로 검사해 필드가 있으면 `SCHEMA_INVALID`로 거부합니다**(4.6). 생성 프롬프트와 단계 모델 프롬프트에는 싣지 않습니다. 이 작업에서는 실행이 이 필드를 쓰지 않습니다. → 생성 경로의 거부는 A2(KAN-75)에서, 실행은 R1(KAN-64)에서 바뀌었습니다 | 없음 | 0.5일(KAN-48과 같은 크기) |
| 2 | R1 승인 대기·승인과 읽는 쪽 | dev-runtime 한 명(Runtime·Rust·화면 검증을 함께 고침) | Runtime: 엔진의 대기(3.1), `approval_request`, 이어하기의 `waiting_approval` 받기와 승인 이어받기(3.2), `approvals[]`·`resume.kind`, `desktopTask` `approve`와 sidecar `task.approve`(승인만), 결정 유효성(4.4), 두 번째 결정 거부와 결정 표식·첫 저장 커밋 파일, 표식만 남은 경우의 복구(3.4), 계약 문서 개정(저장 구조의 `approvals/` 포함). 읽는 쪽 네 곳: Rust `agent_task` 응답 검사와 `approve` 요청 갈래, Rust `workspace_query` 기록 검사와 `get_run` 필드(4.5), 화면 `validateRun`, 화면 `workspace.ts` 상태 목록과 새 필드 검사. 화면은 "오류 없이 읽힌다"까지입니다 | A1 | 4~5일 |
| 3 | R2 거절(KAN-72) | dev-runtime | `reject`, `skip_reason: rejected`, `exclusionPlan` 재사용, 최종 검토가 막히면 `cancelled` + `APPROVAL_REJECTED`, 거절 이어받기. 읽는 쪽 네 곳이 새 값을 받는지 테스트로 확인합니다 | R1 | 1일 |
| 4 | F1 화면 표시 | 프런트(KAN-25 자리). UI 명세는 design-reviewer | 6장의 값으로 승인 대기와 결정을 보여 줍니다 | R1(거절 표시는 R2) | 프런트가 판단 |
| 5 | A2 생성 규칙 | dev-ai | 생성 경로(응답 스키마와 로컬 검사)에 `hitl_policy`·`hitl_reason`을 열고, 프롬프트에 "사용자가 개입을 적었을 때만 `before_run`"을 넣습니다. 이 작업이 승인 지점을 실제로 켭니다(4.6) | R1·R2·F1 | 0.5~1일 |

- 설계안에 있던 D1(dev-desktop 읽는 쪽)은 R1에 합쳤습니다. 새 값을 내보내는 변경과 읽는 쪽 변경을 한 작업에 둔다는 매니저 결정(2026-12-18)과 저장소 규칙(`AGENTS.md`)에 따른 것입니다.
- R1이 Rust·화면 파일을 고치지만 맡는 사람은 하나입니다. 개발 에이전트 영역을 넘는 부분은 brief에 적습니다.
- A1이 늦으면 R1은 테스트 계획에 필드를 직접 넣어 시험하고, 합치는 것은 A1 뒤로 미룹니다.
- 실제 계획에 승인 지점이 나오는 시점은 A2입니다. A2가 R1 뒤에 합쳐지므로, 승인 지점이 켜질 때는 프로세스 사이의 단일 결정(3.4 표식)도 이미 들어가 있습니다.

### 검증 방법

- **고정 응답(Demo):**
  - 손으로 만든 계획(순차 1개, 병렬 2갈래 + 합류 1개)에 승인 지점을 둡니다.
  - 이벤트 순서를 봅니다. `Attention` + `approval`은 저장 뒤에 오고, 대기 단계에는 `Running`이 없으며, 독립 갈래는 계속 돌아야 합니다.
  - 기록 상태와 `completed_at`, `task.approve` 뒤의 재사용(`reused: true`)과 시도 번호를 봅니다.
- **무작위 그래프:**
  - 실험 2를 실제 대기 상태로 바꿔 테스트로 둡니다.
  - "승인 사슬 끝 = 승인 지점 없는 실행", "끝난 단계를 다시 부르지 않음", "멈춘 시점에 무관한 갈래는 모두 끝남"을 확인합니다.
  - 거절은 "그 단계를 뺀 결과"와 같은지 봅니다.
- **경계:**
  - 같은 대기 기록에 두 번째 결정이 오면 거부합니다.
  - 대기 기록에 `task.resume`·`exclude`가 오면 거부하고, `from`은 받습니다.
  - 실패가 함께 있으면 `failed`입니다.
  - 자동 수정 때는 다시 묻지 않습니다.
  - `hitl_policy`가 없는 계획과 옛 기록은 지금과 같게 동작해야 합니다. KAN-45 등가성 비교로 확인합니다.
- **생성 경로(A1, 고정 응답):** 첫 항목의 거부는 A2 전까지의 검증입니다. A2(KAN-75)에서 생성 경로가 두 필드를 받으면서 새 규칙의 테스트로 바꿨습니다.
  - 전송 스키마에 없는 `hitl_policy: "before_run"`이나 `hitl_reason`이 고정 HTTP 응답으로 돌아와도, 생성 결과가 `SCHEMA_INVALID`로 보정에 가고 실행 가능한 계획으로 저장되지 않는지 봅니다.
  - 같은 필드를 넣은 계획 파일·옛 기록·테스트용 계획은 계획 스키마로 읽히는지, 필드가 없는 계획은 `hitlPolicy()`가 `none`인지 봅니다.
  - 표시가 있는 계획과 없는 계획이 단계 모델에게 같은 프롬프트를 보내는지 봅니다.
- **생성 규칙(A2):**
  - 같은 자료로 요청에 확인받겠다는 말이 있는 경우("보내기 전에 확인" 등)와 없는 경우를 짝지어 생성 결과를 대조합니다. 있는 경우에만 `before_run`이 붙고, 없는 경우에는 붙지 않아야 합니다.
  - 고정 응답으로 규칙 검사를 확인하고, 실제 모델 대조는 Live 평가를 맡는 작업에서 정합니다.
- **결정 유효성(4.4 표):**
  - 빈 결정, 같은 배열 안 중복, 양쪽에 든 노드, 기다리지 않는 노드, 일부만 결정한 요청이 각각 표의 결과와 오류 코드를 내는지 봅니다.
  - 일부만 결정하면 남은 단계가 모델 호출 없이 다시 기다리는지 봅니다.
  - 같은 대기 기록에 두 번째 `task.approve`가 오면 `OPERATION_FAILED`인지 봅니다. 한 프로세스 안에서 차례로 보내는 경우입니다.
  - 한 프로세스에서 결정 요청이 실행 중일 때 또 보내면 `BUSY`인지 봅니다(sidecar).
  - 한 번 실행 경로: 같은 대기 기록에 두 `desktop-cli` 프로세스가 동시에 결정을 보내면, 하나만 받고 다른 하나는 `failed` + `RUNTIME_ERROR`(종료 코드 1)이며 이어지는 기록이 하나만 남는지 봅니다(3.4 표식). 한 번 실행 경로는 거부를 모두 `RUNTIME_ERROR`로 알리고, `OPERATION_FAILED`는 sidecar 응답의 코드입니다(4.4).
  - 표식만 있고 이어지는 기록이 없는 상태에서 `from`으로 다시 시작할 수 있는지 봅니다.
  - 만료 복구가 겹치거나 복구와 첫 저장이 겹쳐도 이어지는 기록이 하나인지, 순서를 제어해 봅니다(3.4 커밋).
  - 결정 파일 쓰기(`write`·`sync`·`close`)가 실패해도 그 요청이 자기 파일만 지우고, 같은 대기 기록을 다시 승인할 수 있는지 오류를 주입해 봅니다.
  - 한 번 실행 경로와 상주 sidecar를 함께 쓰는 경우의 같은 검증은 KAN-19 범위입니다.
- **읽는 쪽(R1):**
  - `waiting_approval` 응답이 Rust `agent_task` 검사와 화면 `validateRun`을 통과하는지 봅니다.
  - `waiting_approval` 기록이 `workspace_query` 목록과 `get_run`에서 오류 없이 읽히는지 봅니다(Rust 테스트).
  - 그 응답이 화면 `decode`를 통과하는지 봅니다.
  - `approval_request`·`approvals[]`·`hitl_reason`이 화면까지 넘어오는지 봅니다. Runtime이 쓴 대기 기록 → Rust `get_run` → 화면 `decode`를 이어 보고, 화면이 `input_refs`를 같은 응답의 `inputs`·`steps`로 풀 수 있는지 봅니다.
  - 승인 표시가 없는 같은 계획의 기록이 읽히는 크기에서 대기 기록도 목록·상세에서 읽히는지 경계값으로 봅니다.
- **sidecar:** `task.approve`의 취소를 봅니다.
- Live는 쓰지 않습니다.

## 6. 팀원 작업에 주는 영향

| 작업 | 맞출 것 |
| --- | --- |
| 코어 KAN-19 상주 sidecar | `task.approve`를 실행 메서드로 다룹니다(`BUSY`, 취소 대상). 단일 결정은 Runtime의 결정 표식(3.4)이 지킵니다. 한 번 실행 경로와 함께 쓸 때 같은 기록에 결정이 하나만 남는지 KAN-19에서 검증합니다. 프로세스 안에서 승인을 기다리는 장치는 지금은 필요 없습니다. 실행 중 승인을 더할 때 다시 봅니다 |
| 코어 KAN-20 이벤트 전달 | `Attention` + `reason: "approval"`, `Skipped` + `reason: "rejected"`를 모르는 필드처럼 그대로 넘깁니다. 새 이벤트 종류는 없습니다 |
| 코어 KAN-52 중단된 실행 찾기 | `waiting_approval`은 중단된 실행이 아닙니다(`status`가 `running`이 아니고 `completed_at`이 있음) |
| 프런트 KAN-25 실행 중 상태 | F1(5장). 승인 대기를 보이는 데 필요한 값(아래 목록)은 R1이 조회 응답까지 넘깁니다. 화면 구성과 조작 흐름은 정하지 않습니다 |
| 프런트 KAN-53 이어하기 표시 | 승인으로 만든 실행은 `resumed_from` + `resume.kind: "approval"`이고, `approvals[]`가 사슬의 결정 기록입니다 |
| dev-ai | A1·A2(5장). 단계 내부(`runStep`)는 바뀌지 않습니다. 승인 전에는 부르지 않을 뿐입니다 |

프런트 KAN-25가 승인 대기를 보이는 데 필요한 값:

1. 실행 `status: waiting_approval`
2. 단계 `node_runs[].status: waiting_approval`과 이벤트 `Attention` + `reason: "approval"`. 검토 한도 초과의 `Attention`에는 `reason`이 없습니다
3. 기다리는 단계의 이름과 사유: `node_runs[].approval_request.reason`(계획의 `hitl_reason`). 계획 그래프의 `task.hitl_reason`으로도 넘어갑니다
4. 그 단계가 받을 실제 입력: `node_runs[].approval_request.input_refs`(포트별 값의 자리)와 `missing`(빈 포트). 값은 같은 `get_run` 응답의 `inputs`(Input 노드 값)와 `steps[step_index].outputs`에서 찾습니다. 연결 규칙은 Runtime이 풀어 두었습니다(4.4)
5. 거절한 단계의 `skip_reason: rejected`, 거절로 끝난 실행의 `cancelled` + `APPROVAL_REJECTED`
6. 거절의 영향 `node_runs[].approval_request.reject_impact`, 이미 결정한 대기 실행의 `approvalDecided`(R2, 계약 3.10 「거절」)

## 7. 기획(GitBook)과 다른 점

| 항목 | 기획 | 이 설계 |
| --- | --- | --- |
| 기다림 | 같은 Run이 `WAITING_APPROVAL`로 기다렸다가 `RUNNING`으로 돌아감 | 기다리는 Run은 `waiting_approval`로 끝나고 승인은 새 Run(`resumed_from`)으로 이어 감. 앱이 한 번 실행 구조이고(1.5), "이어한 실행은 새 기록"(기획의 `parent_run_id` 원칙)과 맞습니다. 같은 Run 안의 승인은 KAN-19 뒤에 더합니다 |
| HITL 기본 | Risk-based(시스템이 위험을 감지) | 명시한 `before_run`만. 앱 경로에 부작용 있는 행동(도구)이 없고(D8) 위험을 판정할 정책 엔진도 아직 없습니다 |
| 승인 범위 | 1회 / Run 동안 / Workflow에서 / 거부 | "이 실행 사슬 동안 그 단계" 하나와 거절. 단계 승인에서는 1회와 Run 동안의 차이가 자동 수정 때만 생기고, 그때는 Run 동안이 맞습니다(Q6). Workflow 단위 허용은 도구 승인·정책 작업에서 정합니다 |
| 승인 화면 정보 | Tool·Action·Target·요청 이유·Risk·영향 범위 | 단계 이름, `hitl_reason`, 그 단계의 입력. 단계 승인에는 Tool·Risk가 없습니다 |
| 감사 기록 | Security Audit Log에 승인 결과 | 실행 기록 `approvals[]`에 결정·시각만 남기고 승인자는 남기지 않습니다. 감사 로그는 코어의 정책 작업입니다 |
| 거부 | 해당 Branch 중단 | 같습니다. 최종 검토까지 막히면 실행을 `cancelled` + `APPROVAL_REJECTED`로 끝냅니다 |
| 개입 지점 설정 | 사용자가 Step에 설정(Visual Editor) | 계획 형식에 필드만 둡니다. 고치는 화면은 범위 밖입니다(화면은 UI만 정하는 단계) |

## 8. 도구 승인과의 관계

- [에이전트 내부 설계](agent-internals.md) 6.2와 D8은 두 가지를 정했습니다.
  - 정책이 ASK를 내면 단계 안의 도구 루프는 "승인 대기 결과"를 Runtime에 돌려주고 멈춥니다(`agent-internals.md:446`).
  - Tool Gateway와 Tool 계약이 정해질 때까지 앱 경로에서 도구는 막습니다.
- 도구 승인과 같이 쓰는 것(이번에는 이름만 맞춤):
  - 대기 상태 `waiting_approval`(실행·단계)
  - 이벤트 `Attention` + `reason: "approval"`
  - `approvals[]`의 `kind`
  - 끝내고 새 실행으로 잇는 방식
- 따로 설계할 것:
  - **도구 승인은 단계 중간에서 멈춥니다.** 승인 뒤 그 단계를 처음부터 다시 돌리면 모델이 같은 도구 호출을 다시 낸다는 보장이 없습니다. 그래서 도구 루프 상태(지금까지의 대화와 도구 결과)를 시도 기록에 저장해 이어 가거나, 상주 sidecar에서 붙잡고 기다려야 합니다. [추정]
  - 승인 화면 정보, 승인 범위, Security Audit Log는 코어의 Tool Gateway·정책 작업에서 함께 정합니다.
- 이 문서는 Tool Gateway와 정책 자체를 설계하지 않습니다.

## 9. 확인하지 못한 것

- Rust 쪽은 이 문서를 쓰며 코드로만 읽었습니다(cargo 미실행). `workspace_query` 목록에서 대기 기록의 행만 빠지는 것은 코드 리뷰가 합성 기록으로 확인했습니다. `get_run`이 그 기록에서 오류가 되는 것은 코드로만 확인했습니다(4.5).
- 두 프로세스가 같은 대기 기록에 동시에 결정하는 경합과 결정 표식으로 막히는 것은 메서드가 없어 재현하지 않았습니다(3.4). 네트워크 폴더에서 배타 생성이 원자적인지도 확인하지 않았습니다.
- 생성 경로가 필드를 거부하는 것은 KAN-63 PR #122의 코드와 테스트 목록을 읽어 맞췄습니다. 그 테스트를 이 작업에서 돌리지는 않았습니다.
- `approval_request.inputs`를 넣은 조회 응답의 크기는 재지 않았습니다(4.4). R1에서 값을 참조(`input_refs`)로 바꾸고 경계값으로 확인했습니다.
- 화면이 실제로 어떻게 보이는지는 보지 않았습니다. `validateRun` 함수만 불러 봤습니다(실험 3).
- 실험 2는 승인 대기를 실패로 흉내 냈습니다(2장 한계). 실제 대기 상태의 동작은 R1에서 확인합니다.
- 5장의 분량은 추정입니다.

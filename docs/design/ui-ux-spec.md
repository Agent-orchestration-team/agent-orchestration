# UI/UX 설계 명세: Workflow 편집 · Node Inspector · 실행 상태

- Jira: KAN-31 · GitHub: #70
- 따르는 구현 작업: KAN-22(#58 Graph 편집), KAN-23(#59 되돌리기·자동 저장), KAN-24(#60 Node Inspector), KAN-25(#62 실행 중 단계 상태 표시). 구현은 프런트 담당이 맡는다.
- 기준: 기획(GitBook) 01. Product의 「사용자 시나리오 · 전체 Core UX Flow」, 03. Requirements(FR-EDIT·FR-RUN·FR-ERR·FR-HITL·NFR-UX), 04. Workflow & Knowledge의 「Workflow 설계」, 05. System Design의 「실행 상태」. 2026-12-17에 읽은 내용이다.
- 상태 값 기준: Runtime 계약 문서 `docs/architecture/runtime-sidecar-contract.md`(PR #66, 병합 전)의 4장과 `task.run` 단계 이벤트(PR #67, 병합 전: `packages/agent-runtime/docs/ipc-contract.md`의 「앱 계획 실행 task.run」, `src/execution/run.ts`의 `StepStatus`).
- 색·크기는 `apps/desktop/src/styles.css`에 있는 CSS 변수와 클래스 이름으로만 가리킨다. 새 값은 정하지 않는다.

이 문서는 사용자가 보는 동작·화면 구성·문구·상태를 정한다. 컴포넌트를 어떻게 나누고 상태를 어디에 둘지 같은 내부 구현은 정하지 않는다. 결정이 필요한 것은 [9장](#9-총괄이-정할-것)에 선택지와 권장안으로 모았고, 본문의 해당 자리에는 권장안을 적고 `→ D번호`로 표시했다.

화면 파일 위치는 `apps/desktop/src/` 기준 상대 경로이고 줄 번호는 `develop`(3b24067) 기준이다. Runtime 파일은 `packages/agent-runtime/` 아래이고, `src/execution/run.ts`와 `docs/ipc-contract.md`는 PR #67 브랜치(`feat/KAN-28-sidecar-task-run`, 5cc1807), 그 밖(`src/generator/validate.ts`, `src/task/session.ts`)은 `develop` 기준이다.

---

## 1. 지금 화면의 구성과 용어

명세는 지금 쓰는 이름을 그대로 이어 쓴다. 아래는 코드를 읽어 정리한 것이다(실제 창에서 확인한 것이 아니다).

### 1.1 화면

| 화면 | 경로 | 머리 문구(eyebrow · 제목) | 파일 |
| --- | --- | --- | --- |
| Home | `/` | 「아이디어를 실행 가능한 흐름으로」 | `features/Home.tsx:52` |
| Workflows(목록) | `/workflows` | `YOUR WORKSPACE` · Workflows | `features/Library.tsx:56` |
| **Workflow 미리보기** | `/workflows/<taskId>` | `WORKFLOW PREVIEW · DEMO/LIVE/MODE UNKNOWN` · 계획 제목 | `features/Workflow.tsx:99` |
| Runs(목록) | `/runs` | `EXECUTION HISTORY` · Runs | `features/Library.tsx:154` |
| **실행 결과** | `/runs/<taskId>/<runId>` | `RESULT · DEMO/LIVE` · 실행 제목 | `features/Run.tsx:164` |
| **실행 흐름**(실행 결과 안의 보기) | 같은 경로 | `WORKFLOW RUN · … · 읽기 전용 기록` | `features/Run.tsx:248` |
| Artifacts | `/artifacts` | `YOUR OUTPUTS` · Artifacts | `features/Library.tsx:237` |
| Settings | `/settings` | `PREFERENCES` · Settings | `features/Settings.tsx:87` |
| 검색(창) | — | Workspace 검색 | `app/App.tsx:31` |

경로 정의는 `app/routes.ts:3-41`. 사이드바 아이콘 레일의 이름은 Home·Workflows·Runs·Artifacts·Settings다(`components/Sidebar.tsx:10-14`).

### 1.2 Workflow 미리보기의 영역

| 영역 | 구성 | 파일 |
| --- | --- | --- |
| Workflow 바 | 뒤로(「Workflows로」), eyebrow·제목, 계획 상태 배지, `실행` 버튼 | `features/Workflow.tsx:93-109` |
| 진행 막대 | 실행 중일 때만, 진행률 없는 막대(`role="progressbar"`, 「Workflow 실행 중」) | `features/Workflow.tsx:111-114` |
| Canvas 도구줄 | `Canvas`/`Steps` 전환, `배치 초기화`, `패널 접기`/`패널 펼치기` | `features/Workflow.tsx:118-140` |
| Canvas | React Flow 그래프. 카드 드래그로 배치만 바꾸고 연결은 만들 수 없음(`nodesConnectable={false}`), 키 삭제 없음(`deleteKeyCode={null}`), 확대·축소 버튼(`Controls`) | `components/Graph.tsx:227-247` |
| Steps 목록 | 같은 계획을 번호 목록으로 | `components/Graph.tsx:198-212` |
| Canvas 아래 설명 | 「N단계 · N개 연결 · 드래그로 배치 조정 · 저장된 계획은 바뀌지 않습니다」 | `features/Workflow.tsx:159-163` |
| Inspector | 탭 `Preview`·`Step`·`Plan`. Preview는 요청·목적·필요한 자료·실행 방식·이 계획의 실행, Step은 단계 상세, Plan은 계획 본문(「PLAN DOCUMENT · 읽기 전용」) | `features/Workflow.tsx:166-264` |
| Inspector 아래 | 실행할 수 없는 이유 한 줄, `Workflow 실행` 버튼 | `features/Workflow.tsx:266-279` |
| 실행 전 확인 창 | 제목 「실행 전 확인」, 준비 판정, 업무 요청 접기, 자료 목록(필수/선택·전송 글자 수), 오류, `돌아가기`·`실행 승인` | `features/Workflow.tsx:285-337` |

### 1.3 그래프 카드

| 요소 | 지금 표시 | 파일 |
| --- | --- | --- |
| 카드 머리 | 아이콘 + `INPUT` / `WORK STEP 01` / `REVIEW 03` / `OUTPUT` + 끌기 손잡이 | `components/Graph.tsx:86-92`, 라벨 규칙 `:52-57` |
| 카드 본문 | 단계 이름, 목적 요약(최대 3줄), 상태 배지(실행 기록에서만) | `components/Graph.tsx:93-97`, `:59-61` |
| 색 | Input 파랑·Work Step 보라·Output 초록. 카드마다 `--node-accent`·`--node-tint`·`--node-line`·`--node-ring` | `styles.css:1315-1344` |
| 선택 | 테두리 `--node-accent`, 바깥 고리 `--node-ring` | `styles.css:1329-1332` |
| 포트 | 카드 좌우의 원(`.react-flow__handle`), 테두리 `--node-accent` | `components/Graph.tsx:79-85`, `styles.css:1395-1400` |
| 연결 | 곡선 + 화살촉. 선택된 연결만 진하게 | `components/Graph.tsx:166-197` |

### 1.4 단계 상세(Inspector `Step` 탭)

순서: eyebrow(카드 라벨) → 이름 → 목적 → 작업 지시 → 받는 자료(`IN · 포트`, 「○○의 포트」) → 내보내는 자료(`OUT · 포트`, 「→ ○○」) → 「단계 ID: … · 저장된 계획은 읽기 전용입니다.」(`features/Workflow.tsx:412-461`). 연결을 고르면 `CONNECTION` · 「데이터와 의존성」을 보인다(`:464-480`).

### 1.5 실행 결과 · 실행 흐름

- 실행 결과: 상태 배지, 요약 문구, 「완료 단계 n/m · Artifacts · Attempts」, 결과 문서, 오른쪽 카드(결과물·결과의 근거·다시 실행하려면)(`features/Run.tsx:161-239`).
- 실행 흐름: Workflow 바(「실행 이력으로」·「결과 보기」), 완료 비율 진행 막대, Canvas/Steps, 「실행 당시 계획 Snapshot」, 아래 안내 「실행이 끝난 뒤 저장된 단계 결과를 표시합니다. 실시간 진행·중단·재개는 아직 지원하지 않습니다.」, Inspector 탭 `Activity`·`Artifacts`, 오류 상자(`.intervention.error`), 단계를 고르면 상태 배지와 `Attempts`(`features/Run.tsx:240-403`).
- 단계 상태는 실행이 끝난 뒤 저장된 기록으로 계산한다(`features/Run.tsx:26-38`의 `nodeStatuses`): Input은 완료, 기록 없는 단계는 `pending`, 마지막 판정이 수정 필요면 `needs_revision`, 확인 항목이 있으면 `needs_review`, 그 밖은 `completed`.

### 1.6 상태 배지와 문구

상태 배지는 `components/ui.tsx:4-53`의 `Status` 하나로 그린다. 값 → 문구 → 모양(클래스)·아이콘:

| 값 | 문구 | 클래스 | 아이콘 |
| --- | --- | --- | --- |
| `pending` | 미실행 | `.status.pending` | 빈 원 |
| `in_progress` / `running` | 실행 중 / 실행 중으로 기록됨 | `.status.running` | 회전하는 원 |
| `completed` / `pass` | 완료 / 검토 통과 | `.status.completed` | 체크 |
| `needs_review` / `needs_revision` / `needs_clarification` | 검토 필요 / 수정 필요 / 추가 설명 필요 | `.status.waiting_approval` | 경고 삼각형 |
| `failed` | 실패 | `.status.failed` | 경고 삼각형 |
| `cancelled` | 취소 | `.status.cancelled` | 금지 표시 |
| `blocked` | 실행 준비 필요 | `.status.blocked` | 경고 삼각형 |
| `draft` / `checked` | 계획 준비 / 준비 확인 | `.status.ready` | 빈 원 |

모양 정의는 `styles.css:1721-1754`, `:2873-2879`. 회전은 `.spin`(`styles.css:1755`)이고 `prefers-reduced-motion`에서 멈춘다(`styles.css:2594-2601`).

### 1.7 알림 모양

| 모양 | 쓰는 곳 | 클래스 |
| --- | --- | --- |
| 안내 상자 | 실행 중 안내, 실행 전 확인 필요 | `.notice`, `.notice.small` (`styles.css:1209-1227`) |
| 오류 상자 | 「실행하지 못했습니다.」, 결과 문서 오류 | `.notice.error-notice` (`styles.css:2654`) |
| 개입 상자 | 실행 흐름의 실패 원인 | `.intervention`, `.intervention.error` (`styles.css:1783-1813`) |
| 토스트 | 다른 화면에 있을 때 끝난 작업·오류 알림(`role="alert"`, 닫기 버튼) | `.toast` (`styles.css:2242`), `app/App.tsx:125-132` |
| 확인 항목 줄 | 실행 전 확인 창의 자료·오류 | `.issue`, `.issue.error` (`styles.css:1696-1720`) |

---

## 2. 공통 원칙

| # | 원칙 | 기획 |
| --- | --- | --- |
| P1 | 실행 화면을 따로 만들지 않고 **같은 그래프 위에** 상태를 겹쳐 보인다. 편집·미리보기·실행 중·기록이 같은 카드 모양을 쓴다 | 사용자 시나리오 3, FR-RUN-02 |
| P2 | 저장된 원본 계획과 실행 기록은 편집으로 바뀌지 않는다. 편집은 **편집본**(원본의 사본)에만 적용된다 | FR-EDIT-06, FR-MGMT-02·04 |
| P3 | 기본 보기에는 이름·목적·상태만. Model·Tool·실행 설정은 펼쳤을 때만 | FR-EDIT-04, NFR-UX-02 |
| P4 | 상태는 색만으로 구분하지 않는다. 항상 **문구 + 아이콘(또는 기호)**을 함께 쓴다 | NFR-UX-04, #62 완료 조건 |
| P5 | 오류는 원인·영향·다음 행동을 한 자리에서 알린다 | NFR-UX-05, FR-VAL-01 |
| P6 | 실행 중에도 화면 이동·선택·읽기는 막지 않는다. 막는 것은 편집과 두 번째 실행뿐이다 | NFR-PERF-01 |
| P7 | 지금 Runtime이 못 하는 것은 고를 수 없게 보이되 숨기지 않는다(「지금은 지원하지 않음」) | #60 완료 조건 |

---

## 3. Workflow 편집 (KAN-22)

기획: FR-EDIT-01, FR-EDIT-02, FR-EDIT-05(범위 밖, 3.8), FR-VAL-01. 지금 화면: `features/Workflow.tsx`, `components/Graph.tsx`, `app/useGraphLayout.ts`.

### 3.1 편집 들어가기와 나오기

- Workflow 바의 `실행` 버튼 왼쪽에 `편집` 버튼(보조 버튼 모양 `.button.secondary`)을 둔다. 누르면 **편집 상태**가 된다(→ D1).
- 편집 상태의 표시:
  - eyebrow: `WORKFLOW PREVIEW` 대신 `WORKFLOW 편집본 · DEMO/LIVE`
  - 계획 상태 배지 옆에 저장 상태(4.3)
  - `편집` 버튼이 `편집 마치기`로 바뀐다
  - Canvas 아래 설명: 「N단계 · N개 연결 · 편집본 · 저장된 원본 계획과 실행 기록은 바뀌지 않습니다」
- `편집 마치기`는 편집본을 남긴 채 보기 상태로 돌아간다. 편집본이 있으면 보기 상태에서도 eyebrow에 `· 편집본 있음`을 붙이고, Inspector Preview 위에 안내 상자(`.notice.small`) 「이 계획에는 편집본이 있습니다. 실행은 저장된 원본 계획으로 합니다.」와 `편집본 열기`·`편집본 버리기`를 둔다(→ D2).
- 실행 중(`job.kind === "run"`)이거나 계획 상태가 `draft`가 아니면 `편집` 버튼을 비활성으로 두고 이유를 `title`과 Inspector 아래 줄에 적는다: 「실행 중에는 편집할 수 없습니다.」 / 「○○ 상태의 계획은 편집할 수 없습니다.」. 문장 형식은 지금 실행 불가 문구(`features/Workflow.tsx:81-87`)를 따른다.
- 실행 흐름(`features/Run.tsx`)의 그래프는 편집 상태가 없다. 지금처럼 읽기 전용이다(#58 완료 조건).

### 3.2 단계 추가

| 방법 | 동작 |
| --- | --- |
| Canvas 도구줄 `단계 추가` | 선택한 카드 바로 뒤(선택이 없으면 검토 단계 바로 앞)에 Work Step을 하나 넣고, 앞뒤 연결을 새 단계를 지나도록 바꾼다. 새 카드를 선택하고 Inspector 이름 칸으로 포커스를 옮긴다 |
| 연결 위의 `+` (연결에 마우스를 올리거나 연결을 선택했을 때) | 그 연결 사이에 Work Step을 넣는다 |
| Steps 목록의 줄 사이 `+` | 같은 동작. 키보드·화면 낭독기 사용자의 기본 경로 |

- 추가 메뉴에 나오는 종류는 **Work Step 하나**다. Input·Output·검토 단계는 계획마다 하나씩 고정이고 추가·삭제할 수 없다(Runtime 검사 `BOUNDARY_COUNT`·`MISSING_FINAL_REVIEW`·`REVIEW_NOT_LAST`: `src/generator/validate.ts:27,112,128`). #58 완료 조건의 「Input/Work Step/Output 추가」와 다르다(→ D3).
- 새 단계의 기본값: 이름 「새 작업 단계」, 목적·작업 지시 빈칸, 입력 포트 하나·출력 포트 하나(text). 빈 작업 지시는 7장 검사에서 오류로 잡는다.
- 라벨 번호(`WORK STEP 0n`, `REVIEW 0n`)는 지금 규칙(`components/Graph.tsx:52-57`, Work Step만 센다)대로 다시 매긴다.

### 3.3 단계 삭제

- 방법: 카드를 선택한 뒤 `Delete`/`Backspace`(8장), 또는 Inspector 아래 `단계 삭제`(텍스트 버튼 `.text-button`).
- Input·Output·검토 단계는 삭제 버튼이 비활성이고 이유를 적는다: 「Input·Output·최종 검토 단계는 지울 수 없습니다.」
- 지운 단계의 앞과 뒤가 하나씩이면 둘을 다시 잇는다(순차 흐름 유지). 둘 이상이면 잇지 않고 연결이 끊긴 포트를 검사 오류로 보인다.
- 확인 창은 띄우지 않는다. 되돌리기(5장)로 복구하고, 삭제 직후 토스트 「‘○○’ 단계를 지웠습니다.」에 `되돌리기` 버튼을 둔다(→ D4).

### 3.4 단계 이동

- 카드 드래그는 지금처럼 **배치만** 바꾼다. 실행 순서는 연결이 정한다(기획: Edge = 데이터 전달 + 실행 Dependency).
- 실행 순서를 바꾸는 이동은 Steps 목록에서 한다: 줄의 `위로`·`아래로` 버튼, 또는 줄에 포커스가 있을 때 `Alt+↑`/`Alt+↓`(macOS `⌥↑`/`⌥↓`). 순서를 바꾸면 순차 연결을 새 순서대로 다시 만든다. Input은 맨 앞, 검토·Output은 맨 끝에 고정이라 그 너머로는 움직이지 않는다.
- 편집 상태의 카드 배치는 편집본에 함께 저장되고 되돌리기 대상이다. 보기 상태의 배치는 지금처럼 이 컴퓨터에만 기억하고(`app/useGraphLayout.ts:22-50`) 되돌리기 대상이 아니다(→ D5).

### 3.5 연결 만들기 · 바꾸기 · 지우기

| 조작 | 마우스 | 키보드(Steps 목록 또는 Inspector) |
| --- | --- | --- |
| 만들기 | 출력 포트(카드 오른쪽 원)에서 입력 포트로 끌어 놓는다 | 단계의 `받는 자료`에서 `출처 선택` 목록으로 앞 단계의 출력을 고른다 |
| 바꾸기 | 연결 끝을 다른 입력 포트로 끌어 옮긴다 | 같은 목록에서 다른 출처를 고른다 |
| 지우기 | 연결을 선택하고 `Delete`/`Backspace`, 또는 Inspector `CONNECTION`의 `연결 지우기` | 같은 목록에서 `연결 없음` |

- 끄는 동안 놓을 수 있는 포트만 `--node-accent` 테두리로 보이고, 놓을 수 없는 포트는 흐리게 둔다. 놓을 수 없는 곳에 놓으면 연결을 만들지 않고 이유를 알린다(3.6).
- 포트 이름은 지금처럼 `IN · 포트` / `OUT · 포트`로 보인다.

### 3.6 잘못된 연결을 막는 규칙과 문구

두 종류로 나눈다. **막음**은 연결 자체를 만들지 않고 놓은 자리 근처에 짧은 안내를 토스트(`.toast`)로 띄운다. 지금 토스트처럼 닫기 버튼으로 닫을 때까지 남는다. **경고**는 연결은 만들되 7장 검사 목록에 남기고 실행 전 확인을 막는다.

| 규칙 | 종류 | 안내 문구 | 근거 |
| --- | --- | --- | --- |
| 자기 자신으로 가는 연결 | 막음 | 같은 단계끼리는 연결할 수 없습니다. | 기획 Workflow 설계(Self Loop 미지원), #58 |
| 이미 있는 연결과 같은 연결 | 막음 | 이미 연결되어 있습니다. | `src/generator/validate.ts:79` `DUPLICATE_EDGE` |
| 되돌아가는 연결(순환) | 막음 | 앞 단계로 되돌아가는 연결은 만들 수 없습니다. 실행 순서가 정해지지 않습니다. | 기획(Cycle 미지원), #58 |
| Output에서 나가는 연결 / Input으로 들어오는 연결 | 막음 | Output 뒤에는 단계를 이을 수 없습니다. / Input 앞에는 단계를 이을 수 없습니다. | `src/generator/validate.ts:38-39` |
| 이미 출처가 있는 입력 포트에 또 연결 | 막음 | 이 입력은 이미 ‘○○’에서 받고 있습니다. 기존 연결을 바꾸려면 연결 끝을 옮기세요. | `src/generator/validate.ts:96` `MULTIPLE_INPUT_SOURCES` |
| 자료형이 다른 포트끼리 | 막음 | 자료형이 달라 연결할 수 없습니다(text → file_ref). | `src/generator/validate.ts:85` `PORT_TYPE_MISMATCH` |
| 검토 단계를 거치지 않고 Output으로 가는 연결 | 막음 | 최종 결과는 최종 검토 단계에서만 Output으로 보낼 수 있습니다. | `src/generator/validate.ts:129` `REVIEW_BYPASS` |
| 필수 입력이 비어 있음 | 경고 | ‘○○’의 입력 ‘포트’가 연결되지 않았습니다. | `src/generator/validate.ts:95` `UNCONNECTED_INPUT` |
| 분기·합류(한 출력을 여러 단계로, 여러 단계를 한 단계로) | 경고 | 지금은 한 줄로 이어진 계획만 실행할 수 있습니다. 나뉘거나 합쳐지는 연결은 병렬 실행 기능(KAN-29)이 들어오면 실행할 수 있습니다. | `src/generator/validate.ts:109` `NON_SEQUENTIAL_GRAPH`, 계약 문서 9장(순차 실행만) |
| 어디에도 이어지지 않은 단계 | 경고 | ‘○○’ 단계가 흐름에 연결되어 있지 않습니다. | `src/generator/validate.ts:109` |

**지금 실행할 수 있는 것과 KAN-29 뒤에 열릴 것**

| 구조 | 지금(순차 실행) | KAN-29 뒤 |
| --- | --- | --- |
| 1:1 순차 | 편집·실행 가능 | 같음 |
| Fan-out(한 출력 → 여러 단계) | 편집은 가능, 경고로 실행 막음 | 실행 가능(독립 Branch 병렬) |
| Fan-in(여러 단계 → 한 단계의 서로 다른 입력 포트) | 편집은 가능, 경고로 실행 막음 | 실행 가능(모든 선행 완료 뒤) |
| 한 입력 포트에 출처 둘 | 막음 | 막음(포트는 출처 하나, 합류는 포트를 나눠서) |
| 순환·자기 연결 | 막음 | 막음(기획 확장 범위) |

분기를 지금 막을지 경고로 둘지는 → D6.

### 3.7 빈 상태

| 경우 | 화면 | 문구 |
| --- | --- | --- |
| 그래프가 없는 계획(지금 있음) | `Empty` | 「그래프가 없는 계획입니다」 + 「○○ 상태로 저장되었습니다. 오른쪽 패널에서 계획 본문을 확인하세요.」(`features/Workflow.tsx:151-155`, 그대로 유지). 이 계획은 편집 버튼 비활성 |
| 편집본에 Work Step이 검토 단계 하나뿐 | Canvas 가운데 안내(`Empty` 모양 대신 카드 사이 빈 자리에 `.notice.small`) | 「작업 단계가 없습니다. `단계 추가`로 Input과 최종 검토 사이에 작업을 넣으세요.」 |
| Steps 목록이 비었을 때 | 해당 없음(Input·검토·Output은 항상 있음) | — |

### 3.8 범위 밖

- 자연어 편집(FR-EDIT-03), AI 변경 Preview(FR-EDIT-05), AI Suggest: 이번 명세 범위 밖이다. 자리만 남긴다: Workflow 바의 `편집` 옆에 둘 수 있다.
- 편집본 실행과 Runtime 전송: #58 완료 조건대로 범위 밖. 편집본은 Runtime에 보내지 않는다.

---

## 4. 되돌리기 · 다시 하기와 저장 (KAN-23)

기획: FR-EDIT-06. 지금 화면: 편집 없음. 배치만 `localStorage`의 `agent-workspace:layout:<taskId>`에 기억(`app/useGraphLayout.ts:6,26-50`).

### 4.1 되돌릴 수 있는 범위

| 대상 | 되돌리기 | 비고 |
| --- | --- | --- |
| 단계 추가·삭제, 순서 이동 | ○ | 조작 하나가 한 칸 |
| 연결 만들기·바꾸기·지우기 | ○ | 단계 삭제 때 자동으로 다시 이은 연결은 삭제와 한 칸 |
| 편집 상태의 카드 배치 | ○ | 한 번 끌어 놓기가 한 칸 |
| Inspector 설정 변경 | ○ | 글자 칸은 입력을 멈추거나 칸을 떠날 때 한 칸(글자마다 한 칸이 아님) |
| 보기 상태의 카드 배치, `배치 초기화` | × | 지금처럼 개인 배치 기억 |
| 필요한 자료 입력(실행 입력) | × | 실행 입력은 계획 정의가 아니다(FR-MGMT-02). 글자 칸 자체의 되돌리기(OS 기본)만 동작 |
| 편집본 버리기 | × | 확인 창으로 대신 막는다(4.4) |

- 기록은 **편집 상태에 있는 동안, 그 계획 안에서만** 쌓는다. 다른 화면으로 갔다 오거나 앱을 다시 열면 되돌리기 기록은 비고 편집본만 남는다(→ D7).
- 되돌리기 칸 수 한도는 정하지 않는다(구현 몫). 다만 한도에 닿아 오래된 칸이 빠질 때 알리지 않는다.

### 4.2 버튼과 단축키

- 편집 상태의 Canvas 도구줄 왼쪽에 `되돌리기`·`다시 하기` 아이콘 버튼(`.icon-button`)을 둔다. 할 것이 없으면 비활성. `aria-label`과 `title`에 단축키를 함께 적는다(예: 「되돌리기 (⌘Z)」 / 「되돌리기 (Ctrl+Z)」).
- 단축키는 8.2. 글자 칸에 포커스가 있으면 단축키는 그 칸의 글자 되돌리기로 쓰고 편집본 되돌리기는 하지 않는다.
- 되돌리거나 다시 하면 바뀐 카드를 선택해 화면 안으로 보이게 하고, 화면 낭독기에 「되돌림: ‘○○’ 단계 추가」 같은 한 줄을 알린다(`role="status"`).

### 4.3 자동 저장 시점과 저장 상태 표시

- 저장 시점: 되돌리기 한 칸이 생길 때마다(4.1의 단위). 따로 `저장` 버튼은 두지 않는다(기획: Auto Save 기본).
- 저장 위치는 #59대로 우선 이 컴퓨터(배치 기억과 같은 방식), KAN-21의 저장소가 준비되면 옮긴다. 화면 문구는 위치에 따라 바뀌지 않는다.
- 저장 상태는 Workflow 바의 계획 상태 배지 오른쪽에 작은 글자(`.subtle`)로 보인다. 편집 상태와 `편집본 있음`일 때만 보인다.

| 상태 | 문구 | 모양 |
| --- | --- | --- |
| 저장 중 | 저장 중… | `.subtle` |
| 저장됨 | 편집본 저장됨 · 14:32 | `.subtle` (시각은 지금 `formatTime` 형식) |
| 저장 실패 | 저장하지 못했습니다 | `.status.failed` 배지 + 4.5 |

- 저장 상태 글자는 `role="status"`로 두되, `저장 중…`↔`저장됨`은 화면 낭독기에 매번 읽히지 않게 한다(실패만 알림).

### 4.4 원본으로 돌아가기

- `편집본 버리기`(편집 상태의 도구줄 오른쪽 `.text-button`, 보기 상태의 안내 상자): 확인 창(`Dialog`) 「편집본을 버릴까요?」, 본문 「저장된 원본 계획으로 돌아갑니다. 이 작업은 되돌릴 수 없습니다.」, 버튼 `취소`·`편집본 버리기`. 기본 포커스는 `취소`.

### 4.5 저장 실패 때

- 편집 내용은 화면에 그대로 남는다(#59). 편집은 계속할 수 있다.
- 오류 상자(`.notice.error-notice`, `role="alert"`)를 Canvas 위에 한 번 띄운다: 「편집본을 이 컴퓨터에 저장하지 못했습니다. 편집 내용은 이 화면에 남아 있지만 앱을 닫으면 사라집니다. (원인)」, 버튼 `다시 저장`. 원인은 아는 경우만: 「저장 공간이 부족합니다」 등.
- 다음 저장이 성공하면 오류 상자를 닫고 상태를 `편집본 저장됨`으로 돌린다.
- 저장 실패 상태에서 다른 화면으로 가려 하면 확인 창 「저장하지 못한 편집이 있습니다」 → `머무르기`(기본)·`버리고 이동`.

---

## 5. Node Inspector (KAN-24)

기획: FR-EDIT-04, 04의 Work Step 항목(Name·Prompt·Execution·Model·Agent·Tools·HITL·Port·Output Persistence), NFR-UX-02. 지금 화면: `features/Workflow.tsx:412-461`(`StepDetail`), `:464-480`(`EdgeDetail`).

### 5.1 항목 구성과 순서

기본 보기(항상 보임):

| 순서 | 항목 | 지금 이름 | 읽기 전용(보기·실행 기록) | 수정(편집 상태) |
| --- | --- | --- | --- | --- |
| 1 | 라벨 | eyebrow `WORK STEP 01` | 그대로 | 그대로(자동) |
| 2 | 이름 | 제목 | 글자 | 한 줄 입력. 비우면 오류 「이름을 입력하세요.」 |
| 3 | 목적 | 목적 | 글자 | 여러 줄 입력 |
| 4 | 작업 지시 | 작업 지시 | 글자 | 여러 줄 입력. 비우면 오류 「작업 지시를 입력하세요.」 기획의 Prompt에 해당한다 |
| 5 | 받는 자료 | 받는 자료 | `IN · 포트` + 출처 | 출처 선택 목록(3.5) |
| 6 | 내보내는 자료 | 내보내는 자료 | `OUT · 포트` + 대상 | 읽기(연결은 받는 쪽에서 바꾼다) |
| 7 | 실행 설정 요약 | (없음) | 「Model Auto · Tool 없음」 한 줄 | 같은 줄. 누르면 8로 펼침 |

고급 설정(`details.advanced`로 접어 둠. 제목 「고급 설정」):

| 순서 | 항목 | 표시 |
| --- | --- | --- |
| 8 | Model | `Auto` 고정. 옆에 「지금은 Runtime 설정(.env)의 모델 하나로 실행합니다.」 선택 칸은 비활성 |
| 9 | Tool | `Auto`(도구 없음). 「지금은 텍스트 작업만 실행합니다. 웹 검색·외부 도구는 지원하지 않습니다.」 비활성 |
| 10 | 사람 확인(HITL) | 「없음」 비활성. 「실행 중 승인은 아직 지원하지 않습니다.」 |
| 11 | 결과 보존 | 최종 검토 단계만 「Artifact로 저장(answer.md)」, 나머지 「실행 기록에만 저장」. 읽기 |
| 12 | 단계 ID | `node.id`. 지금 맨 아래 안내 상자에 있던 것을 여기로 옮긴다 |

- Execution·Agent 항목은 이번에는 보이지 않는다. 지금 Runtime에 대응하는 값이 없어서다(기획과 다름, 10장).
- 비활성 칸은 `disabled`로 두고 이유 문구를 `aria-describedby`로 잇는다(P7).
- Model·Tool의 `Auto`는 기본 보기에서는 요약 한 줄로만, 고급 설정에서는 선택 칸 모양으로 보인다(→ D8).
- 단계 종류별 차이:
  - Input: 2(이름)만 수정, 3·4 대신 「업무 요청과 실행 전에 입력한 자료가 이 단계에서 Workflow로 들어갑니다.」(지금 문구), 내보내는 자료.
  - Output: 이름만 수정, 「마지막 검토를 통과한 결과가 이 단계에서 전달됩니다.」(지금 문구), 받는 자료.
  - 최종 검토: 2~4 수정 가능, 라벨 `REVIEW 0n`, 7에 「검토가 수정을 요청하면 최대 2번 자동으로 고칩니다」(Runtime 기본 `maxRevisions` 2: `src/execution/run.ts:23`, 앱 경로가 기본값을 씀: `src/task/session.ts:15`).

### 5.2 읽기 전용과 수정의 차이

| | 읽기 전용(보기 상태 · 실행 흐름) | 수정(편집 상태) |
| --- | --- | --- |
| 칸 모양 | 글자(지금 모양) | 입력 칸(`input`·`textarea`, 지금 필요한 자료 입력과 같은 모양) |
| 맨 아래 | 「저장된 계획은 읽기 전용입니다.」(보기) / 「실행 당시 계획입니다.」(실행 흐름) | `단계 삭제`(Input·Output·검토는 비활성) |
| 실행 흐름 추가 항목 | 상태 배지, `Attempts`(지금처럼) | 해당 없음 |

### 5.3 검증과 오류

- 칸을 떠날 때 검사한다. 오류는 칸 바로 아래 `.error-text`로 보이고 `aria-invalid`·`aria-describedby`로 잇는다.
- 길이 한도: 이름 80자, 목적 1,000자, 작업 지시 20,000자를 권장한다(앱 요청 한도 20,000자와 맞춤, `app/store.ts:9`). 한도에 닿으면 더 입력되지 않고 「n/한도」를 보인다(→ D9).
- 오류가 있는 단계는 카드 머리에 `!` 기호와 「확인 필요」 문구를 붙인다(6장의 상태 배지와 같은 모양 `.status.waiting_approval`). 7장 검사 목록에도 나온다.

### 5.4 Inspector 탭

- 지금 탭(`Preview`·`Step`·`Plan`, 실행 흐름은 `Activity`·`Artifacts`)을 유지한다.
- 편집 상태에서 `Preview` 탭에는 7장의 검사 목록을 맨 위에 둔다.

---

## 6. 실행 중 단계 상태 표시 (KAN-25)

기획: FR-RUN-02, FR-RUN-04, FR-ERR-01, NFR-UX-04, NFR-PERF-01·02. 상태 값: 계약 문서 4장, `task.run` 이벤트. 지금 화면: `features/Workflow.tsx:104-114,222-226`(진행 중 표시), `features/Run.tsx:26-38`(기록으로 계산), `components/ui.tsx:4-53`.

### 6.1 상태 값과 표시

화면 상태는 `task.run` 이벤트의 `status` 값 그대로를 키로 쓴다. `Pending`은 이벤트로 오지 않으므로 실행 시작 때 모든 Work Step을 `Pending`으로 둔다(계약 4.1·4.3).

| 이벤트 값 | 화면 문구 | 기호(아이콘) | 모양(지금 클래스) | 뜻 |
| --- | --- | --- | --- | --- |
| (시작, 이벤트 전) `Pending` | 대기 | ○ 빈 원 | `.status.pending` | 아직 차례가 오지 않음 |
| `Running` | 실행 중 | ◉ 회전하는 원 | `.status.running` | 지금 실행 중 |
| `Completed` | 완료 | ✓ 체크 | `.status.completed` | 끝남 |
| `Attention` | 확인 필요 | ! 경고 삼각형 | `.status.waiting_approval` | 사람이 봐야 함. 지금은 검토가 자동 수정 한도를 넘었을 때만 |
| `Failed` | 실패 | × 경고 삼각형 | `.status.failed` | 이 단계에서 실패 |
| `Skipped` | 건너뜀 | – 대시 | `.status.pending` + 흐린 카드 | 앞 단계의 실패·취소로 실행하지 않음 |
| `Cancelled` | 취소됨 | ⊘ 금지 표시 | `.status.cancelled` | 사용자가 멈췄거나 전체 제한 시간이 지나 이 단계에서 멈춤 |

- 기호 열은 기획(사용자 시나리오 3)의 `○ ◉ ✓ ! × –`를 따른다. 아이콘이 기호를 대신하지만 **문구는 항상 함께** 보인다(P4).
- `Failed`와 `Attention`은 지금 둘 다 경고 삼각형이다(`components/ui.tsx:44`). 색이 비슷한 계열이 아니므로 구분은 되지만, 기호를 맞추려면 `Failed`에 × 아이콘을 쓴다(구현 몫, 새 색은 만들지 않음).
- `Skipped`는 기획의 Blocked(선행 실패로 못 돈 단계)를 겸한다. 문구 「건너뜀」 아래 카드 요약 자리에 「앞 단계 ‘○○’이(가) 실패해서 실행하지 않았습니다.」를 적어 직접 실패와 구분한다(FR-ERR-01, → D10).
- `Cancelled`는 기획 화면 상태 6개에 없지만 따로 표시한다(계약 문서 열린 문제 1, → D11). Runtime은 사용자 취소와 전체 제한 시간 초과를 같은 신호로 다룬다(`src/execution/run.ts:158-163`의 `CANCELLED_OR_TIMEOUT`). 그래서 문구는 「취소됨」으로 하고, 실행 결과의 원인 줄은 지금처럼 `runErrorMessage`(TIMEOUT이면 제한 시간 문구, `domain/run.ts:41-49`)를 따른다.
- Input·Output 카드는 이벤트가 없다(`src/execution/run.ts:11`). 실행 중 Input은 `완료`, Output은 실행이 `completed`로 끝날 때 `완료`, 그 전에는 `대기`로 둔다. 지금 기록 계산 규칙(`features/Run.tsx:31-32`)과 같다.
- 지금 배지 문구와 달라지는 것: `pending` 「미실행」 → 실행 중 화면에서는 「대기」, `needs_review` 「검토 필요」 → 단계 상태로는 「확인 필요」. 실행 기록 목록의 실행 상태 문구(`needs_review` = 검토 필요)는 그대로 둔다(실행 단위와 단계 단위를 구분).

### 6.2 카드 위 표시

- 상태 배지는 지금 자리(카드 본문 아래, `components/Graph.tsx:96`)에 둔다.
- `Running` 카드: 테두리를 `--node-accent`로, 바깥 고리 `--node-ring`(지금 선택 표시와 같은 모양). 선택 표시와 겹치면 선택 표시를 우선한다. 회전 아이콘은 `prefers-reduced-motion`에서 멈추고(이미 동작), 문구 「실행 중」이 남는다.
- `Skipped` 카드: 카드 전체를 흐리게(지금 `button:disabled`의 투명도 규칙과 같은 정도). 문구는 흐리게 하지 않는다.
- 연결 애니메이션: 지금은 실행 중이면 모든 연결이 움직인다(`components/Graph.tsx:184`). 실행 중 상태가 오면 **지금 실행 중인 단계로 들어가는 연결만** 움직인다.
- Steps 목록의 각 줄 끝에도 같은 배지를 둔다(지금 실행 기록처럼, `components/Graph.tsx:208`).

### 6.3 현재 위치

- 그래프: `Running` 카드가 화면 밖이면 처음 한 번만 그 카드가 보이게 옮긴다. 사용자가 Canvas를 움직였으면 그 뒤로는 옮기지 않는다.
- Workflow 바 아래 진행 막대: 지금의 진행률 없는 막대(`.run-progress.indeterminate`)를 **완료 비율 막대**(`.run-progress`, 실행 흐름과 같은 것)로 바꾼다. 비율은 완료 Work Step / 전체 Work Step. `role="progressbar"`에 `aria-valuenow`·`aria-valuemax`와 `aria-valuetext` 「4단계 중 2단계 완료 · ‘초안 작성’ 실행 중」.
- Inspector `Preview`의 안내 상자(지금 「실행 중입니다. 단계별 진행은 실행이 끝난 뒤…」, `features/Workflow.tsx:222-226`)를 바꾼다: 「실행 중 · ‘초안 작성’(2/4)」 + 아래에 단계별 한 줄 목록(Activity와 같은 모양 `.activity-list`). 실행 중에도 다른 단계를 눌러 상세를 볼 수 있다(P6).
- 타이틀바의 「Workflow 실행 중」(`components/Titlebar.tsx:63-67`)은 그대로 둔다.

### 6.4 검토 뒤 자동 수정으로 같은 단계가 다시 도는 경우

총괄 결정(2026-12-17)과 `task.run` 이벤트 순서: 검토가 수정을 요청하면 검토 단계는 `Completed`를 받고, 작성 단계와 검토 단계에 `Running`이 다시 온다. 한도(기본 2번)를 넘을 때만 검토 단계가 `Attention`이다(`docs/ipc-contract.md`의 KAN-28 추가 절, `src/execution/run.ts:135-152`).

화면 표시:

1. 검토 단계가 `Completed`를 받은 직후 작성 단계에 `Running`이 다시 오면, 이것을 **자동 수정**으로 본다(같은 실행에서 이미 `Completed`였던 단계가 다시 `Running`).
2. 작성 단계 카드: 상태 「실행 중」 옆에 `수정 1/2` 배지(`.status.running` 모양, 기호 ↻)를 붙인다. 숫자는 이 실행에서 그 단계가 다시 돈 횟수 / 한도 2.
3. 검토 단계 카드: 「완료」 대신 「검토 완료 · 수정 요청」으로 적고(`.status.completed`), 작성 단계가 다시 끝나 검토가 다시 `Running`이 되면 「실행 중 · 재검토」로 바꾼다.
4. 그 단계들 뒤의 단계(Output)는 `대기`로 돌아간다.
5. Inspector 단계별 목록에 줄을 더한다: 「검토가 수정을 요청했습니다 · 자동 수정 1/2」.
6. 진행 막대는 다시 도는 단계를 미완료로 계산한다(막대가 뒤로 갈 수 있다). `aria-valuetext`에 「자동 수정 1/2」를 붙인다.
7. 한도를 넘어 `Attention`이 오면 검토 단계는 「확인 필요」, 실행은 지금처럼 `needs_review`로 끝나 실행 결과로 이동한다(6.6).

한도 숫자 2는 앱이 Runtime 기본값을 쓰고 있다는 전제다. 앱이 한도를 바꾸게 되면 숫자도 그 값을 따른다.

### 6.5 이전 실행의 이벤트 거르기

- `task.run` 이벤트에는 `runId`가 있다(PR #67). 화면은 지금 실행 중인 요청의 `runId`가 아닌 이벤트를 버린다. 첫 이벤트의 `runId`를 이 실행의 ID로 잡는다.
- 이벤트가 끊기거나 늦게 와도 실행 결과 응답이 오면 응답의 기록을 기준으로 다시 그린다(지금의 `nodeStatuses`와 같은 결과).

### 6.6 실행이 끝났을 때

- 지금처럼 같은 Workflow 화면에 있으면 실행 결과(`/runs/<taskId>/<runId>`)로 이동하고, 다른 화면이면 토스트로 알린다(`app/store.ts:147-156`). #62 완료 조건 「실행이 끝나면 지금의 결과 화면으로 이어진다」와 같다.
- 이동 전에 마지막 상태를 그래프에서 볼 수 있도록 하지는 않는다(→ D12).

### 6.7 실행 중지

- 실행 중 Workflow 바의 `실행 중` 버튼 옆에 `중지`(`.button.secondary`)를 둔다. 누르면 확인 창 「실행을 중지할까요?」 「끝난 단계의 결과는 실행 기록에 남습니다. 지금 실행 중인 단계는 취소됩니다.」 → `계속 실행`(기본 포커스)·`중지`.
- 중지를 보낸 뒤 응답이 오기 전에는 버튼이 「중지하는 중…」(비활성). 마지막 단계와 겹치면 `완료`로 끝날 수 있다(계약 3.7).
- 앱에는 아직 취소 통로가 없다. 이 버튼은 취소 통로가 들어오는 작업(KAN-20 이후)에서 연결한다. 그 전에는 버튼을 두지 않는다.

---

## 7. 승인 화면과 오류·재시도 화면의 변경

### 7.1 실행 전 확인 창 (`features/Workflow.tsx:285-337`)

기획: FR-VAL-01, FR-VAL-02, FR-HITL-01. 지금 구성은 유지하고 다음만 바꾼다.

| 변경 | 내용 |
| --- | --- |
| 편집본이 있을 때 | 확인 항목 맨 위에 `.issue` 줄, 꼬리표 「계획」 「저장된 원본 계획으로 실행합니다. 편집본은 반영되지 않습니다.」(→ D2) |
| 편집본 검사 | 편집 상태에서 `실행`을 누르면 확인 창 대신 「편집본은 아직 실행할 수 없습니다. 편집을 마치고 원본으로 실행하거나, 편집본 실행이 들어올 때까지 기다려 주세요.」를 Inspector 아래 줄에 보인다(편집본 실행은 범위 밖) |
| 자동 수정 안내 | 확인 창 판정 아래 한 줄: 「최종 검토가 수정을 요청하면 최대 2번 자동으로 고친 뒤 결과를 보여 줍니다.」 Live 모드면 「자동 수정마다 API를 추가로 호출합니다.」를 붙인다 |

편집 상태의 검사 목록(5.4)은 실행 전 확인 창의 `.issue` 줄 모양을 그대로 쓴다: 앞 꼬리표 「오류」(`.issue.error`) / 「경고」(`.issue`), 본문은 3.6 문구, 누르면 해당 카드나 연결을 선택한다(FR-VAL-01 「문제 위치」).

### 7.2 실행 중 사람 확인

- 지금 앱 실행 경로에는 실행 중 승인 대기가 없다. `Attention`은 「검토가 한도를 넘음」 하나뿐이고 실행은 그 자리에서 끝난다. 실행 중 승인 창(FR-HITL-01)은 이번에 그리지 않는다.
- 나중에 승인 대기가 들어오면 같은 `확인 필요` 상태를 쓰고, Inspector의 개입 상자(`.intervention`)에 행동·영향·`승인`·`거부`를 둔다(자리만 정함).

### 7.3 오류·재시도

기획: FR-ERR-01, FR-ERR-02, FR-RESULT-06, NFR-UX-05. 지금 화면: 실행 흐름의 `.intervention.error`(`features/Run.tsx:316-324`), Workflow의 「실행하지 못했습니다.」(`features/Workflow.tsx:227-231`).

| 경우 | 화면 |
| --- | --- |
| 실행 중 단계 실패 | 실패 카드 「실패」, 뒤 카드 「건너뜀」(6.1). Inspector 안내 상자를 오류 상자(`.notice.error-notice`, `role="alert"`)로 바꾸고 「‘○○’ 단계에서 실패했습니다.」 한 줄. 원인은 응답이 온 뒤 실행 결과에서 |
| 실행 결과(실패) | 지금 `intervention.error`를 유지하고 제목 아래 「실패한 단계: ‘○○’ · 건너뛴 단계 n개」를 더한다. 「완료된 단계의 결과는 보존됩니다.」(지금 문구) 유지 |
| 다시 시도 | 지금은 결과 화면의 `계획에서 새로 실행`(새 실행, `features/Run.tsx:220-229`)이 유일한 재시도다. 이 버튼을 실패·취소 실행에서는 오류 상자 안에도 둔다: `다시 실행`. 「처음부터 다시 실행합니다. 기존 실행 기록은 그대로 남습니다.」 |
| 이 단계부터 다시 | 기획(This step · From this step · Entire workflow)의 단계 단위 재시도는 앱 경로에 아직 없다. 버튼을 두지 않는다 |
| 실행 시작 전 실패(응답에 실행 ID 없음) | 지금처럼 Workflow 화면 「실행하지 못했습니다.」 유지 |

---

## 8. 키보드와 접근성 · macOS와 Windows

기획: FR-EDIT-02(기본 편집 단축키), NFR-UX-04·05, NFR-COMP-01, 05의 UI Platform Adapter(Window Chrome·Shortcut·Menu). 지금 화면: 포커스 표시 `styles.css:73-77`, 입력 포커스 `:89-94`, 화면 이동 시 제목으로 포커스(`app/App.tsx:88-95`), Dialog의 Esc·포커스 복귀(`components/ui.tsx:63-105`), 사이드바 Esc(`components/Sidebar.tsx:65-70`), 모드 선택 화살표(`components/ModePicker.tsx:76-120`).

### 8.1 키보드 조작

| 조작 | 키 | 범위 |
| --- | --- | --- |
| 카드·연결 사이 이동 | `Tab` / `Shift+Tab` | Canvas. 카드 순서는 실행 순서 |
| 선택 | `Enter` / `Space` | 카드·연결·Steps 줄 |
| 선택 해제 | `Esc` | Canvas. 창이 열려 있으면 창 닫기가 먼저 |
| 삭제 | `Delete` / `Backspace` | 편집 상태, 선택한 카드·연결. 글자 칸 안에서는 글자 지우기 |
| 순서 이동 | `Alt+↑` / `Alt+↓` | 편집 상태, Steps 줄 |
| 되돌리기 · 다시 하기 | 8.2 | 편집 상태, 글자 칸 밖 |
| 보기 전환 | 지금 `Canvas`/`Steps` 버튼 | 키보드 사용자는 Steps 목록에서 모든 편집을 할 수 있어야 한다(마우스 끌기의 대체 경로) |

- Canvas의 끌기(카드 이동, 포트 연결)는 키보드 대체 경로가 반드시 있어야 한다: 순서는 Steps 목록, 연결은 Inspector `받는 자료`.

### 8.2 단축키의 OS 차이

| 동작 | macOS | Windows |
| --- | --- | --- |
| 되돌리기 | `⌘Z` | `Ctrl+Z` |
| 다시 하기 | `⇧⌘Z` | `Ctrl+Y`, `Ctrl+Shift+Z` 둘 다(→ D13) |
| 삭제 | `Delete`(⌫), `fn+Delete` | `Delete`, `Backspace` |
| 순서 이동 | `⌥↑`/`⌥↓` | `Alt+↑`/`Alt+↓` |

- 버튼의 `title`·`aria-label`에 적는 단축키 표기도 OS를 따른다(macOS는 기호, Windows는 `Ctrl+`). OS 판별은 지금 `platform/desktop.ts`처럼 `platform/` 안에 둔다.
- 한글 입력 중(조합 중)에는 단축키와 `Enter` 처리를 하지 않는다. 지금 업무 입력창의 규칙(`components/TaskComposer.tsx:66-71`, `isComposing`·keyCode 229)과 같다.

### 8.3 접근성 기준

| 항목 | 기준 |
| --- | --- |
| 상태 | 문구 + 아이콘. 색만으로 구분하지 않는다(P4). 카드의 접근 이름에 상태를 넣는다: 「WORK STEP 02 초안 작성, 실행 중」 |
| 실시간 알림 | 단계 상태가 바뀔 때마다 읽지 않는다. `role="status"` 한 곳에서 「‘○○’ 완료」「‘○○’ 실패」「자동 수정 1/2」처럼 단계가 끝나거나 멈출 때만 알린다. 실패·확인 필요는 `role="alert"` |
| 포커스 | 편집으로 생긴 카드·지운 카드 다음 카드로 포커스를 옮긴다. 창이 닫히면 연 버튼으로 돌아간다(지금 Dialog 동작) |
| 탭 | Inspector 탭(`Preview`·`Step`·`Plan`, `Activity`·`Artifacts`)은 탭 역할(`role="tab"`·`aria-selected`)과 화살표 이동을 갖춘다. 지금은 일반 버튼이다(`features/Workflow.tsx:168-194`, 이슈 초안 대상) |
| 움직임 | `prefers-reduced-motion`에서 회전·연결 애니메이션·자동 화면 이동을 멈춘다. 지금 전역 규칙(`styles.css:2594-2601`)이 애니메이션은 멈추지만 그래프 화면 이동은 별도로 끈다 |
| 대비 | 본문 글자 4.5:1, 상태 배지·포커스 표시 3:1 이상. 지금 일부 배지가 못 미친다(계산값, 11장 이슈 초안) |
| 입력 오류 | `aria-invalid`와 오류 문구 연결(5.3). 지금 Settings 오류 연결 방식과 같다 |

### 8.4 macOS와 Windows에서 달라지는 부분

| 항목 | macOS | Windows | 지금 코드 |
| --- | --- | --- | --- |
| 창 버튼 | AppKit 신호등을 앱 타이틀바 안에 둠(`native-titlebar-space`) | 웹으로 그린 닫기·최소화·확대 버튼(`WindowControls`) | `components/Titlebar.tsx:25-35`, `components/WindowControls.tsx`, `platform/desktop.ts:5` |
| 단축키 표기 | ⌘ ⇧ ⌥ 기호 | Ctrl+ Shift+ Alt+ | 8.2 |
| 다시 하기 | ⇧⌘Z | Ctrl+Y / Ctrl+Shift+Z | 8.2 |
| 삭제 키 | 키보드의 Delete는 뒤로 지우기(⌫) | Delete와 Backspace가 따로 있음 | 둘 다 받는다 |
| 확대 버튼의 전체 화면 | Option 클릭 | 해당 없음(지금 `title`에 Option 클릭이 적혀 있음) | `components/WindowControls.tsx:40` — Windows에서 문구 확인 필요(11장) |
| 글꼴 | `-apple-system` 계열 | `Segoe UI` | `styles.css:2-8` |
| 저장 실패 원인 | 디스크 부족 등 OS 문구를 그대로 쓰지 않고 4.5 문구로 | 같음 | — |

실제 창에서의 확인은 총괄과 Windows 검수 담당(KAN-26)이 한다. 실기 확인 항목은 이 명세가 병합된 뒤 체크리스트로 따로 만든다.

---

## 9. 총괄이 정할 것

| # | 질문 | 선택지 | 권장안 · 이유 |
| --- | --- | --- | --- |
| D1 | 편집에 어떻게 들어가나 | A. `편집` 버튼으로 편집 상태에 들어감 · B. 미리보기에서 바로 편집(항상 편집 가능) | **A.** 지금 「저장된 계획은 읽기 전용」 약속과 실행 승인 흐름을 지키고, 편집본이 원본과 다르다는 것을 화면이 분명히 보일 수 있다 |
| D2 | 편집본이 있을 때 `실행`은 | A. 원본으로 실행하고 확인 창에 알림 · B. 편집본이 있으면 실행을 막음 | **A.** 편집본 실행은 #58 범위 밖이라 B로 하면 편집만 해도 실행이 막힌다. 확인 창과 안내 상자로 원본 실행임을 알린다 |
| D3 | 추가·삭제할 수 있는 단계 종류 | A. Work Step만(Input·Output·검토 고정) · B. #58 초안대로 Input·Work Step·Output 모두 | **A.** Runtime 검사가 Input·Output·최종 검토를 정확히 하나씩 요구한다(`src/generator/validate.ts:27,112,128`). B면 만들 수 있지만 실행할 수 없는 계획이 생긴다. #58 완료 조건을 고쳐야 한다 |
| D4 | 단계 삭제에 확인 창을 띄우나 | A. 띄우지 않고 되돌리기 토스트 · B. 매번 확인 창 | **A.** 되돌리기가 있으므로 확인 창은 반복 작업만 늘린다. 되돌릴 수 없는 `편집본 버리기`에만 확인 창 |
| D5 | 편집 상태의 카드 배치를 편집본에 넣나 | A. 넣고 되돌리기 대상 · B. 지금처럼 개인 배치로만 | **A.** FR-EDIT-02가 「이동」을 편집으로 본다. 보기 상태의 배치는 지금처럼 개인 기억으로 둔다 |
| D6 | 분기·합류 연결을 지금 허용하나 | A. 편집은 허용, 경고로 실행 막음 · B. KAN-29 전까지 연결 자체를 막음 | **A.** 편집본은 어차피 지금 실행하지 않고, KAN-29가 들어올 때 편집 규칙을 다시 바꾸지 않아도 된다. 경고 문구로 「지금은 실행할 수 없음」을 알린다 |
| D7 | 되돌리기 기록을 앱을 다시 열어도 남기나 | A. 편집 상태 동안만 · B. 편집본과 함께 저장 | **A.** 편집본 자체는 자동 저장되므로 잃는 것은 기록뿐이다. B는 저장 크기와 복원 규칙이 커진다 |
| D8 | Model·Tool `Auto`를 어디에 보이나 | A. 기본 보기 요약 한 줄 + 고급 설정에서 비활성 칸 · B. 고급 설정에만 · C. 지원 전까지 숨김 | **A.** FR-EDIT-04의 「Auto 기본」을 보여 주되 고를 수 없음을 알린다(P7). C는 기획의 Progressive Control이 화면에 드러나지 않는다 |
| D9 | Inspector 글자 길이 한도 | 이름 80 · 목적 1,000 · 작업 지시 20,000자(권장값) / 다른 값 | **권장값.** Runtime 계획 스키마에 단계 글자 한도가 따로 있는지 확인하지 못했다. 정해지면 그 값을 따른다 |
| D10 | 선행 실패로 못 돈 단계 | A. `Skipped` 하나로 「건너뜀」 + 원인 한 줄 · B. Runtime에 `Blocked` 상태를 더해 따로 표시 | **A.** 계약을 바꾸지 않고 FR-ERR-01의 구분(직접 실패와 다르게)을 문구로 지킨다. 조건부 건너뜀이 생기는 KAN-29에서 B를 다시 본다(계약 열린 문제 2) |
| D11 | `Cancelled` 표시 | A. 따로 「취소됨」 · B. `Failed`로 묶음 · C. `Skipped`로 묶음 | **A.** 사용자가 멈춘 것과 실패를 구분해야 다음 행동(다시 실행)이 분명하다. 브리프의 상태 목록에도 「취소됨」이 있다(계약 열린 문제 1) |
| D12 | 실행이 끝나면 | A. 지금처럼 바로 실행 결과로 이동 · B. 그래프에 최종 상태를 보인 채 머물고 `결과 보기` 버튼 | **A.** #62 완료 조건과 지금 동작이 같다. 최종 상태는 실행 흐름(`실행 흐름 보기`)에서 그대로 볼 수 있다 |
| D13 | Windows의 다시 하기 | A. `Ctrl+Y`와 `Ctrl+Shift+Z` 둘 다 · B. `Ctrl+Y`만 | **A.** Windows 앱에서 둘 다 흔히 쓴다. 충돌하는 다른 단축키가 없다 |

---

## 10. 기획과 다르게 정한 것

| 항목 | 기획 | 이 명세 | 이유 |
| --- | --- | --- | --- |
| 단계 상태 이름 | Pending · Running · Completed · Attention · Failed · Skipped (FR-RUN-02) | 대기 · 실행 중 · 완료 · 확인 필요 · 실패 · 건너뜀 · **취소됨** | Runtime 이벤트에 `Cancelled`가 있다(계약 4.1). 화면 문구는 한글로 쓴다(지금 배지 문구와 같은 방식) |
| 선행 실패 단계 | `BLOCKED`로 직접 실패와 따로 처리(FR-ERR-01, 05 NodeRun State) | `Skipped` + 원인 한 줄 | Runtime에 `Blocked`가 없다(계약 9장). 계약을 바꾸지 않는 범위에서 구분을 문구로 지킴(D10) |
| Attention의 뜻 | 승인 대기 등 사람 개입 | 지금은 검토가 자동 수정 한도를 넘은 경우만 | 앱 실행 경로에 실행 중 승인이 없다. `task.run`의 `Attention`은 `needs_review`일 때만(PR #67) |
| 추가할 수 있는 Node | Input · Work Step · Output | Work Step만. Input·Output·최종 검토는 하나씩 고정 | Runtime 계획 검사(`src/generator/validate.ts:27,112,128`). D3 |
| 연결 구조 | 순차 · Fan-out · Fan-in · 병렬(FR-EDIT-01, FR-RUN-03) | 편집은 셋 다, 실행은 순차만(경고로 막음) | Runtime이 순차 실행만 한다(`src/generator/validate.ts:109`, 계약 9장). KAN-29 뒤 연다. D6 |
| Work Step 설정 항목 | Name · Prompt · Execution · Model · Agent · Tools · HITL · Port · Output Persistence | Name · 목적 · 작업 지시(=Prompt) · 받는/내보내는 자료 · 고급(Model · Tool · 사람 확인 · 결과 보존). Execution · Agent는 보이지 않음 | 지금 계획 형식에 목적(`purpose`)과 작업 지시(`instructions`)가 따로 있다(`domain/workspace.ts:15`). Execution · Agent에 대응하는 Runtime 값이 없다 |
| Model · Tool | Auto 기본, Manual · Advanced 노출(FR-EDIT-04) | Auto만 보이고 고를 수 없음 | 모델은 Runtime `.env` 하나, 도구는 지원하지 않음(`domain/run.ts:19`, 실행 방식 문구 `features/Workflow.tsx:240-243`). P7 |
| 재시도 범위 | This step · From this step · Entire workflow(FR-ERR-02) | 처음부터 다시 실행만 | 앱 경로에 단계 단위 재실행이 없다. 기획도 「초기 UI는 단순 Retry 우선」 |
| Pause · Stop · Resume | 셋 다(FR-ERR-04) | 중지만, 취소 통로가 들어온 뒤 | 일시 정지는 Runtime에 없다(계약 9장). 앱에 취소 통로가 아직 없다 |
| 실행 중 승인 | 위험 작업 실행 전 Approval(FR-HITL-01) | 이번에 그리지 않음, 자리만 | 앱 경로에 실행 중 승인 대기가 없다. 실행 전 확인 창은 지금처럼 모든 실행에 띄운다(status.md 최신 UX 결정: 「실행은 항상 실행 전 확인 창에서 승인」. 기획 FR-VAL-02의 「모든 실행에 Confirm을 강제하지 않는다」와 다르며 기존 결정을 따름) |
| 자연어 편집 · AI 변경 Preview | FR-EDIT-03 · 05 | 범위 밖 | #58~#60 범위에 없다 |
| 기획 문서 이름 | 브리프의 「04. Core UX」 | 01. Product의 「사용자 시나리오 · 전체 Core UX Flow」 | GitBook에 「04. Core UX」 장이 없고 04는 Workflow & Knowledge다. Core UX Flow는 사용자 시나리오 안에 있다 |

---

## 11. 코드와 기준이 다른 것 (명세를 코드에 맞추지 않음)

아래는 코드를 읽거나 색 값을 계산해 찾은 것이고 실제 창에서 확인한 것이 아니다. 고칠지는 이슈로 따로 정한다.

| # | 내용 | 위치 |
| --- | --- | --- |
| C1 | 상태 배지 글자 대비가 4.5:1에 못 미친다(계산값): `.status.pending` 2.41, `.status.waiting_approval` 2.61, `.status.running` 3.36, `.status.failed`·`.cancelled` 3.45, `.status.completed` 3.52. 글자 크기 9px(카드 안 8px) | `styles.css:1721-1754`, `:1391-1394`, `:2877-2879` |
| C2 | 포커스 표시 색 `#9e9482`의 바탕 대비가 3:1에 못 미친다(계산값): `--shell` 위 2.84, `--canvas` 위 2.70. 같은 값의 변수 `--focus`가 있는데 규칙은 값을 직접 쓴다 | `styles.css:25,73-77` |
| C3 | `.desktop-report`가 정의되지 않은 변수 `--bg`를 쓴다 | `styles.css:2608` |
| C4 | Inspector 탭이 탭 역할 없이 일반 버튼이다(`aria-selected`·화살표 이동 없음). 실행 흐름의 `Activity` 탭은 단계를 골라도 활성으로 남는다 | `features/Workflow.tsx:168-194`, `features/Run.tsx:295-313` |
| C5 | 확대 버튼 `title`에 「Option 클릭: 전체 화면」이 OS 구분 없이 적혀 있다(Windows에는 Option 키가 없다) | `components/WindowControls.tsx:40` |
| C6 | 실행 중 모든 연결이 움직인다(`animated: running`). 상태가 오면 실행 중 단계로 가는 연결만 움직이는 것이 이 명세 기준(6.2) | `components/Graph.tsx:184` |
| C7 | 단계 상태 계산이 이벤트 값과 다른 이름(`needs_revision`·`needs_review`)을 쓴다. KAN-25에서 6.1의 값으로 맞춘다 | `features/Run.tsx:26-38`, `components/ui.tsx:4-34` |

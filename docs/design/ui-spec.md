# UI 설계 명세: Workflow 편집 · Node Inspector · 실행 상태 화면

- Jira: KAN-31 · GitHub: #70
- 따르는 구현 작업: KAN-22(#58 Graph 편집), KAN-23(#59 되돌리기·자동 저장), KAN-24(#60 Node Inspector), KAN-25(#62 실행 중 단계 상태 표시). 구현은 프런트 담당이 맡는다.
- 기준: 기획(GitBook) 01. Product의 「사용자 시나리오」, 03. Requirements(FR-EDIT·FR-RUN·FR-ERR·NFR-UX), 04. Workflow & Knowledge의 「Workflow 설계」, 05. System Design의 「실행 상태」. 2026-12-17에 읽은 내용이다.
- 상태 값 기준: Runtime 계약 문서 `docs/architecture/runtime-sidecar-contract.md`(PR #66, 병합 전)의 4장과 `task.run` 단계 이벤트(PR #67, 병합 전: `packages/agent-runtime/docs/ipc-contract.md`의 「앱 계획 실행 task.run」, `src/execution/run.ts`의 `StepStatus`).
- 색·크기는 `apps/desktop/src/styles.css`에 있는 CSS 변수와 클래스 이름으로만 가리킨다. 새 값은 정하지 않는다.
- 추가(KAN-59, #111): 이어하기 표시. 5.1의 건너뜀 원인 규칙을 이벤트 `reason`에 맞게 고치고, [5.5](#55-이어한-실행의-표시-kan-59), 8장 D6~D11(2026-12-18 확정), 10장 C8~C10, 11장 이어하기 행을 더했다. 따르는 구현 작업: KAN-53(#102 재사용됨·부분 결과·중단됨 표시). 이 추가분의 파일 위치는 `develop` f65a704 기준이고, 계약은 `docs/architecture/runtime-sidecar-contract.md`(병합됨) 2.4·3.10·3.11·4.4다.

**범위: UI만.** 이 문서는 화면에 보이는 것만 정한다: 구성과 배치, 모양(지금 있는 변수·클래스), 상태 표시, 문구. 조작 방식, 화면 흐름, 저장·되돌리기 규칙, 연결 규칙, 단축키 동작 같은 UX는 이번에 정하지 않는다(총괄 결정 2026-12-17). 정하지 않은 항목은 [11장](#11-보류한-ux-항목)에 모았다. 컴포넌트를 어떻게 나눌지 같은 내부 구현도 정하지 않는다.

총괄이 결정한 UI 항목 11개는 [8장](#8-결정된-것)에 모았다(D1~D5 2026-12-17, D6~D11 2026-12-18 확정). 본문에는 확정된 내용을 적고 `(D번호)`로 표시했다.

화면 파일 위치는 `apps/desktop/src/` 기준 상대 경로이고 줄 번호는 `develop`(3b24067) 기준이다. Runtime 파일은 `packages/agent-runtime/` 아래이고, `src/execution/run.ts`와 `docs/ipc-contract.md`는 PR #67 브랜치(`feat/KAN-28-sidecar-task-run`, 5cc1807) 기준이다.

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


## 2. 공통 원칙 (UI)

| # | 원칙 | 기획 |
| --- | --- | --- |
| P1 | 미리보기·편집·실행 중·실행 기록이 **같은 카드 모양**을 쓴다. 실행 상태는 같은 그래프 카드 위에 겹쳐 보인다 | 사용자 시나리오 3, FR-RUN-02 |
| P2 | 기본 보기에는 이름·목적·상태만 보인다. Model·Tool 같은 설정은 접어 둔다 | FR-EDIT-04, NFR-UX-02 |
| P3 | 상태는 색만으로 구분하지 않는다. 항상 **문구 + 아이콘**을 함께 쓴다 | NFR-UX-04, #62 완료 조건 |
| P4 | 지금 Runtime이 못 하는 설정은 숨기지 않고 비활성 모양으로 보이며 이유 문구를 붙인다 | #60 완료 조건 |
| P5 | 새 색·크기를 만들지 않는다. 지금 있는 변수(`--node-*`, `--line` 등)와 클래스(`.status.*`, `.notice`, `.issue` 등)를 다시 쓴다 | status.md 최신 UX 결정(프로토타입 기준) |

---

## 3. 편집 상태 화면 (KAN-22 · KAN-23)

기획: FR-EDIT-01·02·06. 지금 화면: `features/Workflow.tsx`, `components/Graph.tsx`. 편집 상태에 어떻게 들어가고 나오는지, 무엇을 어떻게 조작하는지는 UX라서 정하지 않는다(11장). 여기서는 편집 상태일 때 **화면이 어떻게 보이는지**만 정한다.

### 3.1 편집 상태 표시

그래프 위에 따로 띠(배너)를 두지 않고, 지금 있는 머리 글자(eyebrow)·버튼·설명 문구를 바꿔 편집 상태를 보인다(D5 확정).

| 자리 | 보기 상태(지금) | 편집 상태 |
| --- | --- | --- |
| Workflow 바 eyebrow | `WORKFLOW PREVIEW · DEMO` | `WORKFLOW 편집본 · DEMO` (D5) |
| Workflow 바 버튼 | `실행`(`.button.primary`) | `실행` 왼쪽에 `편집 마치기`(`.button.secondary`). 보기 상태에서는 같은 자리에 `편집` |
| 계획 상태 배지 오른쪽 | 없음 | 저장 상태 글자(3.4) |
| Canvas 아래 설명 | 「N단계 · N개 연결 · 드래그로 배치 조정 · 저장된 계획은 바뀌지 않습니다」 | 「N단계 · N개 연결 · 편집본 · 저장된 원본 계획과 실행 기록은 바뀌지 않습니다」 |

- 편집본이 있는데 보기 상태일 때: eyebrow 끝에 `· 편집본 있음`, Inspector `Preview` 맨 위에 안내 상자(`.notice.small`) 「이 계획에는 편집본이 있습니다.」와 `.text-button` 두 개 `편집본 열기`·`편집본 버리기`.
- `편집` 버튼을 쓸 수 없을 때는 비활성 모양(`button:disabled`)이고 이유 문구를 Inspector 아래 줄(`.inspector-footer` 안 `.subtle`)에 적는다. 문장 형식은 지금 실행 불가 문구(`features/Workflow.tsx:81-87`)를 따른다: 「실행 중에는 편집할 수 없습니다.」 / 「○○ 상태의 계획은 편집할 수 없습니다.」
- 실행 흐름 화면(`features/Run.tsx`)에는 편집 버튼이 없다.

### 3.2 Canvas 도구줄 배치(편집 상태)

지금 도구줄(`features/Workflow.tsx:118-140`)의 왼쪽 `Canvas`/`Steps` 전환은 그대로 두고, 그 오른쪽과 도구줄 오른쪽에 다음을 둔다.

| 자리 | 요소 | 모양 |
| --- | --- | --- |
| 왼쪽, 보기 전환 다음 | `되돌리기` · `다시 하기` | 아이콘 버튼(`.icon-button`). 할 것이 없으면 비활성 모양. 접근 이름과 `title`에 단축키 표기(7.2) |
| 왼쪽, 그다음 | `단계 추가` | `.text-button`, 더하기 아이콘 |
| 오른쪽 | `배치 초기화` · `편집본 버리기` · `패널 접기` | `.text-button`. `편집본 버리기`는 위험 동작 모양 `.text-button.danger`(`styles.css:1059-1068`, 지금은 쓰는 화면이 없음) |

### 3.3 카드 · 포트 · 연결의 모양

| 요소 | 모양 |
| --- | --- |
| 새로 추가된 Work Step 카드 | 지금 Work Step 카드와 같음(`.graph-step`, 보라 `--node-accent` 등). 이름 자리 기본 문구 「새 작업 단계」, 요약 자리는 비어 있으면 `.subtle` 「목적을 입력하세요」 |
| 라벨 번호 | 지금 규칙(`components/Graph.tsx:52-57`)대로 `WORK STEP 0n`, `REVIEW 0n` |
| 연결을 끄는 동안 이을 수 있는 포트 | 포트 테두리 `--node-accent` 유지, 카드에 `--node-ring` 고리 |
| 이을 수 없는 포트 | 흐리게(`button:disabled`와 같은 투명도 0.45) |
| 연결 사이 추가 버튼 | 선택한 연결 가운데에 작은 원형 `+` 아이콘 버튼(`.icon-button` 모양) |
| 선택한 연결 | 지금과 같음(진하게, `components/Graph.tsx:170-189`) |

### 3.4 저장 상태 표시

자동 저장 자체의 규칙(언제 저장하는지, 무엇이 되돌려지는지)은 11장. 저장 상태를 **보이는 방식**만 정한다.

| 상태 | 문구 | 모양 |
| --- | --- | --- |
| 저장 중 | 저장 중… | `.subtle` |
| 저장됨 | 편집본 저장됨 · 14:32 | `.subtle`, 시각은 지금 `formatTime` 형식 |
| 저장 실패 | 저장하지 못했습니다 | `.status.failed` 배지 |

- 저장 실패 때 Canvas 위 오류 상자(`.notice.error-notice`): 「편집본을 이 컴퓨터에 저장하지 못했습니다. 편집 내용은 이 화면에 남아 있지만 앱을 닫으면 사라집니다.」 + `다시 저장`(`.button.secondary`). 원인을 알면 한 줄 더: 「저장 공간이 부족합니다.」
- `편집본 버리기` 확인 창(`Dialog`): 제목 「편집본을 버릴까요?」, 본문 「저장된 원본 계획으로 돌아갑니다. 이 작업은 되돌릴 수 없습니다.」, 버튼 `취소`(`.button.secondary`)·`편집본 버리기`(`.button.primary`). 버튼 줄은 지금 확인 창처럼 오른쪽 정렬(`.actions.end`).

### 3.5 문제 표시

어떤 연결·설정이 문제인지 판단하는 규칙은 11장. 문제가 있을 때 **어떻게 보이는지**만 정한다.

| 자리 | 모양 |
| --- | --- |
| 문제 있는 카드 | 상태 배지 자리에 `.status.waiting_approval` 「확인 필요」(경고 아이콘) |
| 검사 목록 | 편집 상태의 Inspector `Preview` 맨 위. 줄 모양은 실행 전 확인 창과 같은 `.issue`, 앞 꼬리표 「오류」(`.issue.error`) / 「경고」(`.issue`). 본문에 단계 이름을 「‘○○’」로 넣는다 |
| 조작이 막혔을 때 안내 | 토스트(`.toast`) 한 줄. 지금 토스트처럼 닫기 버튼 |

### 3.6 빈 상태 화면

| 경우 | 화면 |
| --- | --- |
| 그래프가 없는 계획 | 지금 그대로: `Empty` 「그래프가 없는 계획입니다」 + 「○○ 상태로 저장되었습니다. 오른쪽 패널에서 계획 본문을 확인하세요.」(`features/Workflow.tsx:151-155`). `편집` 버튼은 비활성 |
| 편집본에 작업 단계가 없음(Input·최종 검토·Output만) | Canvas 가운데 빈 자리에 `.notice.small` 「작업 단계가 없습니다. `단계 추가`로 작업을 넣으세요.」 |

---

## 4. Node Inspector 화면 (KAN-24)

기획: FR-EDIT-04, 04의 Work Step 항목, NFR-UX-02. 지금 화면: `features/Workflow.tsx:412-461`(`StepDetail`), `:464-480`(`EdgeDetail`).

### 4.1 항목 구성과 순서

기본 보기(항상 보임):

| 순서 | 항목 | 읽기 전용 모양(보기 · 실행 기록) | 수정 모양(편집 상태) |
| --- | --- | --- | --- |
| 1 | 라벨 | eyebrow `WORK STEP 01`(지금) | 같음 |
| 2 | 이름 | 제목 `h2`(지금) | 한 줄 입력 칸(`input`) |
| 3 | 목적 | `h3` 「목적」 + 글자(지금) | 여러 줄 입력 칸(`textarea`) |
| 4 | 작업 지시 | `h3` 「작업 지시」 + 글자(지금) | 여러 줄 입력 칸 |
| 5 | 받는 자료 | `IN · 포트` + 「○○의 포트」(지금 `.port-field`) | 같은 줄 + 출처 선택 칸(`select`) |
| 6 | 내보내는 자료 | `OUT · 포트` + 「→ ○○」(지금) | 같음(읽기) |
| 7 | 실행 설정 요약 | 「Model Auto · Tool 없음」 한 줄(`.subtle`) | 같음 |

고급 설정(지금 실행 전 확인 창에 쓰는 접기 모양 `details.advanced`, 제목 「고급 설정」, 처음엔 접힘):

| 순서 | 항목 | 표시 |
| --- | --- | --- |
| 8 | Model | 비활성 선택 칸 `Auto`. 아래 `.subtle` 「지금은 Runtime 설정(.env)의 모델 하나로 실행합니다.」 |
| 9 | Tool | 비활성 선택 칸 `Auto(도구 없음)`. 「지금은 텍스트 작업만 실행합니다. 웹 검색·외부 도구는 지원하지 않습니다.」 |
| 10 | 사람 확인 | 비활성 선택 칸 「없음」. 「실행 중 승인은 아직 지원하지 않습니다.」 |
| 11 | 결과 보존 | 글자. 최종 검토 단계 「Artifact로 저장(answer.md)」, 나머지 「실행 기록에만 저장」 |
| 12 | 단계 ID | `code` 글자. 지금 맨 아래 안내 상자(`features/Workflow.tsx:459`)에 있던 것을 여기로 옮긴다 |

- Model·Tool의 `Auto`: 기본 보기에 7번 요약 한 줄 「Model Auto · Tool 없음」, 고급 설정에는 8·9번처럼 고를 수 없는 칸으로 둔다(D1 확정).
- Execution·Agent 항목은 보이지 않는다. 지금 Runtime에 대응하는 값이 없다(9장).
- 단계 종류별:
  - Input: 2만 수정 모양. 3·4 대신 지금 문구 「업무 요청과 실행 전에 입력한 자료가 이 단계에서 Workflow로 들어갑니다.」, 6.
  - Output: 2만 수정 모양. 지금 문구 「마지막 검토를 통과한 결과가 이 단계에서 전달됩니다.」, 5.
  - 최종 검토: 라벨 `REVIEW 0n`. 7 아래에 `.subtle` 「검토가 수정을 요청하면 최대 2번 자동으로 고칩니다.」(Runtime 기본 `maxRevisions` 2: `src/execution/run.ts:23`).
  - 일부 입력 허용 단계(`task.partial_input`이 `true`, KAN-48. 작업·최종 검토 모두): 7 아래에 `.subtle` 「일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.」 조작은 더하지 않는다. `workspace_query`의 단계 요약이 이 값을 `partial_input`으로 넘기고, 값이 없는 옛 기록은 `false`로 읽는다(KAN-57). 7번 요약 줄이 아직 없어 지금은 「작업 지시」 아래에 보인다(`features/Workflow.tsx` `StepDetail`).

### 4.2 맨 아래 줄

| | 읽기 전용 | 편집 상태 |
| --- | --- | --- |
| 보기 상태 | `.notice.small` 「저장된 계획은 읽기 전용입니다.」 | — |
| 실행 흐름 | `.notice.small` 「실행 당시 계획입니다.」. 위쪽에 지금처럼 상태 배지와 `Attempts` | — |
| 편집 상태 | — | `.text-button.danger` `단계 삭제`. Input·Output·최종 검토에서는 비활성 모양 + `.subtle` 「Input·Output·최종 검토 단계는 지울 수 없습니다.」 |

### 4.3 입력 오류 모양

검사 규칙과 한도는 11장. 모양만:

- 칸 테두리는 지금 입력 칸과 같고, 오류 문구는 칸 바로 아래 `.error-text`. 예: 「이름을 입력하세요.」, 「작업 지시를 입력하세요.」
- 글자 한도가 있는 칸은 칸 오른쪽 아래에 `.subtle` 「n / 한도」.

### 4.4 탭

지금 탭(`Preview`·`Step`·`Plan`, 실행 흐름은 `Activity`·`Artifacts`)을 그대로 쓴다. 편집 상태의 `Preview`에는 검사 목록(3.5)이 맨 위에 온다.

---

## 5. 단계 상태 표시 (KAN-25)

기획: FR-RUN-02, FR-ERR-01, NFR-UX-04. 상태 값: 계약 문서 4장, `task.run` 이벤트. 지금 화면: `features/Workflow.tsx:104-114,222-226`(진행 중 표시), `features/Run.tsx:26-38`(기록으로 계산), `components/ui.tsx:4-53`.

### 5.1 상태별 표시

화면 상태는 `task.run` 이벤트의 `status` 값을 키로 쓴다. `Pending`은 이벤트로 오지 않으므로 실행 시작 때의 초기값이다(계약 4.1·4.3).

| 이벤트 값 | 문구 | 기호(아이콘) | 모양(지금 클래스) | 뜻 |
| --- | --- | --- | --- | --- |
| (시작) `Pending` | 대기 | ○ 빈 원 | `.status.pending` | 아직 차례가 오지 않음 |
| `Running` | 실행 중 | ◉ 회전하는 원 | `.status.running` | 지금 실행 중 |
| `Completed` | 완료 | ✓ 체크 | `.status.completed` | 끝남 |
| `Attention` | 확인 필요 | ! 경고 삼각형 | `.status.waiting_approval` | 사람이 봐야 함. 지금은 검토가 자동 수정 한도를 넘었을 때만 |
| `Failed` | 실패 | × | `.status.failed` | 이 단계에서 실패 |
| `Skipped` | 건너뜀 | – 대시 | `.status.pending` + 흐린 카드 | 앞 단계의 실패·취소로 실행하지 않음, 또는 이어한 실행에서 뺀 단계(5.5.2) |
| `Cancelled` | 취소됨 | ⊘ 금지 표시 | `.status.cancelled` | 사용자가 멈췄거나 전체 제한 시간이 지나 멈춤 |

- 기호는 기획(사용자 시나리오 3)의 `○ ◉ ✓ ! × –`를 따르고, 아이콘으로 그리되 **문구를 항상 함께** 보인다(P3).
- `Failed`와 `Attention`은 지금 둘 다 경고 삼각형이다(`components/ui.tsx:44`). `Failed`는 × 아이콘으로 바꿔 구분한다(새 색은 만들지 않음).
- `Completed`에 `reused: true`가 붙으면(이어한 실행에서 저장된 결과를 다시 쓴 단계) 「완료 · 재사용됨」이다. 완료의 한 갈래이고 새 상태 값이 아니다(5.5.1).
- `Skipped` 카드의 요약 자리에 원인 한 줄을 적어 직접 실패와 구분한다(FR-ERR-01, D2 확정). 화면은 원인 문구를 이벤트의 `reason`으로 고른다(KAN-40부터 `task.run`, KAN-46부터 `task.resume`. 계약 2.4·4.4). 실행이 끝난 기록에서는 같은 원인을 `node_runs[]`에서 읽는다(계약 3.10).

원인과 문구(문구는 D2·D9 확정 그대로):

| 원인 | 문구 |
| --- | --- |
| 실패로 막힘 | 「앞 단계 ‘○○’이(가) 실패해서 실행하지 않았습니다.」 |
| 뺀 단계 때문에 막힘(KAN-49) | 「뺀 단계 ‘○○’의 결과가 없어 실행하지 않았습니다.」 |
| 이 실행에서 뺀 단계(KAN-49, `task.resume`만) | 「앞선 실행에서 실패해, 이 실행에서는 빼고 계속한 단계입니다.」 |
| 취소·전체 제한 시간 초과 | 「실행이 멈춰서 실행하지 않았습니다.」 |
| 원인을 아직 모르거나 근거가 없음(기본) | 「앞 단계가 끝나지 않아 실행하지 않았습니다.」 |

‘○○’은 고른 원인에 해당하는 단계의 이름이다. 둘 이상이면 「‘○○’ 외 n개」이고, n은 같은 원인의 단계만 센다.

실행 중(이벤트)에 원인을 고르는 규칙. 이벤트에는 막은 단계 ID가 없고, 막힌 단계의 이벤트는 한 번만 온다(계약 4.4, `packages/agent-runtime/src/execution/run.ts:220-231`):

| 받은 이벤트 | 원인이 확인되는 때 | 그 전 |
| --- | --- | --- |
| `Skipped` + `cancelled` | 받는 즉시 취소 | — |
| `Skipped` + `excluded` | 받는 즉시 이 실행에서 뺀 단계 | — |
| `Skipped` + `upstream_failed`, 어떤 단계의 `Failed` 바로 뒤에 이어 온 `Skipped` 묶음 안 | 받는 즉시 실패로 막힘. ‘○○’은 그 `Failed` 단계(계약 4.4 「그 단계의 아직 시작 안 한 후손에는 곧바로 각각 `Skipped`」) | — |
| `Skipped` + `upstream_failed`, `task.resume`의 첫 이벤트 묶음 안(다른 상태 이벤트보다 먼저 계획 순서로 오는 `Skipped`들) | 그 묶음이 끝났을 때(다른 상태의 이벤트가 처음 올 때) 뺀 단계 때문에 막힘. ‘○○’은 이 단계의 앞 단계(직접·간접) 중 그 묶음에서 `Skipped` + `excluded`를 받은 단계 | 기본 문구. 계획 순서라 막힌 단계가 뺀 단계보다 먼저 올 수 있다(계약 4.4, `packages/agent-runtime/tests/resume-partial.test.ts:360-366`) |
| 그 밖의 `Skipped` + `upstream_failed` | 실행이 끝나 기록을 읽을 때(아래 표) | 기본 문구 |
| `reason` 없음(KAN-40 전, `run.start` 계열) | 근거 없음 | 기본 문구 |

- 실행 중 문구와 끝난 기록의 문구가 다를 수 있다. 예: 뺀 단계 a 때문에 막힌 m은 실행 중 뺀 단계 문구였다가, 그 뒤 앞 단계 b가 이 실행에서 실패하면 기록의 `blocked_by`가 `[a, b]`로 늘지만 m의 이벤트는 다시 오지 않는다(`src/execution/run.ts:223`). 실행이 끝나 기록을 읽으면 기록 쪽 규칙을 따른다.

끝난 기록(`node_runs[]`)에서 원인을 고르는 규칙(계약 3.10):

| 기록 | 원인 |
| --- | --- |
| `status: blocked`, `blocked_by` 중 `status: failed`인 단계가 있음 | 실패로 막힘. ‘○○’은 `blocked_by` 중 **실패한 단계**의 첫 단계(뺀 단계 ID로 실패 문구를 만들지 않는다) |
| `status: blocked`, `blocked_by`가 모두 `skip_reason: excluded`인 단계 | 뺀 단계 때문에 막힘. ‘○○’은 `blocked_by`의 첫 단계 |
| `status: skipped`, `skip_reason: excluded` | 이 실행에서 뺀 단계 |
| `status: skipped`, `skip_reason` 없음, 실행 `status: cancelled` | 취소 |
| `status: skipped`, `skip_reason` 없음, 실행 상태가 그 밖(`failed` 등) | 기본 문구. 실행이 끝날 때 시작하지 않은 단계는 실행 상태와 상관없이 `skipped`가 되므로(`src/execution/run.ts:127`, KAN-29 ②의 실패 종료 기록 포함, 계약 3.10) 이 조합만으로 취소라고 하지 않는다 |
| `node_runs` 없는 옛 기록 | 기본 문구 |

- 사용자 취소와 전체 제한 시간 초과는 가르지 않는다. 둘 다 멈춘 단계 `Cancelled`, 뒤 단계 `Skipped` + `reason: "cancelled"`다(계약 4.4). 원인은 실행 결과의 오류 줄이 보인다(아래 `Cancelled` 항목).
- 뺀 단계에는 그 뒤 취소돼도 `cancelled`가 다시 오지 않으므로(계약 4.4) 뺀 단계 문구가 남는다.
- KAN-31 때의 규칙(같은 실행에서 멈춘 단계가 `Failed`인지 `Cancelled`인지로 고름)은 이벤트에 `reason`이 없던 때의 것이라 쓰지 않는다.
- `Cancelled`는 기획 화면 상태 6개에 없지만 따로 「취소됨」 배지로 보이며 실패·건너뜀과 묶지 않는다(계약 열린 문제 1, D3 확정). 단계 이벤트는 사용자 취소와 전체 제한 시간 초과를 같은 `Cancelled`로 보낸다(시간 초과도 실행 상태가 `cancelled`라 멈춘 단계에 `Cancelled`가 간다, `src/execution/run.ts:103,122-125`). 그래서 문구는 「취소됨」 하나로 하고, 원인은 실행 결과의 오류 줄(`runErrorMessage`, `domain/run.ts:41-51`)이 보인다. 실행 결과의 오류 코드는 KAN-42부터 사용자 취소 `CANCELLED`, 시간 초과 `RUN_TIMEOUT`으로 나뉘어(`src/execution/run.ts:106`, `src/execution/errors.ts:22`) 오류 줄이 다른 문구를 보인다(KAN-42 전 기록의 `CANCELLED_OR_TIMEOUT`은 시간 초과 문구).
- Input·Output 카드는 이벤트가 없다(`src/execution/run.ts:11`). Input은 「완료」, Output은 실행이 완료로 끝나면 「완료」, 그 전에는 「대기」. 지금 기록 계산(`features/Run.tsx:31-32`)과 같다.
- 지금 배지 문구와 달라지는 것: 단계 상태로 쓸 때 `pending` 「미실행」 → 「대기」, `needs_review` 「검토 필요」 → 「확인 필요」. 실행 단위 상태 문구(Runs 목록의 「검토 필요」 등)는 그대로 둔다.

### 5.2 카드 위 모양

| 상태 | 카드 |
| --- | --- |
| 공통 | 상태 배지는 지금 자리(카드 본문 아래, `components/Graph.tsx:96`, `.step-body .status`) |
| 실행 중 | 테두리 `--node-accent`, 바깥 고리 `--node-ring`(지금 선택 표시와 같은 모양). 들어오는 연결만 움직이는 선 |
| 건너뜀 | 카드 전체를 흐리게(투명도 0.45, `button:disabled`와 같은 정도). 배지 문구는 흐리게 하지 않는다 |
| 그 밖 | 카드 모양은 그대로, 배지만 바뀜 |

- Steps 목록 줄 끝에도 같은 배지(지금 실행 기록처럼, `components/Graph.tsx:208`).
- `prefers-reduced-motion`에서는 회전과 선 움직임이 멈추고 문구는 남는다(지금 전역 규칙 `styles.css:2594-2601`).

### 5.3 현재 위치 표시

- 진행 막대: 지금 Workflow 화면의 진행률 없는 막대(`.run-progress.indeterminate`) 대신 실행 흐름과 같은 완료 비율 막대(`.run-progress`). 접근 문구 「4단계 중 2단계 완료 · ‘초안 작성’ 실행 중」.
- Inspector `Preview`의 안내 상자: 지금 「실행 중입니다. 단계별 진행은 실행이 끝난 뒤 실행 기록에 표시됩니다…」(`features/Workflow.tsx:222-226`)를 「실행 중 · ‘초안 작성’(2/4)」으로 바꾸고, 아래에 단계별 한 줄 목록(지금 Activity 목록 모양 `.activity-list`, 점 `.activity-dot`).
- 타이틀바 「Workflow 실행 중」(`components/Titlebar.tsx:63-67`)은 그대로.

### 5.4 자동 수정 중 표시

근거: 총괄 결정(2026-12-17, 검토 단계 상태와 D4 확정)과 `task.run` 이벤트 순서. 검토가 수정을 요청하면 검토 단계는 `Completed`, 작성 단계와 검토 단계에 `Running`이 다시 온다. 한도(기본 2번)를 넘을 때만 검토 단계가 `Attention`이다(`docs/ipc-contract.md`의 KAN-28 추가 절, `src/execution/run.ts:135-152`).

| 자리 | 표시 |
| --- | --- |
| 작성 단계 카드 | 「실행 중」 배지 옆에 `수정 1/2` 배지(`.status.running` 모양, ↻ 아이콘). 숫자는 이 실행에서 다시 돈 횟수 / 한도 |
| 검토 단계 카드 | 수정 요청 직후 「검토 완료 · 수정 요청」(`.status.completed`), 다시 돌 때 「실행 중 · 재검토」(`.status.running`) |
| 그 뒤 카드(Output) | 「대기」로 돌아감 |
| Inspector 단계별 목록 | 줄 하나 추가: 「검토가 수정을 요청했습니다 · 자동 수정 1/2」 |
| 진행 막대 접근 문구 | 끝에 「· 자동 수정 1/2」 |
| 한도를 넘었을 때 | 검토 카드 「확인 필요」 |

### 5.5 이어한 실행의 표시 (KAN-59)

근거: 계약 2.4(이벤트의 `reason`·`reused`), 3.10(`execution.json`의 `resumed_from`·`resume`·`partial`·`node_runs[]`), 3.11(`task.resume`, 중단된 실행의 `recoverInterrupted`), 4.4(`task.resume`의 이벤트). 설계 `docs/architecture/resume-retry-design.md` 3장·4장, 5장 F1. 이어한 실행은 언제나 **새 실행 기록**이고 원래 기록은 바뀌지 않는다(설계 Q2, 총괄 결정 2026-12-17). 그래서 5.5.1~5.5.4와 5.5.6의 표시는 새 실행(새 `runId`)의 화면과 목록 줄에 붙고, 이어하기 때문에 원래 실행의 화면이 바뀌지는 않는다. 5.5.5 중단됨은 예외다. 이어하기와 상관없이 그 실행 기록 자체의 상태 표시라서, 중단이 확인된 원래 실행에 붙고 이어하기 전후 모두 같다(설계 Q2·Q4).

- 상태 값은 새로 만들지 않는다. 재사용됨은 완료의 한 갈래, 뺀 단계는 건너뜀의 한 갈래, 중단됨은 기록 상태 `running`의 한 경우다.
- 새 색을 만들지 않는다(P5). 모양은 지금 있는 `.status.*`, `.pill`(`styles.css:1083-1093`), `.notice.small`(`styles.css:1224-1227`), `.subtle`(`styles.css:1079-1082`)만 쓴다. 문구는 늘 함께 보인다(P3).
- 표시마다 붙은 `(D번호)`는 총괄이 2026-12-18에 확정한 결정이다([8장](#8-결정된-것) D6~D11).
- 조회(`workspace_query`)는 KAN-60(#115)부터 아래 기록 필드를 화면으로 넘기지만, 화면 표시(`features/`·`components/`)는 아직 이 값을 쓰지 않는다(KAN-53 #102, 10장 C8). KAN-60(#115) 뒤에도 Runs 목록 줄은 참일 때만 붙는 `resumed`(기록에 `resumed_from`이 있음)·`hasPartial`(기록에 `partial`이 있음)과 `files`만 받고, `resumed_from`·`resume`·`partial`·`node_runs`는 실행 하나를 열 때(`get_run`)만 받는다. 목록 줄의 표시는 이 값만으로 정한다. 이벤트 쪽 표시는 KAN-25(#62)의 실행 중 상태 틀 위에 얹는다.

#### 5.5.1 재사용됨 (D6 확정)

조건: 노드의 **지금 상태**를 먼저 본다. 「완료 · 재사용됨」은 지금 상태가 완료이고, 그 완료가 재사용한 시도에서 온 경우에만 붙는다.

- 실행 중: 그 노드가 같은 `runId`에서 마지막으로 받은 이벤트가 `Completed` + `reused: true`(계약 2.4·4.4). 그 뒤 `Running`·`Failed`·`Cancelled`·`Attention`이 오면 그 상태를 따른다(5.1·5.4).
- 끝난 기록: `node_runs[].status: completed`이고, 그 노드의 **마지막 시도**(실패·취소한 시도 포함)가 `cause: "reused"`·`status: "completed"`(계약 3.10 `node_runs[].attempts[]`).
- 재사용한 뒤 자동 수정으로 다시 돈 노드는 위 조건에 들지 않는다. 예: 시도 `reused/completed` → `revision/failed`이면 기록 상태는 `failed`이고 「실패」다(`packages/agent-runtime/src/execution/resume.ts:151-173`, `src/execution/run.ts:313-337`). `node_runs[].reused_from`은 앞서 완료된 재사용의 출처로 기록에 남으므로(계약 3.10) 배지를 고르는 데 쓰지 않는다.

| 자리 | 표시 | 근거 필드 |
| --- | --- | --- |
| 단계 카드 배지(`components/Graph.tsx:96`)·Steps 목록 배지(`:208`) | 「완료 · 재사용됨」, ✓ 체크, `.status.completed`(`styles.css:1732-1735`). 완료 배지와 같은 모양에 문구만 붙는다 | `reused`, `attempts[].cause` |
| 카드 요약 자리 | 그대로(목적 요약). 흐리게 하지 않는다 | — |
| 실행 흐름 Inspector, 배지 아래(`features/Run.tsx:327`). 배지가 「완료 · 재사용됨」일 때만 | `.subtle` 「Run ab12cd34의 결과를 다시 썼습니다. 이 실행에서는 모델을 부르지 않았습니다.」 Run 번호는 `reused_from.run_id` 앞 8자(지금 결과 화면 아래 줄의 `Run {runId.slice(0, 8)}` 형식, `features/Run.tsx:234`) | `node_runs[].reused_from.run_id` |
| `Attempts` 카드 머리 줄(`features/Run.tsx:332-335`). 재사용한 시도마다(노드의 지금 상태와 상관없이) | `Attempt #n` 옆에 `.pill` 「재사용」. 그 아래 `.subtle` 「Run ab12cd34의 결과」. 앞서 재사용한 뒤 다시 돈 노드도 재사용 출처는 이 시도 이력에 남는다 | `attempts[].cause: "reused"`, `step_index`, `reused_from.run_id` |
| Activity 목록 줄(`features/Run.tsx:375-387`) | 「시도 n · 재사용」, 점은 완료와 같은 `.activity-dot.done` | 같음 |
| 진행 막대·「완료 단계 n/m」 | 「완료 · 재사용됨」은 완료로 센다 | — |
| 실행 중 Inspector 단계별 목록(5.3) | 「‘○○’ 이전 결과 재사용」 | `reused` |

- 재사용 단계는 `Running` 없이 바로 「완료 · 재사용됨」이 된다(계약 4.4). 회전 아이콘을 거치지 않는다.
- 재사용된 단계가 자동 수정으로 다시 돌면(`Running`이 다시 옴) 그때부터 재사용됨이 아니고 5.4를 따른다. 「이 실행에서는 모델을 부르지 않았습니다」는 재사용한 시도에만 맞는 말이라, 그 뒤 모델을 부른 노드에는 보이지 않는다.
- 완료 색과 체크 아이콘을 그대로 써서 실패(× `.status.failed`)·건너뜀(– 흐린 카드)과 섞이지 않게 한다.

#### 5.5.2 뺀 단계와 그 때문에 실행하지 않은 단계 (D9 확정)

- 배지·모양: 「건너뜀」, – 대시, `.status.pending` + 흐린 카드(5.1·5.2와 같음). 원인은 카드 요약 자리 한 줄로 가른다(D2와 같은 틀).
- 원인 문구는 5.1 원인 표의 「이 실행에서 뺀 단계」 행과 「뺀 단계 때문에 막힘」 행이고, 어느 문구를 언제 쓰는지는 5.1의 실행 중·끝난 기록 규칙을 따른다. 근거 필드: 이벤트 `Skipped` + `reason: "excluded"`·`"upstream_failed"`(계약 2.4·4.4), 기록 `skip_reason: "excluded"`, `status: "blocked"` + `blocked_by`(계약 3.10).
- 실행 흐름 Inspector, 배지 아래:
  - 뺀 단계: `.subtle` 「이 실행에서 뺀 단계라 출력이 없습니다. 이 단계의 결과를 받던 단계는 일부 입력으로 실행되었거나 실행되지 않았습니다.」
  - 그 때문에 실행하지 않은 단계: `.subtle` 「‘○○’을(를) 뺀 실행이라 이 단계에 필요한 입력이 없었습니다.」
- 이벤트 순서: 뺀 단계와 그 때문에 막힌 단계의 `Skipped`는 다른 단계 이벤트보다 먼저 계획 순서로 온다(계약 4.4). 실행 화면이 열리자마자 이 카드들이 흐리게 보인다.

#### 5.5.3 일부 입력으로 실행한 단계 (D10 확정)

조건: 이 실행에서 끝난 작업 단계(최종 검토 포함) 중, 받는 연결의 출처 작업 단계가 이 실행에서 뺀 단계(`skip_reason: "excluded"`)이거나 실행하지 않은 단계(`status: "blocked"`)인 것. 이벤트로는 같은 `runId`에서 그 출처가 `Skipped` + `excluded`·`upstream_failed`를 받은 경우다. 기록에는 이 사실을 담은 필드가 따로 없어서 계획 스냅샷의 연결과 `node_runs[]`로 판단한다(Runtime도 같은 규칙으로 빈 포트를 정한다: 계약 3.10 「확보된 결과로 계속」, `packages/agent-runtime/src/execution/partial.ts:36`. 10장 C9).

| 자리 | 표시 |
| --- | --- |
| 단계 카드·Steps 목록 | 상태 배지 옆에 `.pill` 「일부 입력」. 상태 배지는 「완료」 그대로(재사용이면 「완료 · 재사용됨」) |
| 실행 흐름 Inspector, 배지 아래 | `.notice.small` 「일부 입력으로 실행했습니다. 빠진 갈래의 내용은 이 단계 결과에 들어 있지 않습니다.」 |
| Inspector 「받는 자료」의 빠진 포트 줄(`.port-field`, `features/Workflow.tsx:440-447`) | `small` 끝에 「 · 빠짐」. 예: 「시장 조사의 summary · 빠짐」 |

- 계획 표시와 구분한다. 「일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.」(`.subtle`, `features/Workflow.tsx:432`, 4.1, KAN-57)는 계획이 허용한다는 표시라 모든 화면에서 보인다. 「일부 입력」 `.pill`과 「빠짐」은 **이 실행에서 실제로 입력이 빠졌을 때만** 보인다. 실행 흐름의 단계 상세(`StepDetail`을 같이 씀)에는 둘이 함께 보일 수 있다: 허용 줄은 작업 지시 아래, 실행 사실은 배지 아래 안내 상자.
- 허용 표시가 있어도 입력이 빠지지 않은 단계에는 「일부 입력」을 붙이지 않는다.

#### 5.5.4 부분 결과 (D7 확정)

조건은 두 가지를 따로 확인한다. `partial`은 실패·취소로 끝난 기록에도 남으므로(`packages/agent-runtime/src/execution/run.ts:177-185,341-348`, `packages/agent-runtime/tests/resume-partial.test.ts:321-341`) `partial`만으로 결과가 만들어졌다고 하지 않는다.

- (가) 이 실행의 뺀 단계: 기록 `partial.excluded`가 비어 있지 않음(계획 순서. 이번 요청에서 뺀 단계와 부분 기록에서 이어받은 뺀 단계를 모두 담는다, 계약 3.10).
- (나) 실제 결과물: 결과 화면이 고른 파일이 있음. 지금 결과 화면은 `answer.md`가 있으면 그것, 없으면 `run.files`의 첫 파일을 고른다(`features/Run.tsx:82`의 `primary`). 실패·취소로 끝난 기록은 파일이 없을 수 있다.

| 자리 | (가)와 (나) 모두 | (가)만(결과물 없음) |
| --- | --- | --- |
| 결과 화면 상태 줄(`features/Run.tsx:173-176`) | 실행 상태 배지 오른쪽에 `.pill` 「부분 결과」. 실행 상태 배지는 그대로(완료면 「완료」) | `.pill`을 붙이지 않는다 |
| 결과 화면 제목(`h2`, `features/Run.tsx:177`) 아래 | `.notice.small` 「단계 n개를 빼고 만든 결과입니다: ‘○○’, ‘○○’. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.」 이름은 `partial.excluded` 순서 | `.notice.small` 「이 실행은 단계 n개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ‘○○’, ‘○○’.」 |
| 결과 지표(`.result-metrics`, `features/Run.tsx:178-191`) | 「완료 단계 n/m」 다음에 「뺀 단계 k」(같은 `span`·`b` 모양) | 같음 |
| 결과 문서 eyebrow(`features/Run.tsx:92`) | 실제로 고른 파일의 이름과 라벨 끝에 「 · 부분 결과」. 예: `answer.md · 최종 답변 · 부분 결과`, `needs_review` 기록이면 `draft.md · 미완료 초안 · 부분 결과` | 지금처럼(`RUN OUTPUT`), 덧붙이지 않는다 |
| Runs 목록 상태 칸(`features/Library.tsx:200-202`) | 배지 오른쪽에 `.pill` 「부분 결과」. 목록 줄은 `partial`을 받지 않으므로 (가)는 `hasPartial: true`, (나)는 `files`가 비어 있지 않음으로 판단한다(KAN-60) | 붙이지 않는다 |
| 실행 흐름 eyebrow | 5.5.6의 붙임 문구를 따른다 | 같음 |

- 「완료 단계 n/m」의 m은 지금처럼 작업 단계 전부다. 뺀 단계와 그 때문에 실행하지 않은 단계는 완료에 들지 않는다.
- 부분 결과는 문제 상태가 아니라 사용자가 고른 결과라서 경고 모양(`.status.waiting_approval`)을 쓰지 않는다. 무엇이 빠졌는지는 안내 상자로 알린다.
- 부분 기록을 다시 이어한 실행에도 `partial`이 남는다(계약 3.10 「부분 기록을 다시 쓸 때」). 예외: `from`으로 뺀 단계를 모두 다시 돌리면(그 단계를 고르거나 그 단계가 고른 단계의 후손) 새 기록에 `partial`이 없고(`packages/agent-runtime/src/execution/resume.ts:100-110`, `tests/resume-partial.test.ts:348-351`), 부분 결과 표시도 붙지 않는다. 일부만 되살리면 남은 뺀 단계만 `partial.excluded`에 있다.

#### 5.5.5 중단됨 (D8 확정)

적용 대상: 중단이 확인된 **그 실행 기록 자체**(이어하기의 원래 실행이 되는 기록)다. 이어한 새 실행에는 붙지 않는다(새 실행은 5.5.6, 근거 필드는 새 기록의 `resume.recovered_interrupted: true`).

조건: 기록 `status: "running"`인데 원래 실행 프로세스가 끝난 것으로 확인된 실행(설계 Q4, 계약 3.11 `recoverInterrupted`). 이 구분은 KAN-52(#101)가 만든다. 구분이 오기 전에는 지금 표시 「실행 중으로 기록됨」(`components/ui.tsx:9`)을 그대로 둔다.

| 자리 | 표시 |
| --- | --- |
| 실행 상태 배지: Runs 목록(`features/Library.tsx:201`), 결과 화면(`features/Run.tsx:174`), 실행 흐름(`:251`) | 「중단됨」, ⏸ 일시정지 기호(원 안의 두 줄), `.status.paused`(`styles.css:1745-1750`. 지금 쓰는 화면이 없고 `.status.waiting_approval`과 같은 색) |
| 결과 화면 제목(`h2`) | 「앱이 종료되어 실행이 끝나지 못했습니다.」 |
| 그 아래 | `.notice.small` 「끝난 단계 n개의 결과는 이 기록에 남아 있습니다.」 n은 완료 단계 수 |
| 단계 카드: 실행 중이던 단계(`node_runs[].status: "running"`) | 「중단됨」 배지(같은 모양) |
| 단계 카드: 시작하지 않은 단계(`pending`·`queued`) | 「대기」(5.1) |
| Runs 통계 「확인 필요」(`features/Library.tsx:167-170`) | 지금처럼 센다(`running`을 이미 셈) |

- 중단됨은 회전 아이콘을 쓰지 않는다. 지금 「실행 중으로 기록됨」은 `.status.running`과 회전하는 원이라(`components/ui.tsx:26,41,49`) 끝난 실행이 아직 도는 것처럼 보인다(10장 C10).
- 취소됨(사용자가 멈춤, ⊘ `.status.cancelled`)과 모양을 나눈다. 중단은 사용자가 멈춘 것이 아니다.
- 중단된 실행을 이어해도 원래 실행은 계속 「중단됨」이다. 원래 기록은 고치지 않으므로(계약 3.11) 그 기록은 이어하기 뒤에도 `status: "running"`이다. 이어한 새 실행은 5.5.6을 따른다.

#### 5.5.6 이어한 실행 (D11 확정)

조건: 기록에 `resumed_from`이 있음. 종류는 `resume.kind`(계약 3.10). Runs 목록 줄은 `resumed: true`로만 판단하고 종류와 원래 Run 번호는 쓰지 않는다(KAN-60).

| 기록 | 붙임 문구 | 요약 줄 |
| --- | --- | --- |
| `resume.kind: "resume"` | 이어한 실행 | 「Run ab12cd34에서 이어 실행했습니다 · 결과를 다시 쓴 단계 n개」 |
| `resume.kind: "from_step"` | 단계부터 다시 실행 | 「Run ab12cd34에서 ‘○○’ 단계부터 다시 실행했습니다 · 결과를 다시 쓴 단계 n개」. `resume.from`이 여럿이면 「‘○○’ 외 n개 단계부터」 |
| `resume.kind: "partial"` | 빼고 계속한 실행 | 「Run ab12cd34에서 실패한 단계를 빼고 계속했습니다 · 결과를 다시 쓴 단계 n개」 |
| `resume.recovered_interrupted: true`(위 어느 것과도) | 같음 | Run 번호 앞에 「중단된 」. 예: 「중단된 Run ab12cd34에서 이어 실행했습니다」 |
| `resume` 없이 `resumed_from`만(CLI 이어하기·옛 기록) | 이어한 실행 | 「Run ab12cd34에서 이어 실행했습니다」 |

- Run 번호는 `resumed_from` 앞 8자. 「결과를 다시 쓴 단계 n개」의 n은 「완료 · 재사용됨」 단계 수(5.5.1)이고, 0이면 「 · 결과를 다시 쓴 단계 n개」를 뺀다.

| 자리 | 표시 |
| --- | --- |
| 결과 화면 eyebrow(`features/Run.tsx:164`) | `RESULT · DEMO · 이어한 실행` (끝에 붙임 문구) |
| 실행 흐름 eyebrow(`features/Run.tsx:248`) | `WORKFLOW RUN · DEMO · 이어한 실행 · 읽기 전용 기록` |
| 결과 화면 상태 줄 아래 | `.subtle` 요약 줄 |
| 결과 화면 맨 아래 줄(`features/Run.tsx:233-235`) | 「Run 9f8e7d6c · 계획 … · Run ab12cd34에서 이어함 · 변경되지 않는 실행 기록」 |
| Runs 목록 작은 줄(`features/Library.tsx:196-198`) | 「Demo · Run 9f8e7d6c · 이어한 실행」(종류와 상관없이 한 문구, 원래 Run 번호 없음, 2026-12-18 총괄 결정). 근거 값은 목록 줄의 `resumed: true`(KAN-60) |

- Run 번호를 원래 실행으로 가는 링크로 할지는 UX라 정하지 않는다(11장).
- 원래 실행 화면에는 「이어한 실행이 있음」을 보이지 않는다. 원래 기록에는 이어한 실행을 가리키는 필드가 없다(계약 3.10은 새 기록의 `resumed_from`만 둔다).

---

## 6. 실행 전 확인 창 · 오류 화면

기획: FR-VAL-01, FR-ERR-01, FR-RESULT-06, NFR-UX-05. 지금 화면: `features/Workflow.tsx:285-337`(확인 창), `:227-231`(「실행하지 못했습니다.」), `features/Run.tsx:316-324`(`.intervention.error`).

| 자리 | 지금 | 더하는 것 |
| --- | --- | --- |
| 실행 전 확인 창, 판정 아래 | 모드 문구 한 줄 | 「최종 검토가 수정을 요청하면 최대 2번 자동으로 고친 뒤 결과를 보여 줍니다.」 Live면 「자동 수정마다 API를 추가로 호출합니다.」 |
| 실행 전 확인 창, 확인 항목 맨 위(편집본이 있을 때) | — | `.issue` 줄, 꼬리표 「계획」, 「저장된 원본 계획으로 실행합니다. 편집본은 반영되지 않습니다.」 편집본 실행 여부는 UX 결정(11장)이며, 결정이 바뀌면 이 줄도 바뀐다 |
| 실행 중 단계 실패 | 안내 상자 | Inspector 안내 상자를 오류 상자(`.notice.error-notice`)로 바꾸고 「‘○○’ 단계에서 실패했습니다.」 |
| 실행 흐름 오류 상자 | 제목(원인), 코드, 「완료된 단계의 결과는 보존됩니다.」 | 제목 아래 「실패한 단계: ‘○○’ · 건너뛴 단계 n개」 |

---

## 7. 접근성(화면) · macOS와 Windows의 화면 차이

키보드 조작과 단축키 동작, 화면 낭독기 알림 시점은 UX라서 11장에 둔다. 여기서는 화면에 보이는 것과 접근 이름만 정한다.

### 7.1 접근성 기준(화면)

| 항목 | 기준 |
| --- | --- |
| 상태 | 문구 + 아이콘(P3). 카드의 접근 이름에 상태를 넣는다: 「WORK STEP 02 초안 작성, 실행 중」 |
| 대비 | 본문 글자 4.5:1, 상태 배지 글자 4.5:1, 포커스 표시 3:1 이상. 지금 일부가 못 미친다(10장 C1·C2, 계산값) |
| 포커스 표시 | 지금 규칙(`styles.css:73-77`)을 카드·연결·포트에도 똑같이 |
| 움직임 | `prefers-reduced-motion`에서 회전·선 움직임 없음(지금 전역 규칙) |
| 탭 | Inspector 탭은 탭 역할(`role="tab"`·`aria-selected`)로 보인다. 지금은 일반 버튼(10장 C4) |
| 입력 오류 | 오류 문구를 칸에 연결(`aria-invalid`·`aria-describedby`). 비활성 칸은 이유 문구를 연결(P4) |

### 7.2 macOS와 Windows에서 달라 보이는 것

| 항목 | macOS | Windows | 지금 코드 |
| --- | --- | --- | --- |
| 창 버튼 | AppKit 신호등을 앱 타이틀바 안에(`native-titlebar-space`) | 웹으로 그린 닫기·최소화·확대 버튼 | `components/Titlebar.tsx:25-35`, `components/WindowControls.tsx`, `platform/desktop.ts:5` |
| 버튼 `title`·접근 이름의 단축키 표기 | 기호: 「되돌리기 (⌘Z)」 | 글자: 「되돌리기 (Ctrl+Z)」 | 없음(새로 생김). 어떤 키를 쓸지는 11장 |
| 확대 버튼 `title` | 「확대 / 복원 · Option 클릭: 전체 화면」 | 「확대 / 복원」 | `components/WindowControls.tsx:40`(지금은 구분 없음, 10장 C5) |
| 글꼴 | `-apple-system` 계열 | `Segoe UI` | `styles.css:2-8` |

실제 창 확인은 총괄과 Windows 검수 담당(KAN-26)이 한다.

---

## 8. 결정된 것

아래 UI 항목 11개는 총괄이 모두 제안(권장안)대로 확정했다: D1~D5는 2026-12-17, D6~D11(이어하기 표시, KAN-59)은 2026-12-18. 본문(3~5장)은 이 결정을 반영해 적었다.

| # | 항목 | 결정 (D1~D5 2026-12-17, D6~D11 2026-12-18) | 이유 | 고르지 않은 것 | 본문 |
| --- | --- | --- | --- | --- | --- |
| D1 | Model·Tool `Auto` 표시 | 기본 보기에 「Model Auto · Tool 없음」 한 줄, 고급 설정에는 고를 수 없는 칸 | FR-EDIT-04의 「Auto 기본」을 보이되 지금은 고를 수 없음을 알린다(P4) | 고급 설정에만 둠 · 지원 전까지 숨김 | 4.1 |
| D2 | 앞 단계 실패로 못 돈 단계 | 「건너뜀」 배지 + 카드에 원인 한 줄 「앞 단계 ‘○○’이(가) 실패해서 실행하지 않았습니다.」(취소·제한 시간 초과로 건너뛰었으면 「실행이 멈춰서 실행하지 않았습니다.」) | 계약을 바꾸지 않고 FR-ERR-01의 구분을 문구로 지킨다. KAN-29에서 `Blocked` 추가를 다시 본다(계약 열린 문제 2) | Runtime에 `Blocked`를 더해 다른 배지 | 5.1 |
| D3 | 취소된 단계 | 실패·건너뜀과 묶지 않고 따로 「취소됨」 배지 | 사용자가 멈춘 것과 실패를 구분해 보인다(계약 열린 문제 1) | 「실패」로 묶음 · 「건너뜀」으로 묶음 | 5.1 |
| D4 | 자동 수정 중 표시 | 다시 도는 작성 단계 카드에 `수정 1/2` 배지, 검토 카드는 「검토 완료 · 수정 요청」 | 실제로 다시 도는 것이 작성 단계라 그 카드에 보여야 현재 위치와 맞는다. 검토 단계는 총괄 결정대로 완료 계열 | 검토 카드에만 「자동 수정 중」 | 5.4 |
| D5 | 편집 상태 표시 | 새 띠 없이 머리 글자·버튼·설명 문구를 바꿈(`WORKFLOW 편집본`, `편집 마치기` 버튼) | 지금 화면 요소를 그대로 쓰고 새 모양을 만들지 않는다(P5) | 그래프 위 별도 띠(배너) | 3.1 |
| D6 | 재사용됨 | 배지 하나 「완료 · 재사용됨」(`.status.completed`, ✓) | 완료의 한 갈래라 완료 모양을 그대로 두고 문구만 붙인다. 5.4의 「검토 완료 · 수정 요청」과 같은 틀 | 「완료」 배지 + `.pill` 「재사용됨」 · 따로 「재사용됨」 배지(다른 아이콘) | 5.5.1 |
| D7 | 부분 결과 | 실행 상태 배지는 그대로 + `.pill` 「부분 결과」 + 결과 화면 안내 상자에 뺀 단계 이름 | 사용자가 고른 결과라 문제 상태가 아니다. 무엇이 빠졌는지는 글로 알린다 | 실행 상태 배지를 `.status.waiting_approval` 「부분 결과」로 바꿈 · 안내 상자만 | 5.5.4 |
| D8 | 중단됨 | 「중단됨」 ⏸, `.status.paused` | 지금 있는 클래스이고, 회전 아이콘을 없애 끝난 실행이 도는 것처럼 보이지 않게 한다. 취소(⊘)와 모양을 나눈다 | `.status.cancelled` ⊘ 「중단됨」 · 지금 「실행 중으로 기록됨」 유지 + 안내 문구 | 5.5.5 |
| D9 | 뺀 단계와 그 때문에 실행하지 않은 단계 | 「건너뜀」 배지 + 카드 원인 한 줄(D2와 같은 틀) | 실행하지 않았다는 점은 같고 원인만 다르다. 배지 종류를 늘리지 않는다 | 뺀 단계만 따로 「제외됨」 배지 | 5.1, 5.5.2 |
| D10 | 일부 입력으로 실행한 단계 | 배지는 그대로 + `.pill` 「일부 입력」 + Inspector 안내 상자와 포트 줄 「빠짐」 | 상태(완료)와 입력 사실을 나눠 보인다. 재사용됨과 함께 붙을 수 있다 | 배지 「완료 · 일부 입력」 · Inspector에만 | 5.5.3 |
| D11 | 이어한 실행 | eyebrow 끝 붙임 문구 + 결과 화면 요약 줄 + 목록 작은 줄 「이어한 실행」(원래 Run 번호 없음). 목록 문구는 2026-12-18에 총괄이 다시 정함: 목록 조회는 원래 실행 번호를 넘기지 않는다(KAN-60) | 새 실행 기록이 원래 실행과 이어져 있음을 글로 보인다. 지금 있는 자리만 쓴다 | 목록에 `.pill` 「이어함」 · 결과 화면에만 · 목록에도 원래 실행 번호를 보임 | 5.5.6 |

---

## 9. 기획과 다르게 정한 것

| 항목 | 기획 | 이 명세 | 이유 |
| --- | --- | --- | --- |
| 단계 상태 | Pending · Running · Completed · Attention · Failed · Skipped(FR-RUN-02) | 대기 · 실행 중 · 완료 · 확인 필요 · 실패 · 건너뜀 · **취소됨** | Runtime 이벤트에 `Cancelled`가 있다(계약 4.1). 문구는 지금 배지처럼 한글 |
| 선행 실패 단계 | `BLOCKED`로 따로(FR-ERR-01) | 「건너뜀」 + 원인 한 줄 | Runtime에 `Blocked`가 없다(계약 9장). D2 확정 |
| 「확인 필요」의 뜻 | 승인 대기 등 사람 개입 | 지금은 검토가 자동 수정 한도를 넘은 경우만 | 앱 실행 경로에 실행 중 승인이 없다. `task.run`의 `Attention`은 `needs_review`일 때만(PR #67) |
| Work Step 설정 항목 | Name · Prompt · Execution · Model · Agent · Tools · HITL · Port · Output Persistence | 이름 · 목적 · 작업 지시(=Prompt) · 받는/내보내는 자료 · 고급(Model · Tool · 사람 확인 · 결과 보존). Execution · Agent는 없음 | 지금 계획 형식에 목적과 작업 지시가 따로 있다(`domain/workspace.ts:15`). Execution · Agent에 대응하는 값이 없다 |
| Model · Tool | Auto 기본, Manual · Advanced(FR-EDIT-04) | Auto만, 비활성 모양 | 모델은 Runtime `.env` 하나, 도구는 지원하지 않음(`domain/run.ts:19`, `features/Workflow.tsx:240-243`). D1 확정 |
| 기획 문서 이름 | 브리프의 「04. Core UX」 | 01. Product의 「사용자 시나리오」 | GitBook에 「04. Core UX」 장이 없다. 04는 Workflow & Knowledge다 |

## 10. 코드와 기준이 다른 것 (명세를 코드에 맞추지 않음)

아래는 코드를 읽거나 색 값을 계산해 찾은 것이고 실제 창에서 확인한 것이 아니다. 고칠지는 이슈로 따로 정한다.

| # | 내용 | 위치 |
| --- | --- | --- |
| C1 | 상태 배지 글자 대비가 4.5:1에 못 미친다(계산값): `.status.pending` 2.41, `.status.waiting_approval` 2.61, `.status.running` 3.36, `.status.failed`·`.cancelled` 3.45, `.status.completed` 3.52. 글자 크기 9px(카드 안 8px). 5.5의 새 표시도 같은 문제다: `.status.paused` 2.61(중단됨, 5.5.5), `.pill` 3.38(부분 결과·일부 입력·재사용, 5.5.1·5.5.3·5.5.4), `.status.completed` 3.52(완료 · 재사용됨, 5.5.1). 색은 이 명세에서 바꾸지 않고, 구현(KAN-53) 때 기존 토큰으로 4.5:1을 맞출 수 있는지 확인한다 | `styles.css:1721-1754`, `:1391-1394`, `:2877-2879`, `:1083-1093` |
| C2 | 포커스 표시 색 `#9e9482`의 바탕 대비가 3:1에 못 미친다(계산값): `--shell` 위 2.84, `--canvas` 위 2.70. 같은 값의 변수 `--focus`가 있는데 규칙은 값을 직접 쓴다 | `styles.css:25,73-77` |
| C3 | `.desktop-report`가 정의되지 않은 변수 `--bg`를 쓴다 | `styles.css:2608` |
| C4 | Inspector 탭이 탭 역할 없이 일반 버튼이다(`aria-selected`·화살표 이동 없음). 실행 흐름의 `Activity` 탭은 단계를 골라도 활성으로 남는다 | `features/Workflow.tsx:168-194`, `features/Run.tsx:295-313` |
| C5 | 확대 버튼 `title`에 「Option 클릭: 전체 화면」이 OS 구분 없이 적혀 있다(Windows에는 Option 키가 없다) | `components/WindowControls.tsx:40` |
| C6 | 실행 중 모든 연결이 움직인다(`animated: running`). 상태가 오면 실행 중 단계로 가는 연결만 움직이는 것이 이 명세 기준(5.2) | `components/Graph.tsx:184` |
| C7 | 단계 상태 계산이 이벤트 값과 다른 이름(`needs_revision`·`needs_review`)을 쓴다. KAN-25에서 5.1의 값으로 맞춘다 | `features/Run.tsx:26-38`, `components/ui.tsx:4-34` |
| C8 | 화면 표시가 이어하기 기록 필드를 쓰지 않는다. 조회 쪽은 KAN-60(#115)으로 해결됐다: Rust `workspace_query`의 `Run`이 `resumed_from`·`resume`·`partial`·`node_runs`를 읽어 `get_run`에 기록의 이름 그대로 넘기고(형식이 어긋난 값은 그 값만 뺌), 화면 `Run` 형식과 검사도 이 값(`node_runs[]`의 `status`·`blocked_by`·`skip_reason`·`reused_from`·`attempts[].cause` 포함)을 받는다. 남은 것은 화면 표시(KAN-53, #102)다: 실행 기록 화면의 작업 단계 상태는 아직 `steps`의 저장 항목만으로 정한다(`nodeStatuses`. Input은 언제나 「완료」, Output은 실행 전체가 `completed`일 때만 「완료」이고 그 밖에는 「미실행」). 저장 항목이 없는 작업 단계는 실패·막힘·뺀 단계 모두 「미실행」으로 보이고, 앞선 시도의 항목이 남은 단계는 마지막 항목의 판정·이슈에 따라 「수정 필요」·「검토 필요」·「완료」로 보인다(예: 자동 수정 뒤 두 번째 검토가 실패해도 첫 검토가 수정을 요청했으면 「수정 필요」, `packages/agent-runtime/tests/resume-keyed.test.ts:183-188`). 5.5의 기록 쪽 표시 전에 필요하다. 목록 줄(`list_runs`)과 `get_run`이 받는 값이 다르다: 목록 줄은 `resumed`·`hasPartial`만, 나머지는 `get_run`만(5.5 머리) | `develop` f3c94c1 기준: `apps/desktop/src-tauri/src/workspace/mod.rs:162-181,494-517`, `domain/workspace.ts:30-33,71-81`, `features/Run.tsx:26-38`, `components/ui.tsx:10-17` |
| C9 | 일부 입력으로 실행한 단계를 가리키는 기록 필드가 없다. Runtime은 이 사실을 단계 프롬프트(`missing_inputs`)에만 넣는다. 화면은 계획 연결과 `node_runs`로 다시 판단해야 해서(5.5.3) Runtime 규칙과 어긋날 수 있다 | `packages/agent-runtime/src/execution/step.ts:83-84`, `packages/agent-runtime/src/execution/partial.ts:36` |
| C10 | 기록 상태 `running`이 「실행 중으로 기록됨」 + 회전 아이콘이라, 앱이 꺼져 끝나지 못한 기록도 도는 것처럼 보인다(5.5.5) | `components/ui.tsx:9,26,41,49` |

---

## 11. 보류한 UX 항목

총괄 결정(2026-12-17)으로 이번에는 UI만 정한다. 아래는 KAN-22~25와 이어하기 표시(KAN-50·52·53) 구현에 필요하지만 이 문서가 정하지 않은 UX다. 구현 작업은 이 항목에서 이 문서를 근거로 삼지 않는다. 처음 초안(커밋 eb3d590)에 권장안을 적어 두었으니 UX를 정할 때 참고할 수 있다.

| 영역 | 보류한 것 | 관련 |
| --- | --- | --- |
| 편집 흐름 | 편집에 들어가고 나오는 방식, 편집본이 있을 때 실행을 어떻게 할지 | KAN-22, FR-EDIT-06 |
| 단계 조작 | 추가·삭제·순서 이동 방법, 추가·삭제할 수 있는 종류(Runtime은 Input·Output·최종 검토를 하나씩 요구: `src/generator/validate.ts:27,112,128`, #58 초안은 셋 다 추가), 삭제 확인 여부 | KAN-22, FR-EDIT-02 |
| 연결 조작 · 규칙 | 연결 만들기·바꾸기·지우기 방법, 막을 연결과 경고만 할 연결, 지금 실행할 수 있는 구조와 KAN-29 뒤에 열릴 구조, 규칙별 안내 문구 | KAN-22, KAN-29 |
| 되돌리기 · 저장 | 되돌릴 수 있는 범위, 자동 저장 시점, 기록 보존, 저장 실패 때 화면 이동 막기 | KAN-23, FR-EDIT-06 |
| Inspector 입력 | 검사 시점, 글자 한도 값 | KAN-24 |
| 실행 중 흐름 | 실행 중 카드로 화면 자동 이동, 이전 실행 이벤트 거르기, 끝난 뒤 이동, 실행 중지 | KAN-25, FR-ERR-04 |
| 오류 뒤 행동 · 이어하기 | 다시 실행 버튼의 자리와 범위. 이어하기·「이 단계부터 다시」·「확보된 결과로 계속」 버튼의 자리와 보이는 조건, 다시 돌릴 단계·뺄 단계를 고르는 방법, 누른 뒤 화면 이동(새 실행 화면으로 갈지) | FR-ERR-02·03, FR-RERUN-02, KAN-50(#93), 계약 3.11 |
| 영향 범위 확인 | 이어하기 전 영향 범위 확인 창(`task.resumePlan`의 `reuse`·`rerun`·`blocked`·`canExclude`)을 언제 어떻게 보일지, 확인 창의 흐름 | KAN-50, 계약 3.11, 설계 Q5 |
| 중단된 실행 | 앱을 다시 열었을 때 중단된 실행을 알릴지와 그 방법, 이어하기 확인 흐름 | KAN-52(#101), FR-ERR-05, 설계 Q4 |
| 이어한 실행 사이 이동 | 이어한 실행에서 원래 실행으로 가는 길(Run 번호를 링크로 할지), 한 단계의 시도 이력을 여러 실행에 걸쳐 이어 보일지 | KAN-53(#102), 설계 9장 열린 문제 |
| 키보드 | 키보드 조작 경로(끌기의 대체), 단축키(되돌리기·다시 하기·삭제·순서 이동)와 OS별 키, 한글 조합 중 처리 | FR-EDIT-02, KAN-26 |
| 화면 낭독기 | 상태가 바뀔 때 무엇을 언제 읽어 줄지 | NFR-UX-04 |
| 범위 밖 | 자연어 편집, AI 변경 Preview, 실행 중 승인 | FR-EDIT-03·05, FR-HITL-01 |

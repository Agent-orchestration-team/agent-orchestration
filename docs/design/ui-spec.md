# UI 설계 명세: Workflow 편집 · Node Inspector · 실행 상태 화면

- Jira: KAN-31 · GitHub: #70
- 따르는 구현 작업: KAN-22(#58 Graph 편집), KAN-23(#59 되돌리기·자동 저장), KAN-24(#60 Node Inspector), KAN-25(#62 실행 중 단계 상태 표시). 구현은 프런트 담당이 맡는다.
- 기준: 기획(GitBook) 01. Product의 「사용자 시나리오」, 03. Requirements(FR-EDIT·FR-RUN·FR-ERR·NFR-UX), 04. Workflow & Knowledge의 「Workflow 설계」, 05. System Design의 「실행 상태」. 2026-12-17에 읽은 내용이다.
- 상태 값 기준: Runtime 계약 문서 `docs/architecture/runtime-sidecar-contract.md`의 4장과 `task.run` 단계 이벤트(`packages/agent-runtime/docs/ipc-contract.md`의 「앱 계획 실행 task.run」, `src/execution/run.ts`의 `StepStatus`).
- 색·크기는 `apps/desktop/src/styles.css`에 있는 CSS 변수와 클래스 이름으로만 가리킨다. 새 값은 정하지 않는다. 변수가 없는 색은 지금 그 색을 쓰는 클래스와 값을 함께 적는다(7.1).
- 추가(KAN-59, #111): 이어하기 표시. 5.1의 건너뜀 원인 규칙을 이벤트 `reason`에 맞게 고치고, [5.5](#55-이어한-실행의-표시-kan-59), 8장 D6~D11(2026-12-18 확정), 10장 C8~C10, 11장 이어하기 행을 더했다. 따르는 구현 작업: KAN-53(#102 재사용됨·부분 결과·중단됨 표시). 계약은 `docs/architecture/runtime-sidecar-contract.md` 2.4·3.10·3.11·4.4다.
- 추가(KAN-70, #134): 실행 중 승인 표시. [5.6](#56-실행-중-승인의-표시-kan-70)과 8장 D12~D21(2026-12-22 확정)을 더하고, 4.1의 사람 확인, 5.1의 상태·건너뜀 원인, 5.5.3·5.5.6, 6장, 9장, 10장 C1·C11~C14, 11장을 고쳤다. 따르는 구현 작업: 승인 설계 5장의 F1(KAN-25 #62 자리).
- 추가(KAN-73, #143): 거절 구현(KAN-72 #136, PR #142)에 맞춤. 5.1·5.5.4·5.6의 거절 쪽 표시를 실제 기록과 이벤트에 대조해 고치고, 거절의 영향(5.6.2)과 부분 결과의 근거를 실제 값으로 바꾸고, 5.6.7·9장·10장 C11~C14를 지금 상태로 정리했다. 8장에 D22·D23(2026-12-23 확정, 제안 때 번호 E11·E12)과 D24(2026-12-23 확정, 5.2의 건너뛴 카드)를 더하고, D12의 통계 규칙과 D21의 근거 값을 바로잡았다.
- 추가(KAN-80, #168): 글자와 포커스 표시의 대비. 7.1에 글자색·포커스 색과 예외를, 8장에 D25~D30(2026-12-29 확정)을 더하고, 5.1의 실패 아이콘과 「확인 필요」의 뜻(5.4·5.6.1·9장 함께), 5.2, 5.5.3의 「일부 입력」 범위, 10장 C1·C2·C6·C15를 고쳤다. 1.4·4장은 Node Inspector(KAN-24, PR #165)에 맞췄다. 화면 코드도 7.1의 색으로 고쳤다(계산값과 확인한 환경은 [`docs/validation/ui-contrast.md`](../validation/ui-contrast.md)). **남은 것은 D29다**: 「확인 필요」로 끝난 최종 검토의 「일부 입력」은 이 표시를 더하는 KAN-53(PR #167)에서 하거나 그 뒤에 따로 한다.

**범위: UI만.** 이 문서는 화면에 보이는 것만 정한다: 구성과 배치, 모양(지금 있는 변수·클래스), 상태 표시, 문구. 조작 방식, 화면 흐름, 저장·되돌리기 규칙, 연결 규칙, 단축키 동작 같은 UX는 이번에 정하지 않는다(총괄 결정 2026-12-17). 정하지 않은 항목은 [11장](#11-보류한-ux-항목)에 모았다. 컴포넌트를 어떻게 나눌지 같은 내부 구현도 정하지 않는다.

총괄이 결정한 UI 항목 30개는 [8장](#8-결정된-것)에 모았다(D1~D5 2026-12-17, D6~D11 2026-12-18, D12~D21 2026-12-22, D22~D24 2026-12-23, D25~D30 2026-12-29 확정). 본문에는 확정된 내용을 적고 `(D번호)`로 표시했다.

화면 파일 위치는 `apps/desktop/src/` 기준 상대 경로이고, `src/`·`tests/`·`docs/ipc-contract.md`로 시작하는 Runtime 파일은 `packages/agent-runtime/` 아래다. 줄 번호는 묶음 브랜치 `feat/KAN-65-approval`의 c70870c(KAN-72 병합) 기준이다. 다만 `styles.css`의 줄 번호 전부와 1.4, 4장, 5.1의 실패 아이콘, 5.2, 5.5.3, 7.1, 10장 C6의 줄 번호는 `develop`의 e034924(KAN-24 병합) 기준이다. 그 가운데 5.1의 실패 아이콘, 7.1, 10장 C1·C2·C15와 두 자리 표의 줄 번호는 KAN-80에서 화면 코드를 고친 뒤의 값이다.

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
| 색 | Input 파랑·Work Step 보라·Output 초록. 카드마다 `--node-accent`·`--node-tint`·`--node-line`·`--node-ring` | `styles.css:1360-1400` |
| 선택 | 테두리 `--node-accent`, 바깥 고리 `--node-ring` | `styles.css:1385-1388` |
| 포트 | 카드 좌우의 원(`.react-flow__handle`), 테두리 `--node-accent` | `components/Graph.tsx:79-85`, `styles.css:1464-1469` |
| 연결 | 곡선 + 화살촉. 선택된 연결만 진하게 | `components/Graph.tsx:166-197` |

### 1.4 단계 상세(Inspector `Step` 탭)

계획 화면과 실행 흐름이 같은 `components/NodeInspector.tsx`의 `NodeInspector`를 쓴다(실행 흐름은 `features/Workflow.tsx:570-572`의 `StepDetail`을 거친다).

순서: eyebrow(카드 라벨) → 이름 → 목적 → 작업 지시 → 받는 자료(`IN · 포트`, 「○○의 포트」) → 내보내는 자료(`OUT · 포트`, 「→ ○○」) → 설정 요약 「Model Auto · Tool 없음」과 승인 지점·자동 수정·일부 입력 허용 줄 → 접힌 「고급 설정」(Model · Tool · 사람 확인 · 결과 보존 · 단계 ID) → 맨 아래 안내 상자 「저장된 계획은 읽기 전용입니다.」, 실행 흐름에서는 「실행 당시 계획입니다.」(`components/NodeInspector.tsx:101-171`). Input·Output에는 목적·작업 지시 대신 설명 한 줄이 있고 설정 요약과 고급 설정이 없다. 연결을 고르면 `CONNECTION` · 「데이터와 의존성」을 보인다(`features/Workflow.tsx:638-655`).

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
| `failed` | 실패 | `.status.failed` | 경고 삼각형(×로 바꾼다, D25) |
| `cancelled` | 취소 | `.status.cancelled` | 금지 표시 |
| `blocked` | 실행 준비 필요 | `.status.blocked` | 경고 삼각형 |
| `draft` / `checked` | 계획 준비 / 준비 확인 | `.status.ready` | 빈 원 |

모양 정의는 `styles.css:1805-1838`, `:2994-3000`. 회전은 `.spin`(`styles.css:1839`)이고 `prefers-reduced-motion`에서 멈춘다(`styles.css:2715-2722`).

### 1.7 알림 모양

| 모양 | 쓰는 곳 | 클래스 |
| --- | --- | --- |
| 안내 상자 | 실행 중 안내, 실행 전 확인 필요 | `.notice`, `.notice.small` (`styles.css:1210-1228`) |
| 오류 상자 | 「실행하지 못했습니다.」, 결과 문서 오류 | `.notice.error-notice` (`styles.css:2775`) |
| 개입 상자 | 실행 흐름의 실패 원인 | `.intervention`, `.intervention.error` (`styles.css:1867-1926`) |
| 토스트 | 다른 화면에 있을 때 끝난 작업·오류 알림(`role="alert"`, 닫기 버튼) | `.toast` (`styles.css:2363`), `app/App.tsx:125-132` |
| 확인 항목 줄 | 실행 전 확인 창의 자료·오류 | `.issue`, `.issue.error` (`styles.css:1780-1804`) |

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
| 오른쪽 | `배치 초기화` · `편집본 버리기` · `패널 접기` | `.text-button`. `편집본 버리기`는 위험 동작 모양 `.text-button.danger`(`styles.css:1060-1069`, 지금 편집 화면의 삭제·버리기 버튼이 쓴다) |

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

기획: FR-EDIT-04, 04의 Work Step 항목, NFR-UX-02. 지금 화면: `components/NodeInspector.tsx`(단계), `features/Workflow.tsx:638-655`(`EdgeDetail`, 연결).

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
| 10 | 사람 확인 | 비활성 선택 칸. 값은 `task.hitl_policy`: 없거나 `none`이면 「없음」, `before_run`이면 「승인 후 실행」, 그 밖의 값은 값 그대로. 아래 `.subtle` 「계획에 적힌 설정입니다. 여기서 바꾸는 기능은 아직 없습니다.」 `before_run`이면 한 줄 더: 「확인 이유: …」(`task.hitl_reason`, 없으면 「계획에 적힌 확인 이유가 없습니다.」) (D13) |
| 11 | 결과 보존 | 글자. 최종 검토 단계 「Artifact로 저장(answer.md)」, 나머지 「실행 기록에만 저장」 |
| 12 | 단계 ID | `code` 글자(`components/NodeInspector.tsx:127`) |

- Model·Tool의 `Auto`: 기본 보기에 7번 요약 한 줄 「Model Auto · Tool 없음」, 고급 설정에는 8·9번처럼 고를 수 없는 칸으로 둔다(D1 확정).
- Execution·Agent 항목은 보이지 않는다. 지금 Runtime에 대응하는 값이 없다(9장).
- 단계 종류별:
  - Input: 2만 수정 모양. 3·4 대신 지금 문구 「업무 요청과 실행 전에 입력한 자료가 이 단계에서 Workflow로 들어갑니다.」, 6.
  - Output: 2만 수정 모양. 지금 문구 「마지막 검토를 통과한 결과가 이 단계에서 전달됩니다.」, 5.
  - 최종 검토: 라벨 `REVIEW 0n`. 7 아래에 `.subtle` 「검토가 수정을 요청하면 최대 2번 자동으로 고칩니다.」(Runtime 기본 `maxRevisions` 2: `src/execution/run.ts:26`).
  - 일부 입력 허용 단계(`task.partial_input`이 `true`, KAN-48. 작업·최종 검토 모두): 7 아래에 `.subtle` 「일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.」 조작은 더하지 않는다. `workspace_query`의 단계 요약이 이 값을 `partial_input`으로 넘기고, 값이 없는 옛 기록은 `false`로 읽는다(KAN-57). 지금 코드도 이 자리다(`components/NodeInspector.tsx:116`).
  - 승인 지점이 있는 단계(`task.hitl_policy: "before_run"`, KAN-63. 작업·최종 검토 모두): 7 아래에 `.subtle` 「승인 후 실행 · 실행이 이 단계 앞에서 멈추고 승인을 기다립니다.」 `task.hitl_reason`이 있으면 이어서 「확인 이유: …」. 일부 입력 허용 줄과 같은 자리이고, 둘 다면 이 줄이 먼저다(D13). 두 필드는 계획에 있을 때만 조회 응답에 온다(`domain/workspace.ts:15-16`).
- 승인 지점의 다른 표시(D13):

| 자리 | 표시 |
| --- | --- |
| 계획 화면의 단계 카드(`components/Graph.tsx:123` 자리)·Steps 목록 줄 끝(`:278`) | `.pill` 「승인 후 실행」. 계획 화면에는 상태 배지가 없으므로 그 자리에 온다. 실행 화면에서는 상태 배지 옆이고, 결정한 뒤에는 5.6.4를 따른다 |
| Inspector `Preview`의 실행 방식(`features/Workflow.tsx:389-393`, `.mini-metrics`) | 「승인 지점 n」 하나 추가. 0이면 보이지 않음 |

- 「실행 전 승인」이라는 말은 쓰지 않는다. 계획 전체를 시작하기 전의 「실행 전 확인」 창과 `실행 승인` 버튼(`features/Workflow.tsx:435,490`)과 헷갈린다.
- 계획 생성기는 사용자가 요청이나 계획 수정에 확인하겠다고 적었을 때만 승인 지점을 붙인다(KAN-75, 승인 설계 5장 A2). 적지 않은 계획에는 이 표시가 없다.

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
| `Attention`(`reason` 없음) | 확인 필요 | ! 경고 삼각형 | `.status.waiting_approval` | 검토가 수정을 요청했지만 더 고치지 못하고 끝나 사람이 봐야 함(아래) |
| `Attention` + `reason: "approval"`(KAN-64) | 승인 대기 | 사람과 체크 | `.status.waiting_approval` | 이 단계를 실행하기 전에 사람의 승인을 기다림(5.6.1, D12) |
| `Failed` | 실패 | × | `.status.failed` | 이 단계에서 실패 |
| `Skipped` | 건너뜀 | – 대시 | `.status.pending` + 흐린 카드 | 앞 단계의 실패나 실행의 취소로 실행하지 않음, 이어한 실행에서 뺀 단계(5.5.2), 승인을 거절한 단계와 그 거절 때문에 돌지 않은 단계(5.6.4) |
| `Cancelled` | 취소됨 | ⊘ 금지 표시 | `.status.cancelled` | 사용자가 멈췄거나 전체 제한 시간이 지나 멈춤 |

- 기호는 기획(사용자 시나리오 3)의 `○ ◉ ✓ ! × –`를 따르고, 아이콘으로 그리되 **문구를 항상 함께** 보인다(P3).
- 「확인 필요」(`Attention`, `reason` 없음)가 되는 때는 둘이다: 자동 수정 한도를 넘었거나, 다시 돌릴 작성 단계가 없다(계약 4.4). 작성 단계를 이 실행에서 뺐거나 앞이 막혀 돌지 않았으면 자동 수정을 한 번도 하지 않고 끝날 수 있다. 화면은 둘을 나누지 않는다. 기록은 `node_runs[].status: "attention"`이다.
- `Failed`는 × 아이콘으로 `Attention`(경고 삼각형)과 구분한다(새 색은 만들지 않음). 단계의 「실패」뿐 아니라 실행 단위의 「실패」(`failed`)와, 같은 값과 같은 배지를 쓰는 계획의 「실패」도 ×다(D25, `components/ui.tsx:10,93-94`). 「검토 필요」 등은 경고 삼각형 그대로다.
- 배지의 글자색은 상태와 상관없이 하나다(7.1, D25). 상태는 문구·아이콘·바탕색으로 구분한다.
- `Completed`에 `reused: true`가 붙으면(이어한 실행에서 저장된 결과를 다시 쓴 단계) 「완료 · 재사용됨」이다. 완료의 한 갈래이고 새 상태 값이 아니다(5.5.1).
- `Skipped` 카드의 요약 자리에 원인 한 줄을 적어 직접 실패와 구분한다(FR-ERR-01, D2 확정). 화면은 원인 문구를 이벤트의 `reason`으로 고른다(KAN-40부터 `task.run`, KAN-46부터 `task.resume`. 계약 2.4·4.4). 실행이 끝난 기록에서는 같은 원인을 `node_runs[]`에서 읽는다(계약 3.10).

원인과 문구(문구는 D2·D9 확정 그대로, 거절 두 줄은 D16):

| 원인 | 문구 |
| --- | --- |
| 실패로 막힘 | 「앞 단계 ‘○○’이(가) 실패해서 실행하지 않았습니다.」 |
| 뺀 단계 때문에 막힘(KAN-49) | 「뺀 단계 ‘○○’의 결과가 없어 실행하지 않았습니다.」 |
| 이 실행에서 뺀 단계(KAN-49. `task.resume`, 그리고 뺀 단계가 있는 대기 기록을 이어받은 `task.approve`) | 「앞선 실행에서 실패해, 이 실행에서는 빼고 계속한 단계입니다.」 |
| 승인을 거절한 단계(KAN-72) | 「승인을 거절해서 실행하지 않은 단계입니다.」(D16) |
| 거절한 단계 때문에 막힘(KAN-72) | 「거절한 단계 ‘○○’의 결과가 없어 실행하지 않았습니다.」(D16) |
| 취소·전체 제한 시간 초과. 거절로 끝난 실행(5.6.5)에서 거절에 막히지 않았지만 돌지 않은 단계도 같다(함께 승인한 단계, 결정하지 않은 단계 포함. KAN-72) | 「실행이 멈춰서 실행하지 않았습니다.」 |
| 원인을 아직 모르거나 근거가 없음(기본) | 「앞 단계가 끝나지 않아 실행하지 않았습니다.」 |

‘○○’은 고른 원인에 해당하는 단계의 이름이다. 둘 이상이면 「‘○○’ 외 n개」이고, n은 같은 원인의 단계만 센다.

실행 중(이벤트)에 원인을 고르는 규칙. 이벤트에는 막은 단계 ID가 없고, 막힌 단계의 이벤트는 한 번만 온다(계약 4.4, `packages/agent-runtime/src/execution/run.ts:246-265`):

| 받은 이벤트 | 원인이 확인되는 때 | 그 전 |
| --- | --- | --- |
| `Skipped` + `cancelled` | 받는 즉시 취소. 거절로 끝난 실행에서도 이 값이 오고 문구도 같다(계약 4.4) | — |
| `Skipped` + `excluded` | 받는 즉시 이 실행에서 뺀 단계 | — |
| `Skipped` + `rejected`(KAN-72) | 받는 즉시 승인을 거절한 단계 | — |
| `Skipped` + `upstream_failed`, 어떤 단계의 `Failed` 바로 뒤에 이어 온 `Skipped` 묶음 안 | 받는 즉시 실패로 막힘. ‘○○’은 그 `Failed` 단계(계약 4.4 「그 단계의 아직 시작 안 한 후손에는 곧바로 각각 `Skipped`」) | — |
| `Skipped` + `upstream_failed`, `task.resume`·`task.approve`의 첫 이벤트 묶음 안(실행 맨 앞에 계획 순서로 오는 `excluded`·`rejected`·`upstream_failed`의 `Skipped`들) | 그 묶음이 끝났을 때(아래) 뺀 단계 때문에 막힘. ‘○○’은 막은 단계(아래) 중 `excluded`를 받은 단계 | 기본 문구. 계획 순서라 막힌 단계가 뺀 단계보다 먼저 올 수 있다(계약 4.4, `packages/agent-runtime/tests/resume-partial.test.ts:360-366`) |
| 위와 같은 첫 이벤트 묶음에 `rejected`가 있음(`task.approve`, 또는 거절을 이어받은 `task.resume`. KAN-72) | 그 묶음이 끝났을 때. 막은 단계(아래) 중 `rejected`를 받은 단계가 있으면 거절한 단계 때문에 막힘, `excluded`를 받은 단계만 있으면 윗줄. 둘 다 있으면 계획 순서로 앞선 단계의 원인을 따른다 | 기본 문구 |
| 그 밖의 `Skipped` + `upstream_failed` | 실행이 끝나 기록을 읽을 때(아래 표) | 기본 문구 |
| `reason` 없음(KAN-40 전, `run.start` 계열) | 근거 없음 | 기본 문구 |

- **묶음이 끝나는 때**: 묶음에 들지 않는 이벤트(다른 상태, 또는 `Skipped` + `cancelled`)가 처음 올 때다. 거절로 끝난 실행은 재사용한 단계가 없으면 묶음 바로 뒤에 `Skipped` + `cancelled`가 오거나 이벤트가 더 없다(`packages/agent-runtime/tests/approval-reject.test.ts:157-163`). 이벤트가 더 없으면 실행이 끝나 기록을 읽을 때 정한다.
- **막은 단계**: 이 단계가 받는 연결을 거슬러 올라가되 그 묶음에서 `Skipped`를 받은 단계로만 이어 가서 닿는, `excluded`·`rejected`를 받은 단계다. 일부 입력으로 도는 단계 너머의 앞 단계는 넣지 않는다. 기록의 `blocked_by`가 그렇게 정해지기 때문이다(`packages/agent-runtime/src/execution/partial.ts:41-43`).
- 실행 중 문구와 끝난 기록의 문구가 다를 수 있다. 예: 뺀 단계 a 때문에 막힌 m은 실행 중 뺀 단계 문구였다가, 그 뒤 앞 단계 b가 이 실행에서 실패하면 기록의 `blocked_by`가 `[a, b]`로 늘지만 m의 이벤트는 다시 오지 않는다(`src/execution/run.ts:256`). 실행이 끝나 기록을 읽으면 기록 쪽 규칙을 따른다.

끝난 기록(`node_runs[]`)에서 원인을 고르는 규칙(계약 3.10):

| 기록 | 원인 |
| --- | --- |
| `status: blocked`, `blocked_by` 중 `status: failed`인 단계가 있음 | 실패로 막힘. ‘○○’은 `blocked_by` 중 **실패한 단계**의 첫 단계(뺀 단계 ID로 실패 문구를 만들지 않는다) |
| `status: blocked`, `blocked_by`가 모두 `skip_reason: excluded`인 단계 | 뺀 단계 때문에 막힘. ‘○○’은 `blocked_by`의 첫 단계 |
| `status: blocked`, `blocked_by`에 `failed`가 없고 `skip_reason: rejected`인 단계가 있음(KAN-72) | 거절한 단계 때문에 막힘. 뺀 단계(`excluded`)와 섞여 있으면 `blocked_by`의 첫 단계의 원인을 따른다 |
| `status: skipped`, `skip_reason: excluded` | 이 실행에서 뺀 단계 |
| `status: skipped`, `skip_reason: rejected`(KAN-72) | 승인을 거절한 단계 |
| `status: skipped`, `skip_reason` 없음, 실행 `status: cancelled` | 취소. 거절로 끝난 실행(`error: "APPROVAL_REJECTED"`)에서 함께 승인했거나 결정하지 않았거나 아직 돌지 않은 단계도 이 모양이고 문구도 같다(계약 3.10 「거절」, `packages/agent-runtime/tests/approval-reject.test.ts:162`) |
| `status: skipped`, `skip_reason` 없음, 실행 상태가 그 밖(`failed` 등) | 기본 문구. 실행이 끝날 때 시작하지 않은 단계는 실행 상태와 상관없이 `skipped`가 되므로(`src/execution/run.ts:149`, KAN-29 ②의 실패 종료 기록 포함, 계약 3.10) 이 조합만으로 취소라고 하지 않는다 |
| `node_runs` 없는 옛 기록 | 기본 문구 |

- 사용자 취소와 전체 제한 시간 초과는 가르지 않는다. 둘 다 멈춘 단계 `Cancelled`, 뒤 단계 `Skipped` + `reason: "cancelled"`다(계약 4.4). 원인은 실행 결과의 오류 줄이 보인다(아래 `Cancelled` 항목). 거절로 끝난 실행은 멈춘 단계가 없어 `Cancelled`가 오지 않는다(계약 4.4).
- 뺀 단계와 거절한 단계에는 그 뒤 취소돼도 `cancelled`가 다시 오지 않으므로(계약 4.4, `src/execution/run.ts:155-157`) 처음 문구가 남는다.
- KAN-31 때의 규칙(같은 실행에서 멈춘 단계가 `Failed`인지 `Cancelled`인지로 고름)은 이벤트에 `reason`이 없던 때의 것이라 쓰지 않는다.
- `Cancelled`는 따로 「취소됨」 배지로 보이며(기획 FR-RUN-02에도 있는 상태다, 9장) 실패·건너뜀과 묶지 않는다(계약 열린 문제 1, D3 확정). 단계 이벤트는 사용자 취소와 전체 제한 시간 초과를 같은 `Cancelled`로 보낸다(시간 초과도 실행 상태가 `cancelled`라 멈춘 단계에 `Cancelled`가 간다, `src/execution/run.ts:133,153-162`). 그래서 문구는 「취소됨」 하나로 하고, 원인은 실행 결과의 오류 줄(`runErrorMessage`, `domain/run.ts:42-52`)이 보인다. 실행 결과의 오류 코드는 KAN-42부터 사용자 취소 `CANCELLED`, 시간 초과 `RUN_TIMEOUT`으로 나뉘어(`src/execution/run.ts:136-137`, `src/execution/errors.ts:22-26`) 오류 줄이 다른 문구를 보인다(KAN-42 전 기록의 `CANCELLED_OR_TIMEOUT`은 시간 초과 문구).
- Input·Output 카드는 이벤트가 없다(`src/execution/run.ts:16`). Input은 「완료」, Output은 실행이 완료로 끝나면 「완료」, 그 전에는 「대기」. 지금 기록 계산(`features/Run.tsx:31-32`)과 같다.
- 지금 배지 문구와 달라지는 것: 단계 상태로 쓸 때 `pending` 「미실행」 → 「대기」, `needs_review` 「검토 필요」 → 「확인 필요」. 실행 단위 상태 문구(Runs 목록의 「검토 필요」 등)는 그대로 둔다.

### 5.2 카드 위 모양

| 상태 | 카드 |
| --- | --- |
| 공통 | 상태 배지는 지금 자리(카드 본문 아래, `components/Graph.tsx:123`, `.step-body .status`) |
| 실행 중 | 테두리 `--node-accent`, 바깥 고리 `--node-ring`(지금 선택 표시와 같은 모양). 들어오는 연결만 움직이는 선 |
| 건너뜀 | 카드를 흐리게(투명도 0.45, `button:disabled`와 같은 정도). 배지 문구와 원인 한 줄(5.1)은 흐리게 하지 않는다(D24). 흐린 머리 글자와 단계 이름은 대비 기준의 예외다(7.1, D28) |
| 그 밖 | 카드 모양은 그대로, 배지만 바뀜 |

- Steps 목록 줄 끝에도 같은 배지(지금 실행 기록처럼, `components/Graph.tsx:278`).
- `prefers-reduced-motion`에서는 회전과 선 움직임이 멈추고 문구는 남는다(지금 전역 규칙 `styles.css:2715-2722`).

### 5.3 현재 위치 표시

- 진행 막대: 지금 Workflow 화면의 진행률 없는 막대(`.run-progress.indeterminate`) 대신 실행 흐름과 같은 완료 비율 막대(`.run-progress`). 접근 문구 「4단계 중 2단계 완료 · ‘초안 작성’ 실행 중」.
- Inspector `Preview`의 안내 상자: 지금 「실행 중입니다. 단계별 진행은 실행이 끝난 뒤 실행 기록에 표시됩니다…」(`features/Workflow.tsx:222-226`)를 「실행 중 · ‘초안 작성’(2/4)」으로 바꾸고, 아래에 단계별 한 줄 목록(지금 Activity 목록 모양 `.activity-list`, 점 `.activity-dot`).
- 타이틀바 「Workflow 실행 중」(`components/Titlebar.tsx:63-67`)은 그대로.

### 5.4 자동 수정 중 표시

근거: 총괄 결정(2026-12-17, 검토 단계 상태와 D4 확정)과 `task.run` 이벤트 순서. 검토가 수정을 요청하면 검토 단계는 `Completed`, 작성 단계와 검토 단계에 `Running`이 다시 온다. 한도(기본 2번)를 넘거나 다시 돌릴 작성 단계가 없을 때만 검토 단계가 `Attention`이다(5.1. `docs/ipc-contract.md`의 KAN-28 추가 절, `src/execution/run.ts:385-407`).

| 자리 | 표시 |
| --- | --- |
| 작성 단계 카드 | 「실행 중」 배지 옆에 `수정 1/2` 배지(`.status.running` 모양, ↻ 아이콘). 숫자는 이 실행에서 다시 돈 횟수 / 한도 |
| 검토 단계 카드 | 수정 요청 직후 「검토 완료 · 수정 요청」(`.status.completed`), 다시 돌 때 「실행 중 · 재검토」(`.status.running`) |
| 그 뒤 카드(Output) | 「대기」로 돌아감 |
| Inspector 단계별 목록 | 줄 하나 추가: 「검토가 수정을 요청했습니다 · 자동 수정 1/2」 |
| 진행 막대 접근 문구 | 끝에 「· 자동 수정 1/2」 |
| 한도를 넘었거나 다시 돌릴 작성 단계가 없을 때 | 검토 카드 「확인 필요」(5.1) |

### 5.5 이어한 실행의 표시 (KAN-59)

근거: 계약 2.4(이벤트의 `reason`·`reused`), 3.10(`execution.json`의 `resumed_from`·`resume`·`partial`·`node_runs[]`), 3.11(`task.resume`, 중단된 실행의 `recoverInterrupted`), 4.4(`task.resume`의 이벤트). 설계 `docs/architecture/resume-retry-design.md` 3장·4장, 5장 F1. 이어한 실행은 언제나 **새 실행 기록**이고 원래 기록은 바뀌지 않는다(설계 Q2, 총괄 결정 2026-12-17). 그래서 5.5.1~5.5.4와 5.5.6의 표시는 새 실행(새 `runId`)의 화면과 목록 줄에 붙고, 이어하기 때문에 원래 실행의 화면이 바뀌지는 않는다. 5.5.5 중단됨은 예외다. 이어하기와 상관없이 그 실행 기록 자체의 상태 표시라서, 중단이 확인된 원래 실행에 붙고 이어하기 전후 모두 같다(설계 Q2·Q4).

- 상태 값은 새로 만들지 않는다. 재사용됨은 완료의 한 갈래, 뺀 단계는 건너뜀의 한 갈래, 중단됨은 기록 상태 `running`의 한 경우다.
- 새 색을 만들지 않는다(P5). 모양은 지금 있는 `.status.*`, `.pill`(`styles.css:1084-1094`), `.notice.small`(`styles.css:1225-1228`), `.subtle`(`styles.css:1080-1083`)만 쓴다. 문구는 늘 함께 보인다(P3).
- 표시마다 붙은 `(D번호)`는 총괄이 2026-12-18에 확정한 결정이다([8장](#8-결정된-것) D6~D11).
- 조회(`workspace_query`)는 KAN-60(#115)부터 아래 기록 필드를 화면으로 넘기지만, 화면 표시(`features/`·`components/`)는 아직 이 값을 쓰지 않는다(KAN-53 #102, 10장 C8). KAN-60(#115) 뒤에도 Runs 목록 줄은 참일 때만 붙는 `resumed`(기록에 `resumed_from`이 있음)·`hasPartial`(기록에 `partial`이 있음)과 `files`만 받고, `resumed_from`·`resume`·`partial`·`node_runs`는 실행 하나를 열 때(`get_run`)만 받는다. 목록 줄의 표시는 이 값만으로 정한다. 이벤트 쪽 표시는 KAN-25(#62)의 실행 중 상태 틀 위에 얹는다.

#### 5.5.1 재사용됨 (D6 확정)

조건: 노드의 **지금 상태**를 먼저 본다. 「완료 · 재사용됨」은 지금 상태가 완료이고, 그 완료가 재사용한 시도에서 온 경우에만 붙는다.

- 실행 중: 그 노드가 같은 `runId`에서 마지막으로 받은 이벤트가 `Completed` + `reused: true`(계약 2.4·4.4). 그 뒤 `Running`·`Failed`·`Cancelled`·`Attention`이 오면 그 상태를 따른다(5.1·5.4).
- 끝난 기록: `node_runs[].status: completed`이고, 그 노드의 **마지막 시도**(실패·취소한 시도 포함)가 `cause: "reused"`·`status: "completed"`(계약 3.10 `node_runs[].attempts[]`).
- 재사용한 뒤 자동 수정으로 다시 돈 노드는 위 조건에 들지 않는다. 예: 시도 `reused/completed` → `revision/failed`이면 기록 상태는 `failed`이고 「실패」다(`packages/agent-runtime/src/execution/resume.ts:184-208`, `src/execution/run.ts:390-418`). `node_runs[].reused_from`은 앞서 완료된 재사용의 출처로 기록에 남으므로(계약 3.10) 배지를 고르는 데 쓰지 않는다.

| 자리 | 표시 | 근거 필드 |
| --- | --- | --- |
| 단계 카드 배지(`components/Graph.tsx:96`)·Steps 목록 배지(`:208`) | 「완료 · 재사용됨」, ✓ 체크, `.status.completed`(`styles.css:1816-1819`). 완료 배지와 같은 모양에 문구만 붙는다 | `reused`, `attempts[].cause` |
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

#### 5.5.3 일부 입력으로 실행한 단계 (D10·D29 확정)

조건: 이 실행에서 끝난 작업 단계(최종 검토 포함) 중, 받는 연결의 출처 작업 단계가 이 실행에서 뺀 단계(`skip_reason: "excluded"`)·거절한 단계(`skip_reason: "rejected"`, KAN-72)이거나 실행하지 않은 단계(`status: "blocked"`)인 것. 이벤트로는 같은 `runId`에서 그 출처가 `Skipped` + `excluded`·`rejected`·`upstream_failed`를 받은 경우다. 기록에는 이 사실을 담은 필드가 따로 없어서 계획 스냅샷의 연결과 `node_runs[]`로 판단한다(Runtime도 같은 규칙으로 빈 포트를 정한다: 계약 3.10 「확보된 결과로 계속」, `packages/agent-runtime/src/execution/partial.ts:37-40`. 10장 C9).

| 자리 | 표시 |
| --- | --- |
| 단계 카드·Steps 목록 | 상태 배지 옆에 `.pill` 「일부 입력」. 상태 배지는 그대로 둔다: 「완료」(재사용이면 「완료 · 재사용됨」), 최종 검토가 「확인 필요」로 끝났으면 「확인 필요」(아래, D29) |
| 실행 흐름 Inspector, 배지 아래 | `.notice.small` 「일부 입력으로 실행했습니다. 빠진 갈래의 내용은 이 단계 결과에 들어 있지 않습니다.」 |
| Inspector 「받는 자료」의 빠진 포트 줄(`.port-field`, `components/NodeInspector.tsx:71-93`) | `small` 끝에 「 · 빠짐」. 예: 「시장 조사의 summary · 빠짐」 |

- 계획 표시와 구분한다. 「일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.」(`.subtle`, `components/NodeInspector.tsx:116`, 4.1, KAN-57)는 계획이 허용한다는 표시라 모든 화면에서 보인다. 「일부 입력」 `.pill`과 「빠짐」은 **이 실행에서 실제로 입력이 빠졌을 때만** 보인다. 실행 흐름의 단계 상세(`StepDetail`을 같이 씀)에는 둘이 함께 보일 수 있다: 허용 줄은 설정 요약 아래(4.1), 실행 사실은 배지 아래 안내 상자.
- 허용 표시가 있어도 입력이 빠지지 않은 단계에는 「일부 입력」을 붙이지 않는다.
- 「확인 필요」로 끝난 최종 검토에도 위 세 자리 모두 「완료」일 때와 똑같이 보인다(D29). 조건은 이벤트 `Attention`(`reason` 없음) 또는 기록 `node_runs[].status: "attention"`이고, 이 실행에서 실제로 입력이 빠졌을 때다. 자동 수정을 몇 번 했는지는 보지 않는다. 한도를 넘어 끝났든 다시 돌릴 작성 단계가 없어 한 번도 고치지 않고 끝났든(5.1) 같다. 「승인 대기」(`Attention` + `reason: "approval"`, 기록 `waiting_approval`)는 아직 실행하지 않은 단계라 붙이지 않는다. 빠진 자료는 승인 요청 상자가 보인다(5.6.2).

#### 5.5.4 부분 결과 (D7 확정)

조건은 두 가지를 따로 확인한다. `partial`은 실행을 시작할 때 적혀 실패·취소로 끝난 기록, 중단된 기록, 승인 대기 기록에도 남으므로(`packages/agent-runtime/src/execution/run.ts:207-214,420-433`, `packages/agent-runtime/tests/resume-partial.test.ts:321-341`) `partial`만으로 결과가 만들어졌다고 하지 않는다.

- (가) 이 실행의 뺀 단계: 기록 `partial.excluded`가 비어 있지 않음(계획 순서. 이번 요청에서 뺀 단계와 부분 기록에서 이어받은 뺀 단계를 모두 담는다, 계약 3.10). 거절한 단계는 `partial.rejected`에 따로 있고 5.6.5가 다룬다.
- (나) 실제 결과물: 결과 화면이 고른 파일이 있음. 지금 결과 화면은 `answer.md`가 있으면 그것, 없으면 `run.files`의 첫 파일을 고른다(`features/Run.tsx:82`의 `primary`). 실패·취소로 끝난 기록은 파일이 없을 수 있고, 승인 대기 기록과 중단된 기록에는 파일이 없다.

| 자리 | (가)와 (나) 모두 | (가)만(결과물 없음) |
| --- | --- | --- |
| 결과 화면 상태 줄(`features/Run.tsx:173-176`) | 실행 상태 배지 오른쪽에 `.pill` 「부분 결과」. 실행 상태 배지는 그대로(완료면 「완료」) | `.pill`을 붙이지 않는다 |
| 결과 화면 제목(`h2`, `features/Run.tsx:177`) 아래 | `.notice.small` 「단계 n개를 빼고 만든 결과입니다: ‘○○’, ‘○○’. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.」 이름은 `partial.excluded` 순서 | `.notice.small` 「이 실행은 단계 n개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ‘○○’, ‘○○’.」 승인 대기로 끝난 실행은 5.6.5의 D23 문구를 쓴다 |
| 결과 지표(`.result-metrics`, `features/Run.tsx:178-191`) | 「완료 단계 n/m」 다음에 「뺀 단계 k」(같은 `span`·`b` 모양). 거절한 단계도 있으면 5.6.5의 순서를 따른다 | 같음 |
| 결과 문서 eyebrow(`features/Run.tsx:92`) | 실제로 고른 파일의 이름과 라벨 끝에 「 · 부분 결과」. 예: `answer.md · 최종 답변 · 부분 결과`, `needs_review` 기록이면 `draft.md · 미완료 초안 · 부분 결과` | 지금처럼(`RUN OUTPUT`), 덧붙이지 않는다 |
| Runs 목록 상태 칸(`features/Library.tsx:200-202`) | 배지 오른쪽에 `.pill` 「부분 결과」. 목록 줄은 `partial`을 받지 않으므로 (가)는 `hasPartial: true`, (나)는 `files`가 비어 있지 않음으로 판단한다(KAN-60). `hasPartial`은 거절한 단계만 있는 실행에도 온다(KAN-72, 5.6.5) | 붙이지 않는다 |
| 실행 흐름 eyebrow | 5.5.6의 붙임 문구를 따른다 | 같음 |

- 「완료 단계 n/m」의 m은 지금처럼 작업 단계 전부다. 뺀 단계와 그 때문에 실행하지 않은 단계는 완료에 들지 않는다.
- 부분 결과는 문제 상태가 아니라 사용자가 고른 결과라서 경고 모양(`.status.waiting_approval`)을 쓰지 않는다. 무엇이 빠졌는지는 안내 상자로 알린다.
- 부분 기록을 다시 이어한 실행에도 `partial`이 남는다(계약 3.10 「부분 기록을 다시 쓸 때」). `from`으로 뺀 단계를 다시 돌리면(그 단계를 고르거나 그 단계가 고른 단계의 후손) 그 단계는 `partial.excluded`에서 빠진다(`packages/agent-runtime/src/execution/resume.ts:113-130`). 일부만 되살리면 남은 뺀 단계만 있고, 모두 되살리면 두 경우로 나뉜다.
  - 거절한 단계가 없으면 새 기록에 `partial`이 없고, 부분 결과 표시도 붙지 않는다(`tests/resume-partial.test.ts:348-351`. 거절이 섞이지 않은 기록의 테스트다).
  - 거절한 단계가 남아 있으면 `partial`은 `excluded`가 빈 채 `rejected`와 함께 남는다(`packages/agent-runtime/src/execution/resume.ts:151-164`, `src/execution/run.ts:202-213`). 이 절의 「뺀 단계」 안내와 지표는 보이지 않고, 「부분 결과」를 비롯한 거절 쪽 표시는 5.6.5대로 계속된다(D18, 다시 승인을 기다리며 끝나면 D23). 거절 때문에 최종 검토까지 막혀 끝나는 실행만 예외로 `partial`이 없다(D17). 거절한 단계도 `from`으로 다시 돌면 거절이 지워지고 다시 묻는다(계약 3.10 「거절」).
- 결과물이 없는 승인 대기 실행에는 「결과를 만들기 전에 끝났습니다」를 쓰지 않는다. 승인하면 이어지기 때문이다(5.6.5, D23).
- `hasPartial`만 보고 목록에 「부분 결과」를 붙이면 틀린다. 결과물이 없는데 `hasPartial`이 오는 실행은 셋이다: 뺀 단계나 거절한 단계가 있는 채 다시 승인을 기다리며 끝난 실행, 그런 실행이 중단된 기록, 작업 단계를 하나도 끝내지 못하고 실패하거나 취소된 실행. 모두 `files`가 비어 있으므로 (나)로 걸러진다(`packages/agent-runtime/src/execution/report.ts:19-30`, `apps/desktop/src-tauri/src/workspace/mod.rs:585-625`).

#### 5.5.5 중단됨 (D8 확정)

적용 대상: 중단이 확인된 **그 실행 기록 자체**(이어하기의 원래 실행이 되는 기록)다. 이어한 새 실행에는 붙지 않는다(새 실행은 5.5.6, 근거 필드는 새 기록의 `resume.recovered_interrupted: true`).

조건: 기록 `status: "running"`인데 원래 실행 프로세스가 끝난 것으로 확인된 실행(설계 Q4, 계약 3.11 `recoverInterrupted`). 이 구분은 KAN-52(#101)가 만든다. 구분이 오기 전에는 지금 표시 「실행 중으로 기록됨」(`components/ui.tsx:9`)을 그대로 둔다.

| 자리 | 표시 |
| --- | --- |
| 실행 상태 배지: Runs 목록(`features/Library.tsx:201`), 결과 화면(`features/Run.tsx:174`), 실행 흐름(`:251`) | 「중단됨」, ⏸ 일시정지 기호(원 안의 두 줄), `.status.paused`(`styles.css:1829-1834`. 지금 쓰는 화면이 없고 `.status.waiting_approval`과 같은 색) |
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
| `resume.kind: "approval"`(KAN-64) | 승인 결정 후 이어한 실행(D19) | 5.6.6 |
| `resume.recovered_interrupted: true`(위 어느 것과도, 승인 결정은 빼고) | 같음 | Run 번호 앞에 「중단된 」. 예: 「중단된 Run ab12cd34에서 이어 실행했습니다」 |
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

### 5.6 실행 중 승인의 표시 (KAN-70)

근거: 승인 설계 `docs/architecture/approval-design.md` 3.1~3.3·4.2~4.5·6장, 계약 2.4(이벤트의 `reason`)·3.10(`execution.json`의 `waiting_approval`·`approval_request`·`approvals[]`·`resume`)·3.12(`task.approve`)·4.4(이벤트). 거절은 계약 3.10 「거절」에 있다.

- 계획에 승인 지점(`task.hitl_policy: "before_run"`)이 있는 단계가 실행할 준비가 되면, Runtime은 그 단계를 실행하지 않고 기다린다. 다른 갈래가 실패 없이 모두 끝나면 실행을 `waiting_approval`로 **끝낸다**. 결정하면 원래 기록은 그대로 두고 새 실행 기록이 생긴다(설계 Q1, 계약 3.12).
- 승인 대기와 승인은 KAN-64(PR #128), 거절은 KAN-72(PR #142)가 만들었고 둘 다 묶음 브랜치에 병합됐다. 거절 쪽 표시는 KAN-72의 기록과 이벤트(`packages/agent-runtime/tests/approval-reject.test.ts`, 고정 파일 `apps/desktop/tests/fixtures/approval-rejected-records.json`·`approval-rejected-reply.json`)에 대조했다(KAN-73). 화면은 아직 없다(10장 C11·C12).
- 새 색을 만들지 않는다(P5). 문구는 늘 함께 보인다(P3). 이 절의 UI 결정은 D12~D23이다(8장, D12~D21 2026-12-22, D22·D23 2026-12-23 확정).
- 승인·거절 버튼의 자리와 이름, 누른 뒤 이동, 거절 전 확인 창은 UX라 정하지 않는다(11장).

#### 5.6.1 승인 대기 (D12·D22)

| | 승인 대기 | 확인 필요 |
| --- | --- | --- |
| 뜻 | 실행하기 전에 사람의 승인을 기다림 | 검토가 수정을 요청했지만 더 고치지 못하고 끝나 사람이 초안을 봐야 함(5.1) |
| 이벤트 | `Attention` + `reason: "approval"` | `Attention`, `reason` 없음 |
| 단계 기록 | `node_runs[].status: "waiting_approval"` | `node_runs[].status: "attention"` |
| 실행 기록 | `status: "waiting_approval"` | `status: "needs_review"`(실행 단위 문구는 지금처럼 「검토 필요」, 5.1) |
| 문구 | 「승인 대기」 | 「확인 필요」 |
| 기호 | 사람과 체크(lucide `UserCheck`) | ! 경고 삼각형 |
| 모양 | `.status.waiting_approval`(`styles.css:1829-1834`) | 같음 |

- 두 배지는 색이 같고 **문구와 아이콘으로** 가른다. `Attention`에 `approval`이 아닌 모르는 `reason`이 오면 「확인 필요」로 보인다.
- 승인 대기로 끝난 실행에서 기다리는 단계 뒤의 아직 시작하지 않은 단계는 기록이 `pending`이고 이벤트가 없다(계약 3.10). KAN-74(#150) 전에 만든 기록에서는, 앞에서 빼거나 거절한 단계가 있는 병렬 계획이면 `queued`로 남은 것도 있다(계약 3.10). 둘 다 「대기」(5.1)로 보인다. 「건너뜀」이 아니다. 뺀 단계나 거절한 단계 때문에 이미 막힌 단계는 기다리는 단계 뒤에 있어도 `blocked`이고 「건너뜀」이다(5.5.2·5.6.4).

| 자리 | 표시 | 근거 필드 |
| --- | --- | --- |
| Runs 목록 상태 칸(`features/Library.tsx:201`), 계획 화면 「이 계획의 실행」 줄(`features/Workflow.tsx:262`), 결과 화면(`features/Run.tsx:174`), 실행 흐름(`:251`) | 「승인 대기」 배지 | 실행 `status` |
| 사이드바 최근 실행(`components/Sidebar.tsx:178`) | 배지 없이 글자로 「승인 대기」 | 실행 `status` |
| Runs 통계 「확인 필요」(`features/Library.tsx:167-170`) | 승인 대기 실행도 센다. 사람이 봐야 하는 실행을 세는 자리다. 이미 결정한 기록(`approvalDecided: true`)은 세지 않는다(아래, D22) | 실행 `status`, `approvalDecided` |
| 단계 카드 배지(`components/Graph.tsx:96`)·Steps 목록 배지(`:208`) | 「승인 대기」 배지 | `node_runs[].status` |
| 카드 요약 자리(`components/Graph.tsx:95`)·Steps 목록 요약(`:206`) | 확인 이유. 없으면 「이 단계를 실행하기 전에 승인을 기다립니다.」 카드에서는 지금 규칙대로 3줄까지만 보이고(`styles.css:1435-1446`), 전체는 요청 상자(5.6.2)에 있다 | `approval_request.reason` |
| 결과 화면 제목(`h2`, `features/Run.tsx:177`) | 「‘○○’ 단계 앞에서 승인을 기다리며 멈췄습니다.」 둘 이상이면 「단계 n개 앞에서 승인을 기다리며 멈췄습니다.」 방금 끝난 실행과 다시 연 기록이 같은 문구다 | `node_runs[]` |
| 결과 지표(`features/Run.tsx:178-191`) | 「완료 단계 n/m」 다음에 「승인 대기 k」. 기다리는 단계는 완료로 세지 않는다 | `node_runs[].status` |
| 다른 화면에 있을 때의 토스트(`app/store.ts:152`) | 「승인을 기다리며 멈췄습니다 · 실행 기록에서 기다리는 단계를 확인하세요.」 | 응답 `status` |

- 결과물은 없다. 승인 대기 기록에는 `draft.md`·`review.md`를 만들지 않는다(`packages/agent-runtime/src/execution/report.ts`의 `pendingArtifacts`). 결과 문서 자리는 지금 문구 「저장된 결과 본문이 없습니다.」(`features/Run.tsx:108`) 그대로다.
- **실행은 승인 대기가 아닌데 기다리던 단계가 있는 기록**: 다른 갈래가 실패하면 실행은 `failed`이고 기다리던 단계는 `waiting_approval`로 남는다(계약 3.10). 기다리는 동안 취소돼도 그 단계에는 이벤트가 다시 오지 않는다(계약 4.4). 이때 실행 배지는 「실패」·「취소」, 단계 배지는 「승인 대기」 그대로이고, 요청 상자의 문구만 5.6.2처럼 바꾼다.
- 결정한 뒤에도 원래 기록은 `waiting_approval`로 남는다(계약 3.12). 위 제목을 「멈췄습니다」로 적은 것은 결정 뒤에 읽어도 틀리지 않게 하기 위해서다.

**이미 결정한 기록** (D22): 실행 줄에 `approvalDecided: true`가 있는 승인 대기 기록이다. 이 값은 목록, 계획 화면, `get_run`에 모두 온다(계약 3.10 「거절」).

| 자리 | 표시 |
| --- | --- |
| 실행 배지: Runs 목록(`features/Library.tsx:201`), 「이 계획의 실행」 줄(`features/Workflow.tsx:262`), 결과 화면(`features/Run.tsx:174`), 실행 흐름(`:251`) | 「승인 대기 · 결정함」. 아이콘은 「승인 대기」와 같은 사람과 체크, 모양은 노란색이 아닌 `.status.ready`(`styles.css:2994-2997`) |
| 사이드바 최근 실행(`components/Sidebar.tsx:178`) | 글자로 「승인 대기 · 결정함」 |
| Runs 통계 「확인 필요」(`features/Library.tsx:167-170`) | 세지 않는다 |
| 결과 화면 제목(`features/Run.tsx:177`), 지표 「승인 대기 k」 | 그대로. 이 기록에 남은 사실이다 |
| 요약 상자(5.6.2) 자리: 결과 화면 지표 아래, 실행 흐름 Inspector 맨 위 | 요약 상자 대신 `.notice.small` 「이 기록의 승인 요청은 이미 결정했습니다. 결정한 뒤의 실행은 새 기록으로 남고, 이 기록은 바뀌지 않습니다.」 |
| 단계 카드·Steps 목록의 배지와 요약 자리 | 그대로 「승인 대기」. 배지는 실행 배지만 바뀐다(위의 실패한 실행에 남은 기다리던 단계와 같은 틀) |
| 요청 상자(5.6.2) | 2를 「‘○○’ 단계는 실행 전 승인을 기다리고 있었습니다.」로 바꾸고, 맨 아래 `.subtle` 「이 기록에서는 이미 결정해서 다시 결정할 수 없습니다.」 결정할 수 없으므로 8은 보이지 않는다 |

- **값이 없으면 5.6.1의 「승인 대기」 그대로다.** 값이 없는 것은 결정한 기록을 찾지 못했다는 뜻이고, 결정하지 않았다는 뜻이 아니다. 그래서 어디에도 「아직 결정하지 않았습니다」 같은 문구를 쓰지 않는다.
- 무엇을 결정했는지(승인·거절), 어느 단계를 결정했는지, 어느 실행으로 이어졌는지는 이 기록의 응답에 없다. 일부 단계만 결정했어도 이 값이 온다. 그래서 문구는 기록 전체에 대해 「결정」까지만 말하고, 단계마다 「승인함」·「거절함」을 붙이지 않는다. 무엇을 결정했는지는 이어진 실행이 보인다(5.6.6).
- 이어진 실행이 다시 승인을 기다리며 끝났으면 그 새 기록은 「승인 대기」다. 그 기록도 조회에 `approvalDecided: true`가 있으면 여기 규칙을 따른다. 노란 「승인 대기」 배지로 남는 것은 결정을 받을 기록과, 결정했더라도 결정한 기록을 찾지 못한 기록이다.

#### 5.6.2 승인 요청의 구성 (D14·D15·D21)

기획 FR-HITL-01은 「사용자는 내용과 영향을 확인하고 승인 또는 거부할 수 있어야 한다」이다. 내용은 요청 상자의 2~7번, 영향은 8번이 보인다.

모양은 지금 있는 개입 상자 `.intervention`(`styles.css:1867-1919`)이다. 두 가지로 보인다.

**요약 상자**: 결과 화면의 지표 아래(`features/Run.tsx:191` 다음)와 실행 흐름 Inspector 맨 위(지금 오류 상자 자리, `:316-324`). 실행 `status`가 `waiting_approval`일 때만 보인다.

| 순서 | 내용 | 근거 필드 |
| --- | --- | --- |
| 1 | `h3` 「승인을 기다리는 단계 n개」 | `node_runs[].status: "waiting_approval"` |
| 2 | 단계마다 한 줄: 단계 이름(`strong`) + 확인 이유(`p`). `node_runs[]` 순서(계획의 노드 순서) | 계획 그래프의 `name`, `approval_request.reason` |

**요청 상자**: 기다리는 단계를 고른 실행 흐름 Inspector, 상태 배지 아래(`features/Run.tsx:327` 다음, `StepDetail` 앞). 상자 하나에 단계 하나다. 여러 단계가 함께 기다리면 요약 상자가 모두를 보이고, 요청 상자는 고른 단계의 것만 보인다. 한 계획의 승인 지점은 3개 이하다(설계 4.1).

| 순서 | 항목 | 표시 | 근거 필드 |
| --- | --- | --- | --- |
| 1 | 머리 | eyebrow 「승인 요청」(`.intervention .eyebrow`) | — |
| 2 | 단계 이름 | `h3` 「‘○○’ 단계를 실행하기 전에 승인이 필요합니다.」 이름을 못 찾으면 노드 ID(지금 `stepName` 규칙, `features/Run.tsx:159`) | `node_runs[].node_id` |
| 3 | 단계 목적 | `p` 「목적: …」 글자 그대로. 자르지 않고 줄을 바꾼다. 값이 없거나 비어 있으면 이 줄을 보이지 않는다. 아래 단계 상세의 「목적」과 같은 값이다(`features/Workflow.tsx:420-425`) | 계획 그래프의 `task.purpose` |
| 4 | 확인 이유 | `p` 「확인 이유: …」 글자 그대로(Markdown으로 그리지 않음). `null`이면 「계획에 적힌 확인 이유가 없습니다.」 | `approval_request.reason` |
| 5 | 요청 시각 | `.subtle` 「2026. 12. 22. 오전 9:00:00에 요청」(지금 `formatTime` 형식, `domain/workspace.ts:128-131`) | `approval_request.requested_at` |
| 6 | 받을 자료 | 소제목 「승인하면 받는 자료 n개」. 포트마다 접힌 줄 하나(아래) | `approval_request.input_refs` |
| 7 | 빠진 자료 | 있을 때만. `.port-field` 한 줄 「IN · 포트」 「‘○○’의 결과 · 빠짐」. 그 아래 `.subtle` 「빠진 자료 없이 실행하는 단계입니다.」 | `approval_request.missing[]`의 `port`·`source_node` |
| 8 | 거절하면 | 소제목 「거절하면」과 영향 줄(아래 「거절의 영향」) (D21) | `approval_request.reject_impact`, `node_runs[].status` |

받을 자료 한 줄:

- 모양은 실행 전 확인 창의 업무 요청과 같은 접기(`details.advanced`, `features/Workflow.tsx:294-297`)이고 처음엔 접혀 있다. 접힌 줄은 「IN · in_a · 자료 조사의 summary · 12,345자」다. 출처 이름은 `input_refs[포트].node_id`의 단계 이름, 그 포트는 `input_refs[포트].port`다.
- 값은 `step_index`가 없으면 같은 응답의 `inputs[port]`, 있으면 `steps[step_index].outputs[port]`다(계약 3.10). 화면이 계획 연결로 값을 다시 찾지 않는다.
- 줄 순서는 계획의 `input_ports` 순서다. 조회 응답의 `input_refs`는 포트 이름순으로 온다(Rust `BTreeMap`, `apps/desktop/src-tauri/src/workspace/mod.rs:240-249`).
- 펼치면 `pre.artifact-preview`(`styles.css:2034-2040`)에 **글자 그대로** 보인다. Markdown으로 그리면 링크 주소나 주석처럼 단계가 실제로 받는 글자 일부가 보이지 않을 수 있어서다.
- **아주 긴 값**: 자르지 않는다. 접힌 줄의 글자 수로 길이를 알리고, 펼친 상자는 높이가 화면의 절반까지이고(`max-height: 50vh`) 안에서 스크롤한다. 값의 크기에는 한도가 있다: 업무 자료는 하나에 20,000자(`domain/run.ts:29`), 기다리는 단계의 프롬프트 전체는 40,000자 안이다(계약 4.4).
- 가리키는 값이 응답에 없으면 그 줄은 접기 없이 「IN · in_a · 값을 읽지 못했습니다」다.
- `input_refs`와 `missing` 어디에도 없는 포트(사용자가 넣지 않은 선택 자료)는 요청 상자에 줄을 만들지 않는다. 포트 자체는 아래 「받는 자료」(1.4)에 지금처럼 보인다.

**거절의 영향** (D21): 요청 상자의 8번, 받을 자료와 빠진 자료 다음이다. 아래에서 해당하는 줄만 위에서부터 보인다. 줄은 `p`, 마지막 두 줄은 `.subtle`이다.

| 경우 | 문구 | 근거(따로 적지 않으면 `node_runs[].approval_request.reject_impact`의 값) |
| --- | --- | --- |
| 최종 검토까지 막힘(기다리는 단계가 최종 검토인 경우 포함) | `strong` 「최종 검토를 할 수 없어, 최종 결과 없이 실행이 끝납니다.」 | `final_review_blocked: true` |
| 함께 실행하지 않는 단계가 있음 | 「함께 실행하지 않는 단계 n개: ‘○○’, ‘△△’」 이름은 줄이지 않고 계획의 노드 순서로 모두 적는다. 최종 검토가 막히면 최종 검토도 여기에 든다(기다리는 단계가 최종 검토 자신이면 들지 않는다) | `final_review_blocked: false`이면 `blocked`, `true`이면 같은 기록의 `node_runs[]`에서 `status`가 `pending` 또는 `queued`인 단계 전부. 해당하는 단계가 없으면 이 줄은 보이지 않는다. 둘 다 이미 계획 순서다 |
| 일부 입력으로 계속 도는 단계가 있음 | 「빠진 자료가 있는 채로 실행하는 단계 n개: ‘○○’」 | `final_review_blocked: false`이고 `partial`이 비어 있지 않음 |
| 최종 검토까지 막히지 않음 | 「나머지 단계는 계속 실행하고, 결과에는 이 단계의 내용이 빠집니다.」 | `final_review_blocked: false` |
| 여러 단계가 함께 기다림, 최종 검토까지 막히지 않음 | `.subtle` 「이 단계만 거절했을 때의 영향입니다. 함께 기다리는 단계도 거절하면 실행하지 않는 단계가 늘 수 있습니다.」 | `node_runs[]` 중 `waiting_approval`이 둘 이상, `final_review_blocked: false` |
| 여러 단계가 함께 기다림, 최종 검토까지 막힘 | `.subtle` 「함께 기다리는 단계를 같이 승인해도 실행하지 않습니다.」 최종 검토까지 막히면 모델을 부르지 않고 끝내기 때문이다(계약 3.10 「거절」) | 같음, `final_review_blocked: true` |

- `reject_impact`는 Runtime이 단계를 대기로 둘 때 실제 실행과 같은 규칙(`exclusionPlan`)으로 계산해 기록에 남긴다(`packages/agent-runtime/src/execution/partial.ts:48-69`). 화면은 막히는 단계를 계획 연결로 다시 계산하지 않는다. 이 값과 기록에 있는 단계 상태만 읽는다.
- 이미 앞에서 빼거나 거절한 단계와 그 때문에 막힌 단계는 둘째 줄에 들지 않는다. 기록에서 상태가 `skipped`나 `blocked`이고, `reject_impact.blocked`에는 이번 거절로 **새로** 실행하지 않게 되는 단계만 온다. 거절하는 단계 자신과 함께 기다리는 단계(`waiting_approval`)도 들지 않는다. 함께 기다리는 단계는 위 표의 `.subtle` 줄이 알린다.
- **`final_review_blocked: true`이면 `partial`은 보이지 않는다.** 병렬 계획에서는 최종 검토가 막히는데도 `partial`에 단계가 들어 있을 수 있다. 그때는 실행이 바로 끝나 그 단계도 돌지 않으므로, 「빠진 자료가 있는 채로 실행하는 단계」로 보이면 틀린다(계약 3.10 「거절」, `src/execution/run.ts:205-218`).
- **`final_review_blocked: true`이면 둘째 줄에 `blocked`를 쓰지 않는다.** 병렬 계획에서는 `blocked`에 없는 단계(일부 입력을 받는 합류 단계와 그 뒤 단계)도 돌지 않아 수가 모자랄 수 있다. 거절하면 실행이 바로 끝나므로, 대기 기록에서 아직 시작하지 않은 단계(`pending`·`queued`)가 모두 실행하지 않는 단계다. `pending`만 세면 5.6.1의 `queued`로 남은 단계가 빠진다. 순차 계획에서는 `blocked`와 같다.
- 지금 순차 계획에서는 어느 단계를 거절해도 최종 검토까지 막힌다(설계 3.3). 그래서 첫 줄과 둘째 줄이 보이고, 기다리는 단계가 최종 검토 자신이면 함께 실행하지 않는 단계가 없어 첫 줄만 보인다.
- 여러 단계를 함께 거절한 영향은 값으로 오지 않는다. 단계별 값을 합쳐 구할 수도 없다(까닭과 보기는 계약 3.10 「거절」). 그래서 위 표의 `.subtle` 줄로만 알린다.
- 요약 상자에는 넣지 않는다. 결정하는 자리를 정할 때(11장)는 그 자리에서 내용과 영향이 함께 보여야 한다(FR-HITL-01).
- `reject_impact`가 없는 기록(KAN-72 전에 만든 대기 기록)에서는 한 줄만 보인다: 「이 단계의 결과를 받는 단계도 실행하지 않을 수 있습니다.」 그런 기록도 거절할 수 있고, 화면은 영향을 계산하지 않으므로 단정하지 않는 이 문구를 그대로 둔다. 값의 형식이 어긋난 기록은 조회가 `node_runs`를 통째로 빼므로(`apps/desktop/src-tauri/src/workspace/tests.rs:786-788`) 아래 표의 마지막 줄(`approvalDecided: true`이면 그 윗줄)을 따른다.

그 밖의 경우:

| 경우 | 표시 |
| --- | --- |
| 실행이 `failed`·`cancelled`이거나 중단됨(5.5.5)인데 단계가 `waiting_approval` | 2를 「‘○○’ 단계는 실행 전 승인을 기다리고 있었습니다.」로 바꾸고, 맨 아래 `.subtle` 「이 기록에서는 승인할 수 없습니다. 이어서 실행해 이 단계에 다시 오면 다시 묻습니다.」(계약 3.12는 `waiting_approval` 실행만 받는다). 결정할 수 없으므로 8은 보이지 않는다 |
| 실행이 `waiting_approval`이고 `approvalDecided: true` | 요약 상자와 요청 상자를 5.6.1의 「이미 결정한 기록」대로 바꾼다(D22). `node_runs`나 `approval_request`를 읽지 못한 기록도 요약 상자 자리에는 D22의 안내 한 줄을 둔다 |
| 실행이 `waiting_approval`이고 `approvalDecided`가 없는데 `node_runs`나 `approval_request`를 읽지 못함(어긋난 값은 조회가 그 필드를 뺀다, 계약 3.10) | 요약 상자에 「승인을 기다리는 단계의 정보를 읽지 못했습니다.」 |

- Tool·Action·Risk는 단계 승인에 없으므로 자리를 만들지 않는다(9장).

#### 5.6.3 실행 중에 승인 지점에 닿았을 때

화면 틀은 KAN-25(#62)의 실행 중 표시(5.3)다. 이벤트에는 단계 ID·상태·`reason`만 있으므로 요청 시각·받을 자료·거절의 영향은 보이지 않는다. 확인 이유는 계획 그래프의 `task.hitl_reason`에서 읽는다.

| 자리 | 표시 |
| --- | --- |
| 단계 카드·Steps 목록 | 「승인 대기」 배지와 요약 자리 문구(5.6.1). `Running` 없이 바로 온다(계약 4.4) |
| 진행 막대 접근 문구(5.3) | 「4단계 중 1단계 완료 · ‘초안 작성’ 승인 대기」. 함께 도는 단계가 있으면 「 · ‘자료 조사’ 실행 중」도 붙는다. 기다리는 단계는 완료로 세지 않는다 |
| Inspector `Preview` 안내 상자(5.3) | 줄 하나 추가: 「‘초안 작성’ 승인 대기 · 이 실행이 끝나기 전에는 승인할 수 없습니다.」 다른 갈래가 도는 동안에는 결정을 받지 않는다(설계 3.1 「한계」) |
| Inspector 단계별 목록(5.3) | 「승인 대기」 배지, 점은 기본 `.activity-dot` |

#### 5.6.4 결정한 단계 (D16·D20)

결정은 새 실행의 `approvals[]`에 `{node_id, decision, decided_at, asked_in}`으로 남는다. 앞선 실행에서 이어받은 결정도 함께 있다(계약 3.10). 승인자는 기록하지 않으므로 화면에도 자리를 두지 않는다(총괄 결정 2026-12-18).

| 단계 | 카드·Steps 목록 | 실행 흐름 Inspector, 배지 아래 | 근거 필드 |
| --- | --- | --- | --- |
| 승인한 단계 | 상태 배지는 그 단계의 상태 그대로(실행 중·완료·실패 등) + 옆에 `.pill` 「승인함」 | `.subtle` 「2026. 12. 22. 오전 9:05:00에 승인했습니다 · Run ab12cd34에서 물음」 | `approvals[]` 중 `decision: "approved"`. Run 번호는 `asked_in` 앞 8자 |
| 거절한 단계 | 「건너뜀」 배지(– 대시, `.status.pending` + 흐린 카드, 5.2), 요약 자리에 원인 한 줄 「승인을 거절해서 실행하지 않은 단계입니다.」 | `.subtle` 「2026. 12. 22. 오전 9:05:00에 거절했습니다 · Run ab12cd34에서 물음」 | `skip_reason: "rejected"`, `approvals[]` 중 `decision: "rejected"`, 이벤트 `Skipped` + `reason: "rejected"` |
| 거절 때문에 실행하지 않은 단계 | 「건너뜀」 배지, 원인 한 줄 「거절한 단계 ‘○○’의 결과가 없어 실행하지 않았습니다.」 | `.subtle` 「‘○○’을(를) 거절한 실행이라 이 단계에 필요한 입력이 없었습니다.」 | `status: "blocked"` + `blocked_by`(거절한 단계가 들어 있음), 이벤트 `Skipped` + `reason: "upstream_failed"` |

- 원인 문구를 언제 고르는지는 5.1의 두 규칙 표를 따른다.
- 승인한 단계의 `.pill`은 계획의 「승인 후 실행」(4.1) 자리에 대신 들어간다. 한 카드에 둘을 함께 보이지 않는다. 기다리는 단계와 거절한 단계는 배지와 원인 줄이 이미 말하므로 `.pill`을 붙이지 않는다. 아직 닿지 않은 승인 지점에는 「승인 후 실행」이 남는다.
- 저장된 결과를 다시 쓴 단계도 `approvals[]`에 있으면 「완료 · 재사용됨」 옆에 「승인함」을 붙인다.
- **승인했지만 돌지 않은 단계**: 다른 단계의 거절로 실행이 끝나면(5.6.5) 함께 승인한 단계는 `skipped`(`skip_reason` 없음)로 끝나고 승인은 `approvals[]`에 남는다. 카드는 「건너뜀」 배지 + 「승인함」 `.pill` + 원인 한 줄 「실행이 멈춰서 실행하지 않았습니다.」다. 「승인함」은 결정을, 배지와 원인 줄은 실행 여부를 말하므로 돌았다고 읽히지 않는다. Inspector의 「…에 승인했습니다」도 결정한 시각만 말한다. 실행이 왜 멈췄는지는 5.6.5의 제목과 안내 상자가 말한다.
- **결정하지 않은 채 끝난 단계**: 같은 실행에서 결정하지 않은 단계도 「건너뜀」 + 같은 원인 줄이다. 새 기록에는 `waiting_approval`도 `approval_request`도 없으므로 「승인 대기」 배지, 요청 상자, 「승인 대기 k」를 보이지 않는다. 계획의 「승인 후 실행」 `.pill`은 남는다.
- 거절한 단계의 결과를 받던 단계가 일부 입력으로 실행되면 5.5.3과 같게 `.pill` 「일부 입력」을 붙인다.

#### 5.6.5 거절한 뒤의 실행 (D17·D18)

거절하면 그 단계를 빼고 확보된 결과로 계속하고, 최종 검토까지 막히면 모델을 부르지 않고 `cancelled` + `error: "APPROVAL_REJECTED"`로 끝난다(설계 3.3, 계약 3.10 「거절」, 총괄 결정 2026-12-18). 이때 다시 묻지 않는다. 함께 승인했거나 결정하지 않은 단계도 돌지 않는다(5.6.4).

**거절로 끝난 실행** (D17)

| 자리 | 표시 | 근거 필드 |
| --- | --- | --- |
| 실행 배지(목록·결과 화면·실행 흐름) | 지금 `cancelled` 표시 그대로 「취소」 ⊘ | 실행 `status` |
| 결과 화면 제목(`features/Run.tsx:177`) | 「거절한 단계 없이는 결과를 만들 수 없어 실행을 끝냈습니다.」 | `error: "APPROVAL_REJECTED"` |
| 결과 문서의 오류 자리(`features/Run.tsx:93-97`) | 오류 상자(`.notice.error-notice`)가 아니라 안내 상자(`.notice`) 「거절한 단계: ‘○○’ · 실행하지 않은 단계 n개」. 오류 코드는 지금처럼 `code`로 뒤에 붙인다 | `node_runs[]`의 `skip_reason: "rejected"`, `error`. n은 `status: "blocked"`인 단계와 `skipped`이면서 `skip_reason`이 없는 단계의 수다. 거절한 단계와 뺀 단계(`excluded`)는 세지 않는다 |
| 실행 흐름 오류 자리(`features/Run.tsx:316-324`) | `.intervention.error`가 아니라 `.intervention`. `h3`은 위 제목, 아래 「거절한 단계: ‘○○’」, 「완료된 단계의 결과는 보존됩니다.」 | 같음 |

- 사용자가 고른 결과라 실패 모양을 쓰지 않는다(D7과 같은 이유).
- `cancelled` 기록에는 끝난 단계로 만든 `draft.md`(미완료 초안)가 있을 수 있다(`packages/agent-runtime/src/execution/report.ts`의 `pendingArtifacts`). 있으면 지금처럼 결과 문서에 보이고, 거절 때문에는 「부분 결과」를 상태 줄에도 결과 문서 eyebrow에도 붙이지 않는다. 기록에도 `partial.rejected`가 없다(계약 3.10).
- 앞에서 실패한 단계를 뺀 실행이 거절로 끝나면 `partial.excluded`는 남는다. 이때는 5.5.4를 그대로 따른다: 초안이 있으면 목록과 결과 화면에 「부분 결과」가 붙고, 안내 상자는 뺀 단계만 센다.
- 거절로 끝난 기록을 그냥 이어하면 모델을 부르지 않고 다시 거절로 끝난다(계약 3.10 「거절」). 그 새 기록은 `resume.kind: "resume"`이므로, 이 표는 `resume.kind`가 아니라 `error`로 고른다.
- 목록 줄에는 `error`가 없어(`get_run`만 받는다, `apps/desktop/src-tauri/src/workspace/mod.rs:626-630`) 사용자 취소와 거절로 끝난 실행을 목록에서 가를 수 없다. 배지를 따로 만들지 않는 이유이기도 하다.

**거절한 단계를 빼고 계속한 실행** (D18): 거절한 단계가 있고 `APPROVAL_REJECTED`로 끝나지 않은 실행이다. 5.5.4의 부분 결과와 같은 틀을 쓴다. 거절한 단계는 `partial.rejected`로 세고(계획 순서. 앞 실행에서 이어받은 거절도 들어 있고, `node_runs[]`에서 `skip_reason: "rejected"`인 단계와 같다), 결과물이 있는지는 5.5.4의 (나)로 판단한다. 결과물 없는 열은 거절이 아닌 다른 이유로 실패하거나 취소돼(`failed`·`cancelled`) 결과물 없이 끝난 실행이다. 다시 승인을 기다리는 실행은 아래 D23이다.

| 자리 | 결과물이 있을 때 | 실패·취소로 끝나 결과물이 없을 때 |
| --- | --- | --- |
| 결과 화면 상태 줄(`features/Run.tsx:173-176`) | 실행 상태 배지 오른쪽에 `.pill` 「부분 결과」. 실행 상태 배지는 그대로 | `.pill`을 붙이지 않는다 |
| 결과 화면 제목(`h2`, `features/Run.tsx:177`) 아래 | `.notice.small` 「거절한 단계 n개를 빼고 만든 결과입니다: ‘○○’. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.」 이름은 `partial.rejected` 순서 | `.notice.small` 「이 실행은 거절한 단계 n개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ‘○○’.」 이름은 같은 순서 |
| 결과 지표(`.result-metrics`, `features/Run.tsx:178-191`) | 「완료 단계 n/m」 다음에 「거절한 단계 k」 | 같음 |
| 결과 문서 eyebrow(`features/Run.tsx:92`) | 5.5.4와 같게 실제로 고른 파일의 이름과 라벨 끝에 「 · 부분 결과」. 예: `answer.md · 최종 답변 · 부분 결과` | 지금처럼(`RUN OUTPUT`), 덧붙이지 않는다 |

- 실패한 단계를 뺀 것(5.5.4)과 거절한 단계가 함께 있어도 상태 줄의 `.pill`과 eyebrow의 「 · 부분 결과」는 한 번씩만 붙인다.
- 5.5.4의 「뺀 단계」 문구와 수에는 `partial.excluded`의 단계만 넣는다. 둘 다 있으면 안내 상자와 지표를 따로 하나씩 보인다. 지표는 D23 표와 같이 「거절한 단계 k」, 「뺀 단계 k」 순서다. 결과물이 없을 때도 같다.
- 결과물이 있으면 Runs 목록에도 「부분 결과」가 붙는다. 거절로 끝난 실행과 달리 이 실행은 거절한 단계도 `partial`에 남기므로 `hasPartial: true`가 오고, 5.5.4의 목록 규칙(`hasPartial`이고 `files`가 비어 있지 않음)을 그대로 쓴다. 목록 줄로는 뺀 것인지 거절한 것인지 가를 수 없고, 가르지 않는다.

**거절한 단계가 있는 채 다른 단계가 기다리는 실행** (D23): 여러 단계 중 일부만 거절하고 나머지는 결정하지 않았거나, 거절한 뒤 다음 승인 지점에 닿아 다시 `waiting_approval`로 끝난 실행이다. `partial.rejected`가 있고 결과물은 없다. 5.6.1·5.6.2의 승인 대기 표시를 그대로 쓰고 아래만 더한다. 앞에서 실패한 단계를 뺀 실행(`partial.excluded`)이 승인을 기다릴 때도 같은 틀을 쓴다. 조회에 `approvalDecided: true`가 있으면 D22의 표시(5.6.1)도 함께 붙는다. 값이 없으면 「승인 대기」 그대로다. 결정했더라도 이어진 기록을 읽지 못했거나 결정 표식만 남았으면 값이 없다(계약 3.10 「거절」).

| 자리 | 표시 | 근거 필드 |
| --- | --- | --- |
| 실행 배지 | 5.6.1을 따른다. `approvalDecided: true`이면 「승인 대기 · 결정함」(D22), 아니면 「승인 대기」 | 실행 `status`, `approvalDecided` |
| 제목 | 5.6.1 그대로 | `node_runs[]` |
| 요약 상자 자리(결과 화면 지표 아래, 실행 흐름 Inspector 맨 위) | 5.6.2의 요약 상자. `approvalDecided: true`이면 그 자리에 D22의 안내 한 줄. 제목 아래의 안내 상자(다음 행)는 그대로 함께 보인다 | `node_runs[]`, `approvalDecided` |
| 제목(`h2`, `features/Run.tsx:177`) 아래 | `.notice.small` 「거절한 단계 n개를 뺀 실행입니다: ‘○○’. 이어서 만드는 결과에도 이 단계의 내용은 들어가지 않습니다.」 뺀 단계가 있으면 따로 하나 더 「실패한 단계 n개를 뺀 실행입니다: ‘○○’. 이어서 만드는 결과에도 이 단계의 내용은 들어가지 않습니다.」 | `partial.rejected`, `partial.excluded` |
| 결과 지표(`.result-metrics`, `features/Run.tsx:178-191`) | 「완료 단계 n/m」, 「승인 대기 k」, 「거절한 단계 k」, 「뺀 단계 k」 순서. 0인 것은 보이지 않는다 | 같음, `node_runs[].status` |
| 단계 카드 | 거절한 단계와 그 때문에 막힌 단계는 「건너뜀」 + 원인 한 줄(5.6.4), 기다리는 단계는 「승인 대기」 | `node_runs[]` |
| Runs 목록 | 위 실행 배지만. 결과물이 없으므로 「부분 결과」는 붙이지 않는다(5.5.4) | `status`, `approvalDecided`, `hasPartial`, `files` |

- 요약 줄(5.6.6)은 **이번에** 거절한 단계만 말한다. 앞 실행에서 거절한 뒤 다시 기다리는 실행에서는 거절한 단계가 요약 줄에 나오지 않으므로, 안내 상자가 모두를 보인다.
- 「거절하면」(5.6.2)의 영향은 이미 거절한 단계를 빼고 계산한 값이라 이 안내와 겹치지 않는다.

#### 5.6.6 결정으로 이어진 실행 (D19)

조건: `resume.kind: "approval"`(계약 3.12). `resumed_from`은 기다리던 실행이다. 이번에 결정한 단계는 `resume.approved`와 `resume.rejected`이고, 결정이 없는 쪽은 필드가 없다(계약 3.10). 앞 실행에서 이어받은 결정은 여기 없고 `approvals[]`에 있다. 붙는 자리는 5.5.6과 같다.

| 이번 결정 | 붙임 문구 | 요약 줄 |
| --- | --- | --- |
| 승인만 | 승인 결정 후 이어한 실행 | 「Run ab12cd34에서 ‘○○’을(를) 승인해 이어 실행했습니다 · 결과를 다시 쓴 단계 n개」 |
| 거절만 | 같음 | 「Run ab12cd34에서 ‘○○’을(를) 거절하고 이어 실행했습니다 · 결과를 다시 쓴 단계 n개」 |
| 둘 다 | 같음 | 「Run ab12cd34에서 ‘○○’을(를) 승인하고 ‘△△’을(를) 거절해 이어 실행했습니다 · 결과를 다시 쓴 단계 n개」 |

- 단계가 여럿이면 5.1처럼 「‘○○’ 외 n개」다. 결과를 다시 쓴 단계가 0이면 그 부분을 뺀다(5.5.6).
- 결과 화면 맨 아래 줄과 Runs 목록 작은 줄은 5.5.6 그대로다(목록은 「이어한 실행」).
- 결정하지 않은 단계는 새 실행에서 다시 「승인 대기」가 된다(계약 3.12). 거절 때문에 최종 검토가 막히면 다시 기다리지 않고 끝난다(5.6.5). 새 실행의 화면은 5.6.1·5.6.2를 그대로 따른다.
- 거절로 끝난 실행도 이 표시를 함께 쓴다. 제목은 5.6.5를 따른다.

#### 5.6.7 아직 정하지 않은 것

| 항목 | 구분 | 언제 · 누가 |
| --- | --- | --- |
| 카드(폭 188px, 배지 글자 8px) 안에서 「승인 대기」 아이콘이 알아보이는지, 「완료 · 재사용됨」 + 「승인함」 + 「일부 입력」이 함께 붙을 때 줄이 어떻게 바뀌는지 | 테스트로 확인 예정 | 화면 구현(승인 설계 5장 F1) 뒤 실제 창 확인 |
| 좁은 Inspector(260px) 안에서 긴 자료를 펼쳤을 때 상자 스크롤과 Inspector 스크롤이 겹쳐 읽기 어려운지, 맨 아래 「거절하면」이 밀려나지 않고 보이는지 | 테스트로 확인 예정 | 같은 확인에서 20,000자 자료 두 개로 |
| 결정을 처리하는 중이거나 표식만 남은 상태(360초 만료)를 화면에 알릴지. 조회에 값이 없다(계약 3.12) | 추후 결정 사항 | F1을 준비할 때 총괄·프런트·매니저 |
| 결과 지표가 여섯 개까지 늘 때(완료·승인 대기·거절·뺀 단계·Artifacts·Attempts) 좁은 창에서 줄이 어떻게 바뀌는지 | 테스트로 확인 예정 | F1 뒤 실제 창 확인에서 |
| 나중에 도구 승인(정책 ASK)을 기다릴 때도 「승인 대기」 배지를 쓸지, 도구 승인을 거부했을 때의 배지를 단계 승인 거절(「건너뜀」, D16)과 같게 할지 | 추후 결정 사항 | 도구 승인을 설계할 때 총괄(승인 설계 8장) |

---

## 6. 실행 전 확인 창 · 오류 화면

기획: FR-VAL-01, FR-ERR-01, FR-RESULT-06, NFR-UX-05. 지금 화면: `features/Workflow.tsx:285-337`(확인 창), `:227-231`(「실행하지 못했습니다.」), `features/Run.tsx:316-324`(`.intervention.error`).

| 자리 | 지금 | 더하는 것 |
| --- | --- | --- |
| 실행 전 확인 창, 판정 아래 | 모드 문구 한 줄 | 「최종 검토가 수정을 요청하면 최대 2번 자동으로 고친 뒤 결과를 보여 줍니다.」 Live면 「자동 수정마다 API를 추가로 호출합니다.」 |
| 실행 전 확인 창, 확인 항목 맨 위(편집본이 있을 때) | — | `.issue` 줄, 꼬리표 「계획」, 「저장된 원본 계획으로 실행합니다. 편집본은 반영되지 않습니다.」 편집본 실행 여부는 UX 결정(11장)이며, 결정이 바뀌면 이 줄도 바뀐다 |
| 실행 전 확인 창, 확인 항목(승인 지점이 있을 때) | — | 지금 자료 줄과 같은 `.issue` 줄(`features/Workflow.tsx:305-312`), 꼬리표 「승인」, 「‘○○’ 단계 앞에서 실행이 멈추고 승인을 기다립니다.」 둘 이상이면 「‘○○’ 외 n개 단계 앞에서」(근거 `task.hitl_policy`, D13) |
| 실행 중 단계 실패 | 안내 상자 | Inspector 안내 상자를 오류 상자(`.notice.error-notice`)로 바꾸고 「‘○○’ 단계에서 실패했습니다.」 |
| 실행 흐름 오류 상자 | 제목(원인), 코드, 「완료된 단계의 결과는 보존됩니다.」 | 제목 아래 「실패한 단계: ‘○○’ · 건너뛴 단계 n개」. 거절로 끝난 실행(`APPROVAL_REJECTED`)은 오류 상자를 쓰지 않는다(5.6.5) |

---

## 7. 접근성(화면) · macOS와 Windows의 화면 차이

키보드 조작과 단축키 동작, 화면 낭독기 알림 시점은 UX라서 11장에 둔다. 여기서는 화면에 보이는 것과 접근 이름만 정한다.

### 7.1 접근성 기준(화면)

| 항목 | 기준 |
| --- | --- |
| 상태 | 문구 + 아이콘(P3). 카드의 접근 이름에 상태를 넣는다: 「WORK STEP 02 초안 작성, 실행 중」 |
| 대비 | 글자 4.5:1(본문·보조 글자·상태 배지·꼬리표), 포커스 표시 3:1 이상. 쓰는 색과 예외는 아래에 있다. 화면 코드도 이 색이고, 계산값으로 못 미치는 자리는 아래 예외뿐이다(10장 C1·C2) |
| 포커스 표시 | 지금 고리 규칙(`styles.css:93-100`)을 카드·연결·포트에도 똑같이. 색과 입력 칸은 아래 |
| 움직임 | `prefers-reduced-motion`에서 회전·선 움직임 없음(지금 전역 규칙) |
| 탭 | Inspector 탭은 탭 역할(`role="tab"`·`aria-selected`)로 보인다. 지금은 일반 버튼(10장 C4) |
| 입력 오류 | 오류 문구를 칸에 연결(`aria-invalid`·`aria-describedby`). 비활성 칸은 이유 문구를 연결(P4) |

**글자색** (D25·D26·D30). 모두 전부터 있던 색이다(P5). 화면 코드에서는 `styles.css:18-23`의 변수로 쓴다: `#68583c`는 `--on-tint`, `#95573a`는 `--error-text`다. 보조 글자는 `--secondary-text`를 쓰고, 이 변수가 색이 깔린 상자 안에서 `--muted` 대신 `--on-tint`가 된다(`:40-54`). 대비는 계산값이다.

| 글자 | 색 | 이 색을 전부터 쓰던 곳 | 대비 |
| --- | --- | --- | --- |
| 상태 배지(`.status.*`)와 꼬리표(`.pill`, `.mini-metrics span`, `.issue > span`, `.chip`). 「오류」 꼬리표도 같다 | `#68583c` | `.status.ready` | 5.29~5.70 |
| 본문 회색 글자와 보조 글자(작은 설명, 머리글자, 시각, 표 머리, 고르지 않은 탭), 흰·미색 바탕(`--surface`, `--shell`) 위 | `--muted` | `p`(`styles.css:143-148`) | 4.73, 4.53 |
| 같은 글자, 색이 깔린 바탕(위 둘이 아닌 밝은 바탕: `--canvas`, `--panel`, `--hover`, 안내 상자, 개입 상자 등) 위 | `#68583c` | 위와 같음 | 5.47~6.38 |
| 오류 문구(`.error-text`, `.field-problem`, `.connection-result.error`, `.intervention.error h3`) | `#95573a` | `.notice.error-notice`(`styles.css:2795-2799`) | 4.81~5.63 |
| 아이콘 레일의 계정 글자(`.avatar`) | `#464137` | `.rail-button.active`(`styles.css:364-368`) | 5.95 |
| 실행 전 확인 창의 판정 글자(`.validation-title`, 두 문구 모두) | `#5f7350` | `.connection-result.ok`(`styles.css:2981-2983`) | 4.92 |
| 안내 상자 안의 `편집본 버리기`(`.notice` 안의 `.text-button.danger`) | `#95573a` | `.notice.error-notice`(위와 같음) | 4.69 |
| 문서 안 표의 칸 글자(`.markdown-content td`) | `--text` | 문서 본문 `.markdown-content`(`components/markdown/markdown.css:1`) | 12.50~15.60 |

- 마지막 네 줄(D30)은 바탕이 무엇이든 보조 글자 규칙보다 먼저다.
- 판정 글자의 초록은 실행할 수 있다는 뜻이 아니다. 실행할 수 있는지는 색이 아니라 문구, 오류 줄(`.issue.error`), 비활성인 `실행 승인` 버튼으로 구분한다(`features/Workflow.tsx:434-484`).
- 안내 상자 밖의 `.text-button.danger`(Canvas 도구줄의 `연결 삭제`·`편집본 버리기`, Inspector의 `단계 삭제`)는 지금 색으로 기준을 넘고(4.67, 4.92) 보조 글자로 보지 않으므로 바꾸지 않는다.
- 배지의 바탕색·아이콘 모양·문구는 그대로다. 아이콘 모양의 예외는 하나, 실행 단위와 계획의 「실패」(`failed`)를 △에서 ×로 바꾼 것이다(5.1, D25). 아이콘은 지금처럼 글자색을 따른다.
- 제목·강조 글자(`--text` 등)와 카드 머리의 단계 종류 색(`--node-accent`)은 바꾸지 않는다.

**대비 기준의 예외**

| 예외 | 이유 |
| --- | --- |
| 비활성 요소(`:disabled`인 버튼·칸)의 글자 | WCAG 2.x 1.4.3도 비활성 요소를 뺀다. 비활성인 이유를 적은 문구(P4)는 예외가 아니다 |
| 건너뛴 카드의 머리 글자와 단계 이름(D24·D28). 투명도 0.45라 1.84~2.37:1이다 | 이름은 단계 상세와 Steps 목록에서 흐리지 않게 보인다. 같은 카드의 배지와 원인 한 줄은 예외가 아니다 |

**포커스 색** (D27). `#81796e` 하나를 쓴다. 지금 `.icon-button`의 색이다(`styles.css:310-319`). 밝은 바탕에서 3.55~4.26:1, 어두운 토스트에서 3.27:1이다.

- 버튼·링크·접기 제목·단계 카드·연결선: 고리(지금 모양대로 두께 2px, 3px 띄움).
- 입력 칸·선택 칸(목록 검색 칸, 연결 창의 선택 칸 포함): 지금처럼 고리 대신 테두리를 이 색으로 바꾼다. 안쪽 칸에 테두리가 없는 Home 요청 입력과 목록 검색은 바깥 상자의 테두리다.

**정하지 않은 것**

| 항목 | 상태 |
| --- | --- |
| 아이콘만 있는 버튼의 대비 | 추후 결정 사항(기준을 둘지, 3단계 앱 창 확인 뒤 총괄) |
| 연결선의 고리가 선 모양에서 어떻게 보이는지, 고리가 스크롤 영역 끝에서 잘리는지 | 테스트로 확인 예정(3단계 구현 뒤 앱 창 확인) |
| 색을 정하지 않은 안내 글자(목록 검색 칸, 검색 창)와 브라우저 기본 고리(모드 목록, 문서의 코드 블록과 표)가 macOS·Windows에서 기준을 넘는지 | 테스트로 확인 예정(3단계 구현 뒤 앱 창 확인) |

여기서 3단계는 이 명세가 병합된 뒤의 화면 코드 수정(KAN-80)이다. 코드는 고쳤고 앱 창 확인이 남았다.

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

아래 UI 항목 30개는 총괄이 모두 제안(권장안)대로 확정했다: D1~D5는 2026-12-17, D6~D11(이어하기 표시, KAN-59)은 2026-12-18, D12~D21(실행 중 승인 표시, KAN-70)은 2026-12-22, D22·D23(거절 구현에 맞춘 보완, KAN-73)과 D24(건너뛴 카드의 원인 문구, KAN-76 구현에서 나온 질문)는 2026-12-23, D25~D30(글자와 포커스 표시의 대비, 「일부 입력」의 범위, KAN-80)은 2026-12-29. D12의 통계 규칙과 D21의 근거 값은 2026-12-23에 바로잡았다. 본문(3~7장)은 이 결정을 반영해 적었다.

| # | 항목 | 결정 (D1~D5 2026-12-17, D6~D11 2026-12-18, D12~D21 2026-12-22, D22~D24 2026-12-23, D25~D30 2026-12-29) | 이유 | 고르지 않은 것 | 본문 |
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
| D10 | 일부 입력으로 실행한 단계 | 배지는 그대로 + `.pill` 「일부 입력」 + Inspector 안내 상자와 포트 줄 「빠짐」. 「확인 필요」로 끝난 최종 검토도 같다(D29) | 상태(완료)와 입력 사실을 나눠 보인다. 재사용됨과 함께 붙을 수 있다 | 배지 「완료 · 일부 입력」 · Inspector에만 | 5.5.3 |
| D11 | 이어한 실행 | eyebrow 끝 붙임 문구 + 결과 화면 요약 줄 + 목록 작은 줄 「이어한 실행」(원래 Run 번호 없음). 목록 문구는 2026-12-18에 총괄이 다시 정함: 목록 조회는 원래 실행 번호를 넘기지 않는다(KAN-60) | 새 실행 기록이 원래 실행과 이어져 있음을 글로 보인다. 지금 있는 자리만 쓴다 | 목록에 `.pill` 「이어함」 · 결과 화면에만 · 목록에도 원래 실행 번호를 보임 | 5.5.6 |
| D12 | 승인 대기 | 「승인 대기」, 사람과 체크 아이콘, `.status.waiting_approval`. Runs 통계 「확인 필요」에도 센다. 이미 결정한 기록(`approvalDecided: true`)만 빼고 센다(D22) | 「확인 필요」(경고 삼각형)와 문구·아이콘으로 갈리고 새 색이 없다. 사람 차례라는 것이 아이콘에 보인다 | 기획대로 「확인 필요」 하나로 두고 이유로만 구분 · 문구 「승인 필요」(「확인 필요」와 비슷해 헷갈림) · 모래시계 아이콘(기다리면 저절로 풀리는 것처럼 보임) · ⏸(「중단됨」과 겹침) | 5.1, 5.6.1 |
| D13 | 계획의 승인 지점 | 카드에 `.pill` 「승인 후 실행」, 단계 상세 한 줄과 고급 설정 10번, Preview 「승인 지점 n」, 실행 전 확인 창 한 줄 | 실행이 어디서 멈추는지 시작 전에 보인다. 「실행 전 확인」·`실행 승인`과 말이 겹치지 않는다 | 「실행 전 승인」 · 「사람 확인」 · 카드에는 표시하지 않고 단계 상세에만 | 4.1, 6장 |
| D14 | 승인 요청의 모양 | 개입 상자 `.intervention`. 결과 화면과 Inspector 맨 위에 요약, 단계를 고르면 요청 전체. 요청 전체에는 단계 이름 아래에 단계 목적 한 줄도 보인다 | 지금 있는 모양이고 실패 상자(`.error`)와 색이 다르다. 결과 화면을 길게 만들지 않는다. 이름이 짧아도 무엇을 승인하는지 상자 안에서 알 수 있다 | 결과 화면에 요청 전체를 단계 수만큼 펼침 · `.notice` 안내 상자 | 5.6.2 |
| D15 | 받을 자료의 모양 | 포트마다 접힌 줄(출처·글자 수), 펼치면 글자 그대로 스크롤. 자르지 않음 | 승인하는 내용이 단계가 실제로 받는 글자와 같아야 한다. 긴 값도 상자를 밀어내지 않는다 | Markdown으로 그려 보임(읽기는 쉽지만 일부 글자가 안 보일 수 있음) · 앞부분만 보이고 나머지는 생략 | 5.6.2 |
| D16 | 거절한 단계와 그 때문에 실행하지 않은 단계 | 「건너뜀」 배지 + 카드 원인 한 줄(D2·D9와 같은 틀) | 실행하지 않았다는 점은 같고 원인만 다르다 | 거절한 단계만 따로 「거절함」 배지 | 5.1, 5.6.4 |
| D17 | 거절로 끝난 실행 | 배지는 「취소」 그대로, 제목 「거절한 단계 없이는 결과를 만들 수 없어 실행을 끝냈습니다.」, 오류 모양 대신 안내 모양 | 사용자가 고른 결과라 실패가 아니다. 목록 줄에는 거절인지 가를 값이 없다 | 새 배지 「거절로 끝남」(목록 조회에 값을 더해야 함) · 지금 오류 상자 그대로 | 5.6.5, 6장 |
| D18 | 거절한 단계를 빼고 만든 결과 | D7과 같은 틀: `.pill` 「부분 결과」 + 안내 상자 「거절한 단계 n개를 빼고 만든 결과입니다: …」 | 빠진 내용이 있다는 점이 뺀 단계와 같다. 왜 빠졌는지만 문구로 가른다 | 「부분 결과」 없이 안내 상자만 | 5.6.5 |
| D19 | 결정으로 이어진 실행 | eyebrow 붙임 문구 「승인 결정 후 이어한 실행」 하나 + 요약 줄에 승인·거절한 단계 이름 | 승인만·거절만·둘 다를 한 문구로 덮고, 무엇을 결정했는지는 요약 줄이 말한다 | 「승인 후 이어한 실행」·「거절 후 이어한 실행」으로 나눔 | 5.5.6, 5.6.6 |
| D20 | 승인한 단계의 기록 | 상태 배지 옆 `.pill` 「승인함」(「승인 후 실행」 자리) + Inspector에 시각과 물은 실행 | 결정한 자리가 흐름 위에 남고 카드에 표시가 늘지 않는다 | Inspector에만 | 5.6.4 |
| D21 | 거절의 영향 | 요청 상자 맨 아래 「거절하면」: 최종 검토까지 막히는지, 함께 실행하지 않는 단계, 일부 입력으로 도는 단계를 이름으로 보임. 여러 단계가 기다리면 이 단계만 거절했을 때의 영향이라고 적음. 값은 Runtime이 넘김(KAN-72). 최종 검토까지 막히면 함께 실행하지 않는 단계는 대기 기록에서 아직 시작하지 않은 단계(`pending`·`queued`) 전부(2026-12-23 바로잡음) | FR-HITL-01이 내용과 함께 영향을 확인하게 한다. 결정에 쓰는 정보라 실제 실행 규칙과 같은 곳에서 나와야 한다 | 화면이 계획 연결로 계산(값을 기다리지 않지만 Runtime 규칙을 한 벌 더 둠) · 단계 이름 없이 「이 단계의 결과를 받는 단계도 실행하지 않을 수 있습니다」 한 줄만 | 5.6.2 |
| D22 | 이미 결정한 승인 대기 기록 | 배지 「승인 대기 · 결정함」(아이콘 그대로, 노란색 대신 `.status.ready`) + 안내 상자 한 줄. Runs 통계 「확인 필요」에 세지 않음. 결정한 기록을 찾지 못하면(`approvalDecided` 없음) 「승인 대기」 그대로 | 노란 배지는 사람이 할 일이 남았다는 표시라, 결정한 기록까지 노랗게 두면 승인할수록 할 일이 쌓여 보인다. 문구를 뒤에 붙이는 틀은 D6 「완료 · 재사용됨」과 같다 | 노란 「승인 대기」 배지 + `.pill` 「결정함」(할 일로 보이는 색이 남음) · 배지를 「결정함」으로 바꿈(무엇에 대한 결정인지 배지만으로 알기 어려움) · 표시하지 않음 · 통계에 계속 셈 | 5.6.1, 5.6.2 |
| D23 | 거절한 단계가 있는 채 다른 단계가 기다리는 실행 | 승인 대기 표시(`approvalDecided: true`이면 D22)는 그대로 두고, 안내 상자 「거절한 단계 n개를 뺀 실행입니다: …」와 지표 「거절한 단계 k」를 더함. 실패한 단계를 뺀 실행도 같은 틀. 결과가 아직 없어 「부분 결과」는 붙이지 않음 | 남은 단계를 결정하기 전에 무엇이 이미 빠졌는지 알아야 한다 | 지표만 더함 · 「건너뜀」 카드로만 보임(둘 다 앞 실행에서 거절한 단계의 이름이 결과 화면에 나오지 않음) · 끝난 실행의 문구 「…결과를 만들기 전에 끝났습니다」를 그대로 씀(승인하면 이어지는 실행을 끝난 것으로 읽게 함) | 5.5.4, 5.6.5 |
| D24 | 건너뛴 단계 카드의 원인 한 줄 | 카드 머리와 제목은 흐리게(투명도 0.45) 두고, 배지와 원인 한 줄은 흐리게 하지 않음. 색은 다른 카드의 요약과 같음 | 왜 실행하지 않았는지는 읽어야 하는 글인데, 함께 흐리게 하면 대비가 1.58:1이다. 흐리게 하지 않으면 3.18:1이다(KAN-76의 계산값). 4.5:1까지 올리는 일은 C1에서 다른 글자와 함께 다룬다(D26으로 정함) | 배지만 빼고 카드 전체를 흐리게(원인을 단계 상세에서만 읽게 됨) | 5.2 |
| D25 | 상태 배지와 꼬리표의 글자색 | 모두 `#68583c`(`.status.ready`의 글자색) 하나. 바탕색·아이콘·문구는 그대로이고, 실행 단위의 「실패」 아이콘만 △에서 ×로 바꿈. 계획의 「실패」도 같은 값(`failed`)과 같은 배지라 함께 ×가 됨 | 있는 빨강 `#95573a`은 실패 배지 위에서 4.42:1이라 못 넘는다. 글자색이 같아지면 「실패」와 「검토 필요」가 아이콘까지 같아 문구로만 갈리므로 아이콘을 나눈다 | 완료는 초록, 실행 중은 파랑, 나머지는 `#68583c`(실패를 빨갛게 둘 수 없고, 초록·파랑은 Output·Input 카드의 색이라 상태와 단계 종류가 섞임) | 5.1, 7.1 |
| D26 | 보조 글자의 색 | 흰·미색 바탕은 `--muted`, 색이 깔린 바탕은 `#68583c`. 오류 문구는 `#95573a` | 바뀌는 자리가 거의 기준에 못 미치는 글자뿐이고 본문은 그대로다. 보조 글자는 크기가 더 작아 본문과 구분된다 | 모두 `#68583c`(보조 글자가 본문보다 진해짐) · 본문 회색 자체를 `#6d685e`로(이미 기준을 넘는 본문까지 앱 전체에서 진해짐) | 7.1 |
| D27 | 포커스 표시의 색 | `#81796e`(`.icon-button`의 색) 하나. 표시가 없던 네 자리(Canvas의 단계 카드와 연결선, 목록 검색 칸, 연결 창의 선택 칸)에도 넣음 | 밝은 바탕과 어두운 토스트에서 모두 3:1을 넘어 예외가 없다 | `#68583c`(뚜렷하지만 토스트 위에서 2.04:1이라 그 자리만 다른 색이 필요함) | 7.1 |
| D28 | 건너뛴 카드의 흐린 머리 글자와 이름 | D24대로 흐리게 두고 대비 기준의 예외로 적음 | 이름은 단계 상세와 Steps 목록에서 읽을 수 있다. 투명도 0.45에서는 검은 글자도 3.35:1이라 색으로는 풀리지 않는다 | 이름만 흐림에서 뺌(머리 글자는 여전히 예외) · 투명도 대신 회색으로(모두 기준을 넘지만 건너뛴 카드에서 단계 종류의 색이 사라짐) | 5.2, 7.1 |
| D29 | 「확인 필요」로 끝난 최종 검토의 「일부 입력」 | 「완료」일 때와 똑같이 카드·Steps 목록과 단계 상세에 붙임(D10의 범위를 넓힘). 아직 실행하지 않은 「승인 대기」에는 붙이지 않음 | 사람이 초안을 판단해야 하는 때라 자료가 빠졌다는 사실이 더 필요하다. 기획(04. Workflow & Knowledge의 「실행 정책과 Validation」)도 일부 입력으로 실행되는 단계와 검토 단계에 빠진 갈래와 이유를 알리라고 한다 | 단계 상세에만(카드를 골라야 알 수 있음) · 붙이지 않음(기획과 어긋남) | 5.5.3 |
| D30 | D25·D26이 따로 적지 않은 글자 넷 | 아이콘 레일의 계정 글자 `#464137`, 실행 전 확인 창의 판정 글자 `#5f7350`, 안내 상자 안의 `편집본 버리기` `#95573a`, 문서 안 표의 칸 글자 `--text`. 모두 있는 색 | 넷 다 뜻이나 바탕이 보조 글자와 다르다. 계정 글자는 바탕(`#cbc6bb`)이 진하고, 판정은 지금 두 문구(「실행할 준비가 되었습니다」, 「실행 전에 확인할 항목이 있습니다」)가 같은 초록 계열 한 색이라 그 계열을 지키면서 기준만 넘기고, 버리기는 위험 동작이고, 표의 칸은 문서 본문이다. D25·D26을 확정할 때 쓴 대비 계산에 이 네 색이 들어 있었다 | 계정 글자 `#68583c`(4.04:1이라 못 넘음) · 판정 `--muted`(4.53:1이지만 지금의 초록 계열이 아니게 됨) · 버리기 `#68583c`(옆의 `편집본 열기`와 같아져 위험 동작이 구분되지 않음) · 표의 칸을 보조 글자 색으로(문서 본문보다 흐려짐) | 7.1 |

---

## 9. 기획과 다르게 정한 것

| 항목 | 기획 | 이 명세 | 이유 |
| --- | --- | --- | --- |
| 단계 상태 | 「Pending, Running, Completed, Attention, Failed, Skipped, Cancelled 등 사용자 중심 상태」(FR-RUN-02) | 대기 · 실행 중 · 완료 · 확인 필요 · 실패 · 건너뜀 · 취소됨 | **지금은 기획과 같다**(2026-12-23 대조). 처음 정할 때는 기획에 `Cancelled`가 없었다(D3). 문구만 지금 배지처럼 한글이다 |
| 선행 실패 단계 | 「내부 NodeRun 상태는 `BLOCKED`로 기록하되, Runtime 이벤트와 UI에서는 별도 `Blocked` 배지를 두지 않고 `Skipped`(건너뜀) 상태에 선행 실패 사유(`upstream_failed`)를 함께 표시」(FR-ERR-01) | 「건너뜀」 + 원인 한 줄 | **지금은 기획과 같다**(2026-12-23 대조). 처음 정할 때는 기획이 `BLOCKED`를 따로 보이게 했다(D2) |
| 「확인 필요」의 뜻 | 2026-12-22까지는 `Attention` 하나로 보이고 이유로만 구분했다 | 둘로 나눔: 검토가 수정을 요청했지만 더 고치지 못하고 끝나면 「확인 필요」(5.1), 승인을 기다리면 「승인 대기」(5.6.1) | **지금은 기획과 같다.** D12에 맞춰 2026-12-22에 기획을 고쳤다. 05. System Design의 실행 상태: 「승인을 기다리는 내부 `WAITING_APPROVAL` 상태는 UI에서 `Attention`에 속하되, 배지 문구와 아이콘을 「승인 대기」로 나누고 승인 사유를 함께 표시해 다른 확인 필요 상태와 구분한다.」 01. Product 사용자 시나리오 3에도 같은 뜻의 문장이 있다. 상태 7가지는 그대로다. Runtime은 같은 `Attention`에 `reason: "approval"`을 붙여 가른다(계약 2.4·4.4, KAN-64) |
| 승인 화면의 정보 | 「도구 승인 도입 시」 최소로 보일 정보(05. System Design의 보안 및 권한 설계): Tool · Action · Target · 요청 이유 · Risk · 영향 범위 | 단계 이름 · 단계 목적 · 확인 이유 · 요청 시각 · 받을 자료 · 빠진 자료 · 거절의 영향(5.6.2, D14·D15·D21) | 기획의 목록은 도구 승인용이라 단계 승인과 부딪치지 않는다. 영향 범위는 「거절하면」 줄로 보인다(FR-HITL-01). 단계 승인에는 Tool·Risk가 없다(승인 설계 7장). 도구 승인은 따로 설계한다(승인 설계 8장) |
| Work Step 설정 항목 | Name · Prompt · Execution · Model · Agent · Tools · HITL · Port · Output Persistence | 이름 · 목적 · 작업 지시(=Prompt) · 받는/내보내는 자료 · 고급(Model · Tool · 사람 확인 · 결과 보존). Execution · Agent는 없음 | 지금 계획 형식에 목적과 작업 지시가 따로 있다(`domain/workspace.ts:16`). Execution · Agent에 대응하는 값이 없다 |
| Model · Tool | Auto 기본, Manual · Advanced(FR-EDIT-04) | Auto만, 비활성 모양 | 모델은 Runtime `.env` 하나, 도구는 지원하지 않음(`domain/run.ts:20`, `features/Workflow.tsx:240-243`). D1 확정 |
| 기획 문서 이름 | 브리프의 「04. Core UX」 | 01. Product의 「사용자 시나리오」 | GitBook에 「04. Core UX」 장이 없다. 04는 Workflow & Knowledge다 |

## 10. 코드와 기준이 다른 것 (명세를 코드에 맞추지 않음)

아래는 코드를 읽거나 색 값을 계산해 찾은 것이고 실제 창에서 확인한 것이 아니다. 고칠지는 이슈로 따로 정한다.

| # | 내용 | 위치 |
| --- | --- | --- |
| C1 | 해결됨(KAN-80, #168). 글자 대비가 4.5:1에 못 미치던 자리(계산값 2.21~4.43)를 7.1의 색(D25·D26·D30)으로 바꿨다. 계산값으로 남은 것은 7.1의 예외인 건너뛴 카드의 머리와 이름뿐이다. 바꾼 자리는 이 표 아래 「C1의 자리」에 있다. 실제 앱 창에서는 재지 않았다 | 아래 표 |
| C2 | 해결됨(KAN-80, #168). 3:1에 못 미치던 포커스 고리(`#9e9482`, 밝은 바탕에서 2.48~2.97:1)와 입력 칸 테두리(2.18~2.27:1)를 `#81796e` 하나로 맞추고, 표시가 없던 네 자리에 넣었다(D27). 자리는 이 표 아래 「C2의 자리」에 있다. 앱 창에서 볼 것은 7.1의 「정하지 않은 것」에 있다 | 아래 표 |
| C3 | `.desktop-report`가 정의되지 않은 변수 `--bg`를 쓴다 | `styles.css:2729` |
| C4 | Inspector 탭이 탭 역할 없이 일반 버튼이다(`aria-selected`·화살표 이동 없음). 실행 흐름의 `Activity` 탭은 단계를 골라도 활성으로 남는다 | `features/Workflow.tsx:168-194`, `features/Run.tsx:295-313` |
| C5 | 확대 버튼 `title`에 「Option 클릭: 전체 화면」이 OS 구분 없이 적혀 있다(Windows에는 Option 키가 없다) | `components/WindowControls.tsx:40` |
| C6 | 해결됨(KAN-25, #133). 단계 상태가 오면 실행 중 단계로 들어가는 연결만 움직인다(5.2). 단계 상태가 아직 없을 때만 실행 중 모든 연결이 움직인다 | `components/Graph.tsx:252` |
| C7 | 단계 상태 계산이 이벤트 값과 다른 이름(`needs_revision`·`needs_review`)을 쓴다. KAN-25에서 5.1의 값으로 맞춘다 | `features/Run.tsx:26-38`, `components/ui.tsx:4-34` |
| C8 | 화면 표시가 이어하기 기록 필드를 쓰지 않는다. 조회 쪽은 KAN-60(#115)으로 해결됐다: Rust `workspace_query`의 `Run`이 `resumed_from`·`resume`·`partial`·`node_runs`를 읽어 `get_run`에 기록의 이름 그대로 넘기고(형식이 어긋난 값은 그 값만 뺌), 화면 `Run` 형식과 검사도 이 값(`node_runs[]`의 `status`·`blocked_by`·`skip_reason`·`reused_from`·`attempts[].cause` 포함)을 받는다. 남은 것은 화면 표시(KAN-53, #102)다: 실행 기록 화면의 작업 단계 상태는 아직 `steps`의 저장 항목만으로 정한다(`nodeStatuses`. Input은 언제나 「완료」, Output은 실행 전체가 `completed`일 때만 「완료」이고 그 밖에는 「미실행」). 저장 항목이 없는 작업 단계는 실패·막힘·뺀 단계 모두 「미실행」으로 보이고, 앞선 시도의 항목이 남은 단계는 마지막 항목의 판정·이슈에 따라 「수정 필요」·「검토 필요」·「완료」로 보인다(예: 자동 수정 뒤 두 번째 검토가 실패해도 첫 검토가 수정을 요청했으면 「수정 필요」, `packages/agent-runtime/tests/resume-keyed.test.ts:183-188`). 5.5의 기록 쪽 표시 전에 필요하다. 목록 줄(`list_runs`)과 `get_run`이 받는 값이 다르다: 목록 줄은 `resumed`·`hasPartial`만, 나머지는 `get_run`만(5.5 머리) | `apps/desktop/src-tauri/src/workspace/mod.rs:169-192,614-647`, `domain/workspace.ts:40-45,84-101`, `features/Run.tsx:26-38`, `components/ui.tsx:10-17` |
| C9 | 일부 입력으로 실행한 단계를 가리키는 기록 필드가 없다. Runtime은 이 사실을 단계 프롬프트(`missing_inputs`)에만 넣는다. 화면은 계획 연결과 `node_runs`로 다시 판단해야 해서(5.5.3) Runtime 규칙과 어긋날 수 있다 | `packages/agent-runtime/src/execution/step.ts:86-87`, `packages/agent-runtime/src/execution/partial.ts:37-40` |
| C10 | 기록 상태 `running`이 「실행 중으로 기록됨」 + 회전 아이콘이라, 앱이 꺼져 끝나지 못한 기록도 도는 것처럼 보인다(5.5.5) | `components/ui.tsx:9,26,41,49` |
| C11 | 해결됨(KAN-76 #156, KAN-77 #166, KAN-75 #153). 승인 대기가 화면에 보인다: 실행 배지와 기다리는 단계의 배지는 「승인 대기」이고(결정한 기록은 「승인 대기 · 결정함」), Runs 통계 「확인 필요」에는 결정하지 않은 승인 대기가 들어간다. 다른 화면에 있을 때의 토스트는 「실행이 끝났습니다」 없이 「승인을 기다리며 멈췄습니다 · …」다. 결과 화면에 기다리는 단계와 승인 요청, 승인·거절 선택이 있다. 계획 생성기는 사용자가 확인하겠다고 적은 단계에 승인 지점을 붙인다(A2). 실제 모델이 이 규칙을 따르는지는 Live 평가에서 확인할 예정이다 | `components/ui.tsx:45-46,69-70,79-80`, `domain/stepStatus.ts:8,82-83`, `features/Library.tsx:170`, `app/store.ts:157,199`, `domain/run.ts:101-102`, `features/Run.tsx:33,67,128` |
| C12 | `APPROVAL_REJECTED`의 문구가 없다. 지금 규칙으로는 「저장된 계획과 실행 환경을 확인하세요.」가 오류 상자에 보여, 사용자가 거절해서 끝난 것을 알 수 없다(5.6.5) | `domain/run.ts:42-52`, `features/Run.tsx:93-97,177,316-324` |
| C13 | 이미 결정한 승인 대기 기록이 목록과 결과 화면에서 계속 「승인 대기」로 보인다(C11을 고친 뒤의 이야기다). 조회 쪽은 KAN-72로 해결됐다: `workspace_query`의 실행 줄(목록, 계획 조회, `get_run`)에 `approvalDecided: true`가 붙는다. 남은 것은 화면 표시다(5.6.1의 D22). 값이 없으면 결정한 기록을 찾지 못했다는 뜻일 뿐, 결정하지 않았다는 뜻이 아니다(계약 3.10 「거절」). 무엇을 결정했는지, 어느 실행으로 이어졌는지는 이 값에 없다 | `apps/desktop/src-tauri/src/workspace/mod.rs:506-533`, `domain/workspace.ts:42-43` |
| C14 | 해결됨(KAN-72). 거절의 영향이 `approval_request.reject_impact`로 온다(5.6.2). 화면은 막히는 단계를 계산하거나 단계별 값을 합치지 않는다. 최종 검토까지 막힐 때 함께 실행하지 않는 단계는 같은 기록의 `node_runs[].status`(`pending`·`queued`)로 읽는다 | `packages/agent-runtime/src/execution/partial.ts:48-69`, `domain/workspace.ts:35-37` |
| C15 | 해결됨(KAN-80, #168). 실행 중 화면의 건너뛴 카드도 끝난 기록의 카드처럼 머리와 이름만 흐리다. 원인 한 줄과 배지, 포트는 흐리지 않다(D24) | `styles.css:1489-1493` |

### C1의 자리

KAN-80에서 화면 코드와 CSS로 계산한 값이다. 「바꾸기 전」은 e034924, 「지금」은 고친 코드다. 실제 창에서 잰 것이 아니다. 같은 클래스라도 바탕에 따라 색이 다르다. 값이 둘이면 앞이 `--shell`, 뒤가 `--surface`다.

배지와 꼬리표 → `#68583c`(D25). 배지의 글자색은 `.status`(`styles.css:1834-1844`) 한 곳에만 있고, 상태별 규칙에는 바탕색만 있다:

| 클래스 | 바꾸기 전 | 지금 | `styles.css` |
| --- | --- | --- | --- |
| `.status.pending` | 2.41 | 5.70 | `:1834-1844` |
| `.status.waiting_approval`·`.blocked`·`.paused` | 2.61 | 5.55 | `:1855-1859` |
| `.status.running` | 3.36 | 5.63 | `:1848-1850` |
| `.status.failed`·`.cancelled` | 3.45 | 5.36 | `:1851-1854` |
| `.status.completed` | 3.52 | 5.62 | `:1845-1847` |
| `.pill` | 3.38 | 5.69 | `:1115-1125` |
| `.issue > span` · `.issue.error > span` | 2.91 · 3.58 | 5.69 · 5.29 | `:1818-1825` |
| `.mini-metrics span` · `.chip` | 3.03 · 4.06 | 5.69 | `:1647-1653` · `:917-926` |

흰·미색 바탕의 보조 글자 → `--muted`(D26, 지금 `--shell` 4.53, `--surface` 4.73):

| 화면 | 클래스와 바꾸기 전 값 | `styles.css` |
| --- | --- | --- |
| 여러 화면 | `.eyebrow` 2.80·2.92, `.subtle` 3.39·3.54, `.section-heading > span` 2.70, `.loading` 3.26, `.empty` 3.14, `.search-field` 2.95, `.field-label` 4.31, `.advanced` 4.23 | `:1104-1114`, `:956-960`, `:2435-2439`, `:2280-2286`, `:2264-2273`, `:1172-1179`, `:1191-1197` |
| 타이틀바 | `.app-name` 3.47, `.titlebar-job` 4.20 | `:296-303`, `:2771-2775` |
| Home | `.home-bottom` 2.21(미리보기 안내 포함), `.concept-note` 2.71, `.card-label` 2.87, `.home-kicker` 3.40, `.recommend-card p` 3.41, `.home-hero > p:last-child` 3.60, 요청 입력의 안내 글자 4.42 | `:1031-1041`, `:1021-1027`, `:1016-1020`, `:500-505`, `:1009-1015`, `:513-518`, `:566-568` |
| 카드·Steps 목록 | `.step-body p`(요약·원인) 3.18, `.step-index` 2.78 | `:1465-1476`, `:1739-1742` |
| Inspector | `.activity-item p` 2.72, `.activity-item strong` 4.08, `.inspector-tabs button` 2.83, `.field-label > span` 2.94, `.inspector-section h3` 3.92 | `:2006-2010`, `:2001-2005`, `:1572-1580`, `:1180-1183`, `:1622-1626` |
| 실행 결과·Runs | `td small` 2.65, `.result-metrics > span` 3.08, `th` 3.12, `.stats span` 3.15, `td` 4.10 | `:2351-2356`, `:2087-2090`, `:2333-2339`, `:2314-2317`, `:2340-2345` |

색이 깔린 바탕의 글자 → `#68583c`(D26, `styles.css:40-49`의 상자에서 `--secondary-text`가 바뀜). `--muted`이던 `p`·`small`도 이 바탕에서는 못 미쳐 함께 바꿨다:

| 바탕 | 자리와 바꾸기 전 값 | 지금 |
| --- | --- | --- |
| 사이드바 `--panel` | `.eyebrow` 2.61, `.subtle` 3.16, `small` 4.22 | 6.10 |
| 마우스를 올리거나 가리킨 줄 `--hover` | `.sidebar-item` 4.06과 그 `small` 3.79, 모드 목록의 설명 `small` 3.79 | 5.47 |
| 마우스를 올린 Home 예시 카드 | `.card-label` 2.68, `p` 3.18 | 6.38 |
| 탭·전환 버튼 | 고르지 않은 `.tabs button` 2.81, `.segmented button` 4.22 | 5.69, 6.10 |
| `--canvas` | `.canvas-caption` 2.59, `.run-footer-note` 2.96, `.empty` 2.98과 그 `p` 4.30, 고르지 않은 `.view-tabs button` 3.20, 도구줄의 `.subtle` 3.22·`.text-button` 4.43 | 6.21 |
| 안내 상자 `.notice` | `.progress-notice small` 2.74, 본문 3.66, 안의 `.text-button` 4.06 | 5.69 |
| 개입 상자 `.intervention` | `.eyebrow` 2.59, `.subtle` 3.14, `h3`·`h4` 3.84, `.advanced` 3.93, `p`·`small` 4.20 | 6.06 |
| 오류 개입 상자 `.intervention.error` | `.eyebrow` 2.56, `.subtle` 3.10, `p` 4.14 | 5.99 |
| 펼친 원문 `pre.artifact-preview` | 3.75 | 5.79 |
| `.attempt-card` | `summary`·`.markdown-image` 4.04 | 5.84 |
| 문서 인용 `blockquote` | 결과 문서 2.64, 그 밖 3.79(지금은 모두 `components/markdown/markdown.css:14`) | 5.47 |

오류 문구 → `#95573a`(D26):

| 클래스 | 바꾸기 전 | 지금 | `styles.css` |
| --- | --- | --- | --- |
| `.field-problem` · `.connection-result.error` | 4.09·4.27 | 5.39·5.63 | `:2781-2785` · `:2984-2986` |
| `.error-text` | `--shell` 4.30, `.attempt-card` 3.84 | 5.39, 4.81 | `:2030-2032` |
| `.intervention.error h3` | 3.74 | 4.93 | `:1948-1950` |

따로 정한 글자 넷(D30):

| 자리 | 바꾸기 전 | 지금 색 | 지금 | `styles.css` |
| --- | --- | --- | --- | --- |
| 아이콘 레일의 계정 글자 `.avatar` | 3.25 | `#464137` | 5.95 | `:372-383` |
| 실행 전 확인 창의 판정 `.validation-title`(두 문구 모두) | 3.21 | `#5f7350` | 4.92 | `:1791-1797` |
| 안내 상자 안의 `편집본 버리기`(`.text-button.danger`) | 4.28 | `#95573a` | 4.69 | `:1098-1100` |
| 문서 안 표의 칸(앱의 표 규칙 `td`가 문서까지 걸림) | 3.43~4.28 | `--text` | 12.50~15.60 | `components/markdown/markdown.css:23` |

### C2의 자리

| 자리 | 바꾸기 전 | 지금 | 위치 |
| --- | --- | --- | --- |
| 고리(버튼·링크·접기 제목) | `--surface` 2.97, `--shell` 2.84, `--canvas` 2.70, `--panel` 2.65, 레일 2.54, 안내 상자·`.tabs` 2.48. 토스트 위는 4.69로 넘음 | 4.26, 4.08, 3.87, 3.80, 3.63, 3.55. 토스트 3.27 | `styles.css:93-100`, `:1679-1682`. 모두 변수 `--focus`(`:30`) |
| 입력 칸·선택 칸 테두리 | `#b6aa94` 2.18~2.27 | 4.08~4.26 | `styles.css:111-118` |
| Home 요청 입력의 바깥 상자 테두리 | `#b5a991` 2.20 | 4.08 | `styles.css:538-541` |
| 목록 검색 칸: 표시가 없었음(안쪽 칸에 테두리가 없고 바깥 상자는 그대로). 지금은 바깥 상자의 테두리 | — | 4.08 | `styles.css:111-118` |
| 연결 창의 선택 칸: 표시가 없었음(뒤에 오는 규칙이 테두리를 되돌림) | — | 4.08 | `styles.css:111-118` |
| 단계 카드: 표시가 없었음(React Flow 기본 스타일이 고리를 끔). 지금은 고리 | — | 3.87 | `styles.css:93-100`, 카드 모서리에 맞춘 둥글기 `:1439-1441` |
| 연결선: 표시가 없었음(선 색을 요소에 직접 적어 React Flow의 포커스 색이 먹지 않음). 지금은 선을 둘러싼 네모 고리. 카드 밑으로 들어간 부분은 가려진다 | — | 3.87 | `styles.css:93-100` |

- 문서 링크의 밑줄도 `--focus`를 쓴다(`components/markdown/markdown.css:15`). 밑줄 색도 함께 바뀌었다.

---

## 11. 보류한 UX 항목

총괄 결정(2026-12-17)으로 이번에는 UI만 정한다. 아래는 KAN-22~25와 이어하기 표시(KAN-50·52·53), 실행 중 승인 화면(승인 설계 5장 F1) 구현에 필요하지만 이 문서가 정하지 않은 UX다. 구현 작업은 이 항목에서 이 문서를 근거로 삼지 않는다. 처음 초안(커밋 eb3d590)에 권장안을 적어 두었으니 UX를 정할 때 참고할 수 있다.

| 영역 | 보류한 것 | 관련 |
| --- | --- | --- |
| 편집 흐름 | 편집에 들어가고 나오는 방식, 편집본이 있을 때 실행을 어떻게 할지 | KAN-22, FR-EDIT-06 |
| 단계 조작 | 추가·삭제·순서 이동 방법, 추가·삭제할 수 있는 종류(Runtime은 Input·Output·최종 검토를 하나씩 요구: `src/generator/validate.ts:30,123,140`, #58 초안은 셋 다 추가), 삭제 확인 여부 | KAN-22, FR-EDIT-02 |
| 연결 조작 · 규칙 | 연결 만들기·바꾸기·지우기 방법, 막을 연결과 경고만 할 연결, 지금 실행할 수 있는 구조와 KAN-29 뒤에 열릴 구조, 규칙별 안내 문구 | KAN-22, KAN-29 |
| 되돌리기 · 저장 | 되돌릴 수 있는 범위, 자동 저장 시점, 기록 보존, 저장 실패 때 화면 이동 막기 | KAN-23, FR-EDIT-06 |
| Inspector 입력 | 검사 시점, 글자 한도 값 | KAN-24 |
| 실행 중 흐름 | 실행 중 카드로 화면 자동 이동, 이전 실행 이벤트 거르기, 끝난 뒤 이동, 실행 중지 | KAN-25, FR-ERR-04 |
| 오류 뒤 행동 · 이어하기 | 다시 실행 버튼의 자리와 범위. 이어하기·「이 단계부터 다시」·「확보된 결과로 계속」 버튼의 자리와 보이는 조건, 다시 돌릴 단계·뺄 단계를 고르는 방법, 누른 뒤 화면 이동(새 실행 화면으로 갈지) | FR-ERR-02·03, FR-RERUN-02, KAN-50(#93), 계약 3.11 |
| 영향 범위 확인 | 이어하기 전 영향 범위 확인 창(`task.resumePlan`의 `reuse`·`rerun`·`blocked`·`canExclude`)을 언제 어떻게 보일지, 확인 창의 흐름 | KAN-50, 계약 3.11, 설계 Q5 |
| 중단된 실행 | 앱을 다시 열었을 때 중단된 실행을 알릴지와 그 방법, 이어하기 확인 흐름 | KAN-52(#101), FR-ERR-05, 설계 Q4 |
| 실행 중 승인 | 승인·거절 버튼의 자리와 이름, 보이는 조건, 여러 단계가 기다릴 때 함께 또는 하나씩 결정하는 방법, 거절 전 확인 창을 띄울지와 그 흐름(무엇을 보이는지는 5.6.2), 결정한 뒤 화면 이동, 이미 결정했거나 처리 중이라 거부됐을 때의 안내, 앱을 다시 열었을 때 기다리는 실행을 알릴지, 요청 상자의 단계 사이를 오가는 방법 | 승인 설계 5장 F1, KAN-25(#62), KAN-72(#136), 계약 3.12, FR-HITL-01(내용과 영향을 확인한 자리에서 결정) |
| 승인 지점 편집 | 단계에 승인 지점을 켜고 끄기, 확인 이유 고치기, 3개 한도를 넘을 때의 안내 | KAN-22, KAN-24, 승인 설계 4.1·7장 |
| 이어한 실행 사이 이동 | 이어한 실행에서 원래 실행으로 가는 길(Run 번호를 링크로 할지), 승인 대기 기록과 결정으로 이어진 실행 사이를 오가는 길, 한 단계의 시도 이력을 여러 실행에 걸쳐 이어 보일지 | KAN-53(#102), 이어하기 설계 9장 열린 문제 |
| 키보드 | 키보드 조작 경로(끌기의 대체), 단축키(되돌리기·다시 하기·삭제·순서 이동)와 OS별 키, 한글 조합 중 처리 | FR-EDIT-02, KAN-26 |
| 화면 낭독기 | 상태가 바뀔 때 무엇을 언제 읽어 줄지 | NFR-UX-04 |
| 범위 밖 | 자연어 편집, AI 변경 Preview, 도구 승인(정책 ASK) | FR-EDIT-03·05, 승인 설계 8장 |

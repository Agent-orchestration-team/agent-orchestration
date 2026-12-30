# 계획 관리: 저장 형식과 주고받는 것

- Jira: KAN-95 · GitHub: #199 · 2026-12-30
- 따르는 구현 작업: KAN-97(#201 이름 바꾸기·복제·삭제), KAN-98(#202 편집한 계획의 저장·실행)
- 화면의 모양과 문구는 [UI 설계 명세 12장](../design/ui-spec.md#12-계획-관리-kan-95)에 있습니다.
- 말로 고치기, 빈 곳 채우기 함수, `request_updates`는 [Runtime Sidecar 계약 3.13](runtime-sidecar-contract.md#313-taskrevise-kan-96)(KAN-96)에 있습니다. 여기서는 가리키기만 합니다.

이 문서는 코드보다 먼저 정한 규격입니다. **KAN-97과 KAN-98이 구현하기 전에는 아래 파일과 명령이 없습니다.** "지금"이라고 적은 것만 현재 코드(`develop` f7218c0)의 사실입니다. KAN-103은 `plan.json`을 **읽는** 쪽(실행, `PLAN_UNREADABLE`, `request_updates`)과 빈 곳 채우기 함수를 먼저 구현했습니다.

경로는 줄여 적습니다. 화면은 `apps/desktop/src/`, Rust는 `apps/desktop/src-tauri/src/`, Runtime은 `packages/agent-runtime/src/` 기준입니다.

## 1. 정해진 것

총괄 결정(2026-12-30):

1. 계획을 지울 때 무엇을 지울지 고릅니다. 기본은 계획만 지우고 실행 기록과 결과물은 남깁니다. 고르면 기록과 결과물도 함께 지웁니다.
2. 지운 것은 30일 동안 되돌릴 수 있습니다.
3. 단계를 지워 요청의 조건을 맡은 단계가 없어지면 알려 주고 실행하게 합니다. 마지막 검토에서도 그 조건은 뺍니다.

매니저가 정한 것:

- 편집을 마치면 그 계획을 바꿉니다. 새 계획을 따로 만들지 않습니다. 처음 계획으로 되돌릴 수 있습니다.
- 고친 계획에 문제가 있으면 실행을 막고 고칠 곳을 보입니다.
- 이름을 바꾸면 지난 실행과 결과물에도 새 이름이 보입니다. 복제는 계획만 복사합니다. 실행 중인 계획은 지울 수 없습니다.

## 2. 지금 저장되는 것

| 항목 | 지금 | 위치 |
| --- | --- | --- |
| 계획 | Runtime이 `desktop-tasks/<taskId>/`에 `record.json`(생성 기록과 계획), `session.json`(모드), `plan.md`를 씀 | Runtime `task/desktop.ts:75-78` |
| 실행 | `runs/<runId>/`에 실행 기록과 결과 문서, `approvals/`에 결정 표시 | Runtime `task/desktop.ts` |
| 실행할 때 읽는 계획 | `plan.json`이 있으면 그것, 없으면 `record.json`(KAN-103). `plan.json`을 쓰는 기능은 KAN-98 | Runtime `task/saved-plan.ts` |
| 실행 당시의 계획 | 실행 기록의 `snapshot.generation`에 계획과 요청 글을 통째로 복사. 조회와 이어하기는 이 사본을 씀 | Runtime `execution/run.ts:189`, `execution/resume.ts:211`, Rust `workspace/mod.rs:574-582` |
| 고치던 내용(편집본) | 화면의 `localStorage` `agent-workspace:draft:<taskId>`. 실행에는 쓰지 않음 | 화면 `app/graphDraftStorage.ts:11` |
| 카드 배치 | `localStorage` `agent-workspace:layout:<taskId>` | 화면 `app/useGraphLayout.ts:6` |

지난 실행은 자기 사본을 읽으므로, 계획을 고치거나 지워도 실행 당시의 계획이 그대로 보입니다(FR-MGMT-04). 실행 기록의 형식을 이 때문에 바꿀 필요는 없습니다.

## 3. 저장 형식

`record.json`은 고치지 않습니다. 계획 폴더에 파일 셋을 더하고, **파일마다 쓰는 쪽을 하나로** 둡니다.

| 파일 | 쓰는 쪽 | 있을 때의 뜻 |
| --- | --- | --- |
| `info.json`(KAN-97) | Rust | 이름을 바꿨거나 복제한 계획 |
| `deleted.json`(KAN-97) | Rust | 지운 계획 |
| `plan.json`(KAN-98) | Runtime | 고쳐서 저장한 계획 |

세 파일 모두 임시 파일에 쓴 뒤 이름을 바꿉니다(Runtime `execution/store.ts`의 `atomicWrite`와 같은 방식). 도중에 꺼지면 앞의 내용이 남습니다.

### 3.1 `info.json`

```json
{"version":1,"title":"주간 회의록 정리","created_at":"2026-12-30T04:12:00.000Z","copied_from":"<taskId>"}
```

- `title`은 앞뒤 공백을 뺀 1~180자이고 줄바꿈이 없습니다. 이름을 바꾸거나 복제하면 씁니다.
- `created_at`과 `copied_from`은 복제한 계획에만 있습니다. 목록의 시각은 `created_at`이 있으면 그것을 씁니다.
- 제목을 찾는 순서는 `info.json`의 `title` → 계획의 `workflow.name` → 처음 요청 글입니다. 실행 줄과 결과물 줄도 `title`이 있으면 그것을 씁니다. 실행 기록 파일은 고치지 않습니다.
- `workflow.name`은 바꾸지 않습니다. 지금 편집본은 이 이름이 달라지면 읽히지 않습니다(화면 `app/graphDraftStorage.ts:21`).

### 3.2 `plan.json`

```json
{"version":1,"revision":"<uuid>","saved_at":"2026-12-30T05:20:00.000Z",
 "response":{},"dropped_requirements":["비교표를 포함한 보고서"],"markdown":"..."}
```

| 필드 | 내용 |
| --- | --- |
| `revision` | 저장할 때마다 새로 만드는 UUID. `plan.json`이 없는 계획의 값은 `null` |
| `response` | `record.json`의 `response`와 같은 모양의 완전한 계획. 지금의 `validateDraft`를 통과한 것만 저장 |
| `dropped_requirements` | 이 계획에서 뺀 조건의 원문. 맡은 단계가 없어져 뺀 조건과 말로 고쳐 빠진 조건이 모두 들어감([6장](#6-뺀-조건), 계약 3.13). 없으면 빈 배열 |
| `markdown` | 고친 계획으로 새로 만든 계획 본문. `plan.md`는 고치지 않음 |

- 번호 대신 UUID를 쓰는 까닭: 처음 계획으로 되돌린 뒤 다시 고치면, 세는 번호는 다른 계획에 같은 번호가 붙을 수 있습니다.
- 크기 한도는 `record.json`과 같은 2,000,000바이트입니다. 다만 저장 요청은 지금 있는 요청 한도 1,000,000바이트(Rust `agent_task.rs:55`)에 먼저 걸립니다.
- **`plan.json`이 있는데 읽지 못하면 조용히 `record.json`으로 돌아가지 않습니다.** 화면에 알리고 실행, 저장, 말로 고치기를 막습니다(`PLAN_UNREADABLE`). 처음 계획으로 되돌리기는 됩니다.

### 3.3 `deleted.json`

```json
{"version":1,"deleted_at":"2026-12-30T06:00:00.000Z","scope":"plan","title":"주간 회의록 정리"}
```

| 필드 | 내용 |
| --- | --- |
| `deleted_at` | 지우기에 성공한 때의 컴퓨터 시각(UTC) |
| `scope` | `plan`: 계획만. `all`: 실행 기록과 결과물까지 |
| `title` | 지울 때 보이던 이름. 계획 파일이 없어진 뒤에도 쓸 이름 |
| `expiry_seen_at` | 선택. 30일이 지난 것을 처음 확인한 시각([5.3](#53-30일)) |

- **지운 계획인지는 Rust 함수 하나로 판단합니다.** 조회, `workspace_update`, `agent_task`의 실행 직전 검사([9장](#9-같은-계획을-쓰는-중일-때))가 모두 이 함수를 씁니다. 파일을 읽어 형식이 맞을 때만 지운 계획입니다.
- 파일이 있는데 읽지 못하면 **지우지 않은 계획으로 보고** 조회 경고를 냅니다. 목록에 보이고, 실행과 저장도 됩니다. 완전히 지우는 일은 하지 않습니다. 잃는 쪽보다 다시 보이는 쪽이 낫기 때문입니다. 다시 지우면 파일을 새로 씁니다.
- 계획이 완전히 지워졌는지는 따로 적지 않습니다. `record.json`이 있으면 되돌릴 수 있고, 없으면 완전히 지워진 것입니다.

### 3.4 예전 계획과 예전 앱

- 세 파일이 모두 없으면 지금과 똑같이 읽습니다. **예전 계획과 실행 기록은 옮기거나 고치지 않습니다.**
- 예전 편집본에는 `baseRevision`이 없습니다. `null`(처음 계획에서 고친 것)로 봅니다.
- 세 파일을 모르는 예전 앱으로 같은 폴더를 열면 옛 이름과 처음 계획이 보이고, 지운 계획도 다시 보입니다. 파일은 망가지지 않습니다.

## 4. 이름 바꾸기와 복제 (KAN-97)

복제는 새 `taskId` 폴더에 `record.json`, `session.json`, `plan.md`와 있으면 `plan.json`을 복사하고 `info.json`을 새로 씁니다. `runs/`, `approvals/`, 고치던 편집본, 카드 배치는 복사하지 않습니다.

- UUID가 아닌 임시 이름의 폴더(`.copy-<uuid>`)에서 다 만든 뒤 이름을 바꿉니다. 조회는 UUID 이름만 보므로 반쯤 만든 계획이 보이지 않습니다. 도중에 꺼져 남은 임시 폴더는 다음에 앱을 켤 때 지웁니다([5.3](#53-30일)).
- 계획이 완성된 것(`outcome: "draft"`)만 복제합니다. `plan.json`을 읽지 못하는 계획은 복제하지 않습니다.
- 복제본과 원본은 파일을 함께 쓰지 않습니다. 한쪽을 고치거나 지워도 다른 쪽은 그대로입니다.

## 5. 삭제와 되돌리기 (KAN-97)

### 5.1 지우는 방법

지우기는 폴더를 옮기지 않고 `deleted.json`을 쓰는 것으로 끝납니다. 되돌리기는 그 파일을 없애는 것입니다. 파일 하나만 바뀌므로 반만 지워진 상태가 없고, 조회 중이라 폴더가 잠긴 Windows에서도 폴더 이동에 걸리지 않습니다.

| | 계획만(`plan`) | 기록까지(`all`) |
| --- | --- | --- |
| Workflows 목록과 검색 | 안 보임 | 안 보임 |
| Runs·Artifacts 목록과 검색 | 그대로 보임 | 안 보임 |
| 「지운 계획」 | 보임 | 보임 |
| 30일 뒤에 없어지는 것 | `record.json`, `plan.json`, `plan.md`, 편집본 | 계획 폴더 전체, 편집본, 카드 배치 |

계획만 지울 때 카드 배치를 남기는 까닭: 실행 결과의 「실행 흐름」이 같은 배치를 씁니다(화면 `features/Run.tsx:292`).

### 5.2 계획만 지웠을 때 남은 기록

| 물음 | 답 |
| --- | --- |
| 어떤 이름으로 보이나 | 지울 때 보이던 이름 그대로. `info.json`은 남기고, 이름을 찾을 다른 곳이 없으면 `deleted.json`의 `title`을 씀 |
| 볼 수 있는 것 | 실행 결과, 실행 흐름, 단계별 기록, 결과물 저장. 실행 당시의 계획은 기록 안의 사본으로 보임 |
| 이어서 실행·승인·다시 실행 | **계획을 되돌리기 전에는 안 됨.** 되돌리면 지우기 전과 같이 됨. 완전히 지워진 뒤에는 할 수 없음 |
| 30일이 지나 계획이 완전히 지워진 뒤 | 기록과 결과물은 계속 읽힘. `runs/`, `approvals/`, `session.json`(모드), `info.json`, `deleted.json`을 남기기 때문 |
| 나중에 기록을 지우는 방법 | 실행 결과 화면의 「이 계획의 실행 기록 지우기」. `scope`를 `all`로 바꾸고 `deleted_at`을 그때로 다시 써서, 그때부터 30일 동안 되돌릴 수 있음(`expiry_seen_at`은 지움) |

- 이어서 실행 등을 막는 까닭: 30일이 지나면 어차피 할 수 없습니다. 지금 이어하기와 승인은 `record.json`이 있어야 하고(Runtime `task/desktop.ts:151`), 지운 계획에 새 기록이 생기면 무엇을 지웠는지 알 수 없게 됩니다.
- 남은 기록에는 처음 요청 글과 실행 당시의 계획이 들어 있습니다. 화면은 지우기 전에 이것을 알립니다.
- 남긴 기록을 나중에 지웠다가 되돌리면, 계획이 아직 완전히 지워지지 않았으면 계획도 함께 돌아옵니다. 이미 지워졌으면 기록만 돌아옵니다(`scope`를 `plan`으로 되돌림).
- 실행한 적이 없는 계획(`runs/`가 없거나 비어 있음)을 지우면 30일 뒤에 폴더 전체를 지웁니다.

### 5.3 30일

기준은 `deleted_at`이고 1일은 24시간입니다. 앱을 끈 동안도 셉니다. 완전히 지우는 일은 **앱을 켤 때만** 합니다. 그래서 30일보다 먼저 지워지지 않고, 늦게 지워질 수는 있습니다.

완전히 지울 때가 됐는지는 다음 순서로 봅니다.

1. `deleted_at`부터 30일이 지나지 않았으면 그대로 둡니다. `expiry_seen_at`이 있으면 지웁니다.
2. 30일이 지났고 `expiry_seen_at`이 없거나 지금보다 뒤이면, `expiry_seen_at`에 지금을 적고 그대로 둡니다.
3. `expiry_seen_at`부터 24시간이 지났으면 완전히 지웁니다.

| 경우 | 결과 |
| --- | --- |
| 앱을 오래 켜지 않음 | 처음 켰을 때는 지우지 않음. 「지운 계획」에 곧 지워진다고 보이고, 하루 뒤부터 앱을 켤 때 지움 |
| 시계가 앞으로 잘못 갔다가 고쳐짐 | 1에서 `expiry_seen_at`이 없어지고 30일을 다시 바르게 셈 |
| 시계가 뒤로 감(`deleted_at`이 지금보다 뒤) | 지우지 않음. 남은 날은 30일로 보임 |
| 시계가 계속 틀린 채임 | 틀린 시계로 셈. 컴퓨터 시각 말고는 기준이 없음 |
| 앱을 30일 넘게 켜 둠 | 앱을 다시 켤 때까지 되돌릴 수 있음 |

**완전히 지우는 방법.** 화면이 앱을 켤 때 한 번 `clean_up`을 보냅니다. 편집본이나 카드 배치가 `localStorage`에 있는 계획의 ID를 `localTaskIds`에 넣습니다. Rust는 지운 계획마다 다음을 합니다. 잠금이 잡힌 계획은 건너뜁니다.

| 지울 것 | 확정(되돌릴 수 없게 되는 한 동작) | 확정한 뒤 |
| --- | --- | --- |
| 계획만 | `record.json`을 지움 | `plan.json`과 `plan.md`를 지움 |
| 기록까지, 또는 실행한 적이 없는 계획 | 폴더 이름을 `.purge-<taskId>`로 바꿈. 조회는 UUID 이름만 보므로 이때부터 보이지 않음 | 폴더 안을 지움 |

- **확정하지 못하면 아무것도 바뀌지 않습니다.** 그 계획은 여전히 되돌릴 수 있고, 다음에 앱을 켤 때 다시 합니다.
- **확정한 뒤 멈췄으면 다음에 앱을 켤 때 남은 것만 지웁니다.** 계획만 지운 것은 `record.json`이 없고 `plan.json`이나 `plan.md`가 남은 것, 나머지는 `.purge-<taskId>` 폴더가 남은 것입니다. 날짜는 다시 보지 않으므로 시계가 바뀌어도 이어집니다.
- **끝난 것은 다시 하지 않습니다.** 계획만 지웠고 `record.json`, `plan.json`, `plan.md`가 모두 없으면 날짜를 보지 않고 넘어갑니다. `deleted.json`도 다시 쓰지 않습니다. 끝났다는 표시를 따로 두지 않습니다.

`localStorage`는 **Rust의 답을 받은 뒤에만** 지웁니다. 확정하지 못한 계획의 편집본이 먼저 없어지지 않게 하려는 것입니다.

1. Rust는 `localTaskIds` 가운데 확정된 것만 돌려줍니다. 계획만 지워진 것은 `planGone`, `.purge-<taskId>` 폴더가 있는 것은 `allGone`입니다.
2. 화면은 `planGone`이면 편집본을, `allGone`이면 편집본과 카드 배치를 지웁니다.
3. 답을 받기 전에 꺼졌으면 다음에 앱을 켤 때 그 ID가 다시 실려 같은 답을 받습니다. 빈 `.purge-<taskId>` 폴더는 그 ID가 `localTaskIds`에 없을 때 지웁니다.

폴더가 보이지 않는다는 것만으로는 `allGone`으로 답하지 않습니다. 다른 데이터 폴더로 앱을 켰을 때 멀쩡한 계획의 편집본을 지우지 않게 하려는 것입니다.

`clean_up`은 복제하다 남은 `.copy-<uuid>` 폴더도 지웁니다. 지금 만들고 있는 것은 건드리지 않습니다.

### 5.4 되돌릴 때

| 경우 | 결과 |
| --- | --- |
| 같은 이름의 계획이 있음 | 이름을 바꾸지 않고 그대로 되돌림. 계획은 ID로 구분하고, 지금도 같은 이름을 막지 않음. 목록에서는 날짜와 시각으로 구분함 |
| 고치던 내용이 있었음 | 완전히 지워진 것을 확인할 때까지 두므로 함께 돌아옴. 지운 동안에는 저장이 안 되어 `baseRevision`도 그대로 맞음 |
| 승인을 기다리던 실행이 있음 | 다시 승인할 수 있음 |
| 그 계획에서 복제한 계획이 있음 | 서로 상관없음 |

## 6. 뺀 조건

- 조건을 맡은 작업 단계가 하나도 없으면 그 조건을 `response.intent.requirements`와 모든 단계의 `requirement_refs`에서 빼고, 원문을 `plan.json`의 `dropped_requirements`에 적습니다. 빼는 일은 저장할 때 빈 곳 채우기 함수가 합니다(계약 3.13). **검사 규칙(`validateDraft`)은 느슨하게 하지 않습니다.**
- 최종 검토도 뺀 뒤의 조건만 받습니다. 처음 요청 글에는 그 조건이 남아 있으므로, 저장된 계획을 실행할 때 `request_updates`로 "뺀 조건이니 지적하지 않는다"를 함께 알립니다. 형식과 규칙 문구, 실행 기록에 남기는 자리는 계약 3.13이 정합니다. KAN-98의 실행에 필요합니다.
- 말로 고쳐 빠진 조건도 같은 목록에 들어갑니다(계약 3.13). 두 경우를 나누어 적지 않습니다.
- 말로 고칠 때(KAN-101)도 같은 목록을 보내, 지운 단계를 AI가 되살리지 않게 합니다.
- 목록은 저장할 때마다 이어집니다. 같은 원문이 조건으로 다시 들어오면 목록에서 뺍니다. 저장하기 전에 편집을 되돌리면 조건은 빠지지 않습니다.
- 처음 계획으로 되돌리면 뺀 조건도 모두 돌아옵니다.
- 이미 끝난 실행과 그 실행을 이어서 한 실행은 실행 당시의 조건을 씁니다.
- 화면에서 단계를 새로 더해도 뺀 조건은 저절로 돌아오지 않습니다. 단계에 조건을 맡기는 자리가 화면에 없기 때문입니다. 말로 부탁하거나 처음 계획으로 되돌립니다.

지금 앱이 만드는 계획은 `confirmed_requirements`가 비어 있어 `REQUIREMENT_DROPPED`에 걸리지 않습니다.

최종 검토의 지시문이나 완료 기준에 뺀 조건이 글로 남아 있을 수 있습니다. 검토가 `request_updates`를 따라 실제로 지적하지 않는지는 **테스트로 확인 예정**입니다(Live 평가).

## 7. 주고받는 것

### 7.1 조회 `workspace_query` (읽기 전용)

| `action` | 바뀌는 것 |
| --- | --- |
| `list_workflows` | 지운 계획을 뺌. 제목과 시각은 3.1의 순서 |
| `get_workflow` | 계획은 `plan.json`이 있으면 그것. `revision`과 `savedAt`을 더하고, 있을 때만 `droppedRequirements`. `plan.json`을 못 읽으면 계획 대신 `planUnreadable: true`. 지운 계획은 `MISSING` |
| `list_runs` · `get_run` · `list_artifacts` · `get_artifact` | `scope: "plan"`으로 지운 계획의 줄은 `hasWorkflow: false`와 `planDeleted: "restorable"` 또는 `"purged"`를 붙임. 지우지 않은 계획의 줄에는 이 필드가 없음. `scope: "all"`은 뺌. 완전히 지운 계획의 `record.json`이 없는 것은 경고가 아님 |
| `list_deleted`(새로) | `{kind: "deleted", taskId, title, deletedAt, scope, planPurged, runs, artifacts}`. `planPurged`는 `record.json`이 없으면 `true`. 되돌릴 것이 없는 줄(계획만 지웠고 이미 완전히 지워짐)은 빼고 돌려줌 |

지금 화면은 `hasWorkflow`가 `false`면 「관련 계획」과 결정 칸을 숨깁니다(화면 `features/Run.tsx`). 새 필드는 까닭을 알리는 데 씁니다.

### 7.2 새 Rust 명령 `workspace_update` (KAN-97)

| `action` | 보내는 것 | 답 |
| --- | --- | --- |
| `rename` | `taskId`, `title` | `{taskId, title}` |
| `duplicate` | `taskId`, `title` | `{taskId, title}`(`taskId`는 새 ID) |
| `delete` | `taskId`, `scope` | `{taskId, scope, deletedAt}` |
| `restore` | `taskId` | `{taskId, planRestored}`(계획이 이미 완전히 지워졌으면 `false`) |
| `clean_up` | `localTaskIds` | `{planGone: [taskId], allGone: [taskId]}`([5.3](#53-30일)) |

- 파일 경로는 받지 않습니다. 지금 조회처럼 UUID인지, 심볼릭 링크가 아닌지 검사합니다.
- `delete`를 이미 `plan`으로 지운 계획에 `scope: "all"`로 다시 보낼 수 있습니다(5.2). `all`을 `plan`으로 바꾸는 요청은 거부합니다.
- 오류: `INVALID_ID`, `INVALID_TITLE`, `INVALID_SCOPE`, `MISSING`(없거나 되돌릴 것이 없음), `TASK_BUSY`(그 계획이 실행이나 저장 중), `TASK_DELETED`(지운 계획의 이름 바꾸기·복제), `UNREADABLE`, `SAVE_ERROR`. 오류면 아무것도 바뀌지 않습니다. `clean_up`은 계획 하나를 지우지 못해도 나머지를 계속하고, 지우지 못한 것은 답에 넣지 않습니다.
- 함께 지울 기록과 결과물의 수는 화면이 `list_runs`와 `list_artifacts`로 셉니다.

### 7.3 `agent_task` (KAN-98)

**`save_plan`** — 고친 계획을 저장합니다. 모델은 부르지 않습니다.

```json
{"action":"save_plan","taskId":"<taskId>","baseRevision":null,
 "workflow":{"name":"...","nodes":[],"edges":[]},
 "intent":{"goal":"...","deliverable":"...","requirements":[],"assumptions":[]},
 "droppedRequirements":[]}
```

- `intent`와 `droppedRequirements`는 선택입니다. 말로 고친 계획을 적용한 편집본이 보냅니다. 없으면 저장된 계획의 값을 씁니다.
- 순서: `baseRevision` 확인 → 빈 곳 채우기(계약 3.13) → 손으로 더한 것의 값 넣기(아래 표) → `validateDraft` → `plan.json` 쓰기.
- 답:
  - `{"status":"saved","taskId","revision","savedAt","inputs","blockers","droppedRequirements"}`. `inputs`와 `blockers`는 계획 생성 응답과 같은 뜻입니다.
  - `{"status":"invalid","taskId","problems":[{"code","nodeId","relatedNodeId","port","field","reason","message"}]}`. 아무것도 쓰지 않습니다. 모르는 값은 `null`입니다. 채우는 방법은 아래 표에 있습니다.
  - `{"status":"failed","taskId","error"}`: `PLAN_CHANGED`(`baseRevision`이 지금 저장된 것과 다름), `PLAN_UNREADABLE`, `SAVE_ERROR`.

배열 이름이 `issues`가 아닌 까닭: Rust는 모든 응답의 `issues[]`에 문자열 `detail`이 있는지 먼저 검사합니다(`agent_task.rs:134-142`). 뜻이 다른 배열을 같은 이름으로 보내면 고칠 곳이 화면에 닿지 않습니다.

| `problems[]`의 값 | 채우는 방법 |
| --- | --- |
| `code`, `message` | `validateDraft`가 준 것 그대로 |
| `nodeId` | `validateDraft`가 준 `node_id` 그대로. `SCHEMA_INVALID`는 배열 순번으로만 자리를 알리므로 단계 ID로 바꿈 |
| `relatedNodeId` | `REVIEW_RESULT_MISSING`에만. `nodeId`는 최종 검토이고, 여기에 결과가 빠진 끝 작업의 ID를 넣음. 끝 작업이 여럿이면 항목도 여럿 |
| `port` | `UNCONNECTED_INPUT`과 `MULTIPLE_INPUT_SOURCES`에만. 연결이 없거나 둘 이상인 입력의 이름 |
| `field` | `SCHEMA_INVALID`에만. `name`, `purpose`, `instructions`. 단계 수가 맞지 않으면 `nodes` |
| `reason` | `SCHEMA_INVALID`면 `empty`(없거나 비었거나 모자람) 또는 `too_long`(길거나 많음). `REVIEW_RESULT_MISSING`은 그 끝 작업에서 최종 검토로 이은 출력이 모두 선택이면 `optional_output` |

`relatedNodeId`, `port`, `reason`은 `save_plan`이 보낸 계획의 단계와 연결을 보고 따로 계산합니다. `validateDraft`의 오류 모양은 바꾸지 않습니다. 그 오류는 계획을 만들 때 모델에게도 보내기 때문입니다(Runtime `generator/generate.ts:59`).

손으로 더한 단계와 입력에는 저장할 때만 정해진 값을 넣습니다. 빈 곳 채우기 함수는 이것을 채우지 않고 알려 주기만 합니다.

| 빠진 것 | 넣는 값 |
| --- | --- |
| 단계의 `task` | `kind: "work"`와 아래 값 |
| 출력의 형식, 내부 필드, 필수 여부 | 텍스트, 없음, 필수. 입력보다 먼저 채움 |
| 입력의 형식, 내부 필드, 필수 여부 | 연결이 하나면 이어진 출력과 같게. **연결이 없거나 둘 이상이면 텍스트, 없음, 필수** |
| 입력과 출력의 설명 | 입력은 「‘앞 단계 이름’의 결과」, 출력은 「‘단계 이름’의 결과」. 연결이 하나가 아닌 입력은 「새 입력」, 이름이 빈 단계의 것은 「앞 단계의 결과」와 「이 단계의 결과」. 이름은 앞 100자까지만 씀 |
| 설계 근거 | `model_proposal`, 이유 「사용자가 더한 단계」 |
| 완료 기준 | 「작업 지시를 따랐다」 |
| 선행 조건, 필요 도구, 부족한 능력, 맡은 조건, 일부 입력 허용 | 없음 |
| **목적, 작업 지시** | **넣지 않고 오류로 알림** |

연결하지 않은 새 단계도 이렇게 채우면 형식 검사를 지나, 영어로 된 형식 오류 대신 연결이 없다는 오류(`UNCONNECTED_INPUT`)로 나옵니다. 목적이나 지시가 비었거나 4,000자를 넘으면 `SCHEMA_INVALID`가 먼저 나오고, 연결 문제는 그것을 고친 다음 검사에서 나옵니다.

정해진 완료 기준만으로 실제 모델의 결과가 충분한지는 **테스트로 확인 예정**입니다(Live 평가).

**`reset_plan`** — `{"action":"reset_plan","taskId","baseRevision"}`. `plan.json`을 지워 처음 계획으로 돌아갑니다. 답은 `save_plan`의 `saved`나 `failed`와 같고, 성공하면 `revision`은 `null`입니다. `plan.json`을 읽지 못하는 때에는 `baseRevision`을 비교하지 않습니다. 고치던 편집본과 카드 배치는 성공한 뒤에 화면이 지웁니다.

**`run`** — 선택 필드 `planRevision`(문자열 또는 `null`)을 더합니다. 확인 창에서 본 계획과 저장된 계획이 다르면 `PLAN_CHANGED`로 거부합니다. 보내지 않으면 지금처럼 돕니다. 실행은 `plan.json`이 있으면 그것을 읽고, 실행 기록의 `snapshot`에도 그 계획이 남습니다.

- 지금 요청 형식은 모르는 필드를 거부합니다. Runtime `task/desktop.ts`의 `Request`와 상주 sidecar의 `task.run`(`ipc/protocol.ts:31-33`)에 **둘 다** 더해야 합니다. sidecar 쪽 규격은 [계약 3.9](runtime-sidecar-contract.md#39-taskrun-kan-28)에 있습니다.
- `approve`와 `resume`에는 더하지 않습니다. 실행 당시의 계획으로 이어지기 때문입니다.
- `save_plan`과 `reset_plan`은 한 번 실행하는 경로(`desktop-cli`)에만 둡니다. sidecar 메서드는 만들지 않습니다.

**거부하는 응답의 모양**

| 누가 거부하나 | 모양 | 코드 |
| --- | --- | --- |
| Rust가 Runtime에 보내기 전 | 명령의 `Err`에 코드 문자열 | `TASK_BUSY`, `TASK_DELETED`. 도구 허가가 생기면 `reset_plan` 전에 허가를 지우지 못한 `SAVE_ERROR`도([10장](#10-다른-작업과-닿는-곳)). 앱 전체에서 하나뿐인 모델 호출이 겹칠 때의 지금 문장(`agent_task.rs:25-26`)은 그대로 |
| Runtime의 `run` | `{"status":"failed","taskId","error","message"}`. 실행을 시작하지 않았으므로 `runId`가 없고 실행 기록도 만들지 않음 | `PLAN_CHANGED`, `PLAN_UNREADABLE` |
| Runtime의 `save_plan`, `reset_plan` | 위의 `failed` | `PLAN_CHANGED`, `PLAN_UNREADABLE`, `SAVE_ERROR` |
| sidecar의 `task.run` | `ok: false`와 `error.code` | `PLAN_CHANGED`, `PLAN_UNREADABLE` |

**함께 고칠 응답 검사**

| 자리 | 고칠 것 |
| --- | --- |
| Rust `agent_task.rs`의 `validate_reply` | 받는 `status`에 `saved`와 `invalid`를, `action`에 `save_plan`과 `reset_plan`을 더함(`invalid`의 `problems[]`는 `code`와 `message`가 문자열). 지금은 모르는 `action`의 성공 응답을 거부함 |
| 화면 `domain/plan.ts` | `save_plan`과 `reset_plan`의 응답 검증을 더함. `bridgeFailure`에 `TASK_BUSY`, `TASK_DELETED`의 문구를 더함 |
| 화면 `domain/run.ts`의 `validateRun` | `runId` 없는 실패로 받는 코드에 `PLAN_CHANGED`, `PLAN_UNREADABLE`을 더함. 지금은 셋만 받음(`domain/run.ts:69-74`) |

문구는 [UI 설계 명세 12.7](../design/ui-spec.md#127-편집-마치기와-고칠-곳-d45--d47)에 있습니다.

### 7.4 편집본(`localStorage`)

- 고치는 동안에는 지금처럼 자동 저장합니다(500ms).
- `baseRevision`과, 말로 고친 것을 적용했을 때의 `intent`·`droppedRequirements`를 더합니다.
- 화면이 모르는 단계·포트 필드도 지우지 않고 보관합니다(계약 3.13).
- `save_plan`이 `saved`로 답한 뒤에만 지웁니다. `invalid`와 `failed`에서는 그대로 둡니다.

## 8. 화면에서 고칠 수 없던 막힘 풀기 (KAN-98)

지금 편집기로는 다음 편집을 마칠 방법이 없습니다. 편집 화면은 이미 있는 입력에만 연결할 수 있고, 입력을 더하거나 뺄 수 없기 때문입니다. Demo 계획에 아래 방법을 적용하면 지금 검사를 오류 없이 통과하는 것을 확인했습니다(모델 호출 없음).

| 막히는 편집 | 지금 오류 | 푸는 방법 |
| --- | --- | --- |
| 새 갈래를 최종 검토나 다른 단계에 이음 | `MULTIPLE_INPUT_SOURCES` | 연결할 때 그 단계에 **새 입력**을 만들어 잇기 |
| 여러 갈래를 받는 단계에서 앞 갈래 하나를 지움 | `UNCONNECTED_INPUT` | 끊긴 **입력을 빼기**. 저절로 빼지 않고 사용자가 누름 |
| 위와 같고, 일부 입력 허용이 켜진 단계 | `PARTIAL_INPUT_NOT_FAN_IN` | 빈 곳 채우기 함수가 표시를 끔(계약 3.13) |
| 단계 추가 창에서 Input이나 Output을 더함 | `BOUNDARY_COUNT` | 작업 단계만 더하게 함. 이미 더해 둔 편집본에서는 그 Input·Output을 지울 수 있게 함 |

- **새로 더한 것은 쓴 적 없는 ID를 갖습니다.** 새 단계의 ID는 `draft-` 뒤에 임의의 16진수 12자, 새 입력의 이름은 `input_` 뒤에 임의의 16진수 8자입니다. 이미 있는 것과 같으면 다시 만듭니다(계약 3.13 채우기 규칙 2). 지금처럼 단계 수로 지으면(화면 `domain/graphEdit.ts:48-51`) 지운 단계의 ID를 새 단계가 다시 쓰고, 빈 곳 채우기 함수가 둘을 같은 단계로 보아 지운 단계의 목적과 지시를 넣습니다. 채우기 규칙(계약 3.13)은 그대로 둡니다.
- 단계를 지웠다가 편집기의 되돌리기로 살리면 같은 단계이므로 ID도 그대로입니다.
- 화면은 이런 입력 이름을 그대로 보이지 않습니다([UI 설계 명세 12.8](../design/ui-spec.md#128-연결과-단계-추가에서-막히던-것-d49)).
- 다음 입력은 뺄 수 없습니다.
  - 그 단계의 하나 남은 필수 입력. Output도 같습니다.
  - 저장된 계획에서 Input과 바로 이어져 있던 최종 검토의 입력. 같은 자료가 다른 입력으로 이미 이어져 있으면 뺄 수 있습니다.
- **입력은 저절로 빠지지 않습니다.** 새로 만든 입력도, 저장한 뒤의 입력도, 앞 단계를 지워 끊긴 입력도 같습니다. 끊긴 입력은 고칠 곳에 나오고 사용자가 다시 잇거나 뺍니다.
- 이 표의 네 가지는 KAN-98에 넣습니다. 이것이 없으면 고친 계획을 저장할 수 없는 경우가 남습니다.

따로 할 것(KAN-98에 넣지 않음): Input에 자료 칸 더하기, 입력과 출력의 이름·설명 고치기, 단계에 조건 맡기기, 일부 입력 허용과 승인 지점 켜고 끄기.

## 9. 같은 계획을 쓰는 중일 때

지금 `agent_task`는 앱 전체에서 한 번에 하나만 돌고, 어느 계획인지는 모릅니다(Rust `agent_task.rs:10,25`). 여기에 **계획별 잠금**을 더합니다.

- 모델을 부르는 요청(`plan`, `run`, `approve`, `resume`, `revise`)은 지금처럼 앱 전체에서 한 번에 하나입니다.
- 계획의 파일을 쓰거나 저장된 계획을 바탕으로 도는 요청은 여기에 더해 그 계획의 잠금을 잡습니다. 이미 잡혀 있으면 기다리지 않고 `TASK_BUSY`로 거부합니다. 끝나거나 실패하면 풉니다.

| 계획별 잠금 | 요청 |
| --- | --- |
| 잡음 | `run`, `approve`, `resume`, `revise`, `save_plan`, `reset_plan`, `delete`, `restore`, `clean_up`(지우는 계획마다) |
| 잡지 않음 | `plan`(아직 `taskId`가 없음), `rename`, `duplicate`, 조회 |

- 둘 다 필요한 요청은 앱 전체의 것을 먼저 잡습니다.
- `revise`는 파일을 쓰지 않지만 잠금을 잡습니다. 답을 기다리는 동안 그 계획을 저장하거나 지우면, 돌아온 수정안을 적용할 계획이 달라지거나 없어지기 때문입니다.
- `agent_task`는 `taskId`가 있는 요청이면 잠금을 잡은 뒤, Runtime에 보내기 전에 3.3의 함수로 지운 계획인지 봅니다. 지운 계획이면 어느 요청이든 `TASK_DELETED`로 거부합니다(`revise`도 같음, 계약 3.13). 읽지 못하는 `deleted.json`은 3.3대로 지우지 않은 것이므로 거부하지 않습니다. sidecar로 실행하게 된 뒤에도 Rust가 같은 확인을 합니다.
- 화면의 "실행 중"은 그 계획의 실행, 승인, 이어하기를 모두 뜻합니다. 지금 계획 화면은 실행만 봅니다(화면 `features/Workflow.tsx:91`).

| 상황 | 동작 |
| --- | --- |
| 실행 중인 계획을 삭제 | 화면과 Rust가 모두 막음 |
| 실행 중인 계획의 이름 바꾸기·복제 | 됨. 실행은 시작할 때 읽은 계획으로 끝남 |
| 실행 중인 계획의 편집·저장·처음 계획으로 되돌리기 | 막음 |
| 다른 계획이 실행 중일 때 저장·삭제·되돌리기 | 됨 |
| 말로 고치는 중인 계획의 저장·삭제·처음 계획으로 되돌리기 | 막음 |
| 앱이 꺼져 「실행 중」으로 남은 기록 | 삭제를 막지 않음. 이 앱이 지금 돌리는 실행만 봄 |
| 고친 뒤 지난 실행을 이어하거나 승인 | 실행 당시의 계획으로 이어짐(지금 그대로) |

같은 데이터 폴더로 앱을 두 개 켜는 것은 지금도 막지 않으며, 이 문서도 다루지 않습니다.

## 10. 다른 작업과 닿는 곳

| 작업 | 닿는 곳 |
| --- | --- |
| KAN-19(PR #137) | `lib.rs`의 `setup`. 완전히 지우기는 화면이 보내므로 겹치지 않음 |
| KAN-20(PR #164) | `lib.rs`의 명령 목록. 실행이 sidecar로 옮겨 가면 9장의 잠금과 확인을 함께 써야 함 |
| KAN-21(SQLite) | 이슈의 범위는 `desktop-tasks`를 바꾸지 않음. 계획 표를 만들 때 이름, 만든 시각, 복제 출처, `revision`, 뺀 조건, 지운 시각과 범위를 담을 칸이 필요함 |
| KAN-67([보안 설계](security-design.md) 5장, 아직 코드 없음) | 아래 |
| KAN-101 | `agent_task.rs`, `task/desktop.ts`, 빈 곳 채우기 함수를 KAN-98과 함께 씀 |

**보안 설계와 맞춘 것.** 도구 허가는 계획의 해시에 묶입니다. 고친 계획은 `plan.json`에 있으므로 `record.json`만 보면 계획을 고쳐도 옛 허가가 남습니다. 그래서 보안 설계 5.1과 5.3을 이 문서와 함께 고쳤습니다. 허가의 다른 규칙은 그대로입니다.

| 경우 | 허가 |
| --- | --- |
| 해시를 계산하는 파일 | 지금 실행되는 계획. `plan.json`이 있으면 그것, 없으면 `record.json` |
| 계획을 고쳐 저장함 | 「이 Workflow에서」 허가가 더는 맞지 않아 다시 물음. Rust가 `save_plan`에 성공한 뒤 그 계획의 허가를 지움 |
| 처음 계획으로 되돌림 | 해시가 고치기 전으로 돌아가므로, Rust가 허가를 **먼저** 지운 뒤 `reset_plan`을 보냄. 지우지 못하면 되돌리지 않고 `SAVE_ERROR`. 처음 계획에 준 옛 허가도 다시 살아나지 않음 |
| 고친 뒤 지난 실행을 이어하거나 승인함 | 이어지는 것은 실행 당시의 계획이므로 지금 계획의 「이 Workflow에서」 허가를 쓰지 않음 |
| 복제함 | `taskId`가 달라 허가가 따라가지 않음 |
| 지웠다가 되돌림 | 계획이 그대로이므로 허가도 그대로. 완전히 지울 때 함께 지움 |

- `plan.json`은 `desktopTask`가 쓰는 파일이므로 보안 설계 9.4의 쓰기 전 검사를 그대로 거칩니다.
- 계획 폴더의 작업 폴더 `workspace/`가 생기면 결과물과 같이 다룹니다. 계획만 지우면 남고, 기록까지 지우면 없어지고, 복제하지 않습니다.

## 11. 기획과 다른 점

- FR-MGMT-01은 처음 만든 계획을 임시로 두고 다시 쓸 것만 저장하게 합니다. 지금 앱은 만든 계획을 모두 저장합니다. 이번에 바꾸지 않습니다.
- FR-EDIT-06의 자동 저장은 고치는 동안의 편집본에 적용합니다. 실행에 쓰는 계획은 검사를 통과한 뒤에 바뀝니다.
- 기획은 삭제 뒤의 기록과 되돌리기를 정하지 않았습니다. 1장의 결정을 따릅니다.

## 12. 정하지 않은 것

**테스트로 확인 예정**

- `deleted.json`을 쓰고 없애는 일과 완전히 지우기가 Windows에서 조회와 겹칠 때(KAN-97, Windows 실기).
- 뺀 조건을 최종 검토가 다시 지적하지 않는지, 손으로 더한 단계의 정해진 완료 기준이 충분한지(Live 평가).

**추후 결정 사항**

- 30일을 기다리지 않고 바로 완전히 지우기. 민감한 자료를 지울 때 필요할 수 있습니다(KAN-97 뒤, 총괄).
- 계획은 두고 실행 기록만 지우기, 실행 하나만 지우기(KAN-97 뒤, 매니저).
- 읽지 못하는 계획의 삭제. 목록에 줄이 없어 메뉴를 둘 자리가 없습니다(KAN-97 구현 때, 매니저).
- 완전히 지운 계획을 실행 기록 안의 사본으로 다시 만들기(요구가 나오면, 매니저).

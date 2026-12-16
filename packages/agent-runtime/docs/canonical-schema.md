# Canonical Workflow Schema 초안 (팀 검토 전)

GitBook 16.1의 Canonical Workflow Schema를 Agent/AI 쪽에서 먼저 코드로 옮긴 제안안입니다. Runtime Lead, Core/Platform과 함께 검토한 뒤 확정합니다(GitBook 22.6 공동 설계 영역). 확정 전까지 `schema_version`은 `canonical-0.1-draft`입니다.

- 코드: `src/workflow/canonical.ts` (Zod)
- JSON Schema: `schemas/canonical-workflow.schema.json` (Rust serde 쪽 비교용, 테스트에서 코드와 일치 검사)
- 변환: `npm run workflow:canonical -- --plan .local/generations/ID/record.json --out canonical.json`

## 원칙

- 사용자가 편집하는 정의만 담습니다. 실행 상태와 LangGraph 내부 필드는 넣지 않습니다(GitBook 16.1, 18.3).
- 생성기 초안 형식(근거, 참고 자료, 완료 기준을 담은 Draft Schema 0.1)은 그대로 두고 변환기가 바꿉니다. LLM이 Runtime 형식에 직접 묶이지 않게 하기 위해서입니다(개발 범위 4번).
- 초기 그래프는 DAG입니다. 순환, 자기 연결은 막고 Fan-out/Fan-in은 허용합니다.

## 구조

| 위치 | 필드 |
|---|---|
| Workflow | `schema_version`, `id`, `name`, `description`, `origin`(guidance/generated/custom), `lifecycle`(temporary/saved), `nodes`, `edges`, `metadata` |
| Input Node | `id`, `type: input`, `name`, `output_ports` |
| Output Node | `id`, `type: output`, `name`, `input_ports` |
| Work Step | `id`, `type: work_step`, `name`, `prompt`, `execution_mode`(auto/model/agent), `model_config`, `agent_config`, `tools[]`, `hitl_policy`, `input_ports`, `output_ports`, `output_persistence`(temporary/artifact) |
| Port | `name`, `type`(text/file/url/structured_data), `description`, `required`, structured_data만 `shape`(object/table)와 `fields` |
| Edge | `id`, `source_node`, `source_port`, `target_node`, `target_port`, `dependency`(required/optional) |
| hitl_policy | `before`(none/approve: 실행 전 승인), `after`(none/review: 결과를 사용자가 확인) |

`dependency: optional`은 받는 쪽이 일부 입력 없이도 진행할 수 있다는 뜻입니다(GitBook 12.6 Partial Input).

## 생성기 초안에서 바꾸는 방법

| 초안 | Canonical |
|---|---|
| `task.purpose` + `instructions` + `completion_criteria` | `prompt` 하나 |
| `required_tools` 있음 / 없음 | `execution_mode` agent / model, `tools` |
| `final_review` 작업 | 새 Node 타입이 아니라 Work Step + `hitl_policy.after = review` + `agent_config.role = reviewer` |
| 포트 `text` / `file_ref` / `url` | text / file / url |
| 포트 `object` / `table` | structured_data + `shape` + `fields` |
| Output으로 이어지는 작업 | `output_persistence: artifact`, 나머지는 temporary |
| 받는 포트가 필수 / 선택 | `dependency` required / optional |
| `rationale`, `requirement_refs`, `prerequisites`, `missing_capabilities`, `intent` | `metadata.steps[노드 ID]`, `metadata.intent` (미리보기에서 근거를 보여 주는 용도) |
| 선택한 Guidance | `metadata.source.pattern` (예: `double-diamond@0.1`) |

## 팀에서 정할 것

1. structured_data의 `shape`와 `fields`를 Canonical에 둘지. GitBook에는 없는 항목이지만, 다음 단계가 표의 열 이름을 알아야 근거 인용 같은 검증을 할 수 있습니다.
2. `final_review`를 Work Step 설정으로 표현하는 데 동의하는지.
3. `hitl_policy`와 `model_config`, `agent_config`의 세부 필드.
4. `metadata`에 생성 근거를 두는 위치와 형식.

지금의 Runtime 실행 형식(`src/workflow/schema.ts`)은 그대로입니다. Canonical이 확정되면 Runtime Lead의 Compiler가 이 형식을 읽도록 바꿉니다.

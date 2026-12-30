# 보안·권한 설계 (KAN-67)

앱에서 도구를 열기 전에 갖출 보안 구조를 정합니다. 다루는 범위는 다음과 같습니다.

- Tool Gateway와 Tool 계약, 호스트·Runtime의 기능 협상
- 정책 판정(ALLOW·ASK·DENY)과 승인 범위
- 도구 승인 대기와 재개
- Secret 보관과 전달
- 작업 폴더 제한
- 외부 전송 검사
- 감사 기록

- 기준 코드: `develop` f3c94c1(KAN-60 #115까지). 줄 번호는 이 커밋 기준입니다. 경로는 따로 적지 않으면 `packages/agent-runtime/` 아래이고, 데스크톱은 `apps/desktop/` 아래입니다.
- 결정: 총괄, 2026-12-18. 설계안의 정할 것 10가지 가운데 5가지를 총괄이 정했고, 나머지는 설계안 권장대로 두었습니다(13장).
- 이 문서는 설계입니다. 코드, [Runtime Sidecar 계약](runtime-sidecar-contract.md), [실행 중 승인 설계](approval-design.md)는 이 문서로 바뀌지 않습니다. 계약 변경은 구현 작업에서 코드와 함께 합니다.
- 표시:
  - [코드] 코드에서 직접 확인한 사실
  - [실험] 2장의 실험 결과
  - [추정] 확인하지 못한 판단
  - [기획] GitBook 기획서(2026-12-18에 읽음)
  - [공개 문서] 공개된 외부 문서
  - [제안] 이 문서가 정한 구조 가운데 세부 값·이름처럼 구현 때 바뀔 수 있는 것
- 화면의 조작 방식과 흐름은 정하지 않습니다. 화면이 보이는 데 필요한 값과 상태만 적습니다(총괄 결정 2026-12-17).
- 관련 문서:
  - [에이전트 내부 설계](agent-internals.md) 5.2·6.2·D8
  - [실행 중 승인 설계](approval-design.md) 3장·4.2·4.4·8장
  - [Runtime Sidecar 계약](runtime-sidecar-contract.md) 2장·8장

## 0. 요지

- **지금 Runtime이 하는 외부 전송은 Provider 호출뿐입니다.** 도구가 필요한 계획은 준비 검사에서 막히고(D8), Runtime은 자기 기록 폴더에만 씁니다. 화면의 Markdown 결과에 있는 웹 링크는 사용자가 눌렀을 때만 열립니다(1장).
- **도구의 판정과 실행은 Rust Tool Gateway가 합니다(기획대로).** Runtime에서 Rust로 실행 도중 요청을 보낼 통로가 지금 없으므로, 앱에서 도구는 상주 sidecar(KAN-19) 뒤에 열립니다. 호스트가 `session.configure`로 지원을 알려야 Runtime이 도구를 씁니다(3장).
- **정책은 Rust 안의 결정적 규칙입니다.** 모델이 한 번에 낸 도구 호출은 계산 도구를 빼고 묶어서 판정하고, 모두 허락되어야 실행합니다(4장).
- **Gateway는 호스트가 시작한 실행·계획·단계와 맞는 요청만 받습니다.** 모르는 실행에서 온 요청은 판정하지 않고 거부합니다(5.3).
- **도구 승인은 같은 실행이 기다렸다가 계속합니다(기획대로).** 대기 동안 실행 제한 시간을 세지 않습니다. 앱이 꺼졌을 때만 단계를 다시 실행하는 방식으로 잇습니다(6장).
- **허가(1회·실행 동안·Workflow)의 기준은 Rust가 가집니다.** `execution.json`의 `approvals[]`는 이력과 표시용입니다(5장).
- **승인한 뒤에도 실행 직전에 파일 상태를 다시 확인합니다.** 상태가 바뀌었으면 다시 판정합니다(8.3).
- **API 키는 OS 보안 저장소(macOS 키체인, Windows 자격 증명 관리자)에 둡니다.** 기획의 Stronghold와 다릅니다. 지금은 Runtime을 띄울 때 환경 변수로 넘기고, 상주 sidecar 뒤에는 쓸 때마다 받아 쓰는 방식으로 바꿉니다(7장).
- **작업 폴더 제한은 앱 수준 경로 제한입니다. OS 샌드박스는 아직 없습니다**(8장).
- **외부로 보내기 전에 목적지, 등록된 키 값, 개인키·잘 알려진 토큰 모양을 검사합니다.** 막을 값은 디스크에 쓰기 전에 검사해 원문으로 저장하지 않습니다. 4단계 데이터 분류는 나중입니다(9장).
- **감사 기록은 Rust가 실행 기록과 따로 씁니다.** 먼저 파일로 남기고 KAN-21 SQLite로 옮깁니다(10장).

## 1. 지금 동작

### 1.1 도구 [코드]

| 항목 | 지금 코드 | 근거 |
| --- | --- | --- |
| 등록된 도구 | 등록 항목은 `file`(4동작)과 `text_stats`입니다(KAN-83). 모델에 보여 주고 실행하는 것은 `text_stats` 하나이고, 문자열의 글자·단어·줄 수를 Runtime 안에서 계산하며 파일·네트워크에 닿지 않습니다. `file`은 정책이 읽을 값만 있고 실행하는 코드가 없습니다 | `registry/tools.json`, `src/tools/registry.ts`, `src/tools/calculators/` |
| 도구 실행 | `effect: "none"`으로 등록된 동작만 Runtime이 계산합니다. 그 밖의 호출은 Gateway 자리(`ToolGateway`)로 넘기는데, 구현체가 없어 실행하지 않고 `TOOL_NOT_ALLOWED`로 막습니다. 잘못된 인수는 `INVALID_TOOL_INPUT`입니다. 정책 판정과 승인은 없습니다(KAN-83) | `src/tools/registry.ts`, `src/tools/contract.ts` |
| 도구 루프 | 모델 호출(기본 4, 최대 10)과 도구 호출(기본 8, 최대 20)을 돕니다. 마지막 모델 호출의 도구 호출은 실행하지 않습니다 | `src/tool-loop.ts:8-36` |
| 공급자별 대화 | `ToolSession`은 `next(results)` 하나만 밖에 보입니다. 대화 이력은 함수 안 변수에만 있습니다. 한 차례에 받은 호출마다 같은 ID의 결과를 순서대로 돌려줘야 합니다 | `src/providers/tool-session.ts:19-27,59-68`, `src/providers/factchat.ts:29-45` |
| 결과 모양 | OpenAI는 `{ok, data}`·`{ok:false, code}`, Gemini는 `{result}`·`{error}`로 돌려줍니다 | `src/providers/tool-session.ts:23-27` |
| 이 루프를 쓰는 곳 | 예전 `workflow/` 경로(개발 CLI, sidecar `run.start`), 도구 CLI(`src/tool-cli.ts:3-11`), 고정 응답 데모(`src/demo.ts:1-11`)입니다. 앱 화면은 쓰지 않습니다 | `src/workflow/executors.ts:17-18` |
| 기록 | 예전 경로는 `toolTrace`(모델 호출 수와 도구 결과)만 남깁니다. 미등록 이름의 `TOOL_NOT_ALLOWED`도 이 trace에 남지만 보안 감사 기록은 아닙니다 | `src/workflow/tool-executor.ts:14-20` |
| 앱 경로(`task.run`) | 계획 단계의 `required_tools`는 `TOOLS_NOT_SUPPORTED`, `prerequisites.kind: "tool"`은 `TOOL_CONNECTION_REQUIRED`로 막습니다. 실행 기록에 첫 막힘 코드를 남기고 모델을 부르지 않습니다 | `src/execution/readiness.ts:15-16,21`, `src/execution/run.ts:157-162` |
| 계획의 도구 | `required_tools`는 도구 ID 목록입니다. 계획은 요청의 `tools[]`(ID·설명·`capabilities`)에 등록된 도구만 참조할 수 있습니다(`UNKNOWN_TOOL`). 앱의 계획 요청은 `tools`를 넘기지 않아 빈 배열입니다 | `src/generator/schema.ts:22,53`, `src/generator/validate.ts:64-67`, `src/task/session.ts:6-7` |

### 1.2 키 [코드]

| 항목 | 지금 코드 | 근거 |
| --- | --- | --- |
| 넣는 곳 | `packages/agent-runtime/.env`. Node가 `--env-file-if-exists=.env`로 읽습니다 | `package.json:10-30`, `apps/desktop/src-tauri/src/agent_task.rs:34-39` |
| 앱이 Runtime을 띄우는 방식 | Rust `Command`가 `AGENT_DESKTOP_TASKS_DIR` 하나를 더하고 나머지 환경 변수를 지우지 않습니다. 자식 Node는 앱의 환경 변수 전체에 `.env`를 더한 것을 갖습니다 | `agent_task.rs:30-39`(`env_clear` 없음) |
| 읽는 곳 | `resolveSettings`(OpenAI·Gemini)와 `factchatCredentials` | `src/providers/config.ts:24-39` |
| 쓰는 곳 | HTTP 헤더에만 씁니다(`Authorization: Bearer`, Gemini는 `x-goog-api-key`) | `src/providers/openai.ts:6`, `src/providers/gemini.ts:6-7`, `src/providers/tool-session.ts:31,51`, `src/providers/factchat.ts:34,55-56`, `src/generator/provider.ts:52-54` |
| 오류 문구 | HTTP 상태와 안내만 넣고 응답 본문·헤더는 넣지 않습니다 | `src/providers/http.ts:44-57` |
| 가리기 | `redactSecrets`가 네 이름(`FACTCHAT_API_KEY`·`OPENAI_API_KEY`·`GEMINI_API_KEY`·`CLAUDE_API_KEY`)의 값에 대해, 원래 값과 앞뒤 공백을 뺀 값 가운데 4자를 넘는 것을 글 안에서 찾아 모두 `[REDACTED]`로 바꿉니다 | `src/execution/report.ts:9-17` |
| 가리는 자리 | 계획 기록, 세션, `plan.md`, 응답, 실행 기록(체크포인트마다), 결과 파일, CLI 출력 | `src/task/desktop.ts:57,63-66,74,87,102-109` 외 CLI 여러 곳 |
| 화면 | Tauri 권한에 shell·file·HTTP·secret 플러그인이 없습니다. 빌드본 CSP의 `connect-src`는 IPC뿐입니다. 개발 모드(`pnpm tauri dev`)는 Vite 창이라 CSP가 적용되지 않습니다 | `src-tauri/capabilities/default.json`, `src-tauri/tauri.conf.json`, `docs/validation/tauri-csp.md` |

### 1.3 파일 [코드]

| 누가 | 어디를 | 어떻게 | 근거 |
| --- | --- | --- | --- |
| Rust | 앱 데이터 폴더 아래 `desktop-tasks`를 만듭니다 | `create_dir_all` | `src-tauri/src/lib.rs:16-35`, `agent_task.rs:24,30` |
| Rust `workspace_query` | `desktop-tasks` 아래를 읽기만 합니다 | 이름 한 칸에 `/`·`\`·`:`·NUL이 있거나 이름 전체가 `.`·`..`이면 거부합니다. Unix는 고정한 폴더에서 `openat` + `O_NOFOLLOW`로 한 칸씩 엽니다. Windows는 지나온 폴더 핸들을 지우기·옮기기를 막은 채 잡아 두고, 마지막 칸을 reparse point를 따르지 않는 플래그(`FILE_FLAG_OPEN_REPARSE_POINT`)로 연 뒤 핸들로 속성을 확인합니다 | `src-tauri/src/workspace/store.rs:17-23`, `:37-53`(Windows 열기), `:62-69`, `:89-179`(Unix), `workspace/mod.rs:546-547` |
| Runtime(앱) | `desktop-tasks/<taskId>/` 아래 자기 기록 | 임시 파일(`0o600`)에 쓴 뒤 rename | `src/execution/store.ts:9-27`, `src/task/desktop.ts:56-108` |
| 화면 | 첨부 자료(TXT·MD·CSV·JSON) | 파일 하나 2 MiB까지 받아 텍스트로 읽어 문자열로 넘깁니다. Runtime은 파일 경로를 받지 않습니다 | `apps/desktop/src/domain/attachments.ts:3-17` |

- 크기 한도는 자리마다 다릅니다. 첨부 파일 수락은 2 MiB, Rust → Runtime 요청 전체는 1,000,000바이트(`agent_task.rs:53-56`), 계획 요청 글은 20,000자(`src/task/desktop.ts:30`), 실행 입력 하나는 20,000자(`src/task/desktop.ts:31`)입니다.
- 앱 경로의 Runtime은 사용자 문서 폴더를 읽거나 쓰지 않습니다.
- 그러나 Runtime 프로세스는 사용자 권한 전체로 돕니다. 프로세스를 띄우는 코드에 OS 수준 제한이 없습니다(`agent_task.rs:30-39`).

### 1.4 외부 전송 [코드]

| 보내는 곳 | 코드 |
| --- | --- |
| OpenAI `api.openai.com` | `src/providers/openai.ts:6`, `src/providers/tool-session.ts:31`, `src/generator/provider.ts:44` |
| Gemini `generativelanguage.googleapis.com` | `src/providers/gemini.ts:6`, `src/providers/tool-session.ts:51` |
| 학교 Gateway(FactChat) | `src/providers/config.ts:4,14-23`, `src/providers/factchat.ts:34,55`. 주소는 `.env`로 바뀌지만 HTTPS·`/v1/gateway` 경로·사용자 정보 없음을 검사합니다 |

- HTTP 처리의 공통 자리는 `post`입니다(`src/providers/http.ts:35-59`). 60초 제한과 `redirect: "error"`가 여기에 있습니다.
- `post`를 거치지 않는 호출이 두 곳 있습니다. 계획 생성(`src/generator/provider.ts:52-54`)과 모델 목록(`src/providers/factchat.ts:55-56`)입니다.
- 보내기 전 검사(목적지·데이터)는 없습니다.
- 화면의 Markdown 결과는 `http`·`https` 링크만 링크로 만들고, 사용자가 누르면 새 창으로 엽니다. 이미지는 자동으로 불러오지 않습니다(`apps/desktop/src/components/markdown/MarkdownContent.tsx:10-26`). 이 문서의 외부 전송 검사 대상은 아닙니다.

### 1.5 기록 [코드]

- 실행 기록에는 실행·단계·시도의 시각, 상태, 오류 코드와 phase가 있습니다(`src/execution/node-runs.ts:6-38`, `src/execution/run.ts:26-53`). 감사 기록의 뼈대로 쓸 수 있습니다.
- 정책 판정, 위험도, 대상은 없습니다.
- 실행 기록에는 사용자 입력 원문(`snapshot.inputs`, `src/execution/run.ts:37,165`)과 단계 결과 전문(`steps[].outputs`, `src/execution/run.ts:41`)이 들어 있습니다. 계획 기록에는 요청 원문(`request`)이 들어 있고, 생성이 실패해도 저장됩니다(`src/generator/generate.ts:44-46,102-106`, `src/task/desktop.ts:61-63`). 감사 기록에 옮기면 안 됩니다.
- `agent_task` 응답은 기록 전문이 아니라 요약(상태, 오류 코드, 준비 검사 항목, 결과 Markdown, 기록 경로)입니다(`src/task/desktop.ts:74,109`).

## 2. 실험

모두 모델 호출이 없습니다. 환경은 macOS arm64, Node v26.15.0입니다(저장소 `.nvmrc`는 24). 실험 파일은 저장소에 넣지 않았습니다.

| # | 질문 | 결과 |
| --- | --- | --- |
| 1 | 작업 폴더 경로 검사를 문자열로 하면 막히는가 | 요청 7개 중 틀린 판정: 문자열 앞부분 비교 3, `resolve`+`relative` 2, `realpath` 0. 틀린 것은 이름이 비슷한 옆 폴더(`workspace-evil`)와 밖을 가리키는 폴더·파일 링크입니다. `realpath`도 검사한 뒤 여는 사이의 틈은 남습니다 |
| 2 | 판정 순서를 정한 규칙이 결정적이고 "아래 계층은 더 엄격하게만"이 지켜지는가 | 단순화한 모형으로 입력 조합 1,920개, ALLOW 118·ASK 74·DENY 1,728, 모형의 불변식 위반 0 |
| 3 | 도구 루프 상태를 저장하려면 무엇을 저장해야 하는가 | 지금 OpenAI 도구 세션을 가짜 transport로 돌렸습니다. 두 번째 요청의 이력에 단계 프롬프트(사용자 자료), 암호화된 reasoning, 사용자 자료가 든 도구 인수가 있었습니다. 키 값은 없었습니다 |

- **실험 2가 확인한 범위:**
  - 확인한 것: 등록 여부, 시스템 금지, 범위, 사용자 금지, 기본 위험도, 허가 범위(1회·실행 동안·Workflow), MEDIUM 자동 허용의 판정 순서. 불변식은 결정성, 시스템 금지 불변, 범위 밖은 DENY, HIGH는 1회 허가로만, 사용자 금지는 더 엄격하게만입니다.
  - 확인하지 않은 것: 단계 정책(`STEP_POLICY`), 파일 쓰기 문맥 보정(4.4), 허가의 소모·만료, 묶음 판정(4.3), 소유 확인(5.3), 실행 직전 다시 확인(8.3).
  - 모형에는 첫 범위에 없는 네트워크 동작과 데이터 분류 조합이 들어 있습니다. 그래서 조합 수와 판정 수는 이 문서의 첫 범위 규칙을 그대로 센 것이 아닙니다.
  - 위 빠진 항목은 S2에서 Rust 테스트로 확인합니다(11장).
- 그 밖의 한계:
  - 1은 macOS에서만 돌렸습니다.
  - 3은 OpenAI 모양만 봤습니다. FactChat·Gemini는 코드로만 읽었습니다(`src/providers/factchat.ts:28,33,48`, `src/providers/tool-session.ts:66`).

## 3. Tool Gateway

### 3.1 자리

- **도구의 판정과 실행은 Rust Tool Gateway가 합니다.** Runtime의 도구 루프는 모델의 도구 호출을 Tool 계약으로 바꿔 호스트(Rust)에 보냅니다. Rust가 소유 확인 → 등록 확인 → 정책 판정 → 실행 직전 다시 확인 → 실행 → 감사 기록을 하고 결과를 돌려줍니다.
- 이유:
  - 기획("로컬에 영향을 주는 실행은 Rust 경계를 통과")과 같습니다. [기획]
  - 판정하는 쪽과 파일을 여는 쪽이 같아, 판정에 쓴 상태를 실행할 때 같은 핸들로 다시 확인할 수 있습니다(8.3). 승인을 기다리는 동안 파일이 바뀌는 것은 막을 수 없으므로 다시 확인이 필요합니다.
  - Rust에는 이미 링크를 따르지 않고 여는 읽기 코드가 있습니다(`workspace/store.rs`). 쓰기는 S4에서 새로 만듭니다.
- **앱에서 도구는 상주 sidecar(KAN-19) 뒤에 열립니다.** 지금 앱은 요청마다 Runtime을 새로 띄워 JSON 하나를 주고받고(`agent_task.rs:28-40`), sidecar protocol v1에도 Runtime → 호스트 요청이 없습니다. 그 전에는 D8대로 도구를 막습니다.
- 고르지 않은 것:
  - Runtime(TS)에 Gateway와 정책을 먼저 둠. 기획과 다르고, Node에는 한 칸씩 링크를 따르지 않고 여는 표준 방법이 없어 검사와 열기 사이의 틈이 남습니다(실험 1).
  - 판정만 Rust, 실행은 Runtime. 통로가 필요한 것은 같고, 허가 받은 뒤 다른 대상을 여는 실수를 막지 못합니다.

### 3.2 계산 도구

- **명시적으로 등록된 `effect: "none"` 도구만 Runtime이 직접 실행합니다.** `effect: "none"`은 파일·네트워크·프로세스·Secret에 닿지 않는다는 뜻입니다. 지금은 `text_stats`뿐입니다(`src/tools/registry.ts:18-23`).
- 그 밖의 모든 호출은 Gateway로 보냅니다(같은 차례에 계산 도구의 인수 오류가 있을 때만 예외, 4.3). **등록되지 않은 이름도 Runtime이 조용히 끝내지 않고 Gateway로 보내, 정책 DENY와 감사 기록 대상이 되게 합니다.** 지금 예전 경로에서는 `TOOL_NOT_ALLOWED`가 `toolTrace`에만 남고 보안 감사 기록은 없습니다(1.1).
- `effect: "none"` 도구 파일이 `node:fs`·`node:net`·`node:child_process`·`fetch`를 쓰지 않는다는 것을 테스트로 고정합니다. [제안]
- **D8은 바뀌지 않습니다.** 앱 경로의 도구 루프는 Gateway 뒤에 넣습니다. 계산 도구만 먼저 여는 안은 D8에서 이미 고르지 않았습니다.

### 3.3 Tool 계약 [제안]

기획의 `ToolRequest`·`ToolResult`를 그대로 쓰고 필드 안쪽만 정합니다. [기획]

```
ToolRequest
├─ request_id         Runtime이 만든 UUID. 감사 기록과 결과를 잇는 키
├─ tool_id            등록된 도구 ID. 예: "file"
├─ action             그 도구의 동작 ID. 예: "file.read", "file.create"
├─ arguments          동작별 JSON. 파일 경로는 작업 폴더 기준 상대 경로만
├─ permission_context { host_request_id, task_id, run_id, node_id, attempt }   5.3에서 Rust가 확인
└─ execution_context  { call_id(모델의 도구 호출 ID), reason? }   reason은 모델이 적은 이유(400자)

ToolResult
├─ success            true | false
├─ output             동작별 JSON. 파일 읽기는 내용 문자열(크기 한도 안). 실패면 null
├─ error              { code, message }. 성공이면 null
│                     code: POLICY_DENIED | APPROVAL_REQUIRED | DENIED_BY_USER | OUT_OF_SCOPE | CONTEXT_MISMATCH
│                           | STATE_CHANGED | INVALID_TOOL_INPUT | TOOL_FAILED | NOT_EXECUTED
├─ artifacts[]        { path, bytes, sha256 }   도구가 만든 파일
└─ metadata           { decision: ALLOW | ASK | DENY | null, risk: LOW | MEDIUM | HIGH | null, reason_code | null, duration_ms }
```

- `permission_context`에는 허가 목록을 넣지 않습니다. 허가는 Rust가 자기 저장소에서 찾습니다(5장).
- `ToolResult`의 필드는 빼지 않고, 값이 없으면 `null`로 적습니다(KAN-83). `null`의 뜻은 다음과 같습니다.
  - `error`: 성공. `success: true`면 반드시 `null`입니다.
  - `output`: 실패. `success: false`면 반드시 `null`입니다.
  - `metadata.decision`: 정책 판정을 거치지 않음. Runtime이 직접 계산한 도구(`text_stats`)와 판정 전에 끝난 오류(`INVALID_TOOL_INPUT`, `CONTEXT_MISMATCH`)입니다.
  - `metadata.reason_code`: 4.3의 이유 코드가 없음. 직접 계산한 도구와 `INVALID_TOOL_INPUT`입니다. `CONTEXT_MISMATCH`는 판정은 없지만 이유 코드가 있습니다.
  - `metadata.risk`: 등록되지 않은 동작이라 `base_risk`가 없음.
- 모델에 돌려주는 것은 `success`·`output`·`error.code`뿐입니다. 지금의 공급자별 결과 모양(1.1)으로 바꿔 보냅니다.

#### 등록 항목: 도구 ID와 동작 ID

- 계획의 `required_tools`와 계획 요청의 `tools[]`는 **도구 ID** 목록입니다(1.1). Gateway가 판정하는 것은 **동작 ID**입니다. 등록 항목이 둘을 잇습니다.

```
{ tool_id: "file", effect: "local", actions: [
    { action: "file.read",      capability: "file_read",  base_risk: "LOW"    },
    { action: "file.create",    capability: "file_write", base_risk: "MEDIUM" },
    { action: "file.overwrite", capability: "file_write", base_risk: "HIGH"   },
    { action: "file.delete",    capability: "file_write", base_risk: "HIGH"   } ] }
{ tool_id: "text_stats", effect: "none", actions: [
    { action: "text_stats",     capability: "other",      base_risk: "LOW"    } ] }
```

- 규칙:
  - 동작 ID는 등록 전체에서 하나뿐이고, 하나의 도구 ID에만 속합니다. `ToolRequest`의 `tool_id`와 `action`이 등록 항목에서 짝이 아니면 DENY `UNREGISTERED_ACTION`입니다.
  - `capability`는 계획 요청 `tools[].capabilities`의 값(`web_search`·`file_read`·`file_write`·`other`, `src/generator/schema.ts:53`)을 그대로 씁니다.
  - **단계가 쓸 수 있는 동작** = 그 단계 `required_tools`의 도구 ID에 속한 동작 가운데, 계획 요청이 그 도구에 준 `capabilities`에 맞는 것. 예를 들어 `file`을 `["file_read"]`로만 등록한 계획의 단계는 `file.read`만 쓸 수 있습니다. 나머지는 DENY `STEP_POLICY`입니다.
- Rust와 Runtime이 같은 JSON 하나를 읽습니다. 모델에 보여 주는 도구 정의와 계획 생성의 `tools[]`도 여기서 만듭니다.
- 첫 범위는 파일 4동작과 계산 도구입니다. Shell·Browser는 다음 범위입니다(11.2).

### 3.4 기능 협상과 sidecar 프로토콜에 더할 것 [제안]

- **지금 코드:** `ready`는 Runtime이 시작할 때 보내는 출력이고, 자기가 받는 메서드 목록(`methods`)을 알립니다. 호스트 → Runtime 입력은 엄격한 요청 스키마로만 읽고, 모르는 메서드나 필드는 오류 응답입니다. 호스트가 무엇을 지원하는지 Runtime에 알리는 입력은 없습니다. [코드: `src/ipc/protocol.ts:5,13-43`, `src/ipc/sidecar.ts:13-19`, 계약 2.1·2.2]
- 그래서 **호스트의 지원은 호스트가 보내는 새 요청 메서드로 알립니다.**

```
호스트 → Runtime (요청, 다른 요청보다 먼저 한 번)
{ protocolVersion: 1, requestId, method: "session.configure",
  params: { features: ["tool_gateway.v1"] } }

Runtime → 호스트 (응답)
{ ..., ok: true, data: { features: ["tool_gateway.v1"] } }   // Runtime도 받아들인 기능만 돌려줌
```

- 규칙:
  - 호스트는 `ready.methods`에 `session.configure`가 있을 때만 보냅니다.
  - Runtime은 응답에 넣은 기능만 그 프로세스 동안 켭니다. `session.configure`를 받기 전이나 기능이 빠졌으면 도구 단계는 지금처럼 준비 검사에서 막습니다.
  - 실행 요청을 한 번이라도 받은 뒤에 오는 `session.configure`는 `OPERATION_FAILED`입니다. 실행 도중 기능이 바뀌지 않게 합니다.
  - 호스트는 `tool_gateway.v1`을 **S4·S6·S7과 S10의 도구 부분이 모두 들어간 빌드에서만** 보냅니다(11장). 이것이 앱 경로에서 도구를 켜는 단 하나의 스위치입니다.
- 기능이 켜진 뒤에만 새 줄이 오갑니다.
  - Runtime → 호스트 이벤트: `step.attempt`(5.3)
  - Runtime → 호스트: `{ protocolVersion: 1, type: "host_request", hostRequestId, requestId, method, params }`
  - 호스트 → Runtime: `{ protocolVersion: 1, type: "host_response", hostRequestId, ok, data | error }`
  - Runtime은 입력 줄을 요청 스키마로 읽기 전에 `type: "host_response"`인지 먼저 봅니다. 기다리는 `hostRequestId`가 아니면 `INVALID_REQUEST`(요청 ID `null`)로 답하고 버립니다.
- 구·신 조합과 거부하는 자리:

| 호스트 | Runtime | 일어나는 일 | 거부하는 자리 |
| --- | --- | --- | --- |
| 옛 | 옛 | 지금과 같음 | — |
| 새 | 옛 | `ready.methods`에 `session.configure`가 없어 호스트가 보내지 않음. 도구 단계는 Runtime 준비 검사에서 막힘 | 호스트(보내기 전) |
| 옛 | 새 | `session.configure`가 오지 않아 Runtime이 기능을 켜지 않음. `host_request`를 보내지 않음 | Runtime(준비 검사) |
| 새 | 새, 기능 일부 없음 | 응답 `features`에 없는 기능은 호스트도 켜지 않음 | 양쪽(응답 비교) |
| 새 | 새 | 도구 사용 | — |

- 그 밖의 거부:
  - Runtime이 기능 없이 `host_request`를 보내는 일은 없어야 합니다. 그래도 호스트가 받으면 그 줄을 버리고 그 실행 요청을 취소합니다.
  - 호스트는 모르는 `type`의 줄을 버리고 기록합니다(계약 8장의 "고정 비교하지 않음"을 줄 종류까지 넓힘).
- 검증(S3): 위 다섯 조합을 각각 테스트합니다. Runtime은 가짜 호스트로, Rust는 모의 sidecar로 합니다. 모르는 메시지 종류, 기다리지 않는 `hostRequestId`, 실행 뒤의 `session.configure`도 테스트합니다.
- Runtime → 호스트 메서드:

| 메서드 | 뜻 | 장 |
| --- | --- | --- |
| `tool.check` | 계산 도구를 뺀 한 차례의 호출 묶음을 판정만 함(실행 안 함) | 4.3 |
| `tool.wait` | 묶음에 ASK가 있을 때 결정을 기다림 | 6 |
| `tool.execute` | 판정과 결정이 끝난 묶음을 실행 | 4.3, 8.3 |
| `secret.resolve` | Provider 호출 직전에 키를 받음 | 7 |
| `security.report` | Runtime이 막은 외부 전송을 감사 기록에 남김 | 9·10 |

- 한 번 실행 경로(`desktop-cli`)에는 더하지 않습니다. stdin을 EOF까지 읽은 뒤 실행하기 때문입니다(`src/task/desktop-cli.ts:16-18`).
- 고르지 않은 것: `ready`에 값을 더함(Runtime 출력이라 호스트의 지원을 알릴 수 없음), Runtime 시작 인자나 환경 변수로 알림(프로토콜 밖이라 계약·테스트가 흩어지고, 같은 프로세스에서 기능을 확인할 응답이 없음).

### 3.5 Runtime이 직접 로컬 행동을 하지 않는다는 약속

- OS가 강제하지 않습니다(1.3, 8.5). 다음 두 가지로 지킵니다. [제안]
  - 테스트: `effect: "none"` 도구 파일과 Provider 밖의 코드가 `fetch`·`node:net`·`node:child_process`를 쓰지 않는지 검사합니다.
  - 코드 리뷰: Runtime의 파일 쓰기는 `atomicWrite`(`src/execution/store.ts`), CLI, 그리고 PR #128(KAN-64)부터 승인 결정 파일(`approvals/`의 표식·커밋, `open(…, 'wx')`로 직접 씀)뿐입니다.

## 4. 정책 판정

### 4.1 입력

| 입력 | 출처 |
| --- | --- |
| 등록 항목(tool_id, action, capability, base_risk, effect) | Tool Registry(3.3) |
| 확인된 실행 문맥(task, 계획 해시, 실행 사슬, 단계) | 5.3의 소유 확인 결과. Runtime이 보낸 값이 아니라 Rust가 확인한 값 |
| 대상(target) | `arguments`에서 동작별로 뽑습니다. 파일은 작업 폴더 기준 정규화한 상대 경로입니다 |
| 대상 상태 | 있음·없음, 종류(일반 파일·폴더·그 밖), 크기, sha256. 판정 때 Rust가 읽습니다(8.3) |
| 범위 안인지 | 8장의 경로 검사 |
| 시스템 금지 대상 | 작업 폴더 밖 전부, 이름이 `.`으로 시작하는 항목 |
| 사용자·Workspace 정책 | 사용자가 끈 능력, MEDIUM 자동 허용 여부 |
| 단계 정책 | 3.3의 "단계가 쓸 수 있는 동작" |
| 저장된 허가 | Rust 허가 저장소(5장) |

- 모델의 말(위험도 추정, 이유)은 판정에 쓰지 않습니다. 모델의 이유는 승인 화면에 보여 줄 뿐입니다. 기획의 "LLM은 위험도를 최종 판단하지 않는다"와 같습니다. [기획]

### 4.2 규칙 (순서대로, 처음 맞는 것)

0. 소유 확인 실패 → 판정하지 않고 **거부** `CONTEXT_MISMATCH`(5.3)
1. 등록되지 않은 동작, 도구 ID와 동작 ID가 짝이 아님 → **DENY** `UNREGISTERED_ACTION`
2. 시스템 금지 대상 → **DENY** `SYSTEM_POLICY`. 승인으로도 풀 수 없습니다
3. 범위 밖 → **DENY** `OUT_OF_SCOPE`
4. 사용자가 끈 능력 → **DENY** `USER_POLICY`. 단계가 쓸 수 없는 동작 → **DENY** `STEP_POLICY`
5. 위험도 = `base_risk`에 문맥 보정(4.4)
6. LOW → **ALLOW** `LOW_RISK`
7. 맞는 허가가 있으면 → **ALLOW**(`GRANT_ONCE`·`GRANT_RUN`·`GRANT_WORKFLOW`). HIGH에는 1회 허가만 맞습니다
8. MEDIUM이고 사용자가 자동 허용을 켰으면 → **ALLOW** `MEDIUM_AUTO`
9. 나머지 → **ASK** `APPROVAL_REQUIRED`

- 1~4번을 위에 두어, 아래 계층(Workflow·Step)은 위 계층(System·User)을 더 엄격하게만 만들게 합니다. [기획]
- 이 순서 가운데 1~3, 4의 사용자 금지, 6~9는 실험 2의 단순화한 모형으로 확인했습니다. 0번, 4의 단계 정책, 5의 문맥 보정은 확인하지 않았습니다(2장).
- 외부 전송의 판정은 9장에서 따로 합니다. Provider 호출은 도구가 아니고 Runtime이 보내기 때문입니다.

### 4.3 한 차례의 여러 호출: 묶음 단위

- 모델은 한 차례에 도구 호출을 여럿 낼 수 있고, 공급자는 그 호출마다 같은 ID의 결과를 받아야 다음으로 넘어갑니다(1.1). 그래서 **계산 도구를 뺀 한 차례의 호출 전체를 "묶음" 하나로 판정·승인·실행합니다.** [제안]
- 순서:
  0. 순서의 앞 조건: 실행 등록(5.3, 첫 `step.status`·응답의 `runId`) → 시도 등록(`step.attempt`) → 그 시도의 첫 호스트 요청. Rust는 이 순서가 아닌 요청을 `CONTEXT_MISMATCH`로 거부합니다.
  1. Runtime이 `effect: "none"`이 아닌 호출을 모두 `tool.check { permission_context, parent_batch_id?, items: [ToolRequest…] }`로 보냅니다. `batch_id`는 Rust가 만들어 응답 `{ batch_id, items: [{ item_id, decision, reason_code }] }`로 돌려주고, `tool.wait`·`tool.execute`는 그 값을 씁니다. 계산 도구 호출은 묶음에 넣지 않고, 묶음을 보내기 전에 Runtime이 계산합니다. 계산은 바깥에 영향을 주지 않아 먼저 해도 되고, 인수 오류를 판정 전에 찾을 수 있습니다. 계산 결과는 들고 있다가 6번에서 함께 돌려주며, 묶음이 실패해 단계가 끝나면 버립니다.
  2. Rust가 항목마다 판정합니다. 이 단계에서는 아무것도 실행하지 않습니다.
  3. 묶음의 결과:
     - 하나라도 DENY → 묶음 전체를 실행하지 않습니다. 단계를 실패로 끝냅니다.
     - DENY는 없고 ASK가 하나 이상 → 묶음 전체를 기다립니다(6장). ALLOW 항목도 결정이 날 때까지 실행하지 않습니다.
     - 모두 ALLOW → 바로 4번
  4. Runtime이 `tool.execute { batch_id, permission_context }`를 보냅니다. Rust는 항목을 모델이 낸 순서대로 실행하고, 각 항목은 실행 직전에 다시 확인합니다(8.3).
  5. 실행 중 한 항목이 `STATE_CHANGED`·`TOOL_FAILED`로 끝나면 그 뒤 항목은 실행하지 않습니다. 앞에서 끝난 항목은 되돌리지 않습니다(결과와 감사 기록에 남음). `STATE_CHANGED`의 처리는 4.3.1입니다. `TOOL_FAILED`면 묶음은 `done`(끝난 항목의 결과만 기록)으로 닫히고, 모델을 다시 부르지 않고 단계가 `TOOL_FAILED`(phase `tool_execute`)로 실패합니다. [제안]
  6. Runtime은 그 차례의 **모든 호출 ID가 최종 결과를 가진 뒤에만** 결과를 한 번에 모델에 돌려줍니다. 기준은 모델이 그 차례에 낸 호출 목록입니다. 파일 도구·계산 도구·다시 판정한 묶음의 결과를 원래 호출 순서로 다시 놓고, 호출의 ID와 이름을 그대로 써서 `next(results)`를 한 번 부릅니다(`src/providers/tool-session.ts:19-27`).
- **판정 결과와 처리:**

| 묶음 결과 | 단계 | 기록 |
| --- | --- | --- |
| 모두 ALLOW, 실행 성공 | 결과를 모델에 돌려주고 계속 | 감사: 항목마다 판정 1건 + 실행 결과 |
| ASK 있음 | `waiting_approval`(6장) | 감사: 항목마다 판정 1건, 결정 때 항목마다 1건 |
| DENY 있음 | **단계 실패.** 시도 `error.code: SECURITY_BLOCKED`, phase `tool_policy`. 후속 단계는 지금의 실패 격리대로 `blocked`이고 `exclude`·`from`·계획 수정을 쓸 수 있습니다 | 감사: 항목마다 판정 1건 |
| `CONTEXT_MISMATCH` | 단계 실패 `SECURITY_BLOCKED`, phase `tool_context` | 감사 1건 |
| 실행 중 `STATE_CHANGED` | 바뀐 항목과 그 뒤 항목만 다시 판정(4.3.1, 8.3). 다시 ASK면 새 묶음으로 기다림 | 감사 |

#### 4.3.1 실행 중 상태가 바뀐 묶음 [제안]

| 보장 | 안 되면 | 확인 |
| --- | --- | --- |
| 한 번 끝난 항목은 다시 실행하지 않는다 | 같은 묶음에 두 번째 `tool.execute`가 오면 실행하지 않고 거부합니다(아래 상태 규칙). 끝난 항목의 결과는 Rust가 묶음 기록에 두고, 다시 판정할 때 그 결과를 씁니다 | S5: 같은 묶음에 `tool.execute`를 두 번 보냄 → 두 번째는 거부, 파일 효과는 한 번 |
| 바뀐 항목과 그 뒤 항목만 다시 판정한다 | 항목 k에서 `STATE_CHANGED`가 나면, k와 그 뒤의 실행하지 않은 항목을 **같은 호출 ID 그대로** 새 묶음으로 판정합니다. Runtime은 `tool.check`에 `parent_batch_id`(원래 묶음)를 넣고, Rust는 그 묶음이 같은 문맥이고 `STATE_CHANGED`로 멈춘 묶음인지 확인합니다(아니면 `CONTEXT_MISMATCH`). k 앞의 `done` 항목은 새 묶음에 넣지 않고 원래 결과를 씁니다 | S5: 3개 중 2번째에서 상태가 바뀜 → 1번째는 한 번만 실행, 2·3번째만 다시 판정 |
| 모델에는 호출 ID마다 최종 결과를 한 번만 돌려준다 | 새 묶음이 모두 ALLOW면 실행하고, ASK면 기다리고(6장), DENY·거부면 단계를 실패로 끝냅니다(이때 모델에 돌려주지 않음). 상태가 바뀌어 실행하지 않은 항목의 `NOT_EXECUTED`는 중간 상태이고 모델에 보내지 않습니다(인수 오류 때의 `NOT_EXECUTED`와 다름). 원래 묶음의 `done` 결과와 새 묶음의 결과가 모두 모여야 4.3의 6번대로(원래 호출 순서·ID·이름) `next(results)`를 부릅니다 | S5·S6: 2번째 항목이 다시 ASK가 된 경우, 승인 뒤 모델이 받는 결과가 3개 ID 각각 하나 |
| 다시 판정은 끝이 있다 | 한 차례에서 다시 판정은 2번까지입니다. 세 번째 `STATE_CHANGED`면 단계를 실패(`TOOL_FAILED`, phase `tool_execute`)로 끝냅니다 | S5: 대상을 계속 바꾸는 가짜 파일 시스템 |

- 같은 차례의 호출 ID는 Runtime이 차례마다 하나씩만 씁니다. 공급자가 같은 ID를 두 번 내면 그 차례를 `INVALID_TOOL_INPUT`로 보고 실행하지 않습니다. [제안]

- 묶음은 Rust 메모리와 허가 저장소에 `batch_id`로 남고, 상태는 `checked → waiting → decided → executing → done` 또는 `rejected`·`cancelled`·`denied`로 한 방향으로만 바뀝니다. `tool.execute`는 `decided` 또는 모두 ALLOW인 `checked`에서만 받고, 두 번째 `tool.execute`는 `CONTEXT_MISMATCH`로 거부하고 결과를 다시 돌려주지 않습니다(4.3.1의 첫 줄도 이 규칙). 같은 묶음이 두 번 실행되지 않습니다.
- **효과가 난 시도는 단계 전체를 자동 재시도하지 않습니다.** 지금 API 재시도는 `runStep` 전체를 새 시도로 다시 시작합니다(`src/execution/run.ts:275-292`, `src/execution/step.ts:39-46`). 그래서 한 시도에서 `effect: "none"`이 아닌 항목이 하나라도 실행된 뒤 모델 호출이 429·5xx로 실패하면, 그 시도는 재시도하지 않고 단계가 실패합니다(오류 코드는 그대로). 사용자가 이어하기로 다시 돌리면 도구는 정책대로 다시 판정합니다. [제안]
  - 더 나은 안(고르지 않음): 같은 도구 대화 안에서 실패한 모델 호출 하나만 다시 보내기. 효과를 반복하지 않고 단계를 살리지만, 재시도 자리를 `run.ts`에서 도구 세션으로 옮겨야 해서 S5 범위를 넘습니다. S5 뒤 개선으로 둡니다.
  - 확인(S5): 도구 효과 뒤 가짜 transport가 429를 냄 → 재시도 없음, 파일 효과 한 번. 효과 없는 시도의 429 → 지금처럼 재시도.
- `INVALID_TOOL_INPUT`(인수 형식 오류)은 판정 전 오류라 단계를 끝내지 않고 모델에 돌려줍니다. 같은 차례의 다른 호출은 계산 도구까지 모두 판정·실행하지 않은 것으로 보고 `NOT_EXECUTED`로 돌려줍니다. 순서와 개수는 6번과 같습니다. 감사 기록에는 남기지 않습니다.
  - 계산 도구의 인수 오류도 같습니다. Runtime이 먼저 찾으므로 그 차례는 Gateway에 넘기지 않습니다. 미등록 이름이 섞여 있어도 그 차례에는 판정과 감사 기록이 없습니다.
  - 계산 도구만 부른 차례는 묶음이 없으므로 호출마다 따로 결과를 돌려줍니다.
- 이유 코드: `UNREGISTERED_ACTION` · `SYSTEM_POLICY` · `OUT_OF_SCOPE` · `USER_POLICY` · `STEP_POLICY` · `APPROVAL_REQUIRED` · `GRANT_ONCE` · `GRANT_RUN` · `GRANT_WORKFLOW` · `MEDIUM_AUTO` · `LOW_RISK` · `DENIED_BY_USER` · `CONTEXT_MISMATCH` · `STATE_CHANGED` · `SECRET_OUTBOUND` · `OUTBOUND_BLOCKED`
- 기획의 `SECURITY_BLOCKED`는 단계 시도의 오류 코드로 쓰고, 왜 막혔는지는 이유 코드로 나눕니다. [기획]

### 4.4 기본값과 문맥 보정

| 항목 | 기본값 |
| --- | --- |
| 미등록 동작, 범위 밖 | DENY |
| LOW(작업 폴더 안 읽기, 계산) | ALLOW |
| MEDIUM(새 파일 만들기) | ASK. 사용자가 자동 허용을 켤 수 있습니다(값만 둡니다) |
| HIGH(덮어쓰기·삭제) | ASK, 허가는 1회만 |

- **첫 범위의 파일 도구에 실제로 작동하는 문맥 보정 규칙 두 개를 둡니다.** 둘 다 MEDIUM을 HIGH로 올립니다. [제안]
  - 한 단계 시도 안에서 파일 쓰기(`file.create`·`file.overwrite`)가 N개를 넘으면 그다음 쓰기부터 HIGH. 같은 묶음 안의 앞 항목도 셉니다
  - 쓰는 내용이 M바이트를 넘으면 HIGH
  - N과 M은 구현 때 정합니다. 둘 다 Gateway가 이미 아는 값(이 시도의 쓰기 수, 인수 크기)만 씁니다.
- 위험을 단계 지시문으로 짐작하지 않습니다. 준비 검사가 키워드로 짐작하지 않는 원칙(`src/execution/readiness.ts:8-9`)과 같습니다.

## 5. 허가와 승인 범위

### 5.1 네 가지 범위

| 범위 | 뜻 | 맞추는 키 | 언제 지우나 |
| --- | --- | --- | --- |
| 1회 | 승인한 그 항목 한 번 | 기다리는 경우: Rust가 붙잡은 묶음의 그 항목. 앱이 꺼진 뒤 잇는 경우: (사슬, node_id, action, target, `request_hash`) | 실행하면 바로 소모. 실행되지 않고 사슬이 끝나면 버림 |
| 이번 실행 동안 | **이 실행 사슬 동안** 같은 (action, target) | (사슬, action, target) | 사슬이 끝나면 쓰이지 않음 |
| 이 Workflow에서 | 이 계획의 모든 실행에서 같은 (action, target) | (task_id, 계획 해시, action, target). 계획 해시는 지금 실행되는 계획의 것(아래) | 계획이 바뀌면(고쳐서 저장하거나 처음 계획으로 되돌림), 계획이 완전히 지워지면, 사용자가 지우면, 앱 데이터 폴더가 지워지면 |
| 거부 | 이 항목을 실행하지 않음 | — | 저장하지 않음(결정과 감사 기록만) |

- **"이번 실행 동안"은 실행 사슬로 읽습니다.** 승인 뒤 이어지는 실행(이어하기·재시도·승인으로 만든 새 실행)까지 포함합니다. 실행 중 승인 설계 Q6("같은 실행 사슬에서 한 단계는 한 번만")과 같은 단위입니다.
- HIGH 동작은 "1회"와 "거부"만 고를 수 있습니다. 값으로는 `allowed_scopes: ["once"]`를 넘깁니다(6.5).
- 허가는 승인할 때의 대상 상태(있음·없음, 종류, sha256)에 묶입니다. 실행 직전 상태가 다르면 허가가 맞지 않습니다(8.3).
- target은 정규화한 상대 경로입니다. 폴더 전체 같은 패턴 허가는 첫 범위에 넣지 않습니다.
- **계획 해시는 지금 실행되는 계획 파일의 해시입니다**(KAN-95, 2026-12-30). 고쳐서 저장한 계획은 `plan.json`에 있고 `record.json`은 바뀌지 않습니다([계획 관리](plan-management.md) 3장). 그래서 `plan.json`이 있으면 그 파일, 없으면 `record.json`으로 계산합니다. `plan.json`이 있는데 읽지 못하면 실행 자체를 막습니다.
  - 고친 계획을 저장하면 해시가 달라져 앞의 「이 Workflow에서」 허가가 맞지 않습니다. Rust는 저장에 성공한 뒤 그 계획의 「이 Workflow에서」 허가를 지웁니다.
  - 처음 계획으로 되돌리면 해시도 고치기 전으로 돌아갑니다. 옛 허가가 다시 살아나지 않도록, Rust가 그 계획의 「이 Workflow에서」 허가를 **먼저** 지우고 되돌립니다. 지우지 못하면 되돌리지 않습니다.
  - 계획을 고친 뒤 지난 실행을 이어하거나 승인하면, 이어지는 것은 실행 당시의 계획입니다. 이때는 「이 Workflow에서」 허가를 찾지도 새로 만들지도 않습니다(5.3). 「1회」와 「이번 실행 동안」은 그대로입니다.

### 5.2 기준은 Rust가 가집니다

- **모든 허가(1회·실행 동안·Workflow)의 기준은 Rust 허가 저장소입니다.** 정책 판정 때 Rust는 자기 저장소만 봅니다. Runtime이 보내는 값으로 허가를 찾지 않습니다.
- **`execution.json`의 `approvals[]`는 이력과 화면 표시용입니다.** Runtime이 결정을 받아 적지만, Gateway는 이것을 읽지 않습니다.
- 이유: 승인을 받는 쪽도, 정책을 판정하는 쪽도 Rust입니다. Runtime이 보낸 허가 목록을 Rust가 믿으면 Runtime이 ASK를 ALLOW로 바꿀 수 있어 "Rust가 경계"라는 3.1과 어긋납니다.
- 고르지 않은 것: 1회·실행 동안 허가는 Runtime 기록에 두고 Runtime이 Rust에 알려 주는 방식(서명은 나중). 서명 관리가 따로 필요하고, 서명 전까지는 경계가 Runtime에 있습니다.

### 5.3 소유 확인: 호스트가 시작한 실행인가 [제안]

- 실행 ID는 Runtime이 만들지만, 실행을 시작·잇는 요청은 모두 호스트가 보냅니다(`task.run`·`task.resume`·`task.approve`). 그래서 Rust는 자기가 보낸 요청마다 **실행 문맥**을 만들어 둡니다.

```
host_runs[host_request_id] = {
  task_id,               요청에 넣은 값
  plan_sha256,           요청을 보낼 때 Rust가 지금 실행되는 계획 파일(plan.json, 없으면 record.json)을 읽기 전용으로 열어 계산
  workspace,             desktop-tasks/<task_id>/workspace (Rust가 고정한 폴더 핸들)
  nodes,                 그 계획의 작업 단계 ID 목록. 잇는 요청이면 이어받는 실행에 남은 실행 당시 계획의 것
  chain_root,            새 task.run이면 비어 있음. 잇는 요청이면 이어받는 실행의 사슬
  run_id: null,          Runtime이 알려 준 뒤 채움
  running_nodes: {}      step.status 이벤트로 갱신
}
```

- 등록:
  1. 그 요청의 첫 `step.status` 이벤트나 응답에 실린 `runId`를 `run_id`로 적습니다. 이미 적힌 뒤 다른 `runId`가 오면 그 요청을 취소하고 감사 기록에 남깁니다.
  2. 사슬: 새 `task.run`이면 `chains[runId] = runId`, 잇는 요청이면 `chains[runId] = chains[이어받은 runId]`입니다. 앱이 꺼진 뒤의 결정을 이어받은 실행이 등록되기 전에 멈췄으면 그 실행은 아직 `chains`에 없습니다. 이때는 `task.resume`을 보내기 전에 6.3의 4번을 확인하고, 맞을 때만 `chains[멈춘 실행] = chains[대기 실행]`을 먼저 적습니다. 새 `runId`는 그 뒤 위 규칙대로 잇습니다. 맞지 않으면 적지 않고, 앞의 허가도 이어지지 않습니다.
     - 사슬에는 처음 `task.run`의 `plan_sha256`도 함께 적습니다(`chain_plan[사슬]`). 잇는 요청의 `plan_sha256`이 이것과 다르거나 적힌 값이 없으면, 계획을 고친 뒤 옛 계획을 잇는 것이므로 「이 Workflow에서」 허가를 쓰지 않습니다(5.1).
  3. `step.status`의 `Running`·끝 상태와 `step.attempt`(아래)로 `running_nodes[node_id] = 현재 시도 번호`를 갱신합니다.
- **`tool.check`·`tool.execute`를 받으면 판정 전에 모두 확인합니다.** 하나라도 다르면 판정하지 않고 거부합니다(`CONTEXT_MISMATCH`, 감사 기록).
  - `permission_context.host_request_id`가 지금 처리 중인 Rust의 실행 요청이다
  - `task_id`·`run_id`가 그 요청의 문맥과 같다. **`run_id`가 아직 등록되지 않았으면 거부합니다.** LOW 동작도 같습니다
  - `node_id`가 그 계획의 작업 단계이고, 지금 `running_nodes`에 있다
  - `attempt`가 그 단계의 현재 시도 번호다(`running_nodes`의 값)
  - 판정·실행 직전에 지금 실행되는 계획 파일(`plan.json`이 있으면 그것, 없으면 `record.json`)의 해시가 `plan_sha256`과 같다. 다르면 계획이 바뀐 것으로 보고 거부합니다
#### 시도 번호를 호스트가 아는 방법 [제안, 더하기만]

- **지금 코드:** `step.status` 이벤트에는 시도 번호가 없습니다(`src/ipc/protocol.ts:40-43`). API 자동 재시도는 새 시도를 기록에 남기지만 `Running`을 다시 보내지 않습니다(`src/execution/run.ts:275-286`, 계약 3장 "API 재시도"). 그래서 지금 이벤트만으로는 호스트가 시도를 구분할 수 없습니다.
- 더할 것: 기능 `tool_gateway.v1`이 켜진 프로세스에서만 Runtime이 시도마다 새 이벤트를 보냅니다. 옛 호스트는 이 기능을 켜지 않으므로 받지 않습니다.

```
{ protocolVersion: 1, type: "event", requestId, event: "step.attempt",
  runId, stepId, attempt, cause: "start" | "retry" | "revision" | "resume" }
```

- 화면에 보이는 `step.status`는 바꾸지 않습니다(재시도에 `Running`을 다시 보내지 않는 지금 규칙 유지).
- **묶음은 만들 때의 문맥에 묶입니다.** `tool.check`를 받으면 Rust는 `batch_id`를 만들어 응답으로 돌려주고, 묶음에 `{host_request_id, run_id, node_id, attempt}`를 저장합니다. `tool.execute`·`tool.wait`는 `batch_id`와 함께 같은 `permission_context`를 보내고, Rust는 다음을 모두 확인합니다.
  - 요청의 문맥이 묶음에 저장된 문맥과 같다
  - 그 단계가 아직 `running_nodes`에 있고, 그 값이 묶음의 `attempt`와 같다
- 그 단계에 새 `step.attempt`가 오거나 끝 상태(`Completed`·`Failed`·`Cancelled` 등)가 오면, Rust는 옛 시도의 열린 묶음을 모두 `cancelled`로 바꿉니다. 그 뒤의 `tool.execute`·`tool.wait`는 `CONTEXT_MISMATCH`로 거부합니다.
- 이 이벤트를 보내지 않는 Runtime(기능이 꺼진 조합)에서는 도구가 켜지지 않습니다(3.4).
- 확인: S3(첫 시도와 재시도의 첫 `tool.check`가 각각 `batch_id`를 받고 이어지는 `tool.wait`·`tool.execute`가 같은 ID를 씀, 두 번째 시도의 `step.attempt`가 오고 옛 시도의 묶음이 거부됨, 단계가 끝난 뒤 묶음 거부), S4(다른 단계·실행의 `batch_id`로 `tool.execute` → 거부).

- `execution.json`의 `resumed_from`은 Runtime이 쓰는 값이라 사슬의 기준으로 쓰지 않습니다.
- 앱 데이터 폴더의 기존 실행(이 표가 생기기 전)은 사슬이 없으므로 허가가 이어지지 않습니다. 다시 묻는 쪽으로 안전합니다.
- 한계: Runtime 프로세스는 같은 사용자 권한으로 돌므로, 이 확인은 Runtime 코드의 실수와 엇갈린 요청을 막는 것이지 악성 Runtime을 막는 것은 아닙니다(8.5).

### 5.4 `from` 다시 돌리기와 허가 [제안]

- `from`(지정한 단계부터 다시 돌리기)도 호스트가 보내는 요청이므로 Rust가 대상 단계를 압니다.
- 다시 도는 단계(지정한 단계와 그 후손)의 **1회 허가와 기다리던 묶음은 지웁니다.** 입력이 바뀌면 승인을 다시 받는다는 실행 중 승인 설계 3.2와 같습니다.
- **실행 동안·Workflow 허가는 남깁니다.** (action, target) 단위의 허가이고, 사용자가 그 범위를 골랐기 때문입니다.

### 5.5 저장 자리

- KAN-21 SQLite가 생기기 전: 앱 데이터 폴더 `security/<taskId>/grants.json`(허가·묶음·사슬). Rust만 씁니다.
- KAN-21 뒤: 같은 필드의 `grants`·`batches`·`chains` 테이블
- `desktop-tasks/<taskId>/` 아래에 두지 않습니다. 그곳은 Runtime이 쓰는 폴더이고 작업 폴더(8장)와도 가깝습니다. Runtime에는 `security/` 경로를 넘기지 않습니다. [제안]
- 다만 OS 샌드박스가 없어 Runtime 프로세스가 이 파일을 열 수는 있습니다. 앱 수준의 분리입니다(8.5).

## 6. 도구 승인 대기와 재개

### 6.1 실행 중 승인 설계에서 그대로 쓰는 것

- 단계 상태 `node_runs[].status: "waiting_approval"`
- 이벤트: `Attention` + `reason: "approval"`
- 기록: `node_runs[].approval_request`와 `approvals[]`의 `kind: "tool"`
- 앱이 꺼진 뒤의 결정은 `task.approve`와 결정 표식 파일(실행 중 승인 설계 3.4·4.4)
- 승인자는 남기지 않습니다. 결정과 시각만 남깁니다.

### 6.2 기본: 같은 실행이 기다렸다가 계속합니다

- **상주 sidecar에서 같은 실행이 기다립니다(기획대로).** 순서는 다음과 같습니다. [제안]
  1. `tool.check`의 결과에 ASK가 있으면 Rust가 만든 `batch_id`의 묶음을 `waiting`으로 두고, 항목의 요약(action, target, 대상 상태, `request_hash`)을 허가 저장소에 적습니다(6.3에 씀).
  2. Runtime이 단계를 `waiting_approval`로 두고 `approval_request`를 적어 기록을 저장한 뒤 `Attention` + `reason: "approval"`을 보냅니다.
  3. Runtime이 `tool.wait { batch_id, permission_context }`를 보내고 기다립니다. 도구 루프의 대화 이력은 Runtime 메모리에만 있고 파일에 쓰지 않습니다.
  4. 사용자가 결정하면 Rust가 묶음을 `decided`(또는 `rejected`)로 바꾸고 허가를 저장한 뒤 `tool.wait`에 결정을 돌려줍니다. 감사 기록을 남깁니다.
  5. 모두 승인이면 Runtime이 `approvals[]`에 결정을 적고 단계를 `running`으로 되돌린 뒤 `tool.execute`를 보냅니다(4.3).
- **실행 상태:** 같은 실행이 기다리는 동안 실행 `status`는 `running`으로 두고 `completed_at`은 비워 둡니다. 기다리는 것은 단계입니다. 실행 중 승인 설계의 실행 `waiting_approval`은 "기다리며 끝난 실행"(`completed_at` 있음)이라 뜻이 다르므로 섞지 않습니다. 같은 실행 안에서 다른 갈래가 돌고 있어도 같습니다.
- **대기 동안 실행 제한 시간을 세지 않습니다.** 실행 제한은 돌고 있는(대기가 아닌) 단계가 하나라도 있는 시간만 셉니다. 호스트의 프로세스 제한도 모든 남은 단계가 `tool.wait`에 걸려 있는 동안 멈춥니다. 대기 중에는 Provider 요청이 없으므로 요청 하나의 60초 제한(`src/providers/http.ts:36`)에도 걸리지 않습니다.
- **기다리는 단계는 동시 실행 자리를 쓰지 않습니다.** 의존이 없는 다른 갈래는 계속 돕니다. 기획의 "WAITING_APPROVAL은 Slot을 점유하지 않는다"와 같습니다. [기획] 승인 뒤 다시 돌 때는 자리를 다시 받습니다.
- **결정은 한 번만:** 같은 실행이 기다리는 동안의 결정은 호스트가 받아 Rust 안에서 처리합니다. `task.approve`를 거치지 않습니다. 묶음 상태가 `waiting`일 때 처음 온 결정만 받고, 그 뒤의 결정은 "이미 결정한 승인입니다"로 거부합니다. 묶음을 붙잡은 프로세스가 하나뿐이므로 다른 앱 인스턴스는 이 묶음을 결정할 수 없습니다.
- **결정 단위:** 묶음의 모든 ASK 항목에 한꺼번에 결정합니다. 항목마다 범위(1회·실행 동안·Workflow)나 거부를 고릅니다.
  - **한 항목이라도 거부하면** 묶음 전체를 실행하지 않습니다. 단계는 실패(`failed`, 시도 `error.code: DENIED_BY_USER`)입니다. 승인한 다른 항목의 실행 동안·Workflow 허가는 사용자가 고른 것이므로 저장하고, 1회 허가는 버립니다.
  - 거부를 모델에 돌려주고 루프를 계속하지 않습니다. 기획의 "거부 → 해당 Tool Call 중단"과 같고, 거부한 행동을 모델이 다른 방법으로 다시 시도하지 않게 합니다. 후속은 지금의 실패 격리와 `exclude`를 씁니다.
  - 단계 승인의 거절(`skipped` + `rejected`)과 다른 이유: 단계 승인 거절은 "이 단계를 하지 않음"이고, 도구 거부는 "이 단계가 하려던 행동을 막음"입니다.
- **취소:** 대기 중에 그 실행이 취소되면(`run.cancel`) Rust가 묶음을 `cancelled`로 두고 실행하지 않습니다. 단계는 지금의 취소 처리대로 `cancelled`입니다.
- **한 단계 안에 묶음은 하나만** 기다립니다. 도구 루프는 묶음 결과를 받을 때까지 다음 모델 호출을 하지 않기 때문입니다. 다른 단계들은 각자 자기 묶음으로 기다릴 수 있고, 결정은 `node_id`와 `item_id`로 구분합니다(6.5).
- 이유:
  - 승인한 바로 그 항목을 실행하므로 모델이 같은 호출을 다시 낼 필요가 없습니다.
  - 원시 대화 이력을 파일에 저장하지 않습니다.
  - 도구 자체가 KAN-19 뒤에만 열리므로(3.1), 상주 sidecar가 없어서 생기는 제약이 없습니다.

### 6.3 예외: 앱이 꺼졌을 때

- 대기 중에 앱이나 sidecar가 끝나면 메모리의 대화와 묶음이 사라집니다. 실행 기록은 `running`, `completed_at` 비어 있음, 한 단계 이상 `waiting_approval`로 남습니다. Rust 허가 저장소에는 `waiting` 묶음의 요약이 남습니다.
- 이 기록은 중단된 실행(KAN-52)으로 보입니다. 이 경우에만 실행 중 승인 설계의 방식(끝내고 새 실행으로 잇기)을 씁니다. [제안]
  - **결정의 기준은 실행 중 승인 설계 3.4와 같이 Runtime의 결정 표식 한 곳입니다.** Rust 묶음·허가는 그 표식을 따라가는 기록이고, 표식과 어긋나면 허가를 만들지 않는 쪽으로 갑니다.
  - 쓰는 순서:
    1. 호스트가 원래 실행 프로세스가 끝났음을 확인합니다(`recoverInterrupted`와 같은 조건, 계약 3.11). 원본은 `running`으로 남아 있으므로, `task.approve`에 선택 필드 `recoverInterrupted`(기본 `false`)를 더합니다. 뜻은 `task.resume`과 같고, 원본이 `running`이며 `approval_request.kind: "tool"`인 `waiting_approval` 단계가 있을 때만 받습니다. `true`가 아니거나 그런 단계가 없으면 지금처럼 거부합니다. 단계 승인(`kind: "step"`)의 `task.approve`는 바뀌지 않습니다.
    2. Rust가 새 결정 ID(`tool_decision_id`, UUID)를 만들고, 묶음을 `waiting` → `deciding`으로 바꾸며 그 ID와 사용자가 고른 결정(항목별 범위·거부)을 묶음 기록에 적습니다. 이 단계에서는 허가를 만들지 않습니다.
    3. 호스트가 `tool_decision_id`와 `recoverInterrupted: true`를 넣은 `task.approve`를 보냅니다. Runtime이 결정 표식(`approvals/<대기 실행 ID>.json`)을 배타 생성하고, 첫 저장 직전에 커밋(`<대기 실행 ID>.commit.json`, 내용 `{run_id}`)을 배타 생성한 뒤 새 실행을 저장합니다(실행 중 승인 설계 3.4, PR #128 74b9671의 계약 3.12). 표식 내용은 PR #128이 구현한 `{run_id, decided_at, approved}`에 **`tool_decision_id` 하나를 더한 것**입니다. 커밋 파일은 바꾸지 않습니다.
    4. Rust는 커밋 파일과 표식을 읽기 전용으로 열어 승자를 확인합니다. **승자는 커밋의 `run_id`가 가리키는 표식이고, 그 표식의 `tool_decision_id`와 같은 ID를 가진 Rust 묶음만 이깁니다.** 커밋의 `run_id`, 표식의 `run_id`, **결정을 이어받은 실행의 ID**가 같고 `tool_decision_id`도 같을 때만 묶음을 `decided`로 바꾸고 허가를 만듭니다. 하나라도 다르거나 확인할 수 없으면(파일이 없음, 옛 표식처럼 `tool_decision_id`가 없음) 그 묶음은 `superseded`이고 허가는 없습니다. **승자 조건은 여기 한 곳이고, 아래 복구 표는 모두 이 조건을 씁니다.** 두 인스턴스가 다른 결정을 적어도 표식에 들어간 ID는 하나이므로, 진 쪽의 결정은 허가가 되지 않습니다.
       - "결정을 이어받은 실행의 ID"는 경로마다 다음 값입니다. 대기 실행을 R1, `task.approve`가 만든 실행을 R2, R2가 멈춰 `task.resume`으로 이은 실행을 R3이라고 하면 두 경로 모두 R2입니다.

         | 경로 | 비교하는 ID | 확인하는 때 | 사슬(5.3) |
         | --- | --- | --- | --- |
         | 정상: `task.approve` | 그 요청의 첫 이벤트·응답으로 등록한 `runId`(R2) | 등록할 때 | `chains[R2] = chains[R1]` |
         | 복구: `task.resume` | 이어하려는 중단된 실행의 ID, 곧 `params.runId`(R2). `task.resume`은 늘 새 `runId`(R3)를 만들므로(계약 3.11) R3과는 비교하지 않습니다 | 요청을 보내기 전 | 먼저 `chains[R2] = chains[R1]`, R3을 등록할 때 `chains[R3] = chains[R2]` |

       - `decided`와 그 허가는 한 번에 씁니다(허가 저장소의 한 트랜잭션 또는 파일 하나의 원자적 교체). 중간에 멈춰 `decided`가 없으면 허가 없음으로 보고, 다시 켠 뒤 R2의 이어하기를 보내기 전에 복구 경로로 이 4번을 다시 합니다. 복구 경로에서 쓰다가 멈춰도 같습니다. 그때는 아직 요청을 보내지 않아 R3이 없으므로 비교하는 ID는 그대로 R2입니다.
    5. 새 실행이 그 단계를 처음부터 다시 돌립니다. Rust는 실행 ID를 등록하기 전에는 그 실행의 `tool.check`를 받지 않으므로(5.3), **첫 도구 판정은 4번이 끝난 뒤**에만 일어납니다. 복구 경로에서는 `task.resume`을 보내기 전에 4번이 끝나므로, R3의 첫 `tool.check`보다 허가가 먼저 준비됩니다.
    6. Rust가 만드는 허가는 사용자가 고른 범위입니다.
       - 1회: (사슬, node_id, action, target, `request_hash`)에 맞는 항목 한 번. `request_hash`에는 인수 전체가 들어갑니다
       - 실행 동안·Workflow: 6.2와 같습니다
    7. 모델이 같은 항목을 내면 허가로 실행하고, 다르면 정책대로 다시 판정합니다.
  - 중간에 멈췄을 때(앱을 다시 켜면 Rust가 `deciding` 묶음을 표식과 맞춰 봅니다):

| 멈춘 자리 | 남은 것 | 복구 | 안전한 쪽 |
| --- | --- | --- | --- |
| 2번 뒤, 3번 전 | Rust `deciding`, 표식 없음 | 묶음을 `waiting`으로 되돌림. 사용자가 다시 결정 | 결정이 없던 것으로 봄 |
| 3번의 표식 뒤, 새 실행 기록 전 | 표식 있음, 새 기록 없음, Rust `deciding` | 실행 중 승인 설계 3.4·계약 3.12대로 다시 시작. 새로 이어받는 실행은 4번의 승자 조건에 맞지 않으므로 `superseded`, 허가 없음(`from`으로 다시 시작하면 `params.runId`가 대기 실행 R1이라 커밋·표식의 `run_id`와 다름) | 새 실행의 도구는 다시 물음 |
| 새 실행 기록 뒤, 4번 전 | 표식·커밋·새 기록 있음, Rust `deciding` | 새 실행(R2)은 중단된 실행(KAN-52)으로 보임. Rust가 R2를 잇는 `task.resume`을 보내기 전에 4번의 복구 경로로 확인해, 모두 맞을 때만 R2를 대기 실행의 사슬에 넣고 `decided`·허가 생성. 이어서 만들어지는 R3은 R2의 사슬을 이어 그 허가를 씀 | 하나라도 확인할 수 없으면 `superseded`, 허가 없음 |
| 다른 앱 인스턴스가 먼저 표식을 만듦 | 4번의 승자 조건에 맞지 않음 | 이 Rust의 `deciding`은 `superseded`, 허가 없음 | 다시 물음 |

  - 결과: 결정은 표식 하나로 정해지고, Rust 허가는 표식과 맞을 때만 생깁니다. 어긋나면 도구를 다시 묻게 될 뿐, 승인하지 않은 실행이 허가를 얻는 일은 없습니다. 거부 결정은 `task.approve`의 값으로 Runtime이 단계에 적용하므로(6.5) Rust 기록과 무관하게 지켜집니다.
  - 확인(S6b): 위 네 자리와 4번의 `decided`·허가 쓰기 도중에 프로세스를 멈추는 테스트 각각, 정상·복구 두 경로에서 두 인스턴스가 **서로 다른** 결정을 하는 테스트(진 쪽 결정의 허가가 없음). 새 실행 기록 뒤 4번 전에 멈춘 R2를 `task.resume`으로 이으면 새 `runId`(R3)가 커밋·표식의 `run_id`와 달라도 `decided`가 되고, R2와 R3이 대기 실행의 사슬에 있으며, R3의 같은 호출이 그 허가로 실행됨. 새 실행 기록 전에 멈춰 `from`으로 다시 시작하면 `superseded`이고 허가 없음. `tool_decision_id`가 없는 PR #128 형식의 표식 → 읽히지만 허가 없음. `recoverInterrupted` 없이 `running` 원본에 `task.approve` → 거부. 각 경우 표식이 하나뿐이고, 허가는 표식과 맞을 때만 있으며, 새 실행의 첫 `tool.check`가 4번보다 먼저 처리되지 않는지 봅니다.
- 이 예외 경로에서 다루지 않는 것:
  - **모델이 같은 호출을 다시 낸다는 보장이 없습니다.** 긴 파일 본문이 바이트까지 같을 가능성은 낮습니다. 다르면 다시 묻습니다. [추정] 인수를 빼고 (action, target)만 맞추면 승인과 다른 내용으로 덮어써도 통과하므로 1회 허가에서는 그렇게 하지 않습니다.
  - **승인 전에 같은 단계에서 이미 실행된 동작이 다시 실행될 수 있습니다.** 예를 들어 자동 허용으로 만든 파일은 두 번째에 "이미 있음"이 되어 `file.overwrite`(HIGH)로 다시 묻게 될 수 있습니다. 이미 성공한 호출을 건너뛰는 규칙은 넣지 않습니다. 같은 인수가 다시 온다는 보장이 없어 효과가 작기 때문입니다. [추정]
  - 두 가지는 알려진 한계로 둡니다. 앱이 대기 중에 꺼지는 드문 경우에만 생깁니다.
- 한 번 실행 경로(KAN-19 전)에는 도구가 없으므로 이 예외도 생기지 않습니다.

### 6.4 실행 중 승인 설계(PR #119)와 맞물리는 곳

| 실행 중 승인 설계 | 도구 승인 |
| --- | --- |
| 실행 `waiting_approval` = 기다리며 끝난 실행(`completed_at` 있음) | 같은 실행이 기다리는 동안은 쓰지 않음(실행은 `running`). 앱이 꺼진 뒤의 기록은 중단된 실행 |
| 3.4 결정 표식으로 실행당 결정 하나 | 같은 실행이 기다릴 때는 Rust 묶음 상태로 하나. 앱이 꺼진 뒤에는 결정 표식 한 곳이 기준이고, Rust 묶음·허가는 표식과 맞을 때만 생김(6.3) |
| 4.4 `task.approve {approve?, reject?}`는 노드 ID 목록 | 도구 결정은 6.5의 `tools` 필드로만 받음. 도구 대기 단계가 `approve`·`reject`에 오면 `OPERATION_FAILED` |
| 4.4 "일부만 결정하면 나머지는 새 실행에서 다시 대기" | 단계 하나의 묶음은 한꺼번에 결정. 묶음의 일부 항목만 결정하면 `OPERATION_FAILED`. 단계 여러 개 중 일부만 결정하는 것은 단계 승인과 같게 받음 |

### 6.5 기록과 값 [제안, 모두 더하기만]

```
node_runs[].approval_request = {
  kind: "tool",                   // 단계 승인은 "step"
  requested_at,
  batch_id,                       // Rust가 만든 ID
  items: [{
    item_id,                      // 모델의 도구 호출 ID(call_id)
    tool_id, action,              // 예: "file", "file.overwrite"
    target,                       // 작업 폴더 기준 상대 경로
    reason,                       // 모델이 적은 이유(400자). 없으면 null
    risk: "MEDIUM" | "HIGH",
    impact,                       // 영향 범위 한 줄. Rust가 만듭니다(예: "기존 파일 1개를 덮어씀, 1,204바이트")
    allowed_scopes: ["once", "run", "workflow"] | ["once"]
  }],
  allowed_items: [item_id…]       // 같은 묶음에서 판정이 ALLOW였던 항목(결정 대상 아님, 표시용)
}

approvals[] 항목 = { kind: "tool", node_id, batch_id, items: [{ item_id, decision, scope }], decided_at, asked_in }
```

- 화면이 도구 승인 대기를 보이는 데 필요한 값은 위 `approval_request`가 전부입니다. 항목마다 기획의 승인 화면 최소 정보(Tool, Action, Target, 요청 이유, Risk, 영향 범위)가 있습니다. [기획]
- 같은 실행이 기다리는 동안의 결정은 호스트가 받아 Rust가 처리합니다(6.2). 결정 값은 `{ batch_id, items: { [item_id]: "once" | "run" | "workflow" | "reject" } }`입니다.
- 앱이 꺼진 뒤의 결정은 `task.approve`에 선택 필드 `tools?: { [nodeId]: { [itemId]: "once" | "run" | "workflow" | "reject" } }`, `toolDecisionId?`(Rust가 만든 `tool_decision_id`, 표식에 씀), `recoverInterrupted?`(6.3의 1번)를 더해 보냅니다.
  - 그 단계 묶음의 모든 `item_id`가 있어야 합니다. 빠지거나 모르는 `item_id`면 `OPERATION_FAILED`입니다.
  - HIGH 항목에 `"run"`·`"workflow"`를 주면 `OPERATION_FAILED`입니다.
- `request_hash`와 대상 상태는 Rust 허가 저장소에만 둡니다. 실행 기록에는 두지 않습니다.

### 6.6 고르지 않은 것

| 방식 | 고르지 않은 이유 |
| --- | --- |
| 도구 루프 상태(대화 이력)를 저장해 이어 감 | 저장할 내용이 암호화된 reasoning, 단계 프롬프트, 사용자 자료가 든 도구 인수입니다(실험 3). "원시 모델 응답·reasoning·도구 입력 원문은 남기지 않는다"(`src/workflow/tool-executor.ts:16`, 기획 06 로그 정책)와 맞지 않고 공급자마다 모양이 다릅니다 |
| 단계를 다시 실행하고 승인한 호출에 1회 허가를 주는 방식을 기본으로 | 도구가 KAN-19 뒤에만 열리므로 먼저 만들 이유가 없습니다. 6.3의 두 한계가 늘 생깁니다. 앱이 꺼진 경우의 예외로만 씁니다 |
| 항목마다 따로 판정·실행 | 한 차례의 다른 항목이 거부되어도 앞 항목이 이미 실행될 수 있습니다(NFR-SEC-02) |

## 7. Secret

### 7.1 보관

- **API 키는 OS 보안 저장소에 둡니다.** macOS는 키체인, Windows는 자격 증명 관리자입니다. Rust가 읽고 씁니다.
- **키 하나에 저장소 항목 하나**를 씁니다. 묶어서 한 항목에 넣지 않습니다. Windows 자격 증명 하나의 값은 2,560바이트까지입니다(`CRED_MAX_CREDENTIAL_BLOB_SIZE`). [공개 문서: Microsoft `CREDENTIALW`]
- **저장소는 Rust 트레이트로 감싸고 테스트용 모의 구현을 둡니다.** CI와 컨테이너에는 OS 저장소가 없을 수 있습니다.
- **개발 중에는 `.env`를 계속 씁니다.** 개발 CLI도 그대로입니다.
- `secret_ref`: Provider 설정에 원문 대신 `provider/openai` 같은 이름을 둡니다. 계획·실행 기록·로그에는 이 이름만 남습니다. [제안]
- 이유:
  - 사용자에게 따로 비밀번호를 묻지 않고, OS가 사용자 계정 단위로 보호합니다.
  - Tauri Stronghold 플러그인은 폐지 예정입니다. 다음 큰 버전에서 빠지고 OS 키체인 기반 대체가 계획되어 있습니다. [공개 문서: `tauri-apps/plugins-workspace` 이슈 #3494 "Stronghold Plugin Deprecation Notice", 2026-07-16]
  - Stronghold는 파일을 여는 비밀번호가 따로 필요합니다. 묻지 않으려면 그 키를 결국 OS 저장소에 둬야 합니다.
- 확인할 것: macOS에서 서명하지 않은 개발 빌드는 다시 빌드할 때마다 키체인 허용 창이 뜰 수 있고, 서명 ID가 바뀌면 저장한 키를 못 읽을 수 있습니다. 개발 중 `.env`를 같이 쓰는 이유이기도 합니다. [추정]
- 고르지 않은 것: Stronghold(폐지 예정), `.env` 유지(평문 파일, 기획의 "원문을 설정 파일에 두지 않음"과 다름).

### 7.2 Runtime에 넘기는 방식

| 시기 | 방식 |
| --- | --- |
| 지금(한 번 실행 경로) | Rust가 저장소에서 읽어 자식 Node의 환경 변수(`OPENAI_API_KEY` 등)로 넣습니다. Runtime의 키 읽기(`src/providers/config.ts`)는 그대로입니다 |
| 상주 sidecar(KAN-19) 뒤 | **`secret.resolve`로 바꿉니다.** Provider 어댑터가 호출 직전에 Rust에서 받아 쓰고 버립니다. 환경 변수로는 넘기지 않습니다 |

- 상주 sidecar에서 바꾸는 이유: Node가 앱이 켜진 내내 살아 있으므로, 환경 변수에 두면 키가 머무는 시간이 프로세스 수명 전체가 됩니다. 사용자가 키를 바꾸거나 지워도 sidecar를 다시 띄우기 전까지 옛 키가 남습니다. 어차피 `host_request` 통로를 열므로(3.4) 더하는 비용이 작습니다.
- `secret.resolve`도 3.4의 기능 협상(`secret_resolve.v1`)으로 켭니다. 켜지지 않은 조합에서는 환경 변수 방식을 그대로 씁니다.
- **배포본에서는 `--env-file-if-exists=.env`를 넘기지 않습니다.** Node는 이미 있는 환경 변수를 `.env` 값으로 덮지 않습니다. [공개 문서: Node.js CLI `--env-file`] 그래서 키가 있을 때는 저장소 값이 이기지만, 사용자가 앱에서 키를 지운 뒤에는 로컬 `.env` 키가 다시 읽힐 수 있습니다. 지금은 늘 넘깁니다(`agent_task.rs:35`).
- **자식 프로세스 환경 변수를 허용 목록으로 좁힙니다.** Rust에서 `env_clear()` 뒤 허용한 것만 넣습니다. 한 번 실행 경로와 상주 sidecar 모두 같습니다. [제안]
  - 허용 목록: `PATH`, `HOME`/`USERPROFILE`, `SYSTEMROOT`(Windows), `TMPDIR`/`TEMP`, `AGENT_DESKTOP_TASKS_DIR`, `AGENT_RUN_CONCURRENCY`, `AI_BACKEND`, `WORKFLOW_PROVIDER`·`WORKFLOW_MODEL`, `<PREFIX>_MODEL`, `FACTCHAT_BASE_URL`, 저장소에서 읽은 키(지금만)
  - Windows에서 Node·tsx 실행에 다른 변수(예: `ComSpec`, `LOCALAPPDATA`)가 더 필요한지는 확인하지 않았습니다. [추정]
- 고르지 않은 것: 요청 JSON으로 넘김(요청을 기록하는 곳에 원문이 섞일 위험), Rust가 Provider HTTP를 대신 보냄(Provider 계약·재시도를 Rust로 옮겨야 하고 기획의 "Provider Adapter는 Node"와 다름).

### 7.3 가리기 [제안]

| 대상 | 규칙 |
| --- | --- |
| 가릴 값 | 네 이름의 고정 목록이 아니라 **Rust가 넘긴 모든 키 값**. 지금은 이름 목록을 `AGENT_SECRET_NAMES`로 함께 넘기고 `redactSecrets`가 읽습니다. `secret.resolve` 뒤에는 받은 값을 가리기 목록에 더합니다. 지금의 네 이름은 기본값으로 남깁니다 |
| 가리는 자리 | 지금 자리(1.2) + 도구 결과를 모델과 기록에 넘기기 전 + Rust가 Runtime의 stderr를 읽게 되면 그 내용(지금은 버림, `agent_task.rs:66`) |
| 형태 | 원래 값, 앞뒤 공백을 뺀 값(지금과 같음)에 JSON 문자열로 escape한 값을 더합니다. 4자 이하는 가리지 않습니다(지금과 같음) |
| 오류 문구 | Provider 오류에는 지금처럼 본문·헤더를 넣지 않습니다. 도구 오류 문구는 Rust가 고정 문구로 만듭니다 |
| 화면 | 키 값은 화면에 오지 않습니다. 저장할 때만 화면 → Rust로 한 번 갑니다. 화면에 필요한 값은 공급자 이름과 "저장됨 여부"입니다 |

## 8. 작업 폴더 제한

### 8.1 범위

- **첫 범위는 계획별 작업 폴더입니다.** 앱 데이터 폴더의 `desktop-tasks/<taskId>/workspace/`이고 도구는 이 안에서만 읽고 씁니다. [제안: 경로 이름]
- **사용자가 고른 폴더는 나중에 범위를 넓힐 때 더합니다.** 사용자가 폴더를 더하면 그 폴더가 범위에 들어갑니다(기획의 "Scope 수정 후 재시도").
- 이유: 화면 흐름을 정하지 않고도 파일 도구를 검증할 수 있고, 잘못 고른 폴더의 피해가 없습니다.
- 시스템 금지: 작업 폴더 밖 전부, 그리고 작업 폴더 안에서 이름이 `.`으로 시작하는 항목.

### 8.2 경로 검사는 Rust가 합니다 [실험 1]

- 문자열 비교는 옆 폴더와 링크로 빠져나갑니다. `realpath`도 검사한 뒤 여는 사이에 링크가 바뀌는 틈이 남습니다(2장).
- 지금 Rust 읽기 코드는 두 플랫폼 모두 링크를 따르지 않고 엽니다(1.3). [코드]
  - Unix: 고정한 폴더 핸들에서 한 칸씩 `openat` + `O_NOFOLLOW`
  - Windows: 지나온 폴더 핸들을 지우기·옮기기를 막은 채 잡아 두고, 마지막 칸을 `FILE_FLAG_OPEN_REPARSE_POINT`로 연 뒤 핸들로 속성 확인
- **이 보장은 읽기에 대한 것입니다.** 새로 만들기·덮어쓰기·삭제는 같은 방식으로 따로 만들고 따로 확인해야 합니다(8.3, S4).

### 8.3 실행 직전 다시 확인과 쓰기 규칙 [제안]

- 판정과 실행 사이에는 승인 대기가 있을 수 있습니다. 그동안 대상이 생기거나 지워지거나 링크로 바뀔 수 있습니다. 그래서 **`tool.execute`의 항목마다 실행 직전에 다음을 다시 확인합니다.**
  1. 작업 폴더 핸들부터 한 칸씩 다시 열어 범위 안인지 확인합니다. 지나는 칸이 링크·reparse point면 실행하지 않습니다(`OUT_OF_SCOPE`).
  2. 대상 상태(있음·없음, 종류, sha256)를 판정 때 저장한 상태와 비교합니다.
  3. 같으면 실행합니다. 다르면 실행하지 않고 `STATE_CHANGED`로 **다시 판정합니다.** 다시 판정의 범위와 이미 끝난 항목의 처리는 4.3.1입니다. 그 결과가 ALLOW면 실행하고, ASK면 새 묶음으로 다시 기다립니다. 승인 받은 허가는 바뀐 상태에 쓰지 않습니다.
- 위험이 바뀌는 예:
  - 승인 때 없던 대상이 생겼음 → `file.create`(MEDIUM)가 `file.overwrite`(HIGH)가 됨 → 다시 판정
  - 덮어쓸 파일의 내용이 바뀌었음 → 같은 HIGH라도 승인한 상태가 아니므로 다시 판정
  - 대상이 링크·폴더로 바뀌었음 → 실행하지 않음(`OUT_OF_SCOPE`)
- **새로 만들기는 기존 항목을 절대 덮지 않습니다.**
  - 같은 폴더에 임시 파일을 배타 생성(`O_CREAT|O_EXCL`, 이름은 `.` 시작 + 임의 값)해 내용을 씁니다.
  - 마지막 연결은 **대상이 이미 있으면 실패하는 이름 바꾸기**로 합니다. Linux는 `renameat2(RENAME_NOREPLACE)`, macOS는 `renameatx_np(RENAME_EXCL)`, 쓸 수 없으면 `linkat`으로 대상 이름을 만든 뒤(이미 있으면 실패) 임시 파일을 지웁니다. Windows는 덮어쓰기 옵션 없는 이름 바꾸기(핸들 기준 `FileRenameInfo`의 `ReplaceIfExists = false`)입니다. [추정: 플랫폼별 동작은 S4에서 확인]
  - 실패하면(그사이 누가 만들었음) 임시 파일을 지우고 `STATE_CHANGED`로 다시 판정합니다.
  - 일반 rename(대상이 있으면 바꿈)은 새로 만들기에 쓰지 않습니다. 지금 Runtime `atomicWrite`의 rename은 덮어쓰기 방식이므로 그대로 옮기지 않습니다(`src/execution/store.ts:9-27`).
- **덮어쓰기·삭제: 떼어 낸 뒤 확인합니다.** 이름으로 확인한 뒤 이름으로 바꾸면, 그 사이에 다른 파일이 그 이름에 들어와도 알 수 없습니다. 그래서 순서를 바꿉니다. [제안]
  1. 대상 이름을 같은 폴더의 격리 이름(`.` 시작 + 임의 값, 시스템 금지라 도구가 만질 수 없음)으로 옮깁니다. 이름 바꾸기는 링크를 따르지 않으므로, 그 순간 그 이름에 있던 항목이 통째로 옮겨집니다.
  2. 옮긴 항목을 링크를 따르지 않고 열어, 일반 파일인지, 파일 식별자(Unix는 장치·inode, Windows는 파일 ID)와 sha256이 승인 때와 같은지 확인합니다. 이 시점부터 그 항목은 원래 이름에 없으므로, 이름으로 들어오는 다른 변경과 섞이지 않습니다.
  3. 같으면: 덮어쓰기는 임시 파일을 "대상이 있으면 실패하는 이름 바꾸기"로 원래 이름에 넣고, 격리 항목을 지웁니다. 삭제는 격리 항목을 지웁니다.
  4. 다르면: 격리 항목을 "있으면 실패하는 이름 바꾸기"로 원래 이름에 되돌리고 `STATE_CHANGED`로 다시 판정합니다. 그사이 원래 이름에 다른 항목이 생겨 되돌릴 수 없으면, 격리 항목을 그대로 두고 감사 기록에 격리 이름을 남깁니다(지우지 않음).
- **보장하는 것(이것만):** 교체·삭제되는 항목은 **2번의 마지막 확인 시점에** 승인 때와 식별자·sha256이 같았던 그 항목입니다. 확인에 실패하면 아무것도 지우거나 덮지 않습니다. 마지막 확인 뒤 다른 프로세스가 이미 열어 둔 핸들로 내용을 바꾸는 것은 보장하지 않습니다.
- **확인할 수 없는 환경은 거부합니다:** 아래 조건(식별자를 얻고, 링크를 따르지 않고 열고, 격리 이동이 원자적임)을 그 폴더에서 확인할 수 없으면 실행하지 않습니다. 플랫폼별 확인은 S4의 테스트 기준입니다.
- **플랫폼별 조건:** 다음이 모두 될 때만 덮어쓰기·삭제를 실행합니다. 하나라도 안 되면 실행하지 않고 `TOOL_FAILED`(`UNSUPPORTED_FILESYSTEM`)로 거부합니다.

| 플랫폼 | 필요한 것 |
| --- | --- |
| Linux | 고정한 폴더 핸들 기준 `renameat`, `renameat2(RENAME_NOREPLACE)`, `openat(O_NOFOLLOW)`, `fstat`, `unlinkat` |
| macOS | 같은 동작에 `renameatx_np(RENAME_EXCL)` |
| Windows | 대상을 `FILE_FLAG_OPEN_REPARSE_POINT`와 `DELETE` 권한으로 연 핸들로 `FileRenameInfo`(격리 이름으로, `ReplaceIfExists = false`)·`FileIdInfo`·`FileDispositionInfo`. 핸들을 연 채로 확인과 이동·삭제를 하므로 이름 대신 핸들에 묶임 [추정] |
| 공통 | 네트워크 폴더, 이름 바꾸기가 원자적이지 않은 파일 시스템(FAT 계열 등), 하드 링크가 둘 이상인 파일(`nlink > 1`)은 거부 [추정: 판별 방법은 S4에서 정함] |

- 파일 하나와 작업 폴더 전체의 크기 한도를 둡니다(값은 구현 때).
- **S4의 테스트 기준:**
  - 같은 이름을 두 묶음이 동시에 만들 때 하나만 성공하고 다른 하나는 기존 파일을 바꾸지 않고 `STATE_CHANGED`
  - 승인 대기 중에 대상을 만들기·지우기·내용 바꾸기·링크로 바꾸기 → 각각 다시 판정 또는 실행 안 함
  - 마지막 연결 직전에 지나는 폴더를 밖을 가리키는 링크로 바꿈 → 작업 폴더 밖에 아무것도 생기지 않음
  - 덮어쓰기·삭제의 마지막 시점: 1번(격리 이동)과 2번(확인) 사이에 원래 이름에 새 파일을 넣음 → 새 파일은 그대로, 격리 항목은 확인 뒤 처리. 확인과 3번 사이에 원래 이름을 차지함 → 덮어쓰기 실패, 격리 항목 보존. 격리 항목의 내용이 승인과 다름 → 되돌리고 `STATE_CHANGED`
  - 하드 링크가 둘인 파일, 지원하지 않는 파일 시스템(테스트용 가짜 판별) → 거부
  - 같은 테스트를 macOS와 Windows CI에서 돌림(Windows는 reparse point와 핸들 기준 이름 바꾸기·삭제)

### 8.4 범위 밖 접근

- DENY `OUT_OF_SCOPE`이고 단계는 실패 `SECURITY_BLOCKED`입니다(4.3).
- 사용자가 할 수 있는 일은 기획의 목록(다시 시도, 계획 수정, 범위 수정 후 다시 시도, 확보된 결과로 계속)과 같습니다. 범위 수정은 사용자 폴더가 생긴 뒤입니다.

### 8.5 앱 수준 경로 제한 (OS 샌드박스는 아직 없음)

- **이 장의 제한은 앱 수준 경로 제한입니다. OS 샌드박스(macOS App Sandbox, Windows AppContainer)는 아직 없습니다.** 문서와 진행 기록에서도 이렇게 적습니다.
- Runtime 코드의 실수나 의존성 침해로 Node가 직접 파일을 열면 OS가 막지 못합니다. 이것은 3.5의 테스트와 리뷰로만 줄입니다.
- 허가·보안 기록 파일은 작업 폴더와 떨어진 `security/`에 둡니다(5.5, 10.3).
- OS 샌드박스는 독립 설치본·배포 단계의 후속 작업으로 둡니다. Node 프로세스를 OS 샌드박스에 넣는 방법과 비용은 확인하지 않았습니다. [추정]

## 9. 외부 전송 검사

### 9.1 대상과 자리

- **Provider 호출 전부가 외부 전송입니다**(단계 실행, 도구 루프, 계획 생성, 모델 목록). [기획]
- **검사는 Runtime의 전송 한 자리에서 합니다.** `post`(`src/providers/http.ts:35`)와 `transport`를 직접 부르는 두 곳(1.4)을 하나의 `send` 함수로 모으고, 그 안에서 보내기 전에 검사합니다. [제안]
- Runtime에서 `fetch`를 부르는 곳이 `send` 하나뿐이라는 것을 테스트로 고정합니다. 이 검사도 Runtime 코드의 약속입니다(3.5와 같은 한계).
- 이 장은 KAN-19와 무관합니다. 지금 한 번 실행 경로에도 넣을 수 있습니다.

### 9.2 검사 항목

| 검사 | 첫 범위 | 막을 때 이유 코드 |
| --- | --- | --- |
| 목적지 | 허용 목록 호스트만(`api.openai.com`, `generativelanguage.googleapis.com`, 설정한 FactChat 호스트, KAN-17 뒤 Anthropic). HTTPS만, 리다이렉트 거부(지금 `redirect: "error"` 유지). 허용 목록은 Rust가 넘깁니다 | `OUTBOUND_BLOCKED` |
| 등록된 키 값 | 보낼 본문에 Rust가 넘긴 키 값(7.3의 가릴 값)이 있으면 보내지 않습니다. 그 공급자 자신의 키가 인증 헤더에 들어가는 것은 예외입니다 | `SECRET_OUTBOUND` |
| **개인키·잘 알려진 토큰 모양** | 9.3의 목록. 사용자가 첨부한 자료나 앞 단계 결과에 실수로 든 다른 서비스의 키는 등록된 값이 아니어서 위 검사로는 잡히지 않습니다 | `SECRET_OUTBOUND` |
| 4단계 분류(PUBLIC·INTERNAL·SENSITIVE·SECRET) | 나중. 이름·주소 같은 일반 민감 정보의 자동 분류는 오탐이 잦고, 사용자 자료를 공급자에 보내는 것이 앱의 목적입니다 | — |

- 사용자가 설정하는 FactChat 주소는 지금처럼 형식을 검사합니다(`src/providers/config.ts:14-23`). 사용자가 호스트를 더 넣을 수 있게 넓힐 때는 내부망 주소를 막는 기준을 함께 정합니다. [제안]

### 9.3 검출 대상 [제안]

| 이름 | 모양 | 근거 |
| --- | --- | --- |
| `private_key_pkcs8` | `-----BEGIN PRIVATE KEY-----` 또는 `-----BEGIN ENCRYPTED PRIVATE KEY-----`로 시작하고 같은 레이블의 END 줄이 뒤에 있음 | [공개 문서: RFC 7468 10·11장] |
| `private_key_legacy` | `-----BEGIN RSA PRIVATE KEY-----`, `-----BEGIN EC PRIVATE KEY-----`, `-----BEGIN DSA PRIVATE KEY-----`, `-----BEGIN OPENSSH PRIVATE KEY-----`와 같은 레이블의 END 줄 | [추정: OpenSSL·OpenSSH가 널리 쓰는 레이블. 레이블별 공개 문서는 확인하지 않음] |
| `private_key_pgp` | `-----BEGIN PGP PRIVATE KEY BLOCK-----` … `-----END PGP PRIVATE KEY BLOCK-----` | [공개 문서: RFC 9580 6.2 ASCII Armor] |
| `github_token` | `ghp_`·`gho_`·`ghu_`·`ghs_`·`ghr_` + 영문·숫자 36자, 또는 `github_pat_` + 영문·숫자·`_`(길이는 구현 때 공개 문서로 맞춤). GitHub App 설치 토큰은 `ghs_` 뒤에 앱 ID와 JWT가 오는 새 모양도 있으므로 넣습니다 | [공개 문서: GitHub "Behind GitHub's new authentication token formats", GitHub Docs "About authentication to GitHub", GitHub changelog 2026-10-02 "Stateless GitHub App installation tokens rolled out"] |
| `aws_access_key_id` | `AKIA` 또는 `ASIA` + 대문자·숫자 16자 | [공개 문서: AWS STS `GetAccessKeyInfo`] |
| `slack_token` | `xoxb-`·`xoxp-` + 숫자·영문·`-` | [공개 문서: Slack "Token types"] |
| `google_api_key` | `AIza` + 영문·숫자·`_`·`-` 35자 | [추정: 공개 문서로 확인하지 않음] |
| `anthropic_api_key` | `sk-ant-`로 시작 | [추정: 공개 문서로 확인하지 않음] |
| `openai_project_key` | `sk-proj-`로 시작 | [추정: 공개 문서로 확인하지 않음] |

- 오탐을 줄이는 기준:
  - **접두어가 분명한 모양만** 넣습니다. `sk-`만으로 시작하는 짧은 문자열, JWT 단독, 16진수 문자열처럼 일반 글에도 나오는 모양은 넣지 않습니다.
  - 길이와 글자 종류를 정확히 맞추고, 앞뒤가 영문·숫자로 이어지지 않아야 합니다(단어 경계).
  - PEM·PGP는 BEGIN 줄과 END 줄이 둘 다 있어야 합니다. 공개키(`PUBLIC KEY`, `CERTIFICATE`)는 대상이 아닙니다.
  - 엔트로피 같은 추정 기준은 쓰지 않습니다. 결정적 규칙만 씁니다(4.1과 같은 원칙).
  - 예시용으로 널리 쓰이는 값(문서에 나오는 예시 키)은 제외 목록에 둘 수 있습니다. 목록은 구현 때 정합니다.
- 한계: Base64 같은 인코딩으로 바뀐 값은 잡지 못합니다. 키를 Runtime 메모리에 오래 두지 않는 것(7.2)과 함께 가야 합니다.

### 9.4 막았을 때: 저장·감사·표시 계약 [제안]

#### 무엇이 일어나나

- **보내지 않습니다.** 승인으로 풀 수 없습니다(4.2의 시스템 금지와 같은 층).
- 다시 시도하지 않습니다. 시도 실패의 `retryable`은 `false`입니다. 지금도 자동 재시도는 `API_HTTP_429`·`5xx`뿐입니다(`src/execution/step.ts:46`). `failureOf`가 이 코드를 다른 코드로 바꾸지 않게 저장 코드 목록(`STORED_CODES`, `step.ts:49`)에 더합니다.

| 자리 | 처리 |
| --- | --- |
| 단계 실행·도구 루프 | 단계 시도 실패 `error.code: SECURITY_BLOCKED`, `diagnostic.phase: "outbound"`. 후속 단계는 실패 격리대로 `blocked` |
| 계획 생성 | 생성 실패 `error.code: SECURITY_BLOCKED`. 모델은 부르지 않습니다. 자동 보정(repair)을 하지 않습니다 |
| 모델 목록 | 목록을 비우고 `SECURITY_BLOCKED`. 목록 요청에는 본문이 없으므로 목적지 검사(`OUTBOUND_BLOCKED`)만 생깁니다 |

- 막은 뒤 이어 가는 길:

| 이유 | 기록을 가렸나 | 이어하기·`from`·`exclude`·`task.approve` | 사용자가 할 수 있는 것 |
| --- | --- | --- | --- |
| `OUTBOUND_BLOCKED`(목적지) | 아니요(원문에 Secret이 없음) | 지금 규칙대로 받습니다 | 설정을 고친 뒤 이어하기로 그 단계부터 |
| `SECRET_OUTBOUND`(내용) | 예(`security.redacted: true`) | **모두 거부**(`OPERATION_FAILED`, 이유 `SECURITY_REDACTED`). 가린 값이 들어간 기록에서 이어 가면 원문 대신 가린 글이 입력이 되기 때문입니다 | 입력을 고친 새 실행(`task.run`), 계획 수정 |

  - `from`도 받지 않는 이유: 가린 값이 `snapshot.inputs`에 있으면 어느 단계부터 돌려도 그 입력을 다시 씁니다. 가린 값이 앞 단계 결과에만 있는 경우를 나눠 받는 것은 첫 범위에 넣지 않습니다. 확인: S9(가린 기록에 이어하기·`from`·`exclude`·`task.approve` → 각각 거부).

#### 막은 원문을 저장된 기록에 남기나

- **지금 코드:** 실행 기록의 `snapshot.inputs`는 모델 호출 전에, 계획 기록의 `request`는 생성이 실패해도 저장됩니다(1.5). 그대로 두면 막은 값이 로컬 기록에 원문으로 남습니다.
- **정한 방식: 막을 값은 디스크에 쓰기 전에 검사해, 처음부터 원문으로 쓰지 않습니다.** 마지막 저장에서만 가리면, 그 전에 쓴 체크포인트에 원문이 남고 그 사이 멈추면 지울 기회가 없기 때문입니다.
  - **쓰기 전 검사 대상: 앱 경로에서 디스크에 쓰는 모든 필드입니다.** 앱 경로는 `desktopTask`(`src/task/desktop.ts`)를 거치는 계획·실행·이어하기·승인입니다. 지금은 Rust가 부르는 `desktop-cli`(`apps/desktop/src-tauri/src/agent_task.rs:38`)가, KAN-19 뒤에는 상주 sidecar의 `task.*`(`src/ipc/service.ts:9`)가 이것을 부릅니다. 그 기록과 결과 파일(`record.json`·`execution.json`·결과 파일)을 `atomicWrite`에 넘기기 전 전체에 9.3의 검출과 등록 키 값 검사를 적용합니다. 앱이 부르지 않는 개발용 CLI(`src/generator/cli.ts`, `src/execution/prepare-cli.ts`)는 범위에 넣지 않고 지금의 키 값 가리기를 그대로 둡니다. 결정 표식·커밋 파일(PR #128)은 `atomicWrite`를 거치지 않고 직접 쓰며, 담는 값이 실행 ID·결정 시각·승인한 단계 ID(표식 `{run_id, decided_at, approved}`, 커밋 `{run_id}`)뿐이라 검사 대상이 아닙니다. 필드를 하나씩 고르지 않으므로 새 필드가 생겨도 빠지지 않습니다. 아래 표는 예시이고, 앞 회차에서 빠졌던 `steps[].issues`, `node_runs[].approval_request.items[].reason`, 계획 생성 후보(`attempts[].candidate`)와 정규화한 응답도 같은 규칙에 들어갑니다.

| 값 | 처음 쓰이는 자리(지금 코드) | 검사 시점 |
| --- | --- | --- |
| 계획 요청 글 | `record.json`의 `request`(`src/task/desktop.ts:62-63`) | `planTask` 호출 전 |
| 계획 생성의 모델 응답 | `record.json`의 `attempts[].candidate`, 정규화한 계획 | 생성 기록을 쓰기 전 |
| 검토 지적·승인 사유 | `steps[].issues`, `approval_request.items[].reason` | 그 기록을 쓰기 전 |
| 실행 입력 | `execution.json`의 `snapshot.inputs`(`src/execution/run.ts:165-168`, 첫 `persist`) | 스냅샷을 만들기 전 |
| 단계 결과 | `steps[].outputs`(`src/execution/run.ts:296`, 다음 `persist`) | `record.steps`에 넣기 전 |
| 도구 결과 | 모델에 돌려주는 결과(저장하지 않음) | 모델에 돌려주기 전 |
| 결과 파일 | `answer.md`·`draft.md`·`review.md`(`src/task/desktop.ts:102-108`) | 위 값에서 만들어지므로 이미 가려짐 |

  - **검출되면:** 그 값의 검출 부분을 `[REDACTED:<검출 이름>]`으로 바꾼 값만 메모리에 남기고, 기록에 `security.redacted: true`와 `security.blocked`를 넣어 그때 처음 씁니다. 그 단계(입력이면 실행 전체)는 `SECURITY_BLOCKED`로 끝나고 모델에 보내지 않습니다.
  - **멈췄을 때:** 원문은 디스크에 쓰인 적이 없으므로 지울 것이 없습니다. 검출 뒤 첫 저장 전에 멈추면 그 기록에는 검출 전 상태(원문 없음)만 남고, 중단된 실행(KAN-52)으로 보입니다. 이어하면 같은 값을 다시 검사해 같은 결과가 됩니다. `atomicWrite`의 임시 파일도 가린 내용으로만 만들어집니다.
  - 보장 범위: 9.3·등록 키 값 검사에 걸리는 값만입니다. 검출 목록에 없는 모양은 지금처럼 원문이 저장됩니다.
  - 이유: 기획은 Secret 원문을 Run·Log·Artifact에 남기지 않습니다. [기획] 막았다는 것은 그 값이 Secret이라고 판단했다는 뜻이므로 같은 규칙을 씁니다.
  - 확인(S9): 합성 Secret(가짜 값)을 실행 입력, 계획 요청, 가짜 모델의 단계 결과·검토 지적, 가짜 계획 응답(후보·정규화 결과), 도구 승인 사유에 각각 넣고, 앱 경로의 두 진입점(`desktop-cli`와 상주 sidecar의 `task.*`)에서 실제로 만들어진 **모든 쓰기(중간 체크포인트·임시 파일 포함)와 최종 파일**에 원문이 없는지 봅니다. 검출 직후 프로세스를 멈춘 경우도 같은 검사를 합니다. 개발용 CLI의 지금 가리기는 기존 테스트로 그대로인지 봅니다.
- 고르지 않은 것: 로컬 기록에는 원문을 그대로 둠. 사용자 자신의 로컬 자료이고 이어하기가 그대로 되지만, 기획의 Secret 원문 규칙과 어긋납니다.

#### 실행 기록과 응답에 더하는 값

```
execution.json (실행) 또는 record.json (계획)
security: {
  redacted: true,
  blocked: [{ block_id,                    // Runtime이 막을 때마다 만든 UUID. 감사 event_id로 그대로 씀
              reason_code: "SECRET_OUTBOUND" | "OUTBOUND_BLOCKED",
              node_id | null,               // 계획 생성·모델 목록이면 null
              where: "run_input" | "step_output" | "step_prompt" | "tool_result" | "plan_request" | "plan_response" | "models",
              detections: [{ name, count }], // OUTBOUND_BLOCKED면 비어 있음
              host | null,                  // 목적지(호스트 이름만)
              at }]
}

agent_task 응답(계획·실행), sidecar 응답 data
security: { blocked: [위와 같은 항목] } | 없음
```

- 값과 앞뒤 글은 기록·응답·감사 어디에도 남기지 않습니다. 이름·개수·자리·호스트 이름만 남깁니다.
- 지금 `agent_task` 응답은 기록 전문이 아니라 요약입니다(1.5). 그래서 요약에 이 필드를 더합니다. Rust가 기록 파일을 다시 읽지 않아도 됩니다.

#### Rust·Runtime·화면의 경계

| 쪽 | 하는 일 |
| --- | --- |
| Runtime | 검출, 막기, 기록 가리기, 기록과 응답에 `security` 필드 쓰기. 상주 sidecar에서 기능이 켜졌으면 `security.report`로도 알림 |
| Rust | 응답의 `security.blocked`(또는 `security.report`)로 감사 기록을 씀. 목적지 허용 목록과 등록 키 이름을 Runtime에 넘김. `workspace_query`가 `security` 필드를 지나보냄 |
| 화면 | `apps/desktop/src/domain/`의 응답 검증에 `security` 필드를 더하고, 막힌 이유 코드와 검출 이름을 보임. 조작 흐름은 정하지 않음 |

- `agent_task`·`workspace_query` 응답과 `desktop-tasks` 기록 형식을 바꾸므로, 저장소 규칙대로 Rust·Runtime·화면 검증을 같은 작업(S9)에서 함께 고칩니다.

#### 감사 기록 형식 (실행·단계가 없는 경우 포함)

- 10.1의 `SecurityEvent`를 그대로 쓰고, 없는 값은 `null`로 둡니다.

| 자리 | `task_id` | `run_id` | `node_id` | `scope` |
| --- | --- | --- | --- | --- |
| 단계 실행 | 있음 | 실행 ID | 단계 ID | `"run"` |
| 계획 생성 | 있음(새 계획 ID) | 생성 기록의 `run_id`(`src/generator/generate.ts:44`) | `null` | `"plan"` |
| 모델 목록(앱 경로가 생긴 뒤) | `null` | `null` | `null` | `"models"` |

- 계획·실행이 없는 감사 기록은 `security/_app/events.jsonl`에 씁니다.

#### 감사로 전달하는 경로와 한 건의 기준

| 진입점 | Rust가 받는 경로 | 감사 기록 |
| --- | --- | --- |
| 한 번 실행 경로(`agent_task`) | 응답의 `security.blocked` | 항목마다 한 건 |
| 상주 sidecar, `tool_gateway.v1` 켜짐 | `security.report`(막는 즉시). 응답의 `security.blocked`에도 같은 항목이 옴 | `security.report`를 기준으로 씁니다. 응답에서 같은 `block_id`가 오면 쓰지 않습니다. 통지 없이 응답만 도착한 `block_id`는 응답으로 한 건 씁니다 |
| 상주 sidecar, 기능 꺼짐 | 응답의 `security.blocked` | 항목마다 한 건 |
| 모델 목록 CLI(`src/models-cli.ts:1-7`, 지금) | 없음. Rust를 거치지 않는 개발용 CLI입니다 | **남기지 않습니다.** 막힌 사실은 CLI 오류 문구로만 보입니다. 앱에 Rust를 거치는 모델 목록 경로가 생기면 위 응답 규칙을 따릅니다 |

- **한 건의 기준:** 외부 전송 차단의 감사 `event_id`는 `block_id`를 그대로 씁니다. 처리한 ID를 따로 저장하지 않고, Rust가 켜질 때 감사 JSONL에서 이미 쓴 `event_id`를 다시 읽어 같은 ID를 쓰지 않습니다. 끝이 잘린 마지막 줄은 없는 것으로 봅니다. SQLite(KAN-21)로 옮긴 뒤에는 `event_id`가 유일 키입니다. [제안]
- 알려진 한계: 통지도 응답도 오기 전에 프로세스가 끝나면 감사 기록이 남지 않을 수 있습니다. 전송은 이미 막혀 나가지 않았습니다.
- 확인(S10): 가짜 sidecar로 같은 차단을 `security.report`와 응답 양쪽으로 보냄 → 감사 한 건. `security.report` 없이 응답만 → 한 건. 모델 목록 CLI를 가짜 transport로 막음 → 오류 문구만, 감사 파일 없음.

#### S10보다 S9가 먼저 들어갈 때

- **막기, 기록 가리기, 기록·응답의 `security` 필드, 화면 표시는 S9에서 모두 켭니다.** 막기는 위험을 줄이기만 하므로 감사 기록을 기다리지 않습니다.
- S10 전에는 감사 기록이 없습니다. 막은 사실은 실행·계획 기록의 `security` 필드에만 남습니다. S10이 들어오면 Rust가 그때부터 응답으로 감사 기록을 씁니다. 지난 기록을 거슬러 옮기지는 않습니다.

### 9.5 Provider 호출과 감사 기록

- Provider 호출 하나마다 감사 기록을 남기지는 않습니다. 실행 기록의 시도가 이미 호출을 나타냅니다. **막힌 전송만** 감사 기록에 남깁니다.

## 10. 감사 기록

### 10.1 남기는 것 [제안]

```
SecurityEvent
├─ event_id, timestamp     외부 전송 차단은 event_id = block_id(9.4)
├─ scope                 "run" | "plan" | "models"
├─ task_id, run_id, chain_root_run_id, node_id, attempt   없으면 null
├─ request_id, batch_id  ToolRequest·묶음과 잇는 키
├─ tool_id, action       외부 전송은 tool_id "provider", action "provider.send"
├─ target                작업 폴더 기준 상대 경로 또는 호스트 이름
├─ capability, risk
├─ decision              ALLOW | ASK | DENY | REJECTED(소유 확인 실패)
├─ reason_code           4.3
├─ detections[]          외부 전송 검출 이름과 개수(9.3). 값은 없음
├─ approval              { batch_id, item_id, decision: approved | rejected, scope, decided_at } | null
├─ result                { success, error_code, bytes?, sha256? } | null
└─ duration_ms
```

- 기획 `SecurityEvent`의 필드를 모두 담습니다. `node_run_id`는 지금 기록에 별도 ID가 없으므로 (`run_id`, `node_id`, `attempt`)로 대신합니다. [코드: `src/execution/node-runs.ts:26-38`에 ID 필드 없음]
- `chain_root_run_id`는 Rust의 `chains` 표(5.3)에서 채웁니다.

### 10.2 남기지 않는 것

- Secret 원문
- 파일 내용, 도구 인수 원문, 도구 결과 원문 → 크기·해시만
- 모델의 프롬프트·응답·reasoning
- 승인자
- 모델이 적은 이유(`reason`) → 실행 기록의 `approval_request`에만 둡니다. 사용자 자료가 섞일 수 있습니다

### 10.3 저장 자리

- **먼저 파일, 뒤에 SQLite입니다.**
  - KAN-21 전: 앱 데이터 폴더 `security/<taskId>/events.jsonl`, 계획이 없는 것은 `security/_app/events.jsonl`. Rust만 덧붙여 씁니다.
  - KAN-21 뒤: 같은 필드의 `security_events` 테이블. 기획("Security Audit Event는 SQLite에 저장")의 최종 모양입니다. [기획]
- 실행 기록(`desktop-tasks/`)과 작업 폴더에서 떨어진 자리에 둡니다(8.5).
- 고르지 않은 것: KAN-21을 기다림(감사 기록이 그 일정에 묶임), 실행 기록 `execution.json` 안에 둠(Runtime이 쓰는 파일이고 기획은 실행 기록과 분리).
- 보존 기간과 회전은 설정값으로 두고 정하지 않습니다(기획 06과 같음).
- 추후 결정 사항: 계산 도구의 인수 오류로 Gateway에 넘기지 않은 차례(4.3)에 섞인 미등록 이름을 감사 기록에 남길지는 S10에서 코어가 정합니다.
- 감사 기록을 화면에 넘기는 조회는 이 문서 범위 밖입니다.

## 11. 구현 순서

- "누구 영역인지"만 적습니다. 담당은 정하지 않습니다.
- 영역은 기획의 팀 역할을 따릅니다.
  - 코어: Tauri/Rust Core, Tool Gateway, Policy/Security, Secret, Security Audit, Platform Adapter
  - AI: Provider Adapter, Tool Calling, Structured Output
  - 프런트: 화면
  - 총괄 쪽: Runtime 실행 엔진, Runtime Contract, Integration
- 분량은 모두 추정입니다.
- 구현 작업의 Jira·GitHub 이슈: S1은 KAN-83(#174)입니다. 나머지는 매니저가 만들어 이 표의 번호와 잇습니다.

### 11.1 작업

| # | 작업 | 영역 | 앞 작업 | 분량 [추정] | 검증 (실제 모델 호출 없음) |
| --- | --- | --- | --- | --- | --- |
| S1 | Tool 계약과 등록 항목(3.2·3.3). 도구 ID·동작 ID 대응, `text_stats`를 계약으로 옮김, 미등록 이름을 Gateway로 보내는 자리. **구현됨(KAN-83):** 등록 항목 `registry/tools.json`, 계약 `src/tools/contract.ts` | AI + 코어(공동 설계) | 없음 | 1~2일 | 형식 테스트, 도구·동작 짝 검사, `effect: "none"` import 검사, 기존 도구 루프 테스트 |
| S2 | 정책 엔진(4장). Rust 순수 함수, 이유 코드, 계층, 단계 정책, 문맥 보정 두 개 | 코어 | S1 | 2~3일 | 전체 조합 테스트(Rust). 실험 2에 없던 단계 정책·문맥 보정·허가 소모를 포함하고, 합성 입력과 재현 방법을 `docs/validation/`에 남김 |
| S3 | 기능 협상과 Runtime → 호스트 요청(3.4). `session.configure`, `host_request`·`host_response`, 시도 이벤트 `step.attempt`(5.3) | 총괄 쪽 + 코어 | KAN-19 | 1~2일 | 구·신 다섯 조합, 모르는 메시지 종류, 기다리지 않는 `hostRequestId`, 실행 뒤 `session.configure`. API 재시도·검토 수정·이어하기마다 `step.attempt`가 오고 옛 시도의 묶음이 `cancelled`, 끝난 단계의 묶음 거부 |
| S4 | Gateway와 파일 도구(8장). 소유 확인(5.3), 작업 폴더, 실행 직전 다시 확인, 기존 항목을 덮지 않는 새로 만들기, 덮어쓰기·삭제, 크기 한도 | 코어 | S1, S2, S3 | 3~5일 | 8.3의 S4 테스트 기준(macOS, Windows CI). 덮어쓰기·삭제의 격리 이동·확인·커밋 각 사이에 대상이 바뀌는 경우, 지원하지 않는 파일 시스템 거부. 소유 불일치·미등록 실행 거부, 다른 단계·끝난 시도의 `batch_id` 거부 |
| S5 | 앱 경로의 도구 루프. 묶음 판정·실행(4.3), 루프 끝은 출력 계약 | AI + 총괄 쪽 | S1, S3, S4, KAN-16 | 3~4일 | 가짜 호스트 + 가짜 transport 도구 세션(실험 3 방식). DENY 섞인 묶음이 하나도 실행되지 않음, 결과 ID 대응. 3개 묶음의 2번째에서 `STATE_CHANGED` → 1번째는 한 번만 실행, 2·3번째만 다시 판정, 모델이 받는 결과는 ID마다 하나(4.3.1). 같은 묶음에 두 번째 `tool.execute` → 거부, 효과 한 번. `TOOL_FAILED` 묶음 → 단계 실패, 모델 재호출 없음. 도구 효과 뒤 429 → 자동 재시도 없음(4.3). 파일→계산→파일 순서의 호출에서 뒤 파일이 `STATE_CHANGED`로 다시 판정됨 → 모델이 받는 결과의 순서·ID·이름이 원래 호출과 같음. 첫 시도와 재시도의 첫 `tool.check`가 각각 `batch_id`를 받고 다시 판정의 `parent_batch_id`가 다른 문맥이면 거부. 다시 판정 세 번째에서 실패. 한 차례 안의 같은 호출 ID 거부 |
| S6 | 도구 승인 대기(6.2). `tool.wait`, 묶음 결정, 대기 중 제한 시간 멈춤, 자리 반납, 거부·취소, 결정 한 번만. **사용자 결정을 Rust로 돌려보내는 명령**(묶음 ID·항목별 결정을 받는 Tauri 명령과 `backend.ts`·`domain/` 검증. 화면의 조작 방식은 정하지 않음) | 총괄 쪽 + 코어 + 프런트(명령 연결) | S5, S7, KAN-64(R1) | 2~3일 | 가짜 호스트로 ASK → 전부 승인·일부 거부·취소, 대기 중 다른 갈래 진행, 대기 시간이 제한에 들어가지 않음, 두 번째 결정 거부. 결정 명령의 형식 검증(모르는 묶음·빠진 항목·HIGH에 범위 → 거부). 상태가 바뀐 묶음이 다시 ASK가 된 뒤의 결정(4.3.1) |
| S6b | 앱이 꺼진 뒤 잇기(6.3). `task.approve`의 `tools`·`toolDecisionId`·`recoverInterrupted`, 표식의 `tool_decision_id`, Rust 묶음 상태, 고른 범위의 허가 | 총괄 쪽 + 코어 | S6, KAN-52 | 1~2일 | 고정 응답으로 같은 호출 → 바로 실행, 다른 호출 → 다시 판정, 일부 항목만 결정 → 거부. 정상·복구 두 경로에서 서로 다른 결정 → 진 쪽 허가 없음, 표식에 ID 없음 → 허가 없음, `recoverInterrupted` 없이 `running` 원본 → 거부. 6.3 표의 네 저장 경계 각각에서 멈춘 뒤 다시 켬 → 표식 하나, 허가는 표식과 맞을 때만. 새 실행 기록 뒤에 멈춘 실행을 `task.resume`으로 이으면 새 `runId`가 달라도 사슬과 허가가 이어짐. 새 실행의 첫 `tool.check`가 허가 준비 전에 처리되지 않음. 두 인스턴스가 같은 기록을 결정 → 하나만. 구 기록(도구 필드 없음)과 새 기록을 같은 조회·검증 경로로 읽음 |
| S7 | Rust 허가 저장소(5장). 허가·묶음·사슬, 실행 문맥, `from` 때 지우기 | 코어 | S2 | 2~3일 | Rust 단위 테스트(만들기·찾기·소모·지우기, HIGH는 1회만, 표에 없는 실행, 상태가 바뀐 대상) |
| S8 | Secret(7장). OS 보안 저장소(트레이트 + 모의 구현), 키 하나에 항목 하나, 환경 변수 허용 목록, 배포본에서 `.env` 인자 빼기, `AGENT_SECRET_NAMES`, 가리기 확장 | 코어 + AI | 없음 | 2~3일 | Rust: 모의 저장소, 자식 환경 변수 목록. Runtime: 가리기(escape 포함). macOS·Windows 실기 1회씩 |
| S8b | `secret.resolve`로 바꾸기(7.2) | AI + 코어 | S3, S8 | 1일 | 가짜 호스트로 키 받기, 환경 변수에 키가 없음, 기능이 꺼진 조합은 환경 변수 방식 |
| S9 | 외부 전송 검사(9장). `send` 한 자리, 목적지 허용 목록, 등록 키 값, 개인키·토큰 모양 검출, 기록 가리기, `security` 필드(Runtime·Rust·화면 검증), `fetch` 사용처 테스트 | AI + 코어 + 프런트 | S8 | 3~4일 | 가짜 transport로 허용·거부, 검출 목록의 양성·음성 예시(가짜 값). 합성 Secret을 입력·계획 요청·단계 결과·검토 지적·계획 후보·승인 사유에 넣고, 앱 경로의 두 진입점(`desktop-cli`, 상주 sidecar `task.*`)에서 만들어진 **모든 기록(중간 체크포인트·임시 파일 포함)과 최종 산출물의 모든 필드**에 원문이 없음, 개발용 CLI 가리기는 기존 테스트 그대로(검출 직후 멈춘 경우 포함, 9.4). 가린 기록에 이어하기·`from`·`exclude`·`task.approve` 거부. Rust·화면의 응답 검증 테스트, 기존 Provider 테스트 |
| S10 | 감사 기록(10장). Rust JSONL 쓰기, 필드, 남기지 않는 것, 실행·단계 없는 기록 | 코어 | S9(외부 전송 부분), S4(도구 부분) | 1~2일 | Rust 단위 테스트, Secret·내용 미포함 검사. 같은 `block_id`를 `security.report`와 응답으로 받음 → 한 건, 통지 없이 응답만 → 한 건, 모델 목록 CLI 차단 → 감사 없음(9.4). 완료 기준에 더함: `event_id = block_id`, 마지막 줄이 잘린 감사 JSONL로 다시 켜도 같은 차단이 한 건(다시 읽기로 중복 제거) |
| S11 | 화면의 도구 승인 대기 표시와 결정 입력(S6의 결정 명령을 부름). 앱이 꺼진 뒤 남은 도구 대기의 표시와 `task.approve` 연결(S6b). 조작 방식은 디자인 명세에서 정함 | 프런트 | S6, S6b | 프런트가 판단 | 화면 테스트(고정 응답): 대기 표시, 결정 명령 호출, 중단된 대기 표시 |

- 순서:
  - 바로 시작할 수 있는 것: S1, S8
  - S6 뒤 S11(결정 입력), S6b 뒤 S11의 중단된 대기 부분
  - S1 뒤 S2, S2 뒤 S7
  - S8 뒤 S9(KAN-19와 무관), S9 뒤 S10의 외부 전송 부분
  - KAN-19 뒤 S3, 그 뒤 S4 → S5 → S6 → S6b, 그리고 S8b
- **앱 경로에서 도구를 켜는 조건(준비 검사를 푸는 조건):**
  - Runtime은 `session.configure`로 `tool_gateway.v1`을 받은 프로세스에서만 `TOOLS_NOT_SUPPORTED`를 풉니다(3.4).
  - 호스트는 다음이 모두 들어간 빌드에서만 `tool_gateway.v1`을 보냅니다.

| 조건 | 작업 | 없으면 생기는 일 |
| --- | --- | --- |
| 판정·실행·소유 확인 | S4, S7 | 도구를 실행할 수 없음 |
| 묶음·다시 판정 | S5 | 같은 효과가 두 번 날 수 있음 |
| 같은 실행 대기와 **사용자 결정 왕복**(결정 명령) | S6 | ASK를 결정할 길이 없어 단계가 제한 없이 멈춤 |
| 결정 입력이 있는 화면 | S11 | 결정 명령을 부를 화면이 없음 |
| 앱이 꺼진 뒤 복구 | S6b(또는 아래 안전한 끝내기) | 꺼진 뒤 남은 대기를 풀 수 없음 |
| 도구 감사 | S10의 도구 부분 | 실행한 도구의 기록이 없음 |

  - **S6b보다 먼저 켤 때의 안전한 끝내기:** 앱이 꺼진 뒤 남은 도구 대기(`waiting_approval` 단계 + Rust `waiting` 묶음)는 결정을 받지 않고, 다음에 앱이 켜질 때 Rust가 묶음을 `cancelled`로, Runtime이 중단된 실행(KAN-52)으로 둡니다. 그 실행은 이어하기에서 그 단계를 처음부터 다시 돌리고 도구를 다시 묻습니다. 허가는 만들지 않습니다. `task.approve`의 `tools`는 `INVALID_ARGUMENT`로 거부합니다. S6에 이 경우의 테스트를 넣습니다.
  - 그래서 S5의 코드가 먼저 합쳐져도 사용자 결정, 복구 또는 안전한 끝내기, 감사 기록이 동작하기 전에는 도구가 켜지지 않습니다.
- **계약을 바꾸는 작업의 책임:** S3, S6, S6b, S9는 저장(`execution.json`·`record.json`·`desktop-tasks`) 또는 응답(sidecar·`agent_task`·`task.approve`) 계약을 바꿉니다. 이 작업은 각각 **개발 에이전트 하나가 Runtime·Rust·화면 검증(`apps/desktop/src/domain/`)을 함께 맡아** 한 PR에서 고칩니다(저장소 계약 변경 규칙). 영역 칸의 여러 영역은 설계를 같이 보는 범위이고, 검증을 나눠 맡는다는 뜻이 아닙니다. S11의 화면 표시는 계약을 바꾸지 않고 S6·S6b가 만든 검증을 씁니다.
  - 완료 기준(네 작업 공통): 바뀐 계약 문서(`runtime-sidecar-contract.md` 등)와 세 영역의 검증이 같은 PR에 있음. 새 필드가 없는 기존 기록과 새 필드가 있는 기록을 같은 조회·검증 경로(Runtime 읽기, Rust 전달, `domain/` 검증)로 읽는 테스트가 있음.
- 계약 변경은 모두 더하기만입니다.
  - `execution.json`: `approval_request.kind: "tool"`과 묶음 필드, `approvals[]`의 도구 필드, 시도 오류 코드 `SECURITY_BLOCKED`·`DENIED_BY_USER`, `diagnostic.phase`의 `tool_policy`·`tool_context`·`outbound`, `security` 필드
  - `record.json`: `security` 필드
  - sidecar: `session.configure`, `host_request`·`host_response`, Runtime → 호스트 메서드 5개, 이벤트 `step.attempt`, 응답 `security` 필드(`block_id` 포함)
  - `agent_task` 응답: `security` 필드
  - `task.approve`: `tools`·`toolDecisionId`·`recoverInterrupted`
  - 결정 표식(`approvals/<대기 실행 ID>.json`): `tool_decision_id`(커밋 파일은 그대로)
  - 새 실행 상태 값은 없습니다. 단계 상태 `waiting_approval`은 실행 중 승인 설계와 같이 씁니다.

### 11.2 다음 범위 (앞 조건 있음)

| 항목 | 앞 조건 |
| --- | --- |
| Shell 도구 | OS 샌드박스나 격리된 실행 환경. 경로 검사만으로는 막을 수 없고, 명령 한 줄로 작업 폴더 제한·외부 전송 검사·Secret 보호를 모두 넘을 수 있습니다 |
| Browser 도구 | 내부망 접근 차단, 쿠키·세션 격리 설계 |
| 외부 API·검색 도구 | 9장의 검사를 Gateway 동작(`network.send`)으로 넓히는 설계 |
| OS 샌드박스 | 독립 설치본·코드 서명 단계 |
| 4단계 데이터 분류 | 분류 기준과 오탐 처리 |
| 사용자 폴더, 패턴 허가 | 범위 수정 화면 |

- 등록하지 않은 동작은 DENY이므로, 위 항목은 등록하기 전까지 열리지 않습니다.

### 11.3 팀원 작업과 닿는 곳

| 작업 | 닿는 곳 |
| --- | --- |
| KAN-15 Context Builder (#51) | 도구 결과가 문맥에 들어갈 때의 크기 한도와 가리기(7.3). S5에서 같이 봅니다 |
| KAN-16 Structured Output (#52) | 도구 루프의 끝을 출력 계약으로 검증(S5) |
| KAN-17 Provider 계약 (#53) | 도구 호출 자리, 보내기 전 검사 자리(S9), 키를 `secret_ref`로 받는 자리(S8·S8b). Anthropic 직접 연결의 목적지를 허용 목록에 더합니다 |
| KAN-18 Gemini (#54) | 한 차례 여러 호출의 묶음 판정(4.3) |
| KAN-19 상주 sidecar (#55) | S3·S6·S8b의 전제. `session.configure`, 호스트가 `host_request`를 받는 자리, 모르는 줄 종류 처리, 대기 동안 프로세스 제한 시간 멈춤, 환경 변수 허용 목록 |
| KAN-20 이벤트 전달 (#56) | `Attention` + `reason: "approval"`은 단계 승인과 같습니다. 새 이벤트 종류는 없습니다. 5.3의 소유 확인이 `step.status`의 `runId`·상태를 씁니다 |
| KAN-21 Rust SQLite (#57) | `security_events`·`grants`·`batches`·`chains` 테이블(S7·S10). 저장 계약 초안에 자리를 두면 좋습니다 |
| KAN-52 중단된 실행 찾기 (#101) | 앱이 꺼진 뒤의 도구 승인 대기 기록은 중단된 실행으로 찾고, 대기 단계가 있음을 표시합니다(6.3) |
| KAN-53 이어하기 표시 (#102) | 앱이 꺼진 뒤 승인으로 만든 실행도 `resume.kind: "approval"`. 가린 기록은 이어하기를 받지 않습니다(9.4) |
| KAN-54 자동 재시도 (#103) | API 재시도는 모델 호출만 다시 보내고 도구 실행은 다시 하지 않는다는 것을 S5 테스트로 고정합니다. `SECURITY_BLOCKED`는 재시도하지 않습니다 |
| KAN-64 R1 (#121) | `approval_request`·`approvals[]`·`task.approve`에 `kind`·`tools` 자리를 미리 두면 S6이 더하기만으로 됩니다 |

## 12. 기획(GitBook)과 다른 점

| 항목 | 기획 | 이 설계 | 이유 |
| --- | --- | --- | --- |
| Secret 보관 | Tauri Stronghold | OS 보안 저장소 | Stronghold 플러그인이 폐지 예정입니다(7.1). 파일을 여는 비밀번호가 따로 필요해, 묻지 않으려면 결국 OS 저장소를 씁니다 |
| Credential 사용 시점 | 요청할 때 Rust에서 받아 일시 사용 | 지금은 Runtime을 띄울 때 환경 변수, 상주 sidecar 뒤 `secret.resolve`로 바꿈 | 한 번 실행 경로에는 Runtime → Rust 통로가 없습니다 |
| Workspace Sandbox(MVP) | Workspace 안 쓰기가 기본, OS별 Sandbox 집행 | 앱 수준 경로 제한. OS 샌드박스는 아직 없음 | 독립 설치본 전에 Node 프로세스를 OS 샌드박스에 넣는 비용이 큽니다 [추정]. Runtime이 직접 파일·네트워크를 만지지 않는 것은 테스트와 리뷰로 지킵니다 |
| Shell·Browser | Scope Model에 있음 | 다음 범위, 앞 조건 있음(11.2) | OS 격리와 내부망 방어 없이 열면 다른 경계가 모두 무력해집니다 |
| Network 데이터 분류(MVP) | PUBLIC·INTERNAL·SENSITIVE·SECRET | 등록된 키 값과 개인키·잘 알려진 토큰 모양만 SECRET로 막음 | 일반 민감 정보의 자동 분류는 오탐이 잦고, 사용자 자료를 공급자에 보내는 것이 앱의 목적입니다 |
| Risk-based Approval(MVP) | 시스템이 위험을 감지해 승인 요청 | 도구 동작의 등록 위험도와 결정적 문맥 보정 두 개 | 위험 판단은 결정적 규칙이어야 합니다(기획 원칙). 단계 지시문으로 짐작하지 않습니다 |
| Security Audit Log의 승인자 | `approval_result` | 결정·시각·범위만 | 총괄 결정 2026-12-18(실행 중 승인 설계와 같음) |

- 도구 승인 대기는 기획과 같습니다(같은 실행이 기다렸다가 계속). 앱이 꺼진 경우의 잇기만 더했습니다(6.3).

## 13. 정해진 것과 이유

| # | 정한 것 | 이유 | 고르지 않은 것 |
| --- | --- | --- | --- |
| Q1 | **도구의 판정과 실행은 Rust Tool Gateway가 합니다.** 앱에서 도구는 상주 sidecar(KAN-19) 뒤에 열립니다 | 기획과 같고, 판정에 쓴 상태를 실행할 때 같은 쪽이 다시 확인할 수 있습니다(3.1) | Runtime(TS)에 먼저, 판정만 Rust |
| Q2 | **명시적으로 등록된 `effect: "none"` 도구만 Runtime이 직접 실행합니다.** 미등록 이름은 Gateway로 보내 DENY와 감사 기록 대상으로 둡니다. 예외로, 계산 도구의 인수 오류가 있는 차례는 미등록 이름이 섞여 있어도 Gateway에 넘기지 않습니다(4.3). D8은 그대로입니다 | 순수 계산은 Gateway의 대상("로컬에 영향")이 아닙니다. 금지된 시도는 기록에 남아야 합니다(3.2). 예외인 차례에서는 로컬에 영향을 주는 호출이 하나도 실행되지 않고, Gateway가 찾은 인수 오류도 판정·감사 없이 모델에 돌려줍니다. 모델이 다시 부르면 그때 판정과 기록을 받습니다 | 모두 Gateway로 |
| Q3 | **금지된 도구 요청은 단계를 실패로 끝냅니다** | 기획("DENY → 즉시 차단")과 같고, 금지된 시도가 결과에 묻히지 않습니다(4.3) | 모델에 알리고 계속 |
| Q4 | **중간 위험은 처음엔 매번 묻고, 자동 허용은 사용자가 켭니다.** 파일 도구에 문맥 보정 규칙 두 개를 둡니다 | 처음 도구가 열릴 때는 묻는 쪽이 안전합니다. 보정 규칙이 없으면 첫 범위에서 보정이 비어 있습니다(4.4) | 처음부터 자동 허용 |
| Q5 | **"이번 실행 동안"은 실행 사슬입니다. 모든 허가의 기준은 Rust가 가지고, `approvals[]`는 이력·표시용입니다**(총괄 결정) | 승인을 받는 쪽과 판정하는 쪽이 모두 Rust입니다. Runtime이 보낸 허가를 믿으면 경계가 Runtime으로 옵니다(5.2) | 기록 하나 단위, Runtime이 허가를 알려 주고 서명은 나중 |
| Q6 | **도구 승인은 상주 sidecar에서 같은 실행이 기다렸다가 계속합니다.** 대기 동안 실행 제한 시간을 세지 않습니다. 앱이 꺼진 경우에만 단계를 다시 실행하고 고른 범위의 허가로 잇습니다(총괄 결정) | 도구가 KAN-19 뒤에만 열리므로 다시 실행 방식을 먼저 만들 이유가 없고, 그 방식은 같은 호출을 다시 낸다는 보장이 없습니다(6.2·6.3) | 대화 상태 저장(실험 3), 다시 실행을 기본으로, KAN-19까지 도구 승인을 미룸 |
| Q7 | **API 키는 OS 보안 저장소에 둡니다.** 키 하나에 항목 하나, 트레이트와 모의 구현, 개발은 `.env`, 배포본은 `.env` 인자 없음(총괄 결정) | Stronghold가 폐지 예정이고 따로 비밀번호가 필요합니다(7.1) | Stronghold, `.env` 유지 |
| Q8 | **도구 작업 폴더는 계획별 폴더가 기본이고, 사용자 폴더는 나중에 범위를 넓힐 때 더합니다** | 화면 흐름 없이 검증할 수 있고 피해 범위가 작습니다(8.1) | 처음부터 사용자 폴더 |
| Q9 | **보안 기록은 파일 먼저, 뒤에 SQLite(KAN-21)** | 감사 기록이 KAN-21 일정에 묶이지 않습니다(10.3) | KAN-21 기다림, 실행 기록 안 |
| Q10 | **외부로 보내기 전에 공급자 주소 허용 목록, 등록된 키 값, 개인키·잘 알려진 토큰 모양을 검사합니다.** 4단계 분류는 나중입니다(총괄 결정) | 첨부 자료에 든 다른 서비스의 키는 등록된 값 검사로 잡히지 않습니다. 접두어가 분명한 모양만 쓰면 오탐이 적습니다(9.3) | 주소·등록 키 값만, 4단계 분류까지 |

함께 정해진 것:

- **키를 넘기는 시점:** 지금은 Runtime을 띄울 때 환경 변수(허용 목록으로 좁힘), 상주 sidecar 뒤에는 `secret.resolve`로 바꿉니다(7.2).
- **OS 샌드박스와 Shell·Browser 도구:** 첫 범위에서 뺍니다. Shell·Browser는 앞 조건이 있는 다음 범위입니다(11.2, 총괄 결정).
- **위험 판단:** 도구 동작의 등록 위험도와 결정적 문맥 보정으로 합니다. 단계 지시문으로 짐작하지 않습니다(4.4).

리뷰를 반영하며 이 문서가 정한 세부(모두 [제안]):

- 호스트 지원은 `session.configure` 요청으로 알리고, 이것이 도구를 켜는 단 하나의 스위치입니다(3.4).
- 계산 도구를 뺀 한 차례의 호출은 묶음으로 판정·승인·실행합니다(4.3).
- Gateway는 호스트가 시작한 실행 문맥과 맞는 요청만 받고, 모르는 실행은 거부합니다(5.3).
- 승인 뒤에도 실행 직전에 대상 상태를 다시 확인하고, 새로 만들기는 기존 항목을 덮지 않습니다(8.3).
- 외부 전송에서 막을 값은 앱 경로에서 디스크에 쓰기 전에 검사해 원문으로 저장하지 않고, 가린 기록은 이어하기·`from`을 받지 않습니다(9.4).

2차 리뷰를 반영하며 정한 세부(모두 [제안]). 각 줄의 "안 되면"은 안전한 쪽으로 거부하는 규칙입니다.

| 정한 것 | 안 되면 | 확인 |
| --- | --- | --- |
| 실행 중 상태가 바뀐 묶음은 바뀐 항목부터만 다시 판정하고, 끝난 항목은 결과를 다시 씀(4.3.1) | 세 번째 변경이면 단계 실패 | S5 |
| 앱이 꺼진 뒤 결정은 Runtime 표식 한 곳이 기준, Rust 허가는 표식과 맞을 때만(6.3) | 허가 없이 다시 물음 | S6b |
| 호스트는 `step.attempt`로 시도를 알고, 묶음은 만든 시도에 묶임(5.3) | 옛 시도의 묶음은 `CONTEXT_MISMATCH` | S3, S4 |
| 덮어쓰기·삭제는 격리 이동 뒤 확인(8.3) | 지원하지 않는 파일 시스템·하드 링크는 거부, 다르면 되돌림 | S4 |
| 앱 경로에서 막을 값은 처음 쓰기 전에 검사(9.4) | 가린 기록은 이어하기·`from` 거부 | S9 |
| 차단 감사는 `block_id`로 한 건(9.4) | 모델 목록 CLI는 감사 없음 | S10 |
| 도구를 켜는 조건에 사용자 결정 왕복·화면·복구 또는 안전한 끝내기를 넣음(11.1) | 그 전에는 `tool_gateway.v1`을 보내지 않음 | S3, S6 |

## 14. 실행 중 승인 설계와 맞춰 볼 곳

이 문서의 결정으로 [실행 중 승인 설계](approval-design.md)와 다른 줄이 생겼습니다. 그 문서는 이 작업에서 고치지 않았습니다.

- 8장 "도구 승인과 같이 쓰는 것"의 "끝내고 새 실행으로 잇는 방식": 도구 승인은 같은 실행이 기다리는 것이 기본이고, 끝내고 잇는 것은 앱이 꺼진 경우만입니다(6.2·6.3).
- 8장 "따로 설계할 것"의 "도구 루프 상태를 시도 기록에 저장해 이어 가거나": 고르지 않았습니다(6.6).
- 4.2 `approvals[]`: 도구 허가의 기준은 Rust 저장소이고 `approvals[]`는 이력·표시용입니다(5.2). 단계 승인의 `approvals[]` 쓰임은 바뀌지 않습니다.
- 7장 "승인 범위"의 "Workflow 단위 허용은 도구 승인·정책 작업에서 정합니다": 5장에서 정했습니다.
- 실행 상태 `waiting_approval`: 같은 실행이 도구 승인을 기다리는 동안은 쓰지 않습니다(6.2·6.4).
- 3.4 결정 표식: 앱이 꺼진 뒤 도구 승인에서도 표식 한 곳이 기준입니다. PR #128이 구현한 표식 `{run_id, decided_at, approved}`에만 `tool_decision_id` 필드 하나를 더하고, 커밋 파일 `{run_id}`는 바꾸지 않습니다. `task.approve`에는 `recoverInterrupted`를 더합니다(6.3, S6b에서 함께 고침). 표식 뒤 새 기록 전에 멈춰 `from`으로 다시 시작한 경우, 도구 허가는 만들지 않고 다시 묻습니다.

## 15. 확인하지 못한 것

- Rust 쪽은 코드로만 읽었습니다(cargo는 이 작업에서 실행하지 않음).
  - 자식 프로세스 환경 변수 허용 목록이 Node 실행에 충분한지
  - 8.3의 쓰기 규칙(배타 이름 바꾸기, 격리 이동 뒤 확인, 핸들 기준 이름 바꾸기·삭제)의 플랫폼별 동작. S4에서 확인합니다
  - 지원하지 않는 파일 시스템(네트워크 폴더, FAT 계열)을 판별하는 방법
- OS 보안 저장소 crate의 선택과 macOS·Windows 동작, 서명하지 않은 개발 빌드의 키체인 허용 창
- 앱이 꺼진 뒤 잇는 경우에 모델이 같은 도구 호출을 다시 낼 확률(Live 필요)
- 암호화된 reasoning을 나중에 다시 보내도 공급자가 받아 주는지
- KAN-19에서 `session.configure`와 `host_request`를 받는 자리, 실행·프로세스 제한 시간을 대기 동안 멈출 자리
- 9.3 가운데 레거시 PEM 레이블과 Google·Anthropic·OpenAI 키 모양(공개 문서로 확인하지 않음), 검출의 실제 오탐률
- Node 프로세스를 OS 샌드박스에 넣는 방법과 비용
- 실험 1은 macOS만, 실험 3은 OpenAI 모양만 돌렸습니다. 실험 2의 범위는 2장에 적었습니다.
- 11장의 분량은 추정입니다.

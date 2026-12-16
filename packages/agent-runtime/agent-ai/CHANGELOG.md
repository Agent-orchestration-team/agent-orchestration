# Agent / AI Execution 변경 기록

v0.46.0 이전 agent-ai README의 버전별 안내를 그대로 옮겼습니다.

## Agent Runtime · AI/Agent v0.46.8

- **생성기 프롬프트 workflow-generator-0.1.6.** 2회차 실측 평가에서 보인 문제 세 가지에 규칙을 추가했습니다.
  - 점수 기준은 사용자가 쓴 이름을 그대로 쓰고, 높을수록 무엇을 뜻하는지와 합계 때 반대 방향 기준을 환산하는 방법을 명시합니다.
  - 근거 인용·출처 열이 있는 표를 가공할 때 이후 단계에 필요한 근거 열을 유지합니다.
  - 요청하지 않은 분석(우선순위 산정 등)을 별도 작업으로 만들지 않습니다.

## Agent Runtime · AI/Agent v0.46.7

- **생성기 프롬프트 workflow-generator-0.1.5.** 직전 작업이 앞 단계의 table/object 산출물(점수표·비교표·후보 목록)을 근거로 결론을 내면, 그 산출물도 최종 검토의 필수 입력으로 받도록 규칙을 추가했습니다. 1회차 실측 평가와 실행 PoC에서 최종 검토가 점수표를 받지 못해 "원문과 대조할 수 없다"고 적던 문제를 겨냥합니다. 0.1.4 결과와는 다른 실험으로 비교하세요.

## Agent Runtime · AI/Agent v0.46.2

- **Claude Workflow 생성은 프롬프트 지정 방식.** 학교 Gateway의 Claude가 생성기 스키마를 "compiled grammar is too large"(HTTP 400)로 거절하므로, Claude 생성은 기본으로 API 스키마 강제 없이 JSON Schema를 시스템 지시에 넣고 응답을 로컬 검증·보정으로 검사합니다. 코드 블록으로 감싼 JSON도 읽습니다. `WORKFLOW_SCHEMA_MODE=strict|prompt`로 바꿀 수 있고 GPT·Gemini 기본값은 strict 그대로입니다. 일반 텍스트로 몰래 바꾸는 대체가 아니라 공급자별로 정해진 방식이며 CLI가 실행 시 표시합니다. 프롬프트 모드 결과는 strict 결과와 같은 실험으로 비교하지 마세요.

## Agent Runtime · AI/Agent v0.46.1

- **Claude 구조화 출력 호환.** 학교 Gateway·direct 모두 Claude에 보내는 JSON Schema에서 Claude가 거절하는 키워드(`minLength`·`maxLength`·`pattern`·`maxItems`·2 이상의 `minItems`·숫자 범위)를 뺍니다. 생성기가 Claude에서 HTTP 400으로 실패하던 문제를 고칩니다. 원래 제약은 로컬 검증이 그대로 검사하므로 위반은 보정 요청으로 처리됩니다. GPT·Gemini 요청은 바뀌지 않습니다.
- **오류 사유 보기.** `.env`에 `AGENT_DEBUG_ERRORS=1`을 넣으면 생성기 HTTP 오류에 공급자 오류 메시지(300자, 키 제거)를 덧붙입니다. 기본은 꺼져 있습니다.
- `workflow:from-plan`이 출력 파일 중복·계획 파일 없음을 구체적으로 알려줍니다.

## Agent / AI Execution v0.45.0

## v0.45 공급자 오류 정규화와 자동 재시도

`executeWorkStep`의 모델 요청은 HTTP 408·429·500·502·503·504와 응답 전 네트워크 오류에 한해 기본 최대 2회 다시 보냅니다(500ms부터 두 배, 상한 8초, `Retry-After` 존중). `deps.providerRetry`로 `{maxRetries, baseDelayMs, maxDelayMs}`를 바꾸거나 `{maxRetries:0}`으로 끌 수 있습니다. 재시도는 같은 논리 요청이라 `metadata.modelCalls`와 `maxModelCalls`에 다시 세지 않으며, 있었을 때만 `metadata.providerRetries`에 기록합니다. 실패 결과의 `error.provider`에는 `{code, retryable, status?}`가 들어갑니다(`PROVIDER_RATE_LIMIT`, `PROVIDER_UNAVAILABLE`, `PROVIDER_AUTH` 등). 열린 스트림이 끊기면 텍스트 중복 표시를 막기 위해 다시 보내지 않습니다.

Agent Workspace의 Runtime에서 **Work Step 하나**를 실행할 때 호출하는 TypeScript 모듈입니다. 호스트가 해당 Step의 Prompt, 직접 연결된 입력, 출력 포트와 허용 도구를 넘기면 이 모듈이 모델 호출·도구 왕복·출력 검증을 수행합니다.

구현 기준은 `Agent_Workspace_Chat_Archive.pdf`의 12.2~12.3절(Work Step과 입력 연결), 16.4~16.5절(Provider·Tool Adapter), 22.5~22.6절(Agent 담당·공동 설계 영역)입니다. v0.35.0에서 모델 연결, 도구 루프, 계획 생성기, 수동 Guidance와 비교 평가 코드를 가져왔습니다. v0.36의 단일 Step 실행기 위에 v0.37에서 저장된 생성 계획을 읽는 어댑터를 추가했습니다. 프로젝트 저장소와 합의할 TypeScript 경계이며 팀의 확정 IPC 규격은 별도로 관리됩니다.

## v0.44 스트리밍과 호스트 파일 읽기

`executeWorkStep(step, deps)`에 `onDelta(text)`를 전달하면 공개 응답 텍스트를 생성 중에 받을 수 있습니다. 검증된 최종 값은 `status === "completed"`일 때 `outputs`에서 읽습니다. 파일 도구에는 `allowedTools`와 `readArtifact(artifactId, signal)`가 모두 필요합니다. 현재 단계에 바인딩된 파일만 읽을 수 있으며, 발췌 범위를 선택한 파일에는 전체 읽기를 허용하지 않습니다.

## v0.42 비교 결과의 필수 출처와 인용 교정

두 시험 기록에 A안 12분, B안 18분이 적혀 있다고 가정합니다. “A안이 6분 빠르다”라는 비교 결과에는 양쪽 자료의 근거가 필요합니다. 이번 버전에서는 출력 포트마다 필수 출처를 지정할 수 있습니다. 한쪽 인용이 빠지면 호스트 설정에 따라 작성 결과를 고정하고 인용만 한 번 교정합니다.

Node.js 24에서 ZIP을 풀고 `agent-ai` 폴더에서 실행하세요. 데모는 API 키 없이 동작합니다.

```powershell
npm.cmd ci --include=dev
npm.cmd run citation-repair:demo
```

| 고정 응답 데모 | 기대 결과 | 모의 공급자 호출 |
|---|---|---:|
| 처음부터 두 자료를 정확히 인용 | 원고와 인용 두 건 반환 | 1 |
| B안 인용 누락 | 같은 원고와 교정한 인용 두 건 반환 | 2 |
| 시간 자료로 성공률 99%를 주장 | 교정 모델이 근거 부족을 반환하여 `INSUFFICIENT_EVIDENCE`로 종료 | 2 |
| B안 인용 누락, 전체 호출 한도 1 | `MODEL_CALL_LIMIT`으로 종료 | 1 |

### Runtime에서 호출하기

```ts
import {executeWorkStep,verifyWorkStepCitations} from './src/index.js';

const evidence = {
  citeInputs: ['trial_a', 'trial_b'],
  citationRequirements: [{outputPort:'summary', requiredInputs:['trial_a','trial_b']}],
} as const;

const result = await executeWorkStep(step, {...evidence, repairCitations:true, maxModelCalls:2});
if (result.status === 'completed') {
  const check = verifyWorkStepCitations(step, result, evidence);
  console.log(check.status, result.metadata.modelCalls);
}
```

`citeInputs`는 인용 가능한 수신 포트 목록입니다. `citationRequirements`에 나열한 출력은 값이 있을 때 지정한 각 입력을 한 번 이상 인용해야 합니다. 필수 출처가 없는 출력에도 기존 규칙대로 값이 있으면 인용이 필요합니다. 포트명과 중복 여부, 필수 출력의 최소 인용 수는 실행 전이나 `--inspect-context`로 확인할 수 있습니다. 응답 한 건에는 인용을 최대 64개 담을 수 있습니다. 필수 출처는 포트 단위로 적용하므로 서로 다른 파일의 비교를 요구할 때는 호스트에서 각 포트에 해당 파일을 연결하세요.

`repairCitations`의 기본값은 `false`입니다. 원래 응답이 출력 및 인용 **형식**을 통과한 뒤, 인용문·위치의 유일성·출처·출력별 근거 검사에서 실패할 때 교정을 시작합니다. 교정 요청은 같은 공급자와 모델에 고정한 출력값, 근거 검사 사유, 출처 설정 및 허용한 원문 구간을 보냅니다. 교정 모델은 인용 목록 전체 또는 근거 부족 판정을 반환합니다. 도구 대화는 첫 실행에서 끝나며, 원고와 검토 판정은 첫 응답의 값을 사용합니다. 필수 도구 누락, 형식 오류, 교정 실패 시에는 완료 산출물이 반환되지 않습니다.

`maxModelCalls`는 **Step 한 번**의 모델 요청 상한입니다. 작성, 도구 왕복, 인용 교정이 같은 한도를 사용합니다. Agent의 기존 도구 루프는 최대 4회이며 교정은 최대 1회입니다. 교정 요청의 사용자 메시지도 10,000 UTF-16 단위 한도를 적용합니다. 원문이나 원고를 잘라내야 할 정도면 추가 요청 전에 `CONTEXT_LIMIT`으로 끝납니다. `metadata.modelCalls`와 `metadata.usage`는 전체 실행을 나타냅니다. 교정을 검토한 경우 `metadata.citationRepair`에서 원래 검사의 실패 사유, 교정 상태, 추가 호출 수와 공급자가 보고한 토큰 수를 확인할 수 있습니다. 어느 호출에서든 토큰 수가 누락되면 전체 사용량은 `null`입니다.

### 저장된 인용을 로컬에서 재검증하기

결과를 다시 열 때 호스트가 보관한 단계 정의, 현재 원문, 인용 설정을 함께 넘기면 모델 호출 없이 검사합니다. 출력 계약, 필수 출처, 인용문, 원본 노드·포트, 파일 ID와 UTF-16 좌표를 다시 대조합니다. 발췌를 사용한 결과에는 당시 설정을 함께 전달하세요. 발췌 기록의 원문 해시와 구간까지 일치해야 합니다. 발췌 기록이 없는 v0.40 형식은 현재 원문의 인용과 좌표를 대조합니다.

Windows에서 아래 예시는 신규 파일 `repaired.json`에 데모 결과를 저장한 뒤 검사합니다. macOS와 Linux에서는 `npm run --silent citation-repair:demo -- --result-only > repaired.json`으로 같은 파일을 만들 수 있습니다.

```powershell
cmd /d /c "npm.cmd run --silent citation-repair:demo -- --result-only > repaired.json"
npm.cmd run step -- --input examples/step/compare-evidence.json --cite-input trial_a --cite-input trial_b --require-citation summary=trial_a --require-citation summary=trial_b --verify-citations repaired.json
```

정상 결과는 `status: "verified"`, `citationCount: 2`, `metadata.modelCalls: 0`입니다. `verified`는 제공한 원문·규칙과 인용이 일치한다는 뜻입니다. 인용문이 결론을 논리적으로 뒷받침하는지와 저장 기록의 작성자 인증은 별도 검토 대상입니다.

저장된 계획에서는 `executeDraftStep`과 `reviseDraftStep`에 같은 실행 옵션을 전달할 수 있습니다. `verifyDraftStepCitations(plan,nodeId,sources,result,options)` 또는 `draft-step --record … --node … --sources … --verify-citations …`로 검증합니다. 검토 기록은 검토 노드에서, 수정 결과는 작성 노드에서 확인합니다.

학교 모델을 사용할 때는 `.env`에 연결 정보를 설정하고 아래 명령을 실행하세요.

```powershell
npm.cmd run step -- --input examples/step/compare-evidence.json --cite-input trial_a --cite-input trial_b --require-citation summary=trial_a --require-citation summary=trial_b --repair-citations --max-model-calls 2
```

## v0.41 긴 자료에서 근거 구간을 골라 실행하기

긴 시험 기록에서 최종 측정값만 필요한 경우, 호스트가 검색어나 원문 범위를 지정할 수 있습니다. Agent는 해당 입력에서 선택한 부분만 모델에 전달합니다. 모델이 제시한 인용은 전달한 구간 안에서 검증하고, 위치는 처음 받은 텍스트 또는 파일 발췌문을 기준으로 돌려줍니다. 파일 입력은 호스트가 제공한 `excerpt`를 사용합니다.

Node.js 24에서 ZIP을 풀고 `agent-ai` 폴더에서 실행하세요. 아래 명령은 API 키 없이 동작합니다.

```powershell
npm.cmd ci --include=dev
npm.cmd run step -- --input examples/step/citation.json --passages examples/step/passages.json --cite-input notes --inspect-context
npm.cmd run evaluate:passages -- --demo
```

미리보기의 `status: "ready"`는 입력 연결, 발췌, 인용할 포트, 사용자 메시지 크기 검사가 통과했다는 뜻입니다. `metadata.contextSelection.inputs`에서 원본 포트·파일 ID, 원문 길이, 선택한 구간과 SHA-256을 확인할 수 있습니다. 본문은 미리보기 결과에서 제외합니다. `userMessageLength`는 작업 지시와 다른 입력까지 포함해 실제 직렬화한 사용자 메시지의 UTF-16 길이입니다. 공급자 설정과 응답·도구 실행은 실제 실행 시 검사합니다. 실제 모델을 호출하려면 `.env`를 설정하고 첫 실행 명령에서 `--inspect-context`를 빼세요.

### Runtime에서 사용할 옵션

```ts
import {inspectWorkStepContext,executeWorkStep,type ContextOptions} from './src/index.js';

const options: ContextOptions = {
  passages: [{port:'notes',mode:'terms',terms:['최종 확정 측정'],radius:40}],
  citeInputs: ['notes'],
};
const preview = inspectWorkStepContext(step, options);
if (preview.status === 'ready') {
  const result = await executeWorkStep(step, options);
  // result.citations의 start와 end로 호스트가 가진 원문을 다시 선택할 수 있습니다.
}
```

| 호스트가 지정하는 값 | 동작 |
|---|---|
| `mode: "terms"` | 포트당 최대 16개 검색어를 대소문자·공백 그대로 대조합니다. 각 검색어의 모든 일치 위치에서 앞뒤로 `radius`만큼 가져옵니다. 기본 100, 최대 500입니다. 하나라도 없으면 `PASSAGE_NOT_FOUND`, 전체 일치가 256건을 넘으면 `CONTEXT_LIMIT`을 반환합니다. |
| `mode: "ranges"` | 예를 들어 `{"port":"notes","mode":"ranges","ranges":[{"start":9,"end":26}]}`은 9번부터 26번 직전까지 선택합니다. 겹치거나 맞닿는 구간은 합칩니다. 범위가 원문을 벗어나거나 이모지의 서로게이트 쌍을 자르면 `INVALID_PASSAGE_SELECTION`입니다. |
| `expectedSha256` | 같은 선택 항목에 미리보기의 `sourceSha256`을 넣으면 실행할 원문 버전을 고정합니다. 줄바꿈을 포함한 원문 전체의 UTF-8 바이트를 SHA-256으로 계산합니다. 발췌 밖의 한 글자라도 바뀌면 모델을 호출하기 전에 `SOURCE_VERSION_MISMATCH`를 반환합니다. |

- 원문은 입력당 최대 256,000 UTF-16 단위입니다. 실제 사용자 메시지는 10,000 단위가 한도입니다. 발췌 설정을 지정하지 않은 포트는 기존 형식으로 전달하며 전체 크기가 넘으면 `CONTEXT_LIMIT`입니다. 긴 입력 파일을 받는 단일 Step CLI는 `--passages` 지정 시 최대 2 MB의 JSON을 읽습니다.
- 인용은 선택된 한 구간 안에서 유일하게 일치해야 합니다. 구간을 건너뛴 인용이나 보이는 두 위치에서 반복된 구절은 `INVALID_CITATION`입니다. 보이지 않는 원문에 같은 문장이 있어도 선택된 위치를 원본에 정확히 연결합니다.
- 저장된 계획은 `inspectDraftStepContext(record,nodeId,sources,options)`로 미리보고 `executeDraftStep`으로 실행합니다. `reviseDraftStep`의 발췌 옵션은 **작성 단계의 수신 포트**를 기준으로 합니다. 이전 원고 중 일부만 검토했다면 수정 요청의 `revision.reviewedOutputs`에도 그 부분만 전달합니다. 기존 검토 피드백 형식도 읽을 수 있습니다. 각 단계에 별도로 연결한 입력과 검토 의견은 해당 단계의 데이터로 전달됩니다.

### 긴 시험 기록 평가

`evaluate:passages -- --demo`는 약 44,000 UTF-16 단위의 시험 기록을 사용합니다. 모의 공급자는 실제 요청 본문에서 전달된 발췌문을 읽습니다. 검색어로 최종 12분을 찾는 사례와 좌표로 정정값 19분을 찾는 사례는 **수치와 인용문 전체의 원본 위치**가 모두 맞아야 통과합니다. 최종 기록이 빠진 사례는 모델 호출 0회와 `PASSAGE_NOT_FOUND`를 확인합니다. 결과 JSON에는 사례별 판정, 호출 수, 원본 길이, 발췌 범위가 들어갑니다.

학교 모델로 같은 평가를 실행하려면 `.env`에 제공자 설정을 넣고 아래 명령을 사용하세요. `--case`를 생략하면 세 사례를 실행하며, 모델에 보낼 사례는 두 건입니다.

```powershell
npm.cmd run evaluate:passages -- --live --case final_terms
```

## v0.40 원문 인용 검사

단계별로 출처로 사용할 입력 포트를 지정하면 모델이 제출한 인용문을 그 입력과 대조합니다. 예를 들어 파일 발췌문의 “A안의 처리 시간은 12분이다.”를 그대로 인용하면 파일 ID와 해당 구절의 위치를 받습니다. 숫자를 21분으로 바꾼 인용은 실패합니다.

Node.js 24에서 ZIP을 새 폴더에 풀고 `agent-ai` 폴더에서 실행하세요.

```powershell
npm.cmd ci --include=dev
npm.cmd run citation:demo
```

고정 응답 데모의 `original.citations[0]`에는 `artifactId: "trial-01"`과 `start: 9, end: 26`이 들어갑니다. 위치는 전달된 텍스트 또는 파일 **발췌문 안에서** 0부터 세는 UTF-16 인덱스입니다. 시작 위치를 포함하고 끝 위치를 제외합니다. JavaScript에서 `excerpt.slice(start, end)`로 인용문을 다시 얻을 수 있습니다. `altered.error.code`는 `INVALID_CITATION`입니다.

**Runtime 연결**에서는 각 호출의 `deps.citeInputs`에 인용을 허용할 입력 포트명을 지정합니다. 예를 들어 `executeWorkStep(step, {citeInputs: ['notes']})`로 호출합니다. 저장된 계획의 `executeDraftStep`과 `reviseDraftStep`에도 같은 옵션을 사용할 수 있습니다. 각 단계에 실제로 바인딩된 **수신 포트명**을 사용하세요. 수정 호출에서는 작성 단계의 포트명을 지정합니다. 검토 결과와 수정본 각각에서 인용을 확인하려면 각 호출에 옵션을 전달합니다.

- 지원 자료는 텍스트 입력과 발췌문이 있는 파일 입력입니다. 호스트는 문서 읽기와 발췌문 준비를 담당합니다. 포트 선택이 비었거나 중복됐거나, 해당 자료가 없으면 모델 호출 전에 `EVIDENCE_UNAVAILABLE`을 반환합니다.
- 인용 모드에서 모델은 `result`에 기존 응답을 담고 `citations`에 `inputPort`, `outputPort`, `quote`를 제공합니다. 값이 있는 출력 포트마다 하나 이상의 인용이 필요합니다. 문자열은 대소문자·공백·줄바꿈까지 대조합니다. 같은 구절이 한 입력 안에 반복되면 앞뒤가 포함된 고유한 구절이 필요합니다.
- 성공하면 단계 결과 최상위의 `citations`에서 출력별 인용, 수신 포트, 실제 원본 노드·포트, 파일 ID(해당 시), 위치를 확인할 수 있습니다. 형식은 맞아도 원문·위치·포트 연결이 유효하지 않으면 `INVALID_CITATION`을 반환합니다. 응답 자체가 계약과 다르면 기존 `INVALID_OUTPUT`입니다.
- 이 검사는 **인용문이 출처에 존재하는지** 확인합니다. 인용문이 주장을 논리적으로 뒷받침하는지, 수치 해석과 결론이 적절한지는 최종 검토에서 판단할 사항입니다.

실제 모델로 실행할 때는 `.env`를 설정하고 아래 명령을 사용합니다. 허용할 포트가 여러 개면 `--cite-input`을 반복합니다.

```powershell
npm.cmd run step -- --input examples/step/citation.json --cite-input notes
```

## v0.39 검토·수정 품질 평가

고정된 계획에서 서로 다른 세 초안의 최초 검토, 한 번의 수정, 재검토를 평가합니다. Node.js 24로 압축을 푼 `agent-ai` 폴더에서 실행하세요.

```powershell
npm.cmd ci --include=dev
npm.cmd run evaluate:revision -- --demo
```

| 사례 ID | 최초 원고 | 예상 판정 |
|---|---|---|
| `correct` | 성공률 기준을 충족한 두 안의 처리 시간이 12분과 18분임을 옮기고 A를 추천 | 통과 |
| `wrong_number` | A의 처리 시간을 12분에서 21분으로 잘못 옮김 | 수정 요청 |
| `unsupported_choice` | 성공률을 측정하지 않았는데 시간만 보고 A를 추천 | 수정 요청 |

데모는 고정 응답으로 검사 경로를 재현합니다. 학교 모델로 측정하려면 `.env`에 FactChat 설정을 넣고 아래 명령을 실행하세요. `--case`를 생략하면 세 사례 모두 평가합니다. 최초 검토가 수정을 요구하면 한 번 수정한 뒤 재검토하므로 사례당 모델 호출은 최대 3회입니다.

```powershell
npm.cmd run evaluate:revision -- --live --case wrong_number
```

- 결과는 `.local/revision-evaluations/평가ID/`에 사례별로 갱신됩니다. `summary.md`에는 최초 오승인·불필요한 수정 요청·수정본과 최종본의 불일치 필드가 표시됩니다. `report.json`에는 고정 계획, 원문·초안·기준값, 단계별 응답·검토 사유·모델 메타데이터가 들어갑니다.
- 자동 통과 조건은 최초 판정 일치, 수정 시 두 처리 시간과 추천 코드가 기준값과 일치, 최종 통과 및 최종 세 필드 일치입니다. 수치나 코드가 일치해도 추천 이유가 적절한지는 원문과 대조해 사람이 평가합니다. 고정 사례 세 건의 결과만으로 일반적인 모델 성능을 추정하기는 어렵습니다.
- 최초 판정 전에 실패한 사례는 판정 일치율의 분모에서 빠집니다. 이후 단계의 실행 오류와 취소는 별도 상태로 기록됩니다. 종료 코드는 전체 자동 통과 0, 평가 불일치 또는 실행 오류 1, 사용자 취소 130입니다.

## 검토 사유를 반영해 원고 수정하기

v0.38에서는 최종 검토가 `needs_review`를 반환하면 `reviseDraftStep(record, sources, reviewResult, deps)`로 작성 단계 한 개를 다시 실행할 수 있습니다. Node.js 24에서 압축을 풀고 `agent-ai` 폴더에서 다음 데모를 실행하세요.

```powershell
npm.cmd ci --include=dev
npm.cmd run revision:demo
```

데모는 고정 응답으로 근거 없는 추천을 지적하고, 추천을 유보하도록 원고를 고친 뒤 다시 검토합니다. `first.status`는 `needs_review`, `revision.status`는 `revised`, `final.status`는 `completed`가 됩니다.

**Runtime 연동 예시**에서 `reviewId`는 계획의 최종 검토 노드 ID이고 `sources`는 호스트가 보관한 노드별 출력입니다. 이 예시는 수정 한 번만 시도합니다.

```ts
import {executeDraftStep, reviseDraftStep} from 'agent-ai-execution';

const review = await executeDraftStep(record, reviewId, sources, deps);
if (review.status === 'needs_review') {
  const revision = await reviseDraftStep(record, sources, review, deps);
  if (revision.status === 'revised') {
    const updated = {...sources, [revision.nodeId]: revision.outputs};
    const checked = await executeDraftStep(record, revision.reviewNodeId, updated, deps);
    // checked.status와 함께 이번 시도와 재검토 결과를 호스트에 보관합니다.
  }
}
```

- 수정 함수는 최종 검토 직전의 작성 단계를 Edge로 찾습니다. 작성자의 최신 연결 입력, 검토 당시 작성자가 전달한 원고, 검토 사유를 모델에 제공합니다. 작성 단계의 출력 포트와 도구 조건을 다시 검사합니다.
- `revised`는 새 원고가 작성 단계의 출력 계약을 통과한 상태입니다. 호스트가 새 원고로 최종 검토를 다시 호출하고, 그 결과로 완료 여부를 결정합니다. 재검토가 다시 수정을 요구하면 호스트가 남은 수정 횟수에 따라 진행합니다.
- `needs_review.revision`은 검토에 사용한 계획·검토 입력·사유를 대조할 때 쓰는 정보입니다. v0.38 결과를 보관해 그대로 넘기세요. 검토에 쓰인 값이 변경되면 `STALE_REVIEW`로 돌아오고, 수정 요청의 형식이 잘못되면 `INVALID_REVIEW`로 돌아옵니다. v0.35의 계획과 v0.37의 입력 자료도 사용할 수 있습니다. v0.37에서 저장한 검토 결과는 v0.38로 최종 검토를 한 번 실행해 갱신하세요.
- 라이브 CLI에서는 검토 결과 JSON 파일을 `--feedback`으로 넘깁니다. 이 파일에는 `needs_review` 응답 전체를 JSON으로 저장하세요. 실제 단계 ID가 `review`인 계획의 PowerShell 예시는 다음과 같습니다.

```powershell
npm.cmd run --silent draft-step -- --record record.json --node review --sources sources.json | Set-Content -Encoding utf8 review.json
npm.cmd run --silent draft-step -- --record record.json --sources sources.json --feedback review.json
```

첫 명령의 종료 코드 2는 수정 요청을 뜻합니다. 두 번째 명령이 `revised`를 출력하면 `nodeId`에 해당하는 원고를 `outputs`로 갱신한 입력 파일을 사용해 `reviewNodeId`의 검토를 다시 실행하세요.

## v0.35 계획에서 한 단계 실행하기

호스트는 `executeDraftStep(record, nodeId, sources, deps)`에 생성기의 `record.json`, 실행할 Work Step의 ID, 원본 노드별 출력을 전달합니다. 어댑터가 저장된 request와 response를 함께 재검증하고, 선택한 단계로 들어오는 Edge를 따라 원본 포트를 입력 포트에 연결합니다. 호출 한 번으로 한 단계가 실행됩니다.

Node.js 24에서 ZIP을 새 폴더에 풀고, 안쪽 `agent-ai` 폴더에서 아래 명령을 실행하세요. 데모는 고정 응답으로 비교 계획을 생성한 뒤 그 계획의 `summarize` 단계 한 개를 실행합니다.

```powershell
npm.cmd ci --include=dev
npm.cmd run draft-step:demo
```

실제 학교 모델을 사용하려면 아래 ‘학교 모델 연결’에 따라 `.env`를 설정합니다. 다음 명령은 위 데모와 같은 구조의 **저장된 계획**을 실행하는 예시입니다. `record.json` 경로와 단계 ID는 자신의 계획에 맞게 바꾸세요. 입력 예제는 `examples/step/draft-sources.json`에 있습니다.

```powershell
npm.cmd run draft-step -- --record "C:/plans/record.json" --node summarize --sources examples/step/draft-sources.json
```

`sources`의 첫 번째 키는 원본 노드 ID, 두 번째 키는 그 노드의 출력 포트명입니다. 예를 들어 `input.proposals → summarize.data`라는 Edge가 있으면 호스트는 `sources.input.proposals`에 원문을 넣고, 모델은 이를 `data` 입력으로 받습니다. 다른 단계의 자료는 Context에서 제외합니다. 기존 task 명령의 `execution_input_mode=request` 계획은 `user_request` 포트에 저장된 최초 요청을 자동 전달합니다.

| 반환 상태 | 호스트에서 사용할 값 |
|---|---|
| `completed` | `outputs`에 선언된 포트별 결과가 들어옵니다. 다음 단계를 호출할 때 이 값을 `sources[방금 완료한 노드 ID]`에 배치합니다. |
| `needs_review` | 최종 검토가 수정을 요구한 상태입니다. `issues`와 `draftOutputs`를 검토 화면으로 전달합니다. CLI 종료 코드는 2입니다. |
| `failed` | `error.code`로 실패 원인을 구분합니다. 예를 들어 `MISSING_INPUT`은 원본 값 누락, `INVALID_INPUT`은 자료형·원본 요청 불일치입니다. |
| `cancelled` | 호출자가 전달한 AbortSignal로 중단됐습니다. CLI 종료 코드는 130입니다. |

**지원 범위.** 생성기 v0.1 스키마의 순차 draft 기록을 받습니다. 입력은 텍스트, 객체, 표, 파일 참조이며 출력은 텍스트, 객체, 표입니다. 객체와 표는 받는 포트가 선언한 필드만 모델에 전달합니다. 포트의 자료형과 필수 여부, 요청 정책, 사용자 요구사항, 선택한 Guidance와 완료 기준을 반영합니다. 필수 도구 `text_stats`를 쓰는 계획은 호스트의 `allowedTools` 또는 CLI의 `--allow-text-stats`가 필요하고, 실제 도구 성공 기록을 검사합니다. 파일 생성이나 미해결 사람·도구 선행 작업은 호스트가 처리할 대상으로 반환합니다.

## 독립 Step 도구 데모

Node.js 24에서 압축을 풀고 `agent-ai` 폴더에서 실행하세요.

```powershell
npm.cmd ci --include=dev
npm.cmd run step:demo
```

예제 입력은 `examples/step/text-stats.json`입니다. 데모는 모의 FactChat 응답을 두 번 사용하고 등록된 `text_stats`를 실제로 호출합니다. “안녕 세상”은 공백을 포함해 유니코드 코드 포인트 5개, 단어 2개입니다. 결과 JSON의 `outputs.stats`에서 두 값을 확인할 수 있습니다.

## 팀 Runtime에서 호출하기

TypeScript 진입점은 `src/index.ts`입니다. 같은 프로젝트의 소스에서 상대 경로로 가져오거나, Node.js 24와 tsx를 쓰는 호스트 프로젝트에 이 폴더를 로컬 패키지로 설치해서 다음과 같이 호출할 수 있습니다.

```ts
import {executeWorkStep, type WorkStepRequest} from 'agent-ai-execution';

const step: WorkStepRequest = {
  stepId: 'draft_summary',
  prompt: '회의록에서 확정한 결정을 한 문단으로 정리해 줘.',
  execution: 'Auto',
  inputs: [{
    port: 'minutes', type: 'text',
    source: {node: 'input', port: 'meeting_notes'},
    value: '첫 데모는 사용자 인터뷰 결과 세 건으로 진행하기로 했다.'
  }],
  outputs: [{name: 'summary', type: 'text'}],
};

const result = await executeWorkStep(step, {signal: new AbortController().signal});
if (result.status === 'completed') console.log(result.outputs.summary);
else console.error(result.error.code, result.error.message);
```

호스트가 연결 관계와 필수 입력을 확인하고, 실행할 노드에 들어오는 Edge의 값만 `inputs`에 넣습니다. 모듈은 전달된 포트 배열로 Context를 만들며, 중복 포트와 선언되지 않은 요청 필드를 거부합니다. `source`는 호스트가 확정한 출처입니다.

| 설정 | 실행 규칙 |
|---|---|
| `execution` | 기본값은 `Auto`입니다. 역할이나 사용 가능한 도구가 있으면 Agent, 그 외에는 Model로 실행합니다. Model은 한 번 호출하며, Agent는 도구가 선택되면 최대 4회 모델 호출과 최대 8회 도구 처리 한도를 사용합니다. |
| `provider`, `model` | 명시한 값이 우선입니다. 생략 시 `WORKFLOW_PROVIDER`(기본 openai)와 해당 공급자의 `*_MODEL`을 사용합니다. |
| `agent` | 선택 항목입니다. `planner`, `writer`, `reviewer` 역할을 사용할 수 있습니다. |
| `tools` | 기본값 `Auto`는 호스트가 `allowedTools`로 허용한 도구를 사용 대상으로 둡니다. 도구를 끄려면 빈 배열을 지정하세요. 등록된 도구는 메모리 안에서 계산하는 `text_stats`입니다. |
| `guidance` | 수동 선택입니다. `{id:"decision-tradeoffs",version:"1",stage:"compare"}`처럼 지정하면 해당 단계의 절차만 전달합니다. `scope`, `compare`, `recommend`, `review` 중에서 선택하세요. 팀 검토 전 패턴입니다. |
| `inputs` | 텍스트, HTTP(S) URL, JSON, 파일 참조를 받습니다. 파일은 `{artifactId, excerpt?}`로 전달하며 실제 본문이 필요할 때 호스트가 허용된 발췌문을 제공합니다. URL은 문자열 자료로 처리합니다. |
| `outputs` | 이름을 지정한 텍스트·HTTP(S) URL·구조화 객체를 반환합니다. 구조화 객체는 선언한 문자열·숫자·불리언 필드를 모두 포함해야 합니다. 초과 키나 잘못된 타입은 `INVALID_OUTPUT`입니다. |

도구 없는 경로는 공급자에게 응답 Schema를 보냅니다. 도구 루프에서는 최종 응답 형식을 Prompt에 전달합니다. 두 경로 모두 같은 로컬 Schema로 최종 값을 검사합니다. 입력을 포함한 사용자 메시지 한도는 UTF-16 기준 10,000단위입니다.

`metadata`는 공급자·모델·실행 방식, 모델 요청 수, 도구 처리 결과, 토큰 사용량을 담습니다. 한 번이라도 사용량을 받지 못하면 합계를 `null`로 반환합니다. 실패·취소는 `outputs` 없이 오류 코드와 메타데이터를 반환합니다. 라이브러리 함수는 실행 기록을 디스크에 저장하지 않습니다. 전체 Workflow의 실행 순서·재시도·저장 및 시스템 자원 접근 승인은 호스트가 담당합니다.

## 학교 모델 연결

`.env.example`을 참고해 개인 `.env`에 FactChat 키와 모델 ID를 설정합니다. 학교 모델 목록과 단일 Step은 다음 명령으로 실행합니다. 라이브 호출에는 학교 계정 사용량이 발생할 수 있습니다.

```powershell
npm.cmd run models
npm.cmd run step -- --input examples/step/text-stats.json --allow-text-stats
```

FactChat을 통해 OpenAI·Gemini·Claude 계열을 선택할 수 있고, 본사 직접 연결은 OpenAI·Gemini를 지원합니다. 계정별 모델의 도구 및 응답 Schema 지원 범위는 달라질 수 있습니다.

## 계획과 평가

`npm.cmd run generate:demo`는 고정 응답으로 순차 계획 생성을 확인합니다. `npm.cmd run evaluate:pattern -- --demo`는 세 사례의 기본 계획과 패턴 계획을 비교합니다. 평가 결과는 `.local/pattern-evaluations/`에 저장되며, 계획 생성·평가 CLI 기록에는 평가 요청과 응답이 포함됩니다. 저장된 계획의 단계는 위의 `executeDraftStep`을 사용합니다.

타입 검사는 `npm.cmd run check`, 이 패키지의 전체 테스트는 `npm.cmd test`로 실행합니다. 테스트는 모의 HTTP로 전송 형식, 토큰 사용량, 취소와 검증 실패를 확인합니다.

# Agent / AI Execution v0.46.8

Agent Workspace Runtime이 **Work Step 하나**를 실행할 때 호출하는 TypeScript 모듈입니다. 호스트가 단계의 Prompt, 직접 연결된 입력, 출력 포트와 허용 도구를 넘기면 이 모듈이 Context 구성, 모델 호출, 도구 왕복, 출력·인용 검증을 수행합니다. 버전별 상세 안내는 [CHANGELOG.md](CHANGELOG.md)에 있습니다.

```powershell
npm.cmd ci --include=dev
npm.cmd test
npm.cmd run step:demo
npm.cmd run citation-repair:demo
```

## 호출하기

```ts
import {executeWorkStep, mockTransport} from 'agent-ai-execution';

const result = await executeWorkStep(step, {
  env, transport: mockTransport([{text: '{"summary":"요약"}'}]),  // 실제 실행에서는 생략(fetch)
  allowedTools: ['text_stats', 'web_search'], webSearch, toolPolicy: {web_search: 'ASK'},
  citeInputs: ['notes'], maxModelCalls: 3, providerRetry: {maxRetries: 2},
});
switch (result.status) {
  case 'completed': /* result.outputs, result.citations */ break;
  case 'needs_input': /* result.questions → 사용자 답변 후 다시 실행 */ break;
  case 'needs_approval': /* result.approval → 승인 후 approvedTools에 넣어 다시 실행 */ break;
  default: /* 'failed' | 'cancelled': result.error.code, result.error.provider */
}
```

## 구성 요소

| 모듈 | 내용 |
|---|---|
| `step/execute.ts` | 단계 실행기. 종료 유형: 완료·입력 필요·승인 필요·실패·취소 |
| `step/context-budget.ts` | 토큰 예산(창 − 시스템 − 도구·스키마 − 출력 예약 − 여유)과 ContextManifest. `<PREFIX>_CONTEXT_TOKENS`로 창 크기 지정 |
| `step/passages.ts`, `step/citations.ts`, `step/citation-repair.ts` | 긴 자료 발췌, 인용 검증, 인용 교정 |
| `providers/*` | OpenAI·Gemini·FactChat·Anthropic(공식 SDK) 어댑터, `ProviderError` 정규화, `retryingTransport`, `mockTransport` |
| `tools/registry.ts` | 도구 정의(위험도·변경 여부·실행 위치)와 정책. LOW는 자동, MEDIUM·HIGH는 승인 |
| `generator/pattern.ts` | Guidance Registry: `registerGuidance`, `findGuidance`, `latestGuidance` |
| `prompts/registry.ts` | 프롬프트 ID·버전. 실행 기록 `metadata.prompts`에 지문과 함께 남습니다 |

## Claude direct

`AI_BACKEND=direct`에서 `provider: 'claude'`는 Anthropic 공식 SDK(`@anthropic-ai/sdk`)로 Messages API를 호출합니다. 키는 `CLAUDE_API_KEY` 또는 `ANTHROPIC_API_KEY`, 모델은 `CLAUDE_MODEL`(예: `claude-opus-5-5`)입니다. SDK 자체 재시도는 끄고 이 모듈의 공통 재시도를 씁니다. `claude-opus-5-5` 등 서버 측 fallback을 지원하는 모델에서는 안전 거절 시 같은 호출 안에서 대체 모델로 다시 실행하도록 `fallbacks: "default"`를 함께 보냅니다. 스트리밍(`onDelta`)은 아직 지원하지 않습니다.

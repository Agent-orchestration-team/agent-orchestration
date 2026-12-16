import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorkflowSchema } from '../src/workflow/schema.js';
import { StepMetadataSchema } from '../src/workflow/step-metadata.js';
import { workflowExecutor } from '../src/workflow/executors.js';
import { formatReport, runWorkflowAgent } from '../src/workflow-agent/agent.js';

// The reranked excerpt (agent-ai excerpt-rerank.ts) must not change the run record, whose schema is the app contract:
// how the excerpt was ranked goes to the step result and the agent report only.
const HUB = { AI_BACKEND: 'hub', HUB_API_KEY: 'k', HUB_MODEL: 'm', AGENT_MAX_INPUT_CHARS: '10000', AGENT_WEB_SEARCH: 'off' };
const line = (n: number) => n === 250 ? '제250조(휴대용 전산기기의 회수) 휴대용 컴퓨터를 빌려 간 구성원은 열나흘이 지나기 전까지 돌려놓아야 한다.'
  : `제${n}조(회의실 예약) 회의실은 최대 ${2 + n % 3}주 앞까지 예약할 수 있고, 예약 후 ${10 + n % 3 * 5}분 안에 입실하지 않으면 취소된다.`;
const DOC = Array.from({ length: 300 }, (_, i) => line(i + 1)).join('\n');
// The long document comes from an earlier step (a goal is at most 5,000 characters).
const workflow = WorkflowSchema.parse({ schemaVersion: 1, id: 'rerank', name: 'rerank', steps: [
  { id: 'collect', provider: 'openai', workStep: { prompt: '규정집 원문을 옮긴다.', execution: 'Model', tools: [],
    bindings: [{ port: 'request', from: 'goal' }], outputs: [{ name: 'rulebook', type: 'text' }] } },
  { id: 'find', provider: 'openai', workStep: { prompt: '규정집에서 노트북을 대여했을 때 반납 기한이 며칠인지 찾아 적는다.', execution: 'Model', tools: [],
    bindings: [{ port: 'rulebook', from: 'step', stepId: 'collect', outputPort: 'rulebook' }], outputs: [{ name: 'answer', type: 'text' }] } },
] });
function transport(status = 200) {
  const seen: string[] = [];
  const fn = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    if (url.endsWith('/rerank')) return status !== 200 ? new Response('no', { status })
      : Response.json({ results: body.documents.map((d: string, index: number) => ({ index, relevance_score: d.includes('열나흘') ? 0.9 : 0.01 })) });
    const user = String(body.messages[1].content);
    const wantsBook = JSON.parse(user).outputs[0].name === 'rulebook';
    if (!wantsBook) seen.push(user);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(wantsBook ? { rulebook: DOC } : { answer: '14일' }) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }) as unknown as typeof fetch;
  return { fn, seen };
}

test('리랭커로 고른 발췌: 실행 기록 메타데이터는 계약 스키마 그대로이고, 순위 방식은 단계 결과와 에이전트 시도 기록에만 남는다', async () => {
  const t = transport();
  const out = await workflowExecutor('live', { env: HUB, transport: t.fn })({ step: workflow.steps[1]!, goal: '규정 확인',
    previous: [{ stepId: 'collect', output: DOC, outputs: { rulebook: DOC }, outputTypes: new Map([['rulebook', 'text' as const]]) }] });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.excerptRanking?.method, 'bm25+rerank');
  assert.equal('excerptRanking' in (out.metadata ?? {}), false);
  assert.equal(StepMetadataSchema.safeParse(out.metadata).success, true);
  assert.ok(t.seen[0]!.includes('열나흘'));
  const report = await runWorkflowAgent(workflow, '규정 확인', workflowExecutor('live', { env: HUB, transport: transport().fn }));
  assert.equal(report.outcome, 'completed', JSON.stringify(report.steps.map(x => [x.id, x.status, x.error, x.errorCode])));
  assert.equal(report.steps[1]!.attemptLog[0]!.excerptRanking?.method, 'bm25+rerank');
  assert.doesNotMatch(formatReport(report), /리랭커를 쓰지 못해/);
});

test('리랭커가 실패하면 보고서 화면에 단어 겹침으로만 골랐다고 알린다', async () => {
  const report = await runWorkflowAgent(workflow, '규정 확인', workflowExecutor('live', { env: HUB, transport: transport(503).fn }));
  assert.equal(report.outcome, 'completed');
  assert.match(formatReport(report), /발췌: 리랭커를 쓰지 못해 단어 겹침으로만 골랐습니다\(HTTP 503\)\./);
});

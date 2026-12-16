import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WorkflowSchema } from '../src/workflow/schema.js';
import { workflowExecutor } from '../src/workflow/executors.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';

const FACTCHAT = { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'fk', OPENAI_MODEL: 'gpt-x', AGENT_WEB_SEARCH: 'off' };
const workflow = () => WorkflowSchema.parse({ schemaVersion: 1, id: 'long', name: 'long', steps: [
  { id: 'collect', provider: 'openai', workStep: { prompt: '자료를 모아 표로 정리', execution: 'Model', tools: [],
    bindings: [{ port: 'goal', from: 'goal' }], outputs: [{ name: 'table', type: 'text' }] } },
  { id: 'review', provider: 'openai', workStep: { prompt: '표를 검토', execution: 'Model', tools: [],
    bindings: [{ port: 'table', from: 'step', stepId: 'collect', outputPort: 'table' }], outputs: [{ name: 'reviewed', type: 'text' }] } },
] });

// 검색이 붙은 조사 결과처럼 10,000자를 넘는 앞 단계 결과(약 19,000자, 마지막 행이 끝에 있음).
const TABLE = Array.from({ length: 300 }, (_, i) => `| 통신사${i} | 요금제${i} | ${50_000 + i}원 | https://example.com/p/${i} |`).join('\n') + '\n| 마지막 | 끝행 | 99,999원 | https://example.com/last |';

function transport(seen: string[]) {
  return (async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const user = String(body.messages.find((m: { role: string }) => m.role === 'user')?.content ?? '');
    seen.push(user);
    const parsed = JSON.parse(user);
    const name = parsed.outputs[0].name;
    return Response.json({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ [name]: name === 'table' ? TABLE : '검토 완료' }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } });
  }) as unknown as typeof fetch;
}

test('런타임 단계는 10,000자를 넘는 앞 단계 결과를 발췌 없이 통째로 넘긴다(모델 문맥 크기 기준 한도)', async () => {
  assert.ok(TABLE.length > 10_000);
  const seen: string[] = [];
  const report = await runWorkflowAgent(workflow(), '요금제 비교', workflowExecutor('live', { env: FACTCHAT, transport: transport(seen) }));
  assert.equal(report.outcome, 'completed', JSON.stringify(report.steps.map(s => [s.id, s.status, s.error])));
  const review = report.steps.find(s => s.id === 'review')!;
  assert.equal(review.attemptLog[0]!.excerpted, undefined);
  assert.ok(seen[1]!.includes('| 마지막 | 끝행 | 99,999원 |'));
});

test('AGENT_MAX_INPUT_CHARS로 한도를 낮추면 긴 결과는 발췌되고 기록에 남는다', async () => {
  const seen: string[] = [];
  const env = { ...FACTCHAT, AGENT_MAX_INPUT_CHARS: '10000' };
  const report = await runWorkflowAgent(workflow(), '요금제 비교', workflowExecutor('live', { env, transport: transport(seen) }));
  const review = report.steps.find(s => s.id === 'review')!;
  assert.equal(review.status, 'Completed', review.error);
  const cut = review.attemptLog[0]!.excerpted!;
  assert.equal(cut[0]!.port, 'table');
  assert.ok(cut[0]!.selectedLength < cut[0]!.sourceLength && cut[0]!.sourceLength === TABLE.length);
  assert.ok(seen[1]!.length <= 10_000);
});

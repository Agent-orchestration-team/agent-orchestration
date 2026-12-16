import assert from 'node:assert/strict';
import test from 'node:test';
import { convertAgentConfig } from '../src/workflow-agent/agent-config.js';
import { runWorkflowAgent } from '../src/workflow-agent/agent.js';
import { WorkflowSchema, type StepOutput } from '../src/workflow/schema.js';

test('agent_config 제안을 에이전트 옵션으로 바꾼다', () => {
  assert.deepEqual(convertAgentConfig({}), { options: {} });
  const c = convertAgentConfig({ max_repairs: 1, run_policy: { concurrency: 2 }, limits: { model_calls: 10, tokens: 5000, duration_ms: 60000 }, model_review: { enabled: true, scope: 'final', max_calls: 4 } });
  assert.deepEqual(c, { options: { maxRepairs: 1, concurrency: 2, maxModelCalls: 10, maxTokens: 5000, maxDurationMs: 60000 }, llmReview: { scope: 'final', maxCalls: 4 } });
  assert.deepEqual(convertAgentConfig({ model_review: { enabled: false } }), { options: {} });
});

test('agent_config: 알 수 없는 항목·범위 밖 값·모순은 오류로 막는다', () => {
  assert.throws(() => convertAgentConfig({ max_repair: 1 }), /max_repair는 알 수 없는 항목/);
  assert.throws(() => convertAgentConfig({ max_repairs: 4 }), /max_repairs는 0~3/);
  assert.throws(() => convertAgentConfig({ run_policy: { concurrency: 9 } }), /concurrency는 1~4/);
  assert.throws(() => convertAgentConfig({ limits: { tokens: 1.5 } }), /limits.tokens/);
  assert.throws(() => convertAgentConfig({ model_review: { enabled: false, scope: 'all' } }), /enabled가 false/);
  assert.throws(() => convertAgentConfig({ model_review: { enabled: 'yes' } }), /true\/false/);
  assert.throws(() => convertAgentConfig([]), /객체/);
});

test('이벤트 attemptId와 보고서 proposalVersion', async () => {
  const wf = WorkflowSchema.parse({ schemaVersion: 1, id: 'wf-a', name: 'a', steps: [{ id: 's1', provider: 'openai', workStep: { prompt: 'x', outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'g', from: 'goal' }] } }] });
  const ok = (): StepOutput => ({ ok: true, text: '결과를 정리한 내용입니다.', outputs: { out: '결과를 정리한 내용입니다.' }, metadata: { provider: 'openai', model: 'm', execution: 'Model', modelCalls: 1, toolCalls: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  const r = await runWorkflowAgent(wf, '목표', async () => ok(), {});
  const att = r.trace.find(e => e.type === 'step.attempt')!;
  assert.equal(att.attemptId, `${r.agentRunId}:s1:1`);
  assert.equal(r.trace.find(e => e.type === 'run.start')!.attemptId, undefined);
  assert.equal(r.proposalVersion, undefined);
});

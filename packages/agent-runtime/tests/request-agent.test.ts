import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentSettings, printAgentResult, runRequestWithAgent } from '../src/workflow-agent/request-run.js';
import { WorkflowSchema, type StepExecutor, type StepOutput } from '../src/workflow/schema.js';

const meta = { provider: 'openai' as const, model: 'm', execution: 'Model' as const, modelCalls: 1, toolCalls: [], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } };
const ok = (text: string): StepOutput => ({ ok: true, text, outputs: { out: text }, metadata: meta });
const plan = WorkflowSchema.parse({ schemaVersion: 1, id: 'request', name: '요청', steps: [
  { id: 'draft', provider: 'openai', workStep: { prompt: '초안', bindings: [{ port: 'goal_in', from: 'goal' }], outputs: [{ name: 'out', type: 'text' }] } },
  { id: 'final', provider: 'openai', workStep: { prompt: '최종', bindings: [{ port: 'draft_in', from: 'step', stepId: 'draft', outputPort: 'out' }], outputs: [{ name: 'out', type: 'text' }] } },
] });
const outputs = [{ stepId: 'final', outputPort: 'out' }];
const run = (executor: StepExecutor, extra: Partial<Parameters<typeof runRequestWithAgent>[0]> = {}) =>
  runRequestWithAgent({ workflow: plan, goal: '목표 문장입니다. 충분히 길게 씁니다.', outputs, executor, env: {}, demo: true,
    workflowPath: join(mkdtempSync(join(tmpdir(), 'ra-')), 'workflow.json'), ...extra });

test('완료하면 출력 노드의 값을 모으고 보고서를 계획 옆에 저장하며 이어서 실행할 명령은 없다', async () => {
  const result = await run(async input => ok(`${input.step.id} 결과: 근거에 따라 정리한 내용입니다.`));
  assert.equal(result.report.outcome, 'completed');
  assert.deepEqual(result.finals, [{ stepId: 'final', outputPort: 'out', value: 'final 결과: 근거에 따라 정리한 내용입니다.' }]);
  assert.match(result.reportPath, /agent-runs[\\/][0-9a-f-]+\.json$/);
  assert.equal(JSON.parse(readFileSync(result.reportPath, 'utf8')).agentRunId, result.report.agentRunId);
  assert.equal(result.resumeCommand, null);
});

test('멈추면 최종 결과를 내지 않고 같은 계획으로 이어서 실행하는 명령을 준다', async () => {
  const result = await run(async input => ok(input.step.id === 'final' ? '' : 'draft 결과: 정리한 내용입니다.'), { settings: { maxRepairs: 0 } });
  assert.equal(result.report.outcome, 'needs_review');
  assert.deepEqual(result.finals, []);                                  // 검토 의견이 남은 결과를 최종 결과로 내보내지 않는다
  assert.match(result.resumeCommand!, /^npm\.cmd run workflow:agent:demo -- --definition ".*workflow\.json" --resume ".*\.json"$/);
  const lines: string[] = [];
  printAgentResult(result, l => lines.push(l), () => {});
  assert.ok(lines.some(l => l.includes('이어서 실행')) && lines.some(l => l.includes('--max-calls')));
  const live = await run(async () => ok('정리한 내용입니다.'), { demo: false, env: { AI_BACKEND: 'factchat' }, settings: { maxModelCalls: 1 } }).catch(e => e as Error);
  assert.match(String((live as Error).message), /실행 전 검증 오류/);       // 실모델 실행은 실행 전 검증을 거친다
});

test('에이전트 설정 플래그를 숫자로 읽고 잘못된 값은 거부한다', () => {
  assert.deepEqual(agentSettings({ concurrency: '2', 'max-calls': '12', 'max-minutes': '5' }), { concurrency: 2, maxModelCalls: 12, maxMinutes: 5 });
  assert.deepEqual(agentSettings({}), {});
  assert.throws(() => agentSettings({ concurrency: 'abc' }), /--concurrency 값은 숫자/);
});

const cwd = fileURLToPath(new URL('..', import.meta.url));
const cli = (script: string, args: string[], dir: string) => spawnSync(process.execPath, ['--import', 'tsx', script, ...args],
  { cwd, encoding: 'utf8', timeout: 30000, env: { ...process.env, AGENT_RUNTIME_DB: join(dir, 'db.sqlite'), FACTCHAT_API_KEY: '', OPENAI_API_KEY: '' } });

test('request --demo --agent: 계획 생성부터 에이전트 실행·보고서까지 한 번에 가고, 한도로 멈추면 이어서 끝낸다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-agent-')), gen = join(dir, 'gen');
  const first = cli('src/workflow/request-cli.ts', ['--demo', '--agent', '--max-calls', '3', '--dir', gen], dir);
  assert.equal(first.status, 2, first.stderr);                         // 한도 도달 = 사용자 조치 필요
  assert.match(first.stdout, /limit_reached/); assert.match(first.stdout, /이어서 실행/);
  const [id] = readdirSync(gen); const planDir = join(gen, id!);
  const [reportName] = readdirSync(join(planDir, 'agent-runs'));
  const report = JSON.parse(readFileSync(join(planDir, 'agent-runs', reportName!), 'utf8'));
  assert.equal(report.outcome, 'limit_reached'); assert.equal(report.usage.modelCalls, 3);

  const resumed = cli('src/workflow-agent/cli.ts', ['--demo', '--definition', join(planDir, 'workflow.json'), '--resume', join(planDir, 'agent-runs', reportName!),
    '--max-calls', '10', '--out', join(dir, 'resumed.json')], dir);
  assert.equal(resumed.status, 0, resumed.stderr);
  const done = JSON.parse(readFileSync(join(dir, 'resumed.json'), 'utf8'));
  assert.equal(done.outcome, 'completed'); assert.equal(done.parentAgentRunId, report.agentRunId);
  assert.equal(done.steps.filter((s: { reused?: boolean }) => s.reused).length, 3);
  assert.equal(done.usage.modelCalls, 2);                              // 남은 두 단계만 실행
});

test('request --demo --agent: 끝까지 가면 종료 코드 0, 에이전트 옵션은 --agent 없이는 거부한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-agent-'));
  const done = cli('src/workflow/request-cli.ts', ['--demo', '--agent', '--concurrency', '2', '--dir', join(dir, 'gen')], dir);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /워크플로 에이전트: completed/); assert.match(done.stdout, /--- 결과: review ---/);
  const rejected = cli('src/workflow/request-cli.ts', ['--demo', '--concurrency', '2', '--dir', join(dir, 'gen2')], dir);
  assert.equal(rejected.status, 1); assert.match(rejected.stderr, /--agent와 함께/);
});

test('부분 입력·실패 주입 설정을 읽고, 실패 주입 단계는 모델을 부르지 않으며 부분 입력으로 이어간다', async () => {
  assert.deepEqual(agentSettings({ 'partial-input': ['final'], 'fail-step': ['draft'] }), { partialInput: ['final'], failSteps: ['draft'] });
  const called: string[] = [];
  const exec: StepExecutor = async input => { called.push(input.step.id); return ok(`${input.step.id} 결과: 근거에 따라 정리한 내용입니다.`); };
  const blocked = await run(exec, { settings: { failSteps: ['draft'] } });
  assert.deepEqual(called, []); assert.equal(blocked.report.steps[1]!.status, 'Skipped');
  assert.equal(blocked.report.steps[0]!.errorCode, 'MODEL_ERROR');
  // `final` reads only the failed step, so there is nothing to continue with: still blocked
  const none = await run(exec, { settings: { failSteps: ['draft'], partialInput: ['final'] } });
  assert.equal(none.report.steps[1]!.status, 'Skipped');
  assert.ok(none.resumeCommand);
});

test('request --demo --agent: --fail-step과 --partial-input은 --agent 없이는 거부하고, --agent와 함께면 실패 단계를 보고서에 남긴다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'request-agent-'));
  const rejected = cli('src/workflow/request-cli.ts', ['--demo', '--fail-step', 'x', '--dir', join(dir, 'g1')], dir);
  assert.equal(rejected.status, 1); assert.match(rejected.stderr, /--agent와 함께/);
  const first = cli('src/workflow/request-cli.ts', ['--demo', '--agent', '--fail-step', 'review', '--dir', join(dir, 'g2')], dir);
  assert.notEqual(first.status, 0); assert.match(first.stdout, /workflow:agent/); assert.match(first.stdout, /일부러 실패시킨 단계|MODEL_ERROR/);
});

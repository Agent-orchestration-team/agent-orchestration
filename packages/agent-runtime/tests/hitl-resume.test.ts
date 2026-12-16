import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatReport, resumeFlags, runWorkflowAgent, type AgentReport } from '../src/workflow-agent/agent.js';
import { WorkflowSchema, type StepExecutor, type StepOutput } from '../src/workflow/schema.js';

// Found in the first live HITL run on the Hub (2026-12-16): the gate did not show what it lets through, the warning about
// the gate came back after it was approved, and the agent CLI did not print the command to continue.
const meta = { provider: 'openai' as const, model: 'm', execution: 'Model' as const, modelCalls: 1, toolCalls: [], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } };
const ok = (text: string): StepOutput => ({ ok: true, text, outputs: { out: text }, metadata: meta });
const definition = {
  schemaVersion: 1, id: 'hitl-test', name: 'HITL 테스트',
  steps: [
    { id: 'conditions', provider: 'openai', workStep: { prompt: '조건 정리', outputs: [{ name: 'out', type: 'text' }], bindings: [{ port: 'request', from: 'goal' }] } },
    { id: 'itinerary', provider: 'openai', reviewBefore: true, workStep: { prompt: '일정 작성', outputs: [{ name: 'out', type: 'text' }],
      bindings: [{ port: 'conditions', from: 'step', stepId: 'conditions', outputPort: 'out' }, { port: 'request', from: 'goal' }] } },
  ],
};
const workflow = WorkflowSchema.parse(definition);
const LONG = `여행지: 부산\n날짜: 다음 달 2~4일 ${'가'.repeat(600)}`;
const exec: StepExecutor = async input => ok(input.step.id === 'conditions' ? LONG : '일정 초안');
const hub = { AI_BACKEND: 'hub', HUB_API_KEY: 'k', HUB_MODEL: 'm' };

test('확인 지점에서 멈추면 승인 뒤 그 단계가 읽을 입력을 보고서와 화면에 남긴다', async () => {
  const a = await runWorkflowAgent(workflow, '부산 여행 일정', exec);
  assert.equal(a.outcome, 'needs_approval');
  const gate = a.steps[1]!.attention;
  assert.equal(gate?.kind, 'gate');
  if (gate?.kind !== 'gate') return;
  assert.deepEqual(gate.inputs?.map(i => [i.port, i.from, i.length]), [['conditions', 'conditions.out', [...LONG].length], ['request', 'goal', 8]]);
  assert.equal([...gate.inputs![0]!.preview].length, 500, '긴 입력은 앞 500자만 남긴다');
  assert.equal(gate.inputs![1]!.preview, '부산 여행 일정');
  const text = formatReport(a);
  assert.match(text, /승인하면 이 단계가 읽을 입력:\n {8}conditions ← conditions\.out: 여행지: 부산 날짜: 다음 달 2~4일 가+ … \(앞 500자, 전체 \d+자\)\n {8}request ← goal: 부산 여행 일정/);
});

test('승인한 확인 지점은 사전 점검 경고(GATE_PAUSES)에 다시 나오지 않는다', async () => {
  const a = await runWorkflowAgent(workflow, '부산 여행 일정', exec, { preflight: { env: hub } });
  assert.deepEqual(a.preflight?.filter(i => i.code === 'GATE_PAUSES').map(i => i.stepId), ['itinerary']);
  const b = await runWorkflowAgent(workflow, '부산 여행 일정', exec, { preflight: { env: hub }, resume: a, approvedGates: ['itinerary'] });
  assert.equal(b.outcome, 'completed');
  assert.equal(b.preflight?.some(i => i.code === 'GATE_PAUSES') ?? false, false);
});

test('resumeFlags: 멈춘 이유마다 답하는 플래그를 만든다(한도로 멈춘 검토는 수락 대상이 아니다)', () => {
  const report = { steps: [
    { id: 'a', attention: { kind: 'input', questions: ['어디?'] } },
    { id: 'b', attention: { kind: 'approval', tool: 'web_search', args: {}, risk: 'MEDIUM', mutating: false } },
    { id: 'c', attention: { kind: 'gate' } },
    { id: 'd', attention: { kind: 'review', issues: [] } },
    { id: 'e', attention: { kind: 'review', issues: [], limit: 'model_calls' } },
    { id: 'f' },
  ] } as unknown as AgentReport;
  assert.deepEqual(resumeFlags(report), ['--answer a="답변"', '--approve-tool b=web_search', '--approve-gate c', '--accept d']);
});

const cwd = fileURLToPath(new URL('..', import.meta.url));
const cli = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/workflow-agent/cli.ts', ...args],
  { cwd, encoding: 'utf8', timeout: 30000, env: { ...process.env, FACTCHAT_API_KEY: '', OPENAI_API_KEY: '' } });
/** The arguments after `--` of a printed command, with its double quotes removed. */
const argsOf = (command: string) => [...command.slice(command.indexOf(' -- ') + 4).matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map(m => m[1] ?? m[2]!);

test('CLI: 멈추면 이 실행의 한도·검토 설정과 답할 플래그가 든 재개 명령을 출력하고, 그 명령으로 끝까지 이어진다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hitl-cli-'));
  const file = join(dir, 'workflow with space.json');
  writeFileSync(file, JSON.stringify(definition));
  const first = cli(['--demo', '--definition', file, '--max-calls', '5', '--out', join(dir, 'a.json'), '부산 여행 일정']);
  assert.equal(first.status, 2, first.stderr);
  assert.match(first.stdout, /승인하면 이 단계가 읽을 입력:/);
  const command = first.stdout.split('\n').find(l => l.startsWith('npm.cmd run workflow:agent:demo -- '));
  assert.ok(command, first.stdout);
  assert.match(command, /--definition "[^"]*workflow with space\.json" --resume ("[^"]*|\S*)a\.json"? --max-calls 5 --approve-gate itinerary$/);
  const next = cli(['--demo', ...argsOf(command), '--out', join(dir, 'b.json')]);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.match(next.stdout, /\[reused\] conditions|Completed conditions {2}\(재사용\)/);
  assert.doesNotMatch(next.stdout, /이어서 실행/, '완료되면 재개 명령을 출력하지 않는다');
});

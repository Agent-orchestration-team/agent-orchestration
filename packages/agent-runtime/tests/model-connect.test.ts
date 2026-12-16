import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { candidateIds, checkCandidates, connectedProfiles, gatewayReport } from '../src/workflow-agent/model-connect.js';
import { referenceProfiles } from '../src/workflow-agent/model-profiles-reference.js';

const envExample = () => {
  const env: Record<string, string> = {};
  for (const line of readFileSync(new URL('../.env.example', import.meta.url), 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) env[m[1]!] = m[2]!.trim();
  }
  return env;
};

test('후보 모델: MODEL_CANDIDATES와 *_MODEL을 합치고 중복(대소문자 무시)을 하나로 한다', () => {
  const ids = candidateIds({ MODEL_CANDIDATES: 'a, claude:b ,A,,openai:c', CLAUDE_MODEL: 'b', GEMINI_MODEL: 'g' } as NodeJS.ProcessEnv);
  assert.deepEqual(ids.map(i => i.model), ['a', 'b', 'c', 'g']);
  assert.deepEqual(ids.map(i => i.provider), [undefined, 'claude', 'openai', 'gemini']);
  assert.deepEqual(candidateIds({}), []);
});

test('연결 프로필: 참고 프로필이 있으면 강점을 쓰고, 없으면 강점 없이 쓰며, 공급자도 모르면 빼고 알린다', () => {
  assert.equal(connectedProfiles({}), undefined);
  const c = connectedProfiles({ MODEL_CANDIDATES: 'claude-haiku-5-5,claude:my-new,mystery', OPENAI_MODEL: 'gpt-6.2-sol' } as NodeJS.ProcessEnv)!;
  assert.deepEqual(c.profiles.map(p => p.model), ['claude-haiku-5-5', 'my-new', 'gpt-6.2-sol']);
  assert.ok(c.profiles[0]!.strengths!.coding);                      // 참고 프로필의 강점
  assert.equal(c.profiles[1]!.strengths, undefined);                // 지어내지 않음
  assert.match(c.profiles[1]!.note!, /강점은 미확인/);
  assert.deepEqual(c.unknownModels, ['my-new']); assert.deepEqual(c.unplaced, ['mystery']);
});

test('.env.example: 후보 12종이 모두 참고 프로필에 있고, 키 말고는 채울 것이 없다', () => {
  const env = envExample();
  // 사용자가 넣을 것은 키뿐: 공급자 키 세 개(직접 연결) 또는 FactChat 키 하나. auto가 있는 키로 연결을 고른다(v0.58.44)
  for (const k of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY', 'FACTCHAT_API_KEY']) assert.equal(env[k], '', k);
  assert.equal(env.AI_BACKEND, 'auto');
  const c = connectedProfiles(env as NodeJS.ProcessEnv)!;
  assert.equal(c.profiles.length, 12); assert.deepEqual(c.unknownModels, []); assert.deepEqual(c.unplaced, []);
  // 연결 후보는 최신 세대 12종이고, 참고 프로필에는 이전 세대도 더 있다(연결 제안용)
  const ref = new Set(referenceProfiles().map(p => p.model));
  assert.ok(c.profiles.every(p => ref.has(p.model)));
  // 설계 공급자의 모델이 채워져 있어 바로 실행된다
  assert.equal(env.WORKFLOW_PROVIDER, 'claude'); assert.equal(env.CLAUDE_MODEL, 'claude-haiku-5-5');
  for (const k of ['OPENAI_MODEL', 'GEMINI_MODEL', 'CLAUDE_MODEL'] as const) assert.ok(c.profiles.some(p => p.model === env[k]), k);
});

test('게이트웨이 확인: 있는 모델, 없는 모델과 비슷한 ID, 남길 MODEL_CANDIDATES 줄을 알려 준다', async () => {
  const env = { MODEL_CANDIDATES: 'claude-haiku-5-5,gpt-6.2-sol,gemini-4-hydrogen' } as NodeJS.ProcessEnv;
  const r = await gatewayReport(env, async () => [{ id: 'claude-haiku-5-5' }, { id: 'GPT-6.2-Sol-0301' }, { id: 'other' }]);
  assert.deepEqual(r.checks.map(c => c.status), ['available', 'missing', 'missing']);
  assert.deepEqual(r.checks[1]!.similar, ['GPT-6.2-Sol-0301']); assert.deepEqual(r.checks[2]!.similar, []);
  assert.equal(r.availableLine, 'MODEL_CANDIDATES=claude-haiku-5-5'); assert.equal(r.allAvailable, false);
  assert.match(r.lines.join('\n'), /없는 모델을 두면 추천된 단계가 실행 때 실패/);
  const ok = await gatewayReport(env, async () => ['claude-haiku-5-5', 'gpt-6.2-sol', 'gemini-4-hydrogen'].map(id => ({ id })));
  assert.equal(ok.allAvailable, true);
  assert.match((await gatewayReport({}, async () => [])).lines[0]!, /후보 모델이 없습니다/);
  assert.equal(checkCandidates([{ model: 'x', provider: 'claude' }], []).length, 1);
});

const cwd = fileURLToPath(new URL('..', import.meta.url));
const cli = (args: string[], dir: string, extra: Record<string, string>) => spawnSync(process.execPath, ['--import', 'tsx', 'src/workflow/request-cli.ts', ...args],
  { cwd, encoding: 'utf8', timeout: 30000, env: { ...process.env, AGENT_RUNTIME_DB: join(dir, 'db.sqlite'), FACTCHAT_API_KEY: '', OPENAI_API_KEY: '',
    OPENAI_MODEL: '', GEMINI_MODEL: '', CLAUDE_MODEL: '', MODEL_CANDIDATES: '', ...extra } });

test('CLI: 후보가 Haiku 하나면 추천도 선택도 모든 단계가 Haiku, 후보를 늘리면 능력에 맞게 나뉜다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-connect-'));
  const one = cli(['--demo', '--plan-only', '--recommend-models', '--select-models', '--dir', join(dir, 'g1')], dir, { CLAUDE_MODEL: 'claude-haiku-5-5' });
  assert.equal(one.status, 0, one.stderr);
  const rec = one.stdout.split('\n').filter(l => /^\s+\w+ \[.*\]: \w+\/[\w.-]+$/.test(l));
  assert.ok(rec.length >= 5 && rec.every(l => l.endsWith('claude/claude-haiku-5-5')), one.stdout);
  const [id] = readdirSync(join(dir, 'g1'));
  const wf = JSON.parse(readFileSync(join(dir, 'g1', id!, 'workflow.json'), 'utf8'));
  assert.ok(wf.steps.every((s: any) => s.workStep.model === 'claude-haiku-5-5' && s.provider === 'claude'));

  const many = cli(['--demo', '--plan-only', '--recommend-models', '--select-models', '--dir', join(dir, 'g2')], dir,
    { MODEL_CANDIDATES: 'claude-haiku-5-5,gpt-6.2-sol,gpt-6.2-astra,gemini-4-neon' });
  assert.equal(many.status, 0, many.stderr);
  assert.match(many.stdout, /openai\/gpt-6\.2-/);
  const [id2] = readdirSync(join(dir, 'g2'));
  const wf2 = JSON.parse(readFileSync(join(dir, 'g2', id2!, 'workflow.json'), 'utf8'));
  assert.ok(new Set(wf2.steps.map((s: any) => s.workStep.model)).size >= 2);
});

test('CLI: 공급자를 모르는 후보는 빼고 알린다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-connect-'));
  const r = cli(['--demo', '--plan-only', '--recommend-models', '--dir', join(dir, 'g')], dir, { MODEL_CANDIDATES: 'claude-haiku-5-5,mystery' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /mystery은\(는\) 참고 프로필에 없고 공급자도 없어 후보에서 뺐습니다/);
});

test('CLI: --select-models 실행은 기본으로 수행 에이전트(자동 보완)로 돌고, --no-agent면 이전 실행기, 둘을 함께 쓰면 오류', () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-connect-'));
  const auto = cli(['--demo', '--select-models', '--dir', join(dir, 'a')], dir, { CLAUDE_MODEL: 'claude-haiku-5-5' });
  assert.equal(auto.status, 0, auto.stderr);
  assert.match(auto.stdout, /자동 보완이 있는 수행 에이전트로 돌립니다/); assert.match(auto.stdout, /에이전트 보고서:/);
  assert.doesNotMatch(auto.stdout, /결과 검토에 모델을 한 번 더 씁니다/);   // 모델 검토는 --agent를 직접 줄 때만 기본
  const plain = cli(['--demo', '--select-models', '--no-agent', '--dir', join(dir, 'b')], dir, { CLAUDE_MODEL: 'claude-haiku-5-5' });
  // 이전 순차 실행기로 간다(그 실행기 자체의 성공 여부는 이 테스트 대상이 아님)
  assert.match(plain.stdout, /\[RUN\] 데모 실행\. 단계/); assert.doesNotMatch(plain.stdout, /수행 에이전트|에이전트 보고서:/);
  const both = cli(['--demo', '--agent', '--no-agent', '--dir', join(dir, 'c')], dir, {});
  assert.notEqual(both.status, 0); assert.match(both.stderr + both.stdout, /--agent와 --no-agent는 함께 쓸 수 없습니다/);
});

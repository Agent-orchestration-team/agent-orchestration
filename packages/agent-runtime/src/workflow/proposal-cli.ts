import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { proposalToWorkflow } from './proposal.js';
import { AgentError } from '../types.js';

// npm run workflow:from-plan -- --plan record.json --provider openai --out workflow.json [--goal-port proposals] [--value requirements=...]
const { values: v } = parseArgs({ options: {
  plan: { type: 'string' }, provider: { type: 'string', default: 'openai' }, model: { type: 'string' }, id: { type: 'string' },
  out: { type: 'string' }, 'goal-port': { type: 'string' }, value: { type: 'string', multiple: true },
} });
try {
  if (!v.plan) throw new AgentError('사용법: npm run workflow:from-plan -- --plan 생성기기록.json [--provider openai] [--out workflow.json] [--goal-port 포트] [--value 포트=값]');
  if (!['openai', 'gemini', 'claude'].includes(v.provider!)) throw new AgentError('--provider는 openai, gemini, claude 중 하나입니다.');
  const values = Object.fromEntries((v.value ?? []).map(pair => {
    const at = pair.indexOf('=');
    if (at < 1) throw new AgentError('--value는 포트=값 형식입니다.');
    return [pair.slice(0, at), pair.slice(at + 1)];
  }));
  const result = proposalToWorkflow(JSON.parse(await readFile(v.plan, 'utf8')), {
    provider: v.provider as 'openai', ...(v.model && { model: v.model }), ...(v.id && { id: v.id }),
    ...(v['goal-port'] && { goalPort: v['goal-port'] }), values,
  });
  const json = JSON.stringify(result.workflow, null, 2) + '\n';
  if (v.out) await writeFile(v.out, json, { flag: 'wx' }); else process.stdout.write(json);
  console.error(`단계 ${result.workflow.steps.length}개 · 병렬 가능 묶음 ${result.levels.map(l => '[' + l.join(', ') + ']').join(' → ')}`);
  const fixedPorts = Object.keys(values);
  if (fixedPorts.length) console.error(`고정 입력: ${fixedPorts.join(', ')} (--value 값 사용)`);
  console.error(result.goalPort ? `실행 목표 → ${result.goalPort} (workflow 실행 때 적는 목표 문장이 이 입력으로 들어갑니다)` : '실행 목표는 단계 입력으로 쓰이지 않습니다. 모든 입력이 --value로 고정됐습니다.');
  for (const o of result.outputs) console.error(`결과 ${o.node}.${o.port} ← ${o.stepId}.${o.outputPort}`);
} catch (e) {
  const code = (e as NodeJS.ErrnoException)?.code;
  console.error(e instanceof AgentError ? e.message : e instanceof SyntaxError ? '계획 파일이 올바른 JSON이 아닙니다.'
    : code === 'EEXIST' ? `출력 파일이 이미 있습니다: ${v.out}. 다른 --out 경로를 지정하세요.`
    : code === 'ENOENT' ? `파일을 찾을 수 없습니다: ${v.plan}` : '변환 중 오류가 발생했습니다.');
  process.exitCode = 1;
}

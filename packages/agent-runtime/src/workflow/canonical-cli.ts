import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { draftToCanonical } from './canonical.js';
import { AgentError } from '../types.js';

// npm run workflow:canonical -- --plan record.json [--out canonical.json] [--id my-workflow] [--provider claude --model ...]
const { values: v } = parseArgs({ options: {
  plan: { type: 'string' }, out: { type: 'string' }, id: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
} });
try {
  if (!v.plan) throw new AgentError('사용법: npm run workflow:canonical -- --plan 생성기기록.json [--out canonical.json] [--id ID] [--provider 공급자] [--model 모델]');
  const workflow = draftToCanonical(JSON.parse(await readFile(v.plan, 'utf8')), {
    ...(v.id && { id: v.id }), ...(v.provider && { provider: v.provider }), ...(v.model && { model: v.model }),
  });
  const json = JSON.stringify(workflow, null, 2) + '\n';
  if (v.out) await writeFile(v.out, json, { flag: 'wx' }); else process.stdout.write(json);
  const steps = workflow.nodes.filter(n => n.type === 'work_step');
  console.error(`Canonical ${workflow.schema_version} · Node ${workflow.nodes.length}개(작업 ${steps.length}개) · Edge ${workflow.edges.length}개`);
} catch (e) {
  const code = (e as NodeJS.ErrnoException)?.code;
  console.error(e instanceof AgentError ? e.message : e instanceof SyntaxError ? '계획 파일이 올바른 JSON이 아닙니다.'
    : code === 'EEXIST' ? `출력 파일이 이미 있습니다: ${v.out}. 다른 --out 경로를 지정하세요.`
    : code === 'ENOENT' ? `파일을 찾을 수 없습니다: ${v.plan}` : '변환 중 오류가 발생했습니다.');
  process.exitCode = 1;
}

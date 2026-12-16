import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertWorkflowConfig, workflowExecutor } from '../workflow/executors.js';
import { WorkflowSchema } from '../workflow/schema.js';
import { modelCallerFor } from './llm-reviewer.js';
import { formatRepair, probeRepair } from './repair-probe.js';

const USAGE = `사용법: npm.cmd run probe:repair -- [--repeat 2]
  모델 검토가 반려한 뒤의 보완을 시험합니다. 지어낸 값이나 틀린 수치가 든 고정 결과(5개)에서 시작해, 검토 의견을 받은 단계 모델이
  값을 실제로 고치는지 규칙(수치·"자료 부족" 표시)으로 확인합니다. 검토기 자체는 probe:review가 시험합니다.
  호출은 사례 수 × 반복 횟수 × 약 3회(검토 2 + 보완 1)이며 보완은 최대 2번입니다.`;
async function main() {
  const { values } = parseArgs({ options: { repeat: { type: 'string' }, help: { type: 'boolean' } }, strict: true });
  if (values.help) { console.log(USAGE); return; }
  const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('--repeat는 1~10 사이 정수여야 합니다.');
  assertWorkflowConfig(WorkflowSchema.parse({ schemaVersion: 1, id: 'p', name: 'p', steps: [{ id: 'a', provider: 'claude', workStep: { prompt: 'p', tools: [], outputs: [{ name: 'o', type: 'text' }], inputs: [], bindings: [] } }] }), process.env);
  const results = await probeRepair(workflowExecutor('live', {}), modelCallerFor(process.env), repeat);
  console.log(formatRepair(results));
  // The whole final texts, exactly as the step returned them (the summary above cuts them), so a verdict can be re-checked.
  const dir = resolve(fileURLToPath(new URL('../../.local/probe-repair', import.meta.url)));
  mkdirSync(dir, { recursive: true });
  const file = resolve(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify(results, null, 2));
  console.log(`\n전체 결과: ${file}`);
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

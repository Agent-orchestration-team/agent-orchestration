import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertWorkflowConfig, workflowExecutor } from '../workflow/executors.js';
import { AgentError } from '../types.js';
import { agentTaskRunner, evaluateTasks, formatTaskEval, STARTER_TASKS, taskWorkflow } from './task-eval.js';

const USAGE = `사용법: npm.cmd run evaluate:tasks -- [--repeat 3] [--split tune|final] [--case id,id] [--list] [--provider openai|gemini|claude] [--demo] [--out 폴더]
  과제별 합격 기준(규칙)으로 수행 에이전트를 평가합니다. 기본은 실제 모델을 호출합니다(과제 수 × 반복 횟수만큼 비용).
  --demo는 고정 답변으로 평가 틀만 점검하며 합격 여부에 의미가 없습니다. 튜닝은 tune, 마지막 확인은 final만 사용하세요.`;
async function main() {
  const { values } = parseArgs({ options: { repeat: { type: 'string' }, split: { type: 'string' }, case: { type: 'string' }, list: { type: 'boolean' }, demo: { type: 'boolean' }, provider: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) { console.log(USAGE); return; }
  if (values.list) { for (const x of STARTER_TASKS) console.log(`${x.id}\t[${x.split}] ${x.title}`); return; }
  if (values.split !== undefined && values.split !== 'tune' && values.split !== 'final') throw new AgentError('--split은 tune 또는 final입니다.');
  const provider = values.provider ?? 'openai';
  if (provider !== 'openai' && provider !== 'gemini' && provider !== 'claude') throw new AgentError('--provider는 openai, gemini, claude 중 하나입니다.');
  const repeat = values.repeat === undefined ? 3 : Number(values.repeat);
  if (!values.demo) assertWorkflowConfig(taskWorkflow(STARTER_TASKS[0]!, provider), process.env); // 키·공급자 설정이 없으면 모델 호출 전에 알려 줍니다
  const runner = agentTaskRunner(workflowExecutor(values.demo ? 'demo' : 'live', values.demo ? {} : { onDelta: () => undefined }), {}, provider);
  const report = await evaluateTasks(runner, { repeat, ...(values.split && { split: values.split }), ...(values.case && { ids: values.case.split(',').map(x => x.trim()).filter(Boolean) }) });
  console.log(formatTaskEval(report));
  const dir = resolve(values.out ?? fileURLToPath(new URL(`../../.local/task-eval/${report.evaluatedAt.replace(/[:.]/g, '-')}`, import.meta.url)));
  mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n보고서: ${resolve(dir, 'report.json')}`);
  process.exitCode = report.results.every(r => r.passed) && report.gates.passed ? 0 : 1;
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

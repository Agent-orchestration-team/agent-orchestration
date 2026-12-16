import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compareToBaseline, evaluateAgent, formatEval, SCENARIOS, type EvalReport } from './eval.js';

const USAGE = `사용법: npm.cmd run evaluate:agent -- [--case id,id] [--baseline 이전/report.json] [--out 폴더] [--list]
  수행 에이전트의 실행·복구·권한·예산 동작을 시나리오로 검증합니다. 모델을 호출하지 않습니다.
  --baseline 이전 보고서에서 통과하던 시나리오가 실패하면 종료 코드 1입니다. 정책 위반이 있어도 1입니다.`;

async function main() {
  const { values } = parseArgs({ options: { case: { type: 'string' }, baseline: { type: 'string' }, out: { type: 'string' }, list: { type: 'boolean' }, help: { type: 'boolean' } }, strict: true });
  if (values.help) { console.log(USAGE); return; }
  if (values.list) { for (const s of SCENARIOS) console.log(`${s.id}\t[${s.layer}] ${s.title}`); return; }
  const report = await evaluateAgent(values.case?.split(',').map(x => x.trim()).filter(Boolean));
  console.log(formatEval(report));
  const dir = resolve(values.out ?? fileURLToPath(new URL(`../../.local/agent-eval/${report.evaluatedAt.replace(/[:.]/g, '-')}`, import.meta.url)));
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(resolve(dir, 'summary.txt'), formatEval(report));
  console.log(`\n보고서: ${resolve(dir, 'report.json')}`);
  let failed = report.results.some(r => !r.passed) || report.metrics.policyViolations > 0;
  if (values.baseline) {
    const diff = compareToBaseline(report, JSON.parse(readFileSync(resolve(values.baseline), 'utf8')) as EvalReport);
    console.log(`기준 대비: 회귀 ${diff.regressions.length}건${diff.regressions.length ? ` (${diff.regressions.join(', ')})` : ''}, 개선 ${diff.fixed.length}건, 새 시나리오 ${diff.added.length}건`);
    if (diff.regressions.length) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

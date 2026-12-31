import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { atomicWrite } from '../execution/store.js';
import { redactSecrets } from '../execution/report.js';
import { AgentError } from '../types.js';
import { Ledger } from './budget.js';
import { BASES, checkJudge, checkPlan, checksPerRepeat, DEFECT_NAMES, DEFECTS, judgeCheckMarkdown, judgeCheckPassed, PLAN_CHECK } from './judge-check.js';
import { createJudge, fixtureJudge } from './judge.js';
import { parseJudgeCheckOptions, UsageError } from './options.js';
import { RESULT_CHECK, RESULT_DEFECTS, resultCheckBases, checkResult } from './result-check.js';

/** Fixed answers that mark down exactly what each plan was broken in. */
function demoJudge(target: 'plan' | 'result') {
  if (target === 'result') {
    const aimed = new Map(resultCheckBases.flatMap(b => Object.entries(RESULT_DEFECTS).map(([d, { criterion }]) => [checkResult(b, d as keyof typeof RESULT_DEFECTS).trim(), criterion] as const)));
    return fixtureJudge(data => [aimed.get((data as { result: { parts: { text: string }[] } }).result.parts.map(p => p.text).join('\n\n'))].flatMap(id => id ? [id] : []));
  }
  const aimed = new Map(BASES.flatMap(b => DEFECT_NAMES.map(d => [JSON.stringify(checkPlan(b, d).workflow), DEFECTS[d].criterion] as const)));
  return fixtureJudge(data => [aimed.get(JSON.stringify((data as { response: { plan: { workflow: unknown } } }).response.plan.workflow))].flatMap(id => id ? [id] : []));
}
async function main() {
  const o = parseJudgeCheckOptions(process.argv.slice(2));
  if (o === 'help') { console.log('npm run check:judge -- --demo\nnpm run check:judge -- --live --judge-model 모델 --judge-price 입력/출력 --budget 달러 [--repeat 1~5] [--target plan|result]\n  --target plan|result  계획 채점(기본) 또는 결과물 채점을 점검\n일부러 망가뜨린 것이 원래 것보다 낮은 점수를 받는지 확인합니다. 단가는 100만 토큰당 달러입니다.'); return; }
  const judge = o.judgeModel ? createJudge(process.env, o.judgeModel) : demoJudge(o.target), ledger = new Ledger(o.budget), target = o.target === 'result' ? RESULT_CHECK : PLAN_CHECK;
  const abort = new AbortController(), cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  try {
    console.log(o.mode === 'live' ? `[LIVE] ${target.noun} ${checksPerRepeat(target) * o.repeat}개를 채점합니다. 비용 상한 $${o.budget!.limitUsd}.` : '[DEMO] 고정 응답으로 점검 과정을 확인합니다. 채점 모델의 성능이 아닙니다.');
    const report = await checkJudge(judge, { repeat: o.repeat, ledger, target }, abort.signal), markdown = judgeCheckMarkdown(report, target), directory = resolve('.local/judge-checks', randomUUID());
    const clean = (text: string) => redactSecrets(text, process.env);
    await atomicWrite(resolve(directory, 'report.json'), clean(JSON.stringify(report, null, 2)));
    await atomicWrite(resolve(directory, 'summary.md'), clean(markdown));
    console.log(`${clean(markdown)}\n결과: ${resolve(directory, 'summary.md')}`);
    if (report.cancelled) process.exitCode = 130; else if (!judgeCheckPassed(report)) process.exitCode = 1;
  } finally { process.removeListener('SIGINT', cancel); }
}
main().catch(e => {
  console.error(e instanceof UsageError || e instanceof AgentError ? e.message : '점검 설정과 저장 권한을 확인하세요. npm run check:judge -- --help');
  process.exitCode = 1;
});

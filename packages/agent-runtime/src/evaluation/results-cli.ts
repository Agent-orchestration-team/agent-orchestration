import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { redactSecrets } from '../execution/report.js';
import { envConcurrency } from '../execution/run.js';
import { atomicWrite } from '../execution/store.js';
import { AgentError } from '../types.js';
import { Ledger } from './budget.js';
import { points } from './content.js';
import { RejudgeError, SuiteSchema } from './generator.js';
import { createJudge, fixtureJudge } from './judge.js';
import { MaterialsError, ResultBundleSchema } from './materials.js';
import { parseResultOptions, UsageError } from './options.js';
import { evaluateResults, planRuns, ResultEvaluationError, type ResultSummary } from './results.js';
import { resultMarkdown, RUN_STATUS_LABELS, scoreText } from './result-report.js';
import { createRunner, fixtureRunner } from './runner.js';
import { loadEvaluation, MAX_CASES_FILE_BYTES, readJson } from './saved.js';

const HELP = `npm run evaluate:results -- --demo --plans 평가폴더
npm run evaluate:results -- --live --plans 평가폴더 --budget 달러 --price 입력/출력 --judge-model 모델 --judge-price 입력/출력
저장된 계획(evaluate:generation의 결과 폴더)을 다시 만들지 않고 끝까지 실행한 뒤 결과물을 채점합니다.
  --case ID,ID          일부 사례만
  --plan-number 1,2     저장된 계획의 반복 번호를 골라서
  --repeat 1~5          같은 계획을 되풀이해 실행하는 횟수(기본 1)
  --concurrency 1~5     동시에 실행하는 계획 수(기본 2)
  --materials 파일      다른 자료 묶음(기본 examples/generator/result-cases.json)
  --cases 파일          다른 사례 파일
  --budget 달러         실행과 채점을 합친 비용 상한. 단가(--price는 실행, --judge-price는 채점)는 100만 토큰당 달러입니다.
실행 모델은 앱과 같이 WORKFLOW_PROVIDER와 WORKFLOW_MODEL로 정합니다. --live는 실제 AI API를 사용합니다. --demo는 모델을 부르지 않습니다.`;

async function main() {
  const o = parseResultOptions(process.argv.slice(2));
  if (o === 'help') { console.log(HELP); return; }
  const cases = SuiteSchema.parse(await readJson(o.cases, MAX_CASES_FILE_BYTES)), bundle = ResultBundleSchema.parse(await readJson(o.materials, MAX_CASES_FILE_BYTES));
  const saved = await loadEvaluation(o.plans, '--plans'), live = o.mode === 'live';
  const runner = live ? createRunner(process.env) : fixtureRunner(), judge = live ? createJudge(process.env, o.judgeModel!) : fixtureJudge();
  const expected = planRuns(cases, bundle, saved, o.repeat, o.select), directory = resolve('.local/result-evaluations', randomUUID());
  const clean = (text: string) => redactSecrets(text, process.env), encode = (value: unknown) => clean(JSON.stringify(value, null, 2));
  const abort = new AbortController(), cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  try {
    console.log(live ? `[LIVE] 실제 AI API를 부릅니다. 비용 상한 $${o.budget!.limitUsd}(실행과 채점을 합침).` : '[DEMO] 고정 응답으로 평가 도구를 검사합니다. 결과물도 점수도 실제 AI의 것이 아닙니다.');
    console.log(`고른 실행 ${expected.planned}번 가운데 ${expected.ready}번을 실행할 수 있습니다. 모델 호출은 적어도 실행 ${expected.steps}회와 채점 ${expected.ready}회이고, 자동 수정과 재시도가 있으면 늘어납니다.`);
    if (live && judge.model === runner.model) console.log('채점 모델이 실행 모델과 같습니다. 자기 답을 후하게 볼 수 있으니 다른 모델을 권합니다.');
    console.log(`결과 폴더: ${directory}`);
    await atomicWrite(resolve(directory, 'materials.json'), encode(bundle));
    const write = async (summary: ResultSummary) => { await atomicWrite(resolve(directory, 'report.json'), encode(summary)); await atomicWrite(resolve(directory, 'summary.md'), clean(resultMarkdown(summary))); };
    const folder = (id: { case_id: string; repetition: number; run: number }) => resolve(directory, `${id.case_id}-${id.repetition}-${id.run}`);
    const report = await evaluateResults(cases, bundle, saved, { mode: o.mode, runner, judge, ledger: new Ledger(o.budget), repeat: o.repeat, concurrency: o.concurrency, runConcurrency: envConcurrency(process.env), select: o.select }, abort.signal, {
      checkpoint: (id, index, record) => atomicWrite(resolve(folder(id), `execution-${index}.json`), encode(record)),
      result: (id, text) => atomicWrite(resolve(folder(id), 'result.md'), clean(text)),
      row: async (row, summary) => { await write(summary); console.log(clean(`${row.case_id} 계획 ${row.repetition} 실행 ${row.run}: ${RUN_STATUS_LABELS[row.status]}${row.code ? `(${row.code})` : ''} / ${scoreText(row)}`)); },
    });
    await write(report);
    const { all, statuses } = report.metrics, { usage } = report;
    console.log(`결과물 점수: ${points(all.mean)} (채점 ${all.scored}, 채점 실패 ${all.judge_failed}, 완료 ${all.completed} / 고른 실행 ${all.runs})`);
    if (usage.spent_usd !== null) console.log(`쓴 비용 $${usage.spent_usd.toFixed(4)} / 상한 $${usage.limit_usd} (실행 $${(usage.runner.usd ?? 0).toFixed(4)}, 채점 $${(usage.judge.usd ?? 0).toFixed(4)})`);
    if (usage.budget_stopped) console.log('비용 상한을 넘길 수 있어 멈췄습니다. 그때까지의 결과를 남겼습니다.');
    console.log(`결과: ${resolve(directory, 'summary.md')}`);
    if (report.cancelled) process.exitCode = 130; else if (usage.budget_stopped || statuses.failed || statuses.needs_review || all.judge_failed) process.exitCode = 1;
  } finally { process.removeListener('SIGINT', cancel); }
}
main().catch(e => {
  const known = [UsageError, RejudgeError, ResultEvaluationError, MaterialsError, AgentError].some(k => e instanceof k);
  console.error(known ? e.message : '평가 설정·입력 파일·저장 권한을 확인하세요. npm run evaluate:results -- --help');
  process.exitCode = 1;
});

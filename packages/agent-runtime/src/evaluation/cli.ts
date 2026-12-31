import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { atomicWrite } from '../execution/store.js';
import { redactSecrets } from '../execution/report.js';
import { LimitsSchema, type GenerationRecord } from '../generator/generate.js';
import { createGenerationProvider, GenerationError } from '../generator/provider.js';
import { backend } from '../providers/config.js';
import { AgentError } from '../types.js';
import { Ledger } from './budget.js';
import { points } from './content.js';
import { evaluateSuite, fixtureProvider, rejudgeSuite, RejudgeError, selectSet, setOf, SuiteSchema, summaryMarkdown, type EvaluationCase, type EvaluationRow, type EvaluationSummary } from './generator.js';
import { createJudge, fixtureJudge } from './judge.js';
import { SETS } from './labels.js';
import { parseEvaluationOptions, UsageError } from './options.js';
import { loadEvaluation, MAX_CASES_FILE_BYTES, readJson } from './saved.js';

const HELP = `npm run evaluate:generation -- --demo
npm run evaluate:generation -- --live --budget 달러 --price 입력/출력 [--judge-model 모델 --judge-price 입력/출력]
npm run evaluate:generation -- --live --rejudge 평가폴더 --budget 달러 --judge-model 모델 --judge-price 입력/출력
  --set tune|final|all  시험 요청 묶음(기본 tune). final은 튜닝이 끝난 뒤 마지막 확인에만 씁니다.
  --case ID             요청 하나만
  --repeat 1~5          요청마다 반복(기본 1)
  --concurrency 1~5     동시에 평가하는 요청 수(기본 2)
  --max-repairs 0~5     구조 보정 최대 횟수(0이면 첫 응답만 검증, 기본은 생성기 기본값 2)
  --cases 파일          다른 사례 파일
  --budget 달러         실제 모델 평가의 비용 상한. 단가(--price, --judge-price)는 100만 토큰당 달러입니다.
  --judge-model 모델    계획의 내용을 채점할 모델. 적지 않으면 내용을 채점하지 않습니다.
  --rejudge 평가폴더    저장된 계획을 다시 만들지 않고 채점만 다시 합니다.
--live는 실제 AI API를 사용합니다. --demo는 모델을 부르지 않습니다.`;

function choose(all: EvaluationCase[], set: Parameters<typeof selectSet>[1], id: string | null): EvaluationCase[] {
  const cases = selectSet(all, set).filter(c => id === null || c.id === id);
  if (cases.length) return cases;
  const elsewhere = all.find(c => c.id === id);
  throw new UsageError(elsewhere ? `${id}는 ${SETS[setOf(elsewhere)]} 묶음에 있습니다. 평가하려면 --set ${setOf(elsewhere)}를 함께 적으세요.` : id === null ? '이 묶음에는 사례가 없습니다.' : '해당 사례 ID가 없습니다.');
}
function printRow(row: EvaluationRow) {
  const content = row.content && ` / 내용 ${row.content.status === 'scored' ? `${points(row.content.score)}점` : row.content.status === 'no_result' ? '채점할 결과 없음' : row.content.status === 'judge_failed' ? `채점 실패(${row.content.code})` : '채점 안 함'}`;
  console.log(`${row.case_id} #${row.repetition}: ${row.outcome} / 자동 기준 ${row.automatic_passed ? '통과' : '미통과'}${content ?? ''}`);
  for (const check of [...row.prerequisite_checks, ...row.plan_checks].filter(c => !c.passed)) console.log(`  미통과: ${check.rule}`);
  if (row.readiness?.status_matched === false) console.log(`  준비 판정 불일치: 기대 ${row.readiness.expected_status} / 실제 ${row.readiness.actual_status} (${row.readiness.actual_codes.join(', ') || '이유 없음'})`);
}
async function main() {
  const o = parseEvaluationOptions(process.argv.slice(2));
  if (o === 'help') { console.log(HELP); return; }
  const all = SuiteSchema.parse(await readJson(o.cases, MAX_CASES_FILE_BYTES));
  const saved = o.rejudge === null ? null : await loadEvaluation(o.rejudge);
  const cases = saved ? all.filter(c => saved.items.some(i => i.case_id === c.id)) : choose(all, o.set, o.caseId);
  const live = o.mode === 'live', provider = live && !saved ? createGenerationProvider(process.env) : null;
  const judge = o.judgeModel ? createJudge(process.env, o.judgeModel) : live ? null : fixtureJudge();
  const limits = { ...(o.maxRepairs === undefined ? {} : { maxRepairs: o.maxRepairs }), ...(live && backend(process.env) === 'factchat' ? { maxOutputTokens: 16384 } : {}) };
  const { maxRepairs, maxApiRetries } = LimitsSchema.parse(limits), ledger = new Ledger(o.budget);
  const directory = resolve('.local/evaluations', randomUUID());
  const clean = (text: string) => redactSecrets(text, process.env), encode = (value: unknown) => clean(JSON.stringify(value, null, 2));
  const abort = new AbortController(), cancel = () => abort.abort();
  process.once('SIGINT', cancel);
  try {
    const count = saved ? saved.items.length : cases.length * o.repeat;
    const calls = [...(saved ? [] : [`계획 생성 최대 ${maxRepairs + 1 + maxApiRetries}회(보정·재시도 포함)`]), ...(judge ? ['채점 최대 2회(재시도 포함)'] : [])].join(', ');
    console.log(live ? `[LIVE] ${count}건 평가. 요청마다 ${calls}의 모델 호출이 생길 수 있습니다. 비용 상한 $${o.budget!.limitUsd}.` : '[DEMO] 고정 응답으로 평가 도구를 검사합니다. 모델 품질 점수가 아닙니다.');
    console.log(saved ? `저장된 계획을 다시 채점합니다: ${saved.id}` : `구조 보정 최대 ${maxRepairs}회`);
    if (live && !judge) console.log('--judge-model이 없어 내용은 채점하지 않습니다.');
    if (judge && provider && judge.model === provider.model) console.log('채점 모델이 계획을 만드는 모델과 같습니다. 자기 답을 후하게 볼 수 있으니 다른 모델을 권합니다.');
    console.log(`평가 폴더: ${directory}`);
    // Save reproducible cases before any API call. Never silently truncate inputs.
    await atomicWrite(resolve(directory, 'cases.json'), encode(cases));
    const write = async (summary: EvaluationSummary) => {
      await atomicWrite(resolve(directory, 'report.json'), encode(summary));
      await atomicWrite(resolve(directory, 'summary.md'), clean(summaryMarkdown(summary)));
    };
    const keep = (item: { case_id: string; repetition: number }, record: GenerationRecord) => atomicWrite(resolve(directory, `${item.case_id}-${item.repetition}`, 'record.json'), encode(record));
    const save = async (row: EvaluationRow, record: GenerationRecord, summary: EvaluationSummary) => {
      await keep(row, record);
      if (record.response) await atomicWrite(resolve(directory, `${row.case_id}-${row.repetition}`, 'response.json'), encode(record.response));
      await write(summary);
      printRow(row);
    };
    const report = saved ? await rejudgeSuite(all, saved, { judge: judge!, ledger, concurrency: o.concurrency }, abort.signal, save)
      : await evaluateSuite(cases, { mode: o.mode, repeat: o.repeat, limits, concurrency: o.concurrency, judge, ledger }, c => provider ?? fixtureProvider(c), abort.signal, save, async (item, record, summary) => { await keep(item, record); await write(summary); });
    await write(report);
    const content = report.metrics.content?.all;
    if (content) console.log(`내용 점수: 채점한 것만 ${points(content.mean_scored)} / 실패를 0점으로 ${points(content.mean_with_failures)} (채점 ${content.scored}, 결과 없음 ${content.no_result}, 채점 실패 ${content.judge_failed}, 채점 안 함 ${content.not_run})`);
    if (report.usage.spent_usd !== null) console.log(`쓴 비용 $${report.usage.spent_usd.toFixed(4)} / 상한 $${report.usage.limit_usd}`);
    if (report.usage.budget_stopped) console.log(`비용 상한을 넘길 수 있어 멈췄습니다. ${report.evaluated}/${report.planned}건의 결과를 남겼습니다.`);
    console.log(`결과: ${resolve(directory, 'summary.md')}`);
    if (report.cancelled) process.exitCode = 130; else if (report.usage.budget_stopped || report.rows.some(r => !r.automatic_passed)) process.exitCode = 1;
  } finally { process.removeListener('SIGINT', cancel); }
}
main().catch(e => {
  const known = e instanceof UsageError || e instanceof RejudgeError || e instanceof GenerationError || e instanceof AgentError;
  console.error(known ? e.message : '평가 설정·입력 파일·저장 권한을 확인하세요. npm run evaluate:generation -- --help');
  process.exitCode = 1;
});

import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {atomicWrite} from '../execution/store.js';
import {redactSecrets} from '../execution/report.js';
import {demoReviewTransport,reviewCases,reviewPlan} from './revision-cases.js';
import {evaluateReviewCase,reviewSummary,type ReviewRow} from './revision.js';
import { printArgError } from '../cli-args.js';

async function main() {
  const {values} = parseArgs({options:{demo:{type:'boolean'},live:{type:'boolean'},case:{type:'string'},help:{type:'boolean'}}});
  if (values.help) {
    console.log('npm run evaluate:revision -- --demo\nnpm run evaluate:revision -- --live [--case correct|wrong_number|unsupported_choice]');
    return;
  }
  if (Boolean(values.demo)===Boolean(values.live)) throw new Error('--demo 또는 --live를 선택하세요.');
  const cases = reviewCases.filter(c=>values.case===undefined || c.id===values.case);
  if (!cases.length) throw new Error('지원 사례 ' + reviewCases.map(c=>c.id).join(', '));
  const mode = values.live?'live':'demo';
  const dir = resolve('.local/revision-evaluations',randomUUID());
  const signal = new AbortController();
  const stop = () => signal.abort();
  const rows:ReviewRow[] = [];
  const save = async () => {
    const report = {version:1,mode,planned:cases.length,cancelled:signal.signal.aborted,plan:reviewPlan,cases,rows};
    await atomicWrite(resolve(dir,'report.json'),redactSecrets(JSON.stringify(report,null,2),process.env));
    await atomicWrite(resolve(dir,'summary.md'),reviewSummary(rows,cases.length,mode,signal.signal.aborted));
  };
  process.once('SIGINT',stop);
  try {
    console.log(mode==='demo'?'[DEMO] 고정 응답으로 평가 경로를 확인합니다.':'[LIVE] 사례당 최대 3회 모델을 호출합니다.');
    console.log('평가 폴더',dir);
    for (const c of cases) {
      if (signal.signal.aborted) break;
      const deps = mode==='demo'
        ? {env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'demo',OPENAI_MODEL:'fixture'},transport:demoReviewTransport(c)}
        : {env:process.env};
      const row = await evaluateReviewCase(c,{...deps,signal:signal.signal});
      rows.push(row);
      await save();
      console.log(c.id,row.outcome);
    }
    if (signal.signal.aborted || !rows.length) await save();
    console.log('요약',resolve(dir,'summary.md'));
    if (signal.signal.aborted) process.exitCode=130;
    else if (rows.some(r=>r.outcome!=='pass')) process.exitCode=1;
  } finally {process.removeListener('SIGINT',stop);}
}
main().catch((error: unknown) => { if (printArgError(error)) return; 
  console.error(redactSecrets(error instanceof Error?error.message:'평가를 실행하지 못했습니다.',process.env));
  process.exitCode=1;
});

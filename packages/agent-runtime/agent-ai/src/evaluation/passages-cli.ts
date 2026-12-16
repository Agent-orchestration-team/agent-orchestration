import {parseArgs} from 'node:util';
import {demoPassageTransport,evaluatePassageCase,passageCases} from './passages.js';
import { printArgError } from '../cli-args.js';

async function main() {
  const {values}=parseArgs({options:{demo:{type:'boolean'},live:{type:'boolean'},case:{type:'string'},help:{type:'boolean'}}});
  if (values.help) {
    console.log('npm run evaluate:passages -- --demo\nnpm run evaluate:passages -- --live [--case '+passageCases.join('|')+']');
    return;
  }
  if (Boolean(values.demo)===Boolean(values.live)) throw new Error('--demo 또는 --live 중 하나를 지정하세요.');
  const cases=passageCases.filter(id=>values.case===undefined || values.case===id);
  if (!cases.length) throw new Error('지원하는 사례 ID를 확인하세요.');
  const cancel=new AbortController();
  const stop=()=>cancel.abort();
  process.once('SIGINT',stop);
  try {
    const deps=values.demo ? {env:{AI_BACKEND:'factchat',OPENAI_MODEL:'fixture',FACTCHAT_API_KEY:'demo'},transport:demoPassageTransport} : {};
    const rows=[];
    for(const id of cases) {
      if(cancel.signal.aborted) break;
      rows.push(await evaluatePassageCase(id,{...deps,signal:cancel.signal}));
    }
    const passed=rows.filter(r=>r.ok).length;
    console.log(JSON.stringify({mode:values.demo?'demo':'live',planned:cases.length,passed,rows},null,2));
    if(cancel.signal.aborted) process.exitCode=130;
    else if(passed!==cases.length) process.exitCode=1;
  } finally {process.removeListener('SIGINT',stop);}
}
main().catch((error: unknown) => { if (printArgError(error)) return; console.error(error instanceof Error ? error.message : '평가를 실행하지 못했습니다.');process.exitCode=1;});

import {parseArgs} from 'node:util';
import {executeWorkStep,verifyWorkStepCitations,type WorkStepResult} from './execute.js';
import {jsonFile} from './json-file.js';

const {values}=parseArgs({options:{'result-only':{type:'boolean'},help:{type:'boolean'}}});
if (values.help) {
  console.log('npm run citation-repair:demo\nnpm run --silent citation-repair:demo -- --result-only');
} else {
  await main();
}

async function main() {
  const step=await jsonFile(new URL('../../examples/step/compare-evidence.json',import.meta.url));
  const options={
    citeInputs:['trial_a','trial_b'],citationRequirements:[{outputPort:'summary',requiredInputs:['trial_a','trial_b']}],
  };
  const text='A안이 B안보다 6분 빠르다.';
  const first={inputPort:'trial_a',outputPort:'summary',quote:'A안 확정 처리 시간은 12분이다.'};
  const second={inputPort:'trial_b',outputPort:'summary',quote:'B안 확정 처리 시간은 18분이다.'};
  const cases=[
    {id:'valid_first',limit:2,initial:[first,second],answer:text,expected:'completed',calls:1},
    {id:'repair_missing_source',limit:2,initial:[first],answer:text,expected:'completed',calls:2},
    {id:'insufficient_evidence',limit:2,initial:[],answer:'A안의 성공률은 99%다.',expected:'INSUFFICIENT_EVIDENCE',calls:2},
    {id:'budget_exhausted',limit:1,initial:[first],answer:text,expected:'MODEL_CALL_LIMIT',calls:1},
  ];
  const rows=[];
  let example:WorkStepResult|undefined;
  for (const c of cases) {
    const result=await executeWorkStep(step,{
      ...options,env:{AI_BACKEND:'factchat',OPENAI_MODEL:'demo',FACTCHAT_API_KEY:'demo'},
      repairCitations:true,maxModelCalls:c.limit,transport:async(_,init)=>{
        const messages=JSON.parse(String(init?.body)).messages;
        const request=JSON.parse(messages.at(-1).content);
        let answer:unknown={result:{summary:c.answer},citations:c.initial};
        if ('frozenOutputs' in request) {
          const supportsComparison=request.frozenOutputs.summary===text &&
            [first,second].every(cite=>request.sources.some((source:{inputPort:string;passages:string[]})=>
              source.inputPort===cite.inputPort && source.passages.some(p=>p.includes(cite.quote))));
          answer=supportsComparison ? {status:'repaired',citations:[first,second]} : {status:'insufficient_evidence',citations:[]};
        }
        return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]});
      },
    });
    const observed='error' in result ? result.error.code : result.status;
    const verification=result.status==='completed' ? verifyWorkStepCitations(step,result,options) : undefined;
    const ok=observed===c.expected && result.metadata.modelCalls===c.calls &&
      (result.status!=='completed' || (result.outputs.summary===c.answer && verification?.status==='verified' && verification.citationCount===2));
    rows.push({id:c.id,ok,observed,modelCalls:result.metadata.modelCalls,repair:result.metadata.citationRepair?.status ?? null,
      verification:verification?.status ?? null});
    if (c.id==='repair_missing_source') example=result;
  }
  const passed=rows.filter(r=>r.ok).length;
  console.log(JSON.stringify(values['result-only'] ? example : {mode:'demo',passed,total:rows.length,rows},null,2));
  if (passed!==rows.length) process.exitCode=1;
}

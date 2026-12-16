import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {test} from 'node:test';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {reviewCases,reviewPlan} from '../src/evaluation/revision-cases.js';

const exec=promisify(execFile);
const run=(file:string,...args:string[])=>exec(process.execPath,['--import','tsx',file,...args],{env:{PATH:process.env.PATH}});

test('CLI에서 두 출처를 지정해 미리보고 데모 산출물을 파일로 재검증하며 잘못된 좌표는 실패 종료한다',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'evidence-'));
  try {
    const file=join(dir,'result.json'),cli='src/step/cli.ts';
    const args=['--input','examples/step/compare-evidence.json','--cite-input','trial_a','--cite-input','trial_b',
      '--require-citation','summary=trial_a','--require-citation','summary=trial_b'];
    const results=await Promise.all([run(cli,...args,'--max-model-calls','2','--repair-citations','--inspect-context'),
      run('src/step/citation-repair-demo.ts','--result-only')]);
    const preview=JSON.parse(results[0].stdout),saved=JSON.parse(results[1].stdout);
    assert.deepEqual(preview.citationRequirements,[{outputPort:'summary',requiredInputs:['trial_a','trial_b']}]);
    assert.equal(preview.maxModelCalls,2);assert.equal(preview.repairCitations,true);
    await writeFile(file,'\uFEFF'+JSON.stringify(saved));
    const verified=JSON.parse((await run(cli,...args,'--verify-citations',file)).stdout);
    assert.equal(verified.status,'verified');assert.equal(verified.citationCount,2);assert.equal(verified.metadata.modelCalls,0);
    saved.citations[1].start++;
    await writeFile(file,JSON.stringify(saved));
    await assert.rejects(run(cli,...args,'--verify-citations',file),(e:unknown)=>{
      const error=e as {code:number;stdout:string};
      return error.code===1 && JSON.parse(error.stdout).error.code==='INVALID_CITATION';
    });
  } finally {await rm(dir,{recursive:true,force:true});}
});

test('계획 CLI에서 기록과 현재 연결 자료로 저장된 작성 결과를 API 키 없이 확인한다',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'saved-draft-'));
  try {
    const c=reviewCases[0]!,q='A 처리 시간 12분',start=c.evidence.indexOf(q);
    const files=[join(dir,'plan.json'),join(dir,'sources.json'),join(dir,'result.json')] as const;
    await Promise.all([writeFile(files[0],JSON.stringify(reviewPlan)),writeFile(files[1],JSON.stringify({input:{evidence:c.evidence}})),
      writeFile(files[2],JSON.stringify({status:'completed',outputs:{decision:c.reference},metadata:{},
        citations:[{inputPort:'evidence',outputPort:'decision',quote:q,start,end:start+q.length,source:{node:'input',port:'evidence'}}]}))]);
    const result=await run('src/step/draft-cli.ts','--record',files[0],'--node','write','--sources',files[1],
      '--cite-input','evidence','--require-citation','decision=evidence','--verify-citations',files[2]);
    assert.equal(JSON.parse(result.stdout).status,'verified');
  } finally {await rm(dir,{recursive:true,force:true});}
});

import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {reviewPlan,reviewCases} from '../src/evaluation/revision-cases.js';

const exec=promisify(execFile);
test('단일 Step 및 계획 CLI가 키 없이 동일한 긴 BOM 파일을 미리보고 누락된 검색어에 실패 종료한다',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'passage-cli-'));
  const files=Object.fromEntries(['step','plan','sources','options'].map(k=>[k,join(dir,k+'.json')]));
  const write=(key:string,data:unknown)=>writeFile(files[key]!, '\uFEFF'+JSON.stringify(data));
  const c=reviewCases[0]!;
  const evidence='기록'.repeat(26000)+'\r\n'+c.evidence;
  const run=(cli:string,args:string[])=>exec(process.execPath,['--import','tsx',cli,...args],{
    env:{PATH:process.env.PATH},maxBuffer:512_000,
  });
  try {
    await Promise.all([
      write('plan',reviewPlan),write('sources',{input:{evidence},write:{decision:c.draft}}),
      write('options',[{port:'evidence',mode:'terms',terms:['A 처리 시간 12분'],radius:8}]),
      write('step',{stepId:'measure',prompt:'요약',inputs:[{type:'text',port:'evidence',source:{node:'input',port:'evidence'},value:evidence}],
        outputs:[{name:'summary',type:'text'}]}),
    ]);
    const opts=['--passages',files.options!,'--inspect-context','--cite-input','evidence'];
    const direct=['--input',files.step!,...opts];
    const results=await Promise.all([run('src/step/cli.ts',direct),
      run('src/step/draft-cli.ts',['--record',files.plan!,'--sources',files.sources!,'--node','review',...opts])]);
    const reports=results.map(r=>JSON.parse(r.stdout));
    for(const r of reports) {
      assert.equal(r.status,'ready');assert.equal(r.metadata.modelCalls,0);
      assert.ok(r.userMessageLength<=r.limit);assert.deepEqual(r.citedPorts,['evidence']);
    }
    assert.deepEqual(reports[0].metadata.contextSelection.inputs,reports[1].metadata.contextSelection.inputs);
    await write('options',[{port:'evidence',mode:'terms',terms:['없는 기록']}]);
    await assert.rejects(run('src/step/cli.ts',direct),(error:unknown)=>{
      const e=error as {code:number;stdout:string};
      return e.code===1 && JSON.parse(e.stdout).error.code==='PASSAGE_NOT_FOUND';
    });
  } finally {await rm(dir,{recursive:true,force:true});}
});

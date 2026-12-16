import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {budgetedExecutor,costText,DEFAULT_PRICING,loadPricing,runCost,tokenLimit} from '../src/workflow/cost.js';
import type {WorkflowRun} from '../src/workflow/records.js';
import type {StepExecutor} from '../src/workflow/schema.js';

const meta=(model:string|null,calls:number,tokens:number|null,extra:Record<string,unknown>={})=>({provider:'claude',model,execution:'Model',modelCalls:calls,toolCalls:[],
  usage:tokens===null?null:{input_tokens:tokens-100,output_tokens:100,total_tokens:tokens},...extra});
const run=(steps:{id:string;metadata?:unknown}[])=>({steps}) as unknown as WorkflowRun;

test('토큰은 사용량 보고 합계, 크레딧은 요금표로 추정, 재사용 단계는 0',()=>{
  const c=runCost(run([{id:'a',metadata:meta('claude-haiku-5-5',1,6000)},{id:'b',metadata:meta('claude-haiku-5-5',2,3000)},
    {id:'c',metadata:meta('claude-haiku-5-5',0,null,{reusedFrom:{runId:'r',stepId:'c'}})},{id:'d'}]),{...DEFAULT_PRICING,krwPerCredit:50});
  assert.equal(c.tokens,9000);assert.equal(c.calls,3);
  assert.ok(Math.abs(c.credits!-3)<1e-9);assert.ok(Math.abs(c.krw!-150)<1e-6);
  assert.deepEqual(c.lines.map(l=>l.reused),[false,false,true]);
  assert.match(costText(c),/합계: 호출 3회, 토큰 9,000, 추정 크레딧 3, 약 150원/);
  assert.match(costText(c),/c: 재사용\(호출 없음\)/);
});

test('요금표에 없는 모델과 사용량 미보고는 추정하지 않고 알 수 없음으로 둔다',()=>{
  const c=runCost(run([{id:'a',metadata:meta('gpt-x',1,5000)},{id:'b',metadata:meta('claude-haiku',1,null)}]));
  assert.equal(c.credits,null);assert.equal(c.tokens,null);assert.deepEqual(c.unpricedModels,['gpt-x']);
  assert.match(costText(c),/요금표에 없는 모델: gpt-x/);
});

test('요금표 파일과 원화 환산을 환경 변수로 바꾸고, 잘못된 값은 거부한다',()=>{
  const file=join(mkdtempSync(join(tmpdir(),'price-')),'p.json');
  writeFileSync(file,JSON.stringify({rules:[{match:'Sonnet',creditsPer1kTokens:1}],krwPerCredit:null}));
  const p=loadPricing({AGENT_PRICING_FILE:file,AGENT_KRW_PER_CREDIT:'10'});
  assert.equal(p.rules[0]!.match,'sonnet');assert.equal(p.krwPerCredit,10);
  assert.throws(()=>loadPricing({AGENT_KRW_PER_CREDIT:'-1'}),/양수/);
  writeFileSync(file,JSON.stringify({rules:[{match:'x'}]}));
  assert.throws(()=>loadPricing({AGENT_PRICING_FILE:file}),/요금표 형식/);
  assert.equal(tokenLimit({}),null);assert.equal(tokenLimit({AGENT_MAX_RUN_TOKENS:'5000'}),5000);
  assert.throws(()=>tokenLimit({AGENT_MAX_RUN_TOKENS:'0'}),/1 이상/);
});

test('토큰 한도: 다 쓰면 다음 단계는 모델을 부르지 않고 RUN_TOKEN_LIMIT로 멈춘다',async()=>{
  let calls=0;
  const inner:StepExecutor=async()=>{calls++;return {ok:true,text:'x',metadata:meta('m',1,3000) as never};};
  const exec=budgetedExecutor(inner,5000);
  const input={step:{id:'s',provider:'openai'},goal:'g',previous:[]} as never;
  assert.equal((await exec(input)).ok,true);
  assert.equal((await exec(input)).ok,true);
  const third=await exec(input);
  assert.equal(third.ok,false);assert.equal(calls,2);
  assert.equal(!third.ok&&third.errorCode,'RUN_TOKEN_LIMIT');
});

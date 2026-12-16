import assert from 'node:assert/strict';
import {test} from 'node:test';
import definition from '../workflows/work-step-chain.json' with {type:'json'};
import {WorkflowSchema} from '../src/workflow/schema.js';
import {SqliteWorkflowStore} from '../src/workflow/sqlite-store.js';
import {runWorkflow,resumeWorkflow,rerunWorkflow} from '../src/workflow/runner.js';
import {liveExecutor} from '../src/workflow/executors.js';
import {parseRunRecord} from '../src/workflow/records.js';

const env={AI_BACKEND:'direct',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'runtime-default'};
const source='첫 번째 실험은 12분이 걸렸다.';
const fast={baseDelayMs:0,maxDelayMs:0};
const completion=(value:unknown,tokens=7)=>Response.json({
  status:'completed',usage:{input_tokens:tokens-2,output_tokens:2,total_tokens:tokens},
  output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],
});
// The first step must quote the goal it summarized.
function cited() {
  const wf=WorkflowSchema.parse(structuredClone(definition));
  wf.steps[0]!.workStep!.evidence={citeInputs:['notes']};
  return wf;
}
const citedSummary={result:{summary:'12분이 걸렸다'},citations:[{inputPort:'notes',outputPort:'summary',quote:'12분이 걸렸다'}]};

test('Work Step 실행 기록에 공급자·모델·논리 호출 수·토큰 사용량을 저장한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const replies=[completion({summary:'요약'},7),completion({message:'전달문'},11)];
  const run=await runWorkflow(definition,source,liveExecutor({env,transport:async()=>replies.shift()!}),undefined,{store});
  assert.equal(run.status,'Completed');
  const saved=parseRunRecord(store.get(run.runId));
  assert.deepEqual(saved.steps.map(s=>s.metadata?.usage?.total_tokens),[7,11]);
  assert.deepEqual(saved.steps.map(s=>[s.metadata?.provider,s.metadata?.model,s.metadata?.modelCalls]),
    [['openai','runtime-default',1],['openai','runtime-default',1]]);
  assert.equal(saved.steps[0]!.metadata?.providerRetries,undefined);
});

test('evidence.citeInputs를 AI 실행기에 전달하고 검증된 인용을 단계 기록에 남긴다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const bodies:any[]=[];
  const replies=[completion(citedSummary),completion({message:'전달문'})];
  const run=await runWorkflow(cited(),source,liveExecutor({env,transport:async(_,init)=>{bodies.push(JSON.parse(String(init?.body)));return replies.shift()!;}}),undefined,{store});
  assert.equal(run.status,'Completed');
  assert.match(bodies[0].instructions,/citations/);
  const [citation]=parseRunRecord(store.get(run.runId)).steps[0]!.citations!;
  assert.deepEqual({...citation,start:undefined,end:undefined},
    {outputPort:'summary',inputPort:'notes',source:{node:'input',port:'goal'},quote:'12분이 걸렸다',start:undefined,end:undefined});
  assert.equal(source.slice(citation!.start,citation!.end),'12분이 걸렸다');
  assert.equal(run.steps[1]!.citations,undefined);
});

test('인용 대상 포트가 단계 입력에 없으면 정의를 거절한다',()=>{
  const wf=structuredClone(definition) as any;
  wf.steps[0].workStep.evidence={citeInputs:['missing']};
  assert.equal(WorkflowSchema.safeParse(wf).success,false);
});

test('실패한 단계도 소비한 사용량과 재시도 기록, 정규화된 공급자 오류를 남긴다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  let calls=0;
  const run=await runWorkflow(definition,source,liveExecutor({env,providerRetry:{...fast,maxRetries:1},transport:async()=>{
    calls++;return new Response('',{status:429});
  }}),undefined,{store});
  assert.equal(run.status,'Failed');assert.equal(calls,2);
  const step=parseRunRecord(store.get(run.runId)).steps[0]!;
  assert.equal(step.errorCode,'MODEL_ERROR');
  assert.deepEqual(step.providerError,{code:'PROVIDER_RATE_LIMIT',retryable:true,status:429});
  assert.deepEqual(step.metadata?.providerRetries,[{attempt:1,status:429,reason:'rate_limit',delayMs:0}]);
  assert.equal(step.metadata?.modelCalls,1);
});

test('일시 오류 후 재시도로 성공하면 단계는 완료되고 재시도 기록만 남는다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const replies=[new Response('',{status:503}),completion({summary:'요약'}),completion({message:'전달문'})];
  const run=await runWorkflow(definition,source,liveExecutor({env,providerRetry:fast,transport:async()=>replies.shift()!}),undefined,{store});
  assert.equal(run.status,'Completed');
  assert.equal(run.steps[0]!.providerError,undefined);
  assert.equal(run.steps[0]!.metadata?.providerRetries?.[0]?.status,503);
  assert.equal(run.steps[1]!.metadata?.providerRetries,undefined);
});

test('재개·부분 재실행은 재사용한 단계의 사용량과 인용을 그대로 유지한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const first=[completion(citedSummary,9),new Response('',{status:400})];
  const failed=await runWorkflow(cited(),source,liveExecutor({env,transport:async()=>first.shift()!}),undefined,{store,mode:'live'});
  assert.equal(failed.status,'Failed');
  let calls=0;
  const resumed=await resumeWorkflow(failed.runId,liveExecutor({env,transport:async()=>{calls++;return completion({message:'전달문'},4);}}),undefined,{store,mode:'live'});
  assert.equal(resumed.status,'Completed');assert.equal(calls,1);
  assert.equal(resumed.steps[0]!.metadata?.usage?.total_tokens,9);
  assert.equal(resumed.steps[0]!.citations?.length,1);
  assert.equal(resumed.steps[1]!.metadata?.usage?.total_tokens,4);
  const rerun=await rerunWorkflow(resumed.runId,'write',liveExecutor({env,transport:async()=>completion({message:'새 전달문'},5)}),undefined,{store,mode:'live'});
  assert.deepEqual(rerun.steps.map(s=>s.metadata?.usage?.total_tokens),[9,5]);
  assert.equal(rerun.steps[0]!.citations?.length,1);
  assert.doesNotThrow(()=>parseRunRecord(store.get(rerun.runId)));
});

test('저장 기록 검사는 단계 상태와 맞지 않는 메타데이터·인용·공급자 오류를 거절한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const replies=[completion(citedSummary),completion({message:'전달문'})];
  const run=await runWorkflow(cited(),source,liveExecutor({env,transport:async()=>replies.shift()!}),undefined,{store});
  const saved=store.get(run.runId)!;
  const tamper=(change:(r:any)=>void)=>{const copy=structuredClone(saved) as any;change(copy);return copy;};
  assert.throws(()=>parseRunRecord(tamper(r=>{r.steps[1].citations=r.steps[0].citations;})));
  assert.throws(()=>parseRunRecord(tamper(r=>{r.steps[0].providerError={code:'PROVIDER_AUTH',retryable:false};})));
  assert.throws(()=>parseRunRecord(tamper(r=>{r.steps[0].metadata.execution='Model';r.steps[0].resolvedExecution='Agent';})));
  assert.throws(()=>parseRunRecord(tamper(r=>{r.steps[0].metadata.usage.total_tokens=-1;})));
  assert.doesNotThrow(()=>parseRunRecord(saved));
});

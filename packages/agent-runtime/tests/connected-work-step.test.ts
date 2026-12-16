import assert from 'node:assert/strict';
import {test} from 'node:test';
import definition from '../workflows/work-step-chain.json' with {type:'json'};
import {WorkflowSchema} from '../src/workflow/schema.js';
import {SqliteWorkflowStore} from '../src/workflow/sqlite-store.js';
import {runWorkflow,resumeWorkflow,rerunWorkflow,approveWorkflow} from '../src/workflow/runner.js';
import {liveExecutor} from '../src/workflow/executors.js';
import {createService} from '../src/ipc/service.js';
import type {Message} from '../src/ipc/protocol.js';
import {parseRunRecord} from '../src/workflow/records.js';

const env={AI_BACKEND:'direct',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'runtime-default'};
const source='첫 번째 실험은 12분이 걸렸다.';
const completion=(value:unknown)=>Response.json({
  status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],
});
const request=(requestId:string,method:string,params:unknown)=>JSON.stringify({protocolVersion:1,requestId,method,params});
const start=(workflow:unknown)=>request('r1','run.start',{workflow,goal:source,mode:'live'});

test('run.start가 선택한 모델과 지시를 전달하고 구조화된 출력에서 명시한 포트만 다음 단계에 연결한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const wf=WorkflowSchema.parse(definition);
  const first=wf.steps[0]!.workStep!,second=wf.steps[1]!.workStep!;
  first.model='chosen-model';second.model='followup-model';
  first.outputs=[{type:'structured',name:'summary',fields:[{name:'minutes',type:'number'}]},{type:'text',name:'private'}];
  const requests:Record<string,any>[]=[];
  const service=createService(store,()=>{},{env:{AI_BACKEND:'direct',OPENAI_API_KEY:'fixture'},transport:async(_,init)=>{
    requests.push(JSON.parse(String(init?.body)));
    return requests.length===1 ? completion({summary:{minutes:12},private:'첫 번째 단계에만 있는 문장'}) : completion({message:'12분'});
  }});
  await service(start(wf));
  const run=store.get(store.list()[0]!.runId)!;
  assert.equal(run.status,'Completed');assert.equal(requests.length,2);
  assert.deepEqual(requests.map(b=>b.model),['chosen-model','followup-model']);
  assert.deepEqual(JSON.parse(requests[0]!.input).inputs,[{port:'notes',source:{node:'input',port:'goal'},type:'text',value:source}]);
  const next=JSON.parse(requests[1]!.input);
  assert.equal(next.task,second.prompt);
  assert.deepEqual(next.inputs,[{port:'abstract',type:'structured',source:{node:'summarize',port:'summary'},value:{minutes:12}}]);
  assert.ok(!JSON.stringify(requests[1]).includes('첫 번째 단계에만 있는 문장'));
  assert.deepEqual(run.steps[1]!.outputs,{message:'12분'});
  assert.deepEqual(run.steps[0]!.outputs!.summary,{minutes:12});
  assert.equal(run.steps[1]!.output,'12분');
});

test('출력이 계약을 위반하거나 공급자가 실패하면 사유·코드를 저장하고 다음 단계를 건너뛴다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  for(const [response,code] of [[completion({wrong:'잘못된 포트'}),'INVALID_OUTPUT'],[new Response('',{status:503}),'MODEL_ERROR']] as const){
    let calls=0;
    const run=await runWorkflow(definition,source,liveExecutor({env,providerRetry:{baseDelayMs:0,maxDelayMs:0},
      transport:async()=>{calls++;return response;}}),undefined,{store});
    assert.equal(run.status,'Failed');assert.deepEqual(run.steps.map(s=>s.status),['Failed','Skipped']);
    // 503 is transient: the first request and two automatic retries, still one logical model call.
    assert.equal(calls,code==='MODEL_ERROR' ? 3 : 1);
    assert.equal(run.steps[0]!.metadata?.modelCalls,1);
    assert.deepEqual(run.steps[0]!.providerError,code==='MODEL_ERROR' ? {code:'PROVIDER_UNAVAILABLE',retryable:true,status:503} : undefined);
    assert.equal(run.steps[0]!.metadata?.providerRetries?.length,code==='MODEL_ERROR' ? 2 : undefined);assert.equal(run.steps[0]!.errorCode,code);assert.ok(run.steps[0]!.error);
    assert.equal(run.steps[0]!.outputs,undefined);assert.equal(store.get(run.runId)!.steps[0]!.errorCode,code);
  }
});

test('진행 중 run.cancel은 늦게 도착한 성공 응답을 폐기하고 후속 호출을 막는다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  let markStarted!:()=>void,release!:(r:Response)=>void;
  const started=new Promise<void>(resolve=>{markStarted=resolve;});
  const finish=new Promise<Response>(resolve=>{release=resolve;});
  let calls=0;
  const messages:Message[]=[];
  const service=createService(store,m=>messages.push(m),{env,transport:async()=>{calls++;markStarted();return finish;}});
  const running=service(start(definition));await started;
  await service(request('cancel','run.cancel',{targetRequestId:'r1'}));
  release(completion({summary:'늦은 응답'}));await running;
  const run=store.get(store.list()[0]!.runId)!;
  assert.equal(run.status,'Cancelled');assert.equal(calls,1);
  assert.deepEqual(run.steps.map(s=>s.status),['Cancelled','Skipped']);
  assert.equal(run.steps[0]!.outputs,undefined);assert.equal(run.steps[0]!.errorCode,'CANCELLED');assert.ok(run.steps[0]!.error);
  assert.ok(!messages.some(m=>m.type==='event' && m.status==='Completed'));
});

test('도구 사용은 호스트 허용 목록에 따르며 요청된 text_stats 결과가 실제 도구 왕복에 전달된다',async()=>{
  const wf=WorkflowSchema.parse(definition);
  wf.steps=wf.steps.slice(0,1);wf.steps[0]!.workStep!.tools=['text_stats'];
  let calls=0;
  const denied=await runWorkflow(wf,source,liveExecutor({env,transport:async()=>{calls++;return completion({});}}));
  assert.equal(denied.steps[0]!.errorCode,'TOOL_UNAVAILABLE');assert.equal(calls,0);
  const requests:Record<string,any>[]=[];
  const stepOutputs:Awaited<ReturnType<ReturnType<typeof liveExecutor>>>[]=[];
  const live=liveExecutor({env,allowedTools:['text_stats'],transport:async(_,init)=>{
    requests.push(JSON.parse(String(init?.body)));
    return requests.length===1 ? Response.json({status:'completed',output:[{type:'function_call',call_id:'t1',name:'text_stats',arguments:'{"text":"hello world"}'}]}) : completion({summary:'2 words'});
  }});
  const granted=await runWorkflow(wf,source,async input=>{const out=await live(input);stepOutputs.push(out);return out;});
  // What the tool returned goes to the step result for the model reviewer, never into the run record (the app contract).
  assert.deepEqual(stepOutputs[0]!.toolResults,[{name:'text_stats',args:{text:'hello world'},ok:true,data:{characters:11,words:2,lines:1}}]);
  assert.ok(!('toolResults' in (stepOutputs[0]!.metadata ?? {})));
  assert.ok(!('toolResults' in (granted.steps[0]!.metadata ?? {})));
  assert.doesNotThrow(()=>parseRunRecord(structuredClone(granted)));
  assert.equal(granted.status,'Completed');assert.equal(requests.length,2);
  assert.deepEqual(requests[0]!.tools.map((tool:{name:string})=>tool.name),['text_stats']);
  const toolOutput=requests[1]!.input.at(-1);
  assert.equal(toolOutput.type,'function_call_output');assert.equal(JSON.parse(toolOutput.output).data.words,2);
});

test('재개·부분 재실행·승인 후에 저장된 이름별 포트를 재사용한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  let calls=0;
  const executor=liveExecutor({env,transport:async(_,init)=>{
    const prompt=JSON.parse(JSON.parse(String(init?.body)).input);
    calls++;
    if (prompt.inputs[0].port==='notes') return completion({summary:'기존 요약'});
    assert.equal(prompt.inputs[0].value,'기존 요약');
    return calls===2 ? completion({other:1}) : completion({message:'전달'});
  }});
  const old=await runWorkflow(definition,source,executor,undefined,{store});
  const resumed=await resumeWorkflow(old.runId,executor,undefined,{store,mode:'live'});
  const rerun=await rerunWorkflow(resumed.runId,'write',executor,undefined,{store,mode:'live'});
  assert.equal(rerun.status,'Completed');assert.equal(calls,4);
  const review=WorkflowSchema.parse(definition);review.steps[1]!.reviewBefore=true;
  const waiting=await runWorkflow(review,source,executor,undefined,{store});
  assert.equal(waiting.status,'Attention');
  const approved=await approveWorkflow(waiting.runId,'write',executor,undefined,{store,mode:'live'});
  assert.equal(approved.status,'Completed');assert.equal(calls,6);
  for(const run of [resumed,rerun,approved])assert.deepEqual(store.get(run.runId)!.steps[0]!.outputs,{summary:'기존 요약'});
  const tampered=structuredClone(approved);delete tampered.steps[0]!.outputs;
  assert.throws(()=>parseRunRecord(tampered));
});

test('알 수 없는 포트·미래 단계·중복 입력은 실행 전에 거부한다',()=>{
  for(const binding of [{port:'x',from:'step',stepId:'write',outputPort:'message'},
    {port:'x',from:'step',stepId:'summarize',outputPort:'missing'},{port:'abstract',from:'goal'}]){
    const wf=structuredClone(definition);
    const second=wf.steps[1]!.workStep;
    assert.equal(WorkflowSchema.safeParse({...wf,steps:[wf.steps[0],{...wf.steps[1],workStep:{...second,bindings:[...second.bindings,binding]}}]}).success,false);
  }
});

test('기존 문자열 Step과 새 명명 포트를 양 방향으로 연결하고 기존 입력 형태를 유지한다',async()=>{
  const wf=WorkflowSchema.parse(definition);
  const first=wf.steps[0]!;
  const plan={...wf,steps:[
    {id:'old',provider:first.provider,agent:first.agent},
    {...first,workStep:{...first.workStep!,bindings:[{from:'step',port:'notes',stepId:'old',outputPort:'output'}]}},
    {id:'legacy',provider:first.provider,agent:first.agent},
  ]};
  let count=0;
  const run=await runWorkflow(plan,source,liveExecutor({env,transport:async(_,init)=>{
    const wire=JSON.parse(String(init?.body));
    if (++count===2) {
      assert.equal(JSON.parse(wire.input).inputs[0].value,'옛날 결과');return completion({summary:'새 요약'});
    }
    if (count===3) {
      assert.ok(wire.input.includes('새 요약'));assert.ok(!wire.input.includes('outputTypes'));
    }
    return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:'옛날 결과'}]}]});
  }}));
  assert.equal(run.status,'Completed');assert.equal(count,3);
});

test('Work Step timeout은 사용자 취소와 구분하고 출력 없는 실패로 저장한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const wf=WorkflowSchema.parse(definition);wf.steps[0]!.timeoutMs=100;
  const run=await runWorkflow(wf,source,liveExecutor({env,transport:async(_,init)=>{
    await new Promise<void>(resolve=>init!.signal!.addEventListener('abort',()=>resolve(),{once:true}));
    return completion({summary:'늦은 결과'});
  }}),undefined,{store});
  assert.equal(run.status,'Failed');assert.equal(run.steps[0]!.errorCode,'STEP_TIMEOUT');
  assert.equal(run.steps[0]!.outputs,undefined);assert.equal(run.steps[1]!.status,'Skipped');
});

test('Runtime: 10,000자를 넘는 고정 입력도 workflow에 넣을 수 있고, 실행 때 자동 발췌해 기록한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const filler=(tag:string)=>Array.from({length:300},(_,i)=>`${tag} ${i}: 일반 공지와 일정 안내, 주차와 다과 준비에 관한 문장입니다.`).join('\n');
  const long=`${filler('앞')}\n고객: 환불 처리 기한을 알려주세요.\n${filler('뒤')}`;
  assert.ok(long.length>10000);
  const wf=WorkflowSchema.parse({schemaVersion:1,id:'long',name:'긴 자료',steps:[{id:'extract',provider:'openai',workStep:{
    prompt:'원문에서 환불 관련 요구를 정리한다.',inputs:[{port:'transcript',type:'text',source:{node:'input',port:'transcript'},value:long}],
    outputs:[{type:'text',name:'refund'}]}}]});
  const sent:string[]=[];
  // v0.58.42부터 한도는 모델 문맥 크기에서 계산하므로(25,000자는 넘지 않음) 10,000자로 낮춰 발췌를 일으킨다.
  const limited={...env,AGENT_MAX_INPUT_CHARS:'10000'};
  const run=await runWorkflow(wf,'환불 요구 정리',liveExecutor({env:limited,transport:async(_,init)=>{sent.push(String(init?.body));return completion({refund:'처리 기한 안내'});}}),undefined,{store,mode:'live'});
  assert.equal(run.status,'Completed',JSON.stringify(run.steps[0]));
  assert.match(sent[0]!,/환불 처리 기한을 알려주세요/);
  const meta=run.steps[0]!.metadata!;
  assert.ok(meta.contextSelection!.auto!.keywords.includes('환불'));
  assert.equal(meta.contextSelection!.inputs[0]!.sourceLength,long.length);
  assert.equal(parseRunRecord(store.get(run.runId)).steps[0]!.status,'Completed');
});

test('다시 실행: 입력 키가 같은 뒤쪽 단계는 저장된 결과를 재사용하고, 시작 단계와 바뀐 입력을 받는 단계만 모델을 부른다',async t=>{
  const {unchangedResults}=await import('../src/workflow/reuse.js');
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const ws=(prompt:string,bindings:unknown[])=>({prompt,bindings,outputs:[{type:'text',name:'out'}]});
  const wf=WorkflowSchema.parse({schemaVersion:1,id:'reuse',name:'재사용',steps:[
    {id:'draft',provider:'openai',workStep:ws('초안을 쓴다.',[{port:'goal',from:'goal'}])},
    {id:'glossary',provider:'openai',workStep:ws('용어집을 만든다.',[{port:'goal',from:'goal'}])},
    {id:'review',provider:'openai',workStep:ws('초안을 검토한다.',[{port:'draft',from:'step',stepId:'draft',outputPort:'out'}])},
  ]});
  let n=0;const answers:string[]=[];
  const transport=async(_:unknown,init?:RequestInit)=>{n++;const task=JSON.parse(JSON.parse(String(init?.body)).input).task;
    answers.push(task);return completion({out:task==='초안을 쓴다.'?`초안 v${n}`:`${task} 결과 ${n}`});};
  const first=await runWorkflow(wf,'보고서',liveExecutor({env,transport}),undefined,{store,mode:'live'});
  assert.equal(first.status,'Completed');assert.equal(n,3);
  assert.ok(first.steps.every(s=>/^[0-9a-f]{64}$/.test(s.metadata!.inputKey!)));
  answers.length=0;  // n keeps counting, so the new draft differs (초안 v4) and review must run again.
  const again=await rerunWorkflow(first.runId,'draft',liveExecutor({env,transport,reuse:unchangedResults(first,'draft')}),undefined,{store,mode:'live'});
  assert.equal(again.status,'Completed');
  assert.deepEqual(answers,['초안을 쓴다.','초안을 검토한다.'],'용어집은 입력이 같아 재사용');
  const glossary=again.steps.find(s=>s.id==='glossary')!;
  assert.deepEqual(glossary.metadata!.reusedFrom,{runId:first.runId,stepId:'glossary'});
  assert.equal(glossary.metadata!.modelCalls,0);assert.equal(glossary.metadata!.usage,null);
  assert.equal(glossary.output,first.steps[1]!.output);
  assert.equal(again.steps.find(s=>s.id==='review')!.metadata!.reusedFrom,undefined);
});

test('다시 실행: 시작 단계 답이 이전과 같으면 그 뒤 단계도 모두 재사용한다',async t=>{
  const {unchangedResults}=await import('../src/workflow/reuse.js');
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const ws=(prompt:string,bindings:unknown[])=>({prompt,bindings,outputs:[{type:'text',name:'out'}]});
  const wf=WorkflowSchema.parse({schemaVersion:1,id:'same',name:'같은 답',steps:[
    {id:'a',provider:'openai',workStep:ws('정리한다.',[{port:'goal',from:'goal'}])},
    {id:'b',provider:'openai',workStep:ws('검토한다.',[{port:'a',from:'step',stepId:'a',outputPort:'out'}])}]});
  let calls=0;const transport=async()=>{calls++;return completion({out:'같은 답'});};
  const first=await runWorkflow(wf,'목표',liveExecutor({env,transport}),undefined,{store,mode:'live'});
  calls=0;
  const again=await rerunWorkflow(first.runId,'a',liveExecutor({env,transport,reuse:unchangedResults(first,'a')}),undefined,{store,mode:'live'});
  assert.equal(again.status,'Completed');assert.equal(calls,1);
  assert.equal(again.steps[0]!.metadata!.reusedFrom,undefined,'시작 단계는 항상 다시 실행');
  assert.ok(again.steps[1]!.metadata!.reusedFrom);
});

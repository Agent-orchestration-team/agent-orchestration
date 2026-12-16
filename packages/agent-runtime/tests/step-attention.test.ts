import assert from 'node:assert/strict';
import {test} from 'node:test';
import definition from '../workflows/work-step-chain.json' with {type:'json'};
import {WorkflowSchema} from '../src/workflow/schema.js';
import {SqliteWorkflowStore} from '../src/workflow/sqlite-store.js';
import {runWorkflow,approveWorkflow,respondWorkflow,rerunWorkflow} from '../src/workflow/runner.js';
import {liveExecutor} from '../src/workflow/executors.js';
import {parseRunRecord} from '../src/workflow/records.js';
import {createService} from '../src/ipc/service.js';
import type {Message} from '../src/ipc/protocol.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'fixture',OPENAI_MODEL:'m'};
const source='A안과 B안을 비교해 줘.';
const usage={prompt_tokens:1,completion_tokens:1,total_tokens:2};
const done=(value:unknown)=>Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}],usage});
const searchTurn=()=>Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
  {id:'s1',type:'function',function:{name:'web_search',arguments:'{"query":"A안 B안"}'}}]}}],usage});
const hits={ok:true as const,results:[{title:'비교',url:'https://example.com/x',snippet:'A안이 빠르다'}]};

function asking() {
  const wf=WorkflowSchema.parse(structuredClone(definition));
  wf.steps[0]!.workStep!.allowClarification=true;
  return wf;
}
function searching() {
  const wf=WorkflowSchema.parse(structuredClone(definition));
  wf.steps[0]!.workStep!.execution='Agent';
  wf.steps[0]!.workStep!.tools=['web_search'];
  return wf;
}
function script(...replies:Response[]) {
  const bodies:any[]=[];
  return {bodies,transport:async(_:unknown,init?:RequestInit)=>{bodies.push(JSON.parse(String(init?.body)));const r=replies.shift();if(!r)throw Error('extra');return r;}};
}

test('질문 허용 단계가 질문하면 Attention으로 멈추고, run.respond 답변을 user_clarification 입력으로 넘겨 이어서 실행한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const first=script(done({status:'needs_input',outputs:null,questions:['비교 기준은 무엇인가요?']}));
  const paused=await runWorkflow(asking(),source,liveExecutor({env,transport:first.transport}),undefined,{store,mode:'live'});
  assert.equal(paused.status,'Attention');
  assert.deepEqual(paused.steps.map(s=>s.status),['Attention','Pending']);
  assert.deepEqual(paused.steps[0]!.attention,{kind:'input',questions:['비교 기준은 무엇인가요?']});
  assert.equal(paused.steps[0]!.metadata?.modelCalls,1);
  assert.doesNotThrow(()=>parseRunRecord(store.get(paused.runId)));
  await assert.rejects(approveWorkflow(paused.runId,'summarize',liveExecutor({env}),undefined,{store,mode:'live'}),/답변이 필요/);

  const second=script(done({status:'completed',outputs:{summary:'속도 기준 요약'},questions:[]}),done({message:'전달문'}));
  const resumed=await respondWorkflow(paused.runId,'summarize','처리 속도',liveExecutor({env,transport:second.transport}),undefined,{store,mode:'live'});
  assert.equal(resumed.status,'Completed');
  assert.equal(resumed.parentRunId,paused.runId);
  const inputs=JSON.parse(second.bodies[0].messages[1].content).inputs;
  assert.deepEqual(inputs.at(-1),{port:'user_clarification',type:'structured',source:{node:'input',port:'user_clarification'},
    value:{answers:[{questions:['비교 기준은 무엇인가요?'],answer:'처리 속도'}]}});
  assert.equal(resumed.clarifications?.[0]?.answer,'처리 속도');
  assert.doesNotThrow(()=>parseRunRecord(store.get(resumed.runId)));
});

test('승인이 필요한 도구 요청은 Attention으로 멈추고, 승인 후에는 그 단계에서만 도구를 실행한다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  let searched=0;
  const webSearch=async()=>{searched++;return hits;};
  const first=script(searchTurn());
  const paused=await runWorkflow(searching(),source,liveExecutor({env,allowedTools:['web_search'],webSearch,transport:first.transport}),undefined,{store,mode:'live'});
  assert.equal(paused.status,'Attention');assert.equal(searched,0);
  assert.deepEqual(paused.steps[0]!.attention,{kind:'approval',tool:'web_search',args:{query:'A안 B안'},risk:'MEDIUM',mutating:false});
  await assert.rejects(respondWorkflow(paused.runId,'summarize','네',liveExecutor({env}),undefined,{store,mode:'live'}),/답변을 기다리는/);

  const second=script(searchTurn(),done({summary:'요약'}),done({message:'전달문'}));
  const approved=await approveWorkflow(paused.runId,'summarize',liveExecutor({env,allowedTools:['web_search'],webSearch,transport:second.transport}),undefined,{store,mode:'live'});
  assert.equal(approved.status,'Completed');assert.equal(searched,1);
  assert.deepEqual(approved.toolApprovals?.map(a=>[a.stepId,a.tool]),[['summarize','web_search']]);
  assert.equal(approved.approvedSteps,undefined);
  assert.deepEqual(approved.steps[0]!.metadata?.toolCalls,[{name:'web_search',ok:true}]);

  // A rerun from the approved step drops its approval: the user is asked again.
  const third=script(searchTurn());
  const rerun=await rerunWorkflow(approved.runId,'summarize',liveExecutor({env,allowedTools:['web_search'],webSearch,transport:third.transport}),undefined,{store,mode:'live'});
  assert.equal(rerun.status,'Attention');assert.equal(rerun.toolApprovals,undefined);
});

test('IPC: web_search는 tool.request 이벤트로 호스트에 묻고, run.respond로 답변을 받는다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const sent:Message[]=[];
  let wake!:(m:Extract<Message,{event:'tool.request'}>)=>void;
  const requested=new Promise<Extract<Message,{event:'tool.request'}>>(r=>{wake=r;});
  const replies=[searchTurn(),done({summary:'요약'}),done({message:'전달문'})];
  const service=createService(store,m=>{sent.push(m);if(m.type==='event' && m.event==='tool.request')wake(m);},
    {env,allowedTools:['web_search'],toolPolicy:{web_search:'ALLOW'},transport:async()=>replies.shift()!});
  const frame=(requestId:string,method:string,params:unknown)=>JSON.stringify({protocolVersion:1,requestId,method,params});
  const running=service(frame('r1','run.start',{mode:'live',goal:source,workflow:searching()}));
  const event=await requested;
  assert.equal(event.tool,'web_search');assert.equal(event.tool==='web_search' && event.query,'A안 B안');
  const {toolIdempotencyKey}=await import('agent-ai-execution');
  assert.equal(event.idempotencyKey,toolIdempotencyKey({runId:event.runId,stepId:event.stepId},'web_search',{query:'A안 B안'}));
  // A reply shaped for another tool is refused.
  await service(frame('bad','tool.respond',{callId:event.callId,runId:event.runId,stepId:event.stepId,reply:{ok:true,text:'x'}}));
  await service(frame('ok','tool.respond',{callId:event.callId,runId:event.runId,stepId:event.stepId,reply:hits}));
  await running;
  const responses=sent.filter(m=>m.type==='response');
  assert.equal((responses.find(m=>m.requestId==='bad') as any).error.code,'UNKNOWN_TOOL_CALL');
  assert.equal((responses.find(m=>m.requestId==='r1') as any).data.run.status,'Completed');

  const ask=createService(store,m=>sent.push(m),{env,transport:script(done({status:'needs_input',outputs:null,questions:['기준?']}),
    done({status:'completed',outputs:{summary:'요약'},questions:[]}),done({message:'전달문'})).transport});
  await ask(frame('a1','run.start',{mode:'live',goal:source,workflow:asking()}));
  const paused=(sent.at(-1) as any).data.run;
  assert.equal(paused.status,'Attention');
  await ask(frame('a2','run.respond',{runId:paused.runId,mode:'live',stepId:'summarize',answer:'속도'}));
  assert.equal((sent.at(-1) as any).data.run.status,'Completed');
});

test('기록 검사: 질문·승인 상태는 Work Step의 Attention에만 붙는다',async t=>{
  const store=new SqliteWorkflowStore(':memory:');t.after(()=>store.close());
  const paused=await runWorkflow(asking(),source,liveExecutor({env,transport:script(done({status:'needs_input',outputs:null,questions:['기준?']})).transport}),undefined,{store,mode:'live'});
  const saved=store.get(paused.runId)!;
  const tamper=(f:(r:any)=>void)=>{const c=structuredClone(saved) as any;f(c);return c;};
  assert.throws(()=>parseRunRecord(tamper(r=>{r.steps[1].attention={kind:'input',questions:['?']};})));
  assert.throws(()=>parseRunRecord(tamper(r=>{r.clarifications=[{stepId:'nope',questions:['?'],answer:'a',answeredAt:new Date().toISOString()}];})));
  assert.throws(()=>parseRunRecord(tamper(r=>{delete r.steps[0].attention;})));
});

test('user_clarification은 예약된 포트 이름이다',()=>{
  const wf=structuredClone(definition) as any;
  wf.steps[0].workStep.bindings=[{port:'user_clarification',from:'goal'}];
  assert.equal(WorkflowSchema.safeParse(wf).success,false);
});

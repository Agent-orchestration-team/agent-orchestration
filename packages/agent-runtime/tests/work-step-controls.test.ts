import assert from 'node:assert/strict';
import {test} from 'node:test';
import guided from '../workflows/guided-comparison.json' with {type:'json'};
import {createService} from '../src/ipc/service.js';
import {SqliteWorkflowStore} from '../src/workflow/sqlite-store.js';
import {type Message} from '../src/ipc/protocol.js';
import {WorkflowSchema} from '../src/workflow/schema.js';
import {runWorkflow,rerunWorkflow} from '../src/workflow/runner.js';
import {liveExecutor} from '../src/workflow/executors.js';
import type {WorkflowDependencies} from '../src/workflow/work-step-executor.js';

const env={AI_BACKEND:'direct',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture'};
const encode=(requestId:string,method:string,params:unknown)=>JSON.stringify({protocolVersion:1,requestId,method,params});
const start=(workflow:unknown)=>encode('r1','run.start',{mode:'live',workflow,goal:'A 12분, B 18분'});
const output=(s:string)=>({status:'completed',output:[{type:'message',content:[{type:'output_text',text:s}]}]});
const sse=(chunks:unknown[])=>new Response(chunks.map(c=>'data: '+JSON.stringify(c)+'\r\n\r\n').join(''),{headers:{'content-type':'text/event-stream'}});
const single=(spec:object,agent?:string)=>({schemaVersion:1,id:'wf',name:'test',steps:[
  {id:'work',provider:'openai',...(agent && {agent}),workStep:{prompt:'자료를 확인하세요',outputs:[{name:'answer',type:'text'}],...spec}},
]});
function harness(deps:WorkflowDependencies,observe?:(m:Message)=>void) {
  const store=new SqliteWorkflowStore(':memory:'),messages:Message[]=[];
  const handle=createService(store,m=>{messages.push(m);observe?.(m);},deps);
  return {store,messages,handle,run:()=>store.get(store.list()[0]!.runId)!};
}

test('run.start가 Model 스트리밍과 단계별 Guidance를 분리하고 실행 기록·부분 재실행에 선택을 보존한다',async t=>{
  const requests:Record<string,any>[]=[];
  const deps={env,transport:async(_url:unknown,init?:RequestInit)=>{
    const b=JSON.parse(String(init?.body));requests.push(b);
    if (!b.stream) return Response.json(output('{"decision":"A 선택"}'));
    return sse([{type:'response.output_text.delta',delta:'{"summary":'},{type:'response.output_text.delta',delta:'"요약"}'},
      {type:'response.completed',response:output('{"summary":"요약"}')}]);
  }};
  const h=harness(deps);t.after(()=>h.store.close());await h.handle(start(guided));
  const run=h.run();assert.equal(run.status,'Completed');assert.equal(requests.length,2);
  assert.equal(JSON.parse(requests[0]!.input).guidance,undefined);
  assert.equal(JSON.parse(requests[1]!.input).guidance.stage,'compare');
  assert.ok(JSON.parse(requests[1]!.input).guidance.procedure.includes('근거'));
  assert.deepEqual(run.steps.map(s=>s.resolvedExecution),['Model','Agent']);
  const deltas=h.messages.filter(m=>m.type==='event' && m.event==='step.delta');
  assert.equal(deltas.length,2);
  assert.ok(deltas.every(m=>m.type==='event' && m.stepId==='summarize'));
  assert.ok(!JSON.stringify(run.events).includes('delta'));
  const next=await rerunWorkflow(run.runId,'compare',liveExecutor(deps),undefined,{store:h.store,mode:'live'});
  assert.deepEqual(next.snapshot.steps[1]!.workStep!.guidance,run.snapshot.steps[1]!.workStep!.guidance);
  assert.equal(next.steps[0]!.resolvedExecution,'Model');assert.equal(requests.length,3);
});

test('모드 충돌·잘못된 지침 버전·역할이 없는 기존 단계는 실행 전에 거부한다',()=>{
  for(const invalid of [single({execution:'Model'},'writer'),single({execution:'Model',tools:['text_stats']}),
    single({guidance:{id:'decision-tradeoffs',version:'9',stage:'compare'}}),
    {...guided,steps:[{id:'old',provider:'openai'}]}]) assert.equal(WorkflowSchema.safeParse(invalid).success,false);
});
test('역할·도구 없는 Auto, 명시적 Agent, Model의 자동 도구 억제',async()=>{
  for(const [mode,resolved] of [['Auto','Model'],['Agent','Agent'],['Model','Model']]){
    const r=await runWorkflow(single({execution:mode,tools:mode==='Model'?'Auto':[]}), '자료',liveExecutor({
      env,allowedTools:['text_stats'],transport:async(_,init)=>{
        const body=JSON.parse(String(init?.body));assert.ok(!body.tools);return Response.json(output('{"answer":"ok"}'));
      }}));
    assert.equal(r.steps[0]!.resolvedExecution,resolved);
  }
});

const fileStep=(id='bound')=>single({execution:'Agent',tools:['read_artifact'],inputs:[
  {type:'file',port:'doc',source:{node:'input',port:'doc'},value:{artifactId:id}}]});
const call=(id:string)=>Response.json({status:'completed',output:[{type:'function_call',call_id:'provider-call',name:'read_artifact',arguments:JSON.stringify({artifactId:id})}]});
test('도구 요청은 실행·단계·호출 ID로 연결하고 허용·거부·없는 파일 응답을 모델로 돌려준다',async t=>{
  for(const reply of [{ok:true,text:'승인된 원문'},{ok:false,code:'PERMISSION_DENIED'},{ok:false,code:'NOT_FOUND'}]){
    let calls=0;const bodies:Record<string,any>[]=[];
    let wake!:(m:Extract<Message,{event:'tool.request'}>)=>void;
    const request=new Promise<Extract<Message,{event:'tool.request'}>>(resolve=>{wake=resolve;});
    const h=harness({env,allowedTools:['read_artifact'],transport:async(_,init)=>{
      bodies.push(JSON.parse(String(init?.body)));return ++calls===1 ? call('bound') : Response.json(output('{"answer":"확인"}'));
    }},m=>{if(m.type==='event' && m.event==='tool.request')wake(m);});
    t.after(()=>h.store.close());
    const running=h.handle(start(fileStep()));const event=await request;
    assert.equal(event.tool,'read_artifact');assert.equal(event.tool==='read_artifact' && event.artifactId,'bound');assert.equal(event.stepId,'work');
    const answer={runId:event.runId,stepId:event.stepId,callId:event.callId,reply};
    await h.handle(encode('wrong','tool.respond',{...answer,stepId:'foreign'}));
    await h.handle(encode('ok','tool.respond',answer));await running;
    await h.handle(encode('late','tool.respond',answer));
    assert.equal(h.run().status,'Completed');assert.equal(calls,2);
    const back=JSON.parse(bodies[1]!.input.at(-1).output);
    if(reply.ok)assert.equal(back.data.text,reply.text);else assert.equal(back.code,reply.code);
    assert.equal(h.messages.filter(m=>m.type==='response' && !m.ok && m.error.code==='UNKNOWN_TOOL_CALL').length,2);
    assert.equal(event.runId,h.run().runId);
  }
});
test('참조하지 않은 파일은 Gateway 호출 없이 거부하고 요청만으로 도구 권한이 생기지 않는다',async t=>{
  for(const allowed of [true,false]){
    let calls=0;
    const h=harness({env,allowedTools:allowed?['read_artifact']:[],transport:async(_,init)=>{
      if(++calls===1)return call('unknown');
      assert.equal(JSON.parse(JSON.parse(String(init?.body)).input.at(-1).output).code,'PERMISSION_DENIED');
      return Response.json(output('{"answer":"접근 거부"}'));
    }});t.after(()=>h.store.close());await h.handle(start(fileStep()));
    assert.equal(h.messages.filter(m=>m.type==='event' && m.event==='tool.request').length,0);
    assert.equal(calls,allowed?2:0);assert.equal(h.run().status,allowed?'Completed':'Failed');
  }
});
test('스트림이 잘리거나 최종 JSON 계약이 틀리면 완료 산출물이 없다',async t=>{
  for(const tail of [[],[{type:'response.completed',response:output('{"other":"wrong"}')}]]) {
    const h=harness({env,transport:async()=>sse([{type:'response.output_text.delta',delta:'부분'},...tail])});
    t.after(()=>h.store.close());await h.handle(start(single({stream:true})));
    assert.equal(h.run().status,'Failed');assert.equal(h.run().steps[0]!.outputs,undefined);
    assert.equal(h.run().steps[0]!.errorCode,tail.length?'INVALID_OUTPUT':'MODEL_ERROR');
  }
});

test('run.cancel이 열린 스트림을 닫고 부분 출력이 다음 단계나 저장소에 들어가지 않는다',async t=>{
  let ready!:()=>void;const visible=new Promise<void>(r=>{ready=r;});
  let closed=false;
  const h=harness({env,transport:async()=>new Response(new ReadableStream({
    start(ctrl){ctrl.enqueue(new TextEncoder().encode('data: '+JSON.stringify({type:'response.output_text.delta',delta:'부분'})+'\n\n'));},
    cancel(){closed=true;},
  }),{headers:{'content-type':'text/event-stream'}})},m=>{if(m.type==='event' && m.event==='step.delta')ready();});
  t.after(()=>h.store.close());
  const running=h.handle(start(guided));await visible;
  await h.handle(encode('cancel','run.cancel',{targetRequestId:'r1'}));await running;
  const r=h.run();assert.equal(closed,true);assert.equal(r.status,'Cancelled');
  assert.deepEqual(r.steps.map(s=>s.status),['Cancelled','Skipped']);assert.equal(r.steps[0]!.outputs,undefined);
});
test('Gateway 대기 중 취소는 즉시 종료되고 늦은 도구 응답은 거부된다',async t=>{
  let wake!:(m:Extract<Message,{event:'tool.request'}>)=>void;
  const asked=new Promise<Extract<Message,{event:'tool.request'}>>(r=>{wake=r;});
  let requests=0;
  const h=harness({env,allowedTools:['read_artifact'],transport:async()=>{requests++;return call('bound');}},
    m=>{if(m.type==='event' && m.event==='tool.request')wake(m);});
  t.after(()=>h.store.close());const running=h.handle(start(fileStep()));const e=await asked;
  await h.handle(encode('cancel','run.cancel',{targetRequestId:'r1'}));await running;
  await h.handle(encode('late','tool.respond',{callId:e.callId,stepId:e.stepId,runId:e.runId,reply:{ok:true,text:'늦은 원문'}}));
  assert.equal(h.run().status,'Cancelled');assert.equal(requests,1);
  const last=h.messages.at(-1);assert.ok(last?.type==='response' && !last.ok && last.error.code==='UNKNOWN_TOOL_CALL');
});

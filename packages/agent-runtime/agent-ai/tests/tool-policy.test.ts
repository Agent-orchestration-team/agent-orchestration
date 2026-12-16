import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep, type WorkStepRequest} from '../src/index.js';
import {defaultPolicy,resolvePolicy,toolSpecs} from '../src/tools/registry.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g',GEMINI_MODEL:'m',CLAUDE_MODEL:'c'};
const request:WorkStepRequest = {stepId:'research',prompt:'최신 자료를 찾아 요약해 줘.',execution:'Agent',
  inputs:[{port:'topic',type:'text',source:{node:'input',port:'goal'},value:'로컬 우선 데스크톱 앱'}],outputs:[{name:'summary',type:'text'}]};
const usage = {prompt_tokens:1,completion_tokens:1,total_tokens:2};
const searchTurn = () => Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
  {id:'s1',type:'function',function:{name:'web_search',arguments:'{"query":"local-first desktop"}'}}]}}],usage});
const done = (value:unknown) => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(value)}}],usage});
function script(...replies:Response[]) {
  const bodies:any[] = [];
  return {bodies,transport:async(_:unknown,init?:RequestInit)=>{bodies.push(JSON.parse(String(init?.body)));const r=replies.shift();if(!r)throw Error('extra');return r;}};
}
const hits = {ok:true as const,results:[{title:'Local-first',url:'https://example.com/a',snippet:'요약'}]};

test('기본 정책: LOW는 자동, MEDIUM은 승인, HIGH·변경 도구는 완화할 수 없다',()=>{
  assert.deepEqual(Object.fromEntries(toolSpecs.map(t=>[t.name,defaultPolicy(t)])),{text_stats:'ALLOW',read_artifact:'ALLOW',web_search:'ASK',memory_search:'ALLOW'});
  assert.equal(resolvePolicy('web_search',{web_search:'ALLOW'}),'ALLOW');
  assert.equal(resolvePolicy('text_stats',{text_stats:'DENY'}),'DENY');
  assert.equal(resolvePolicy('text_stats',{text_stats:'ASK'}),'ASK');
});

test('승인이 필요한 도구를 요청하면 실행하지 않고 needs_approval로 멈춘다',async()=>{
  let searched = 0;
  const mock = script(searchTurn());
  const r = await executeWorkStep(request,{env,transport:mock.transport,allowedTools:['web_search'],
    webSearch:async()=>{searched++;return hits;}});
  assert.equal(r.status,'needs_approval');
  if (r.status==='needs_approval') assert.deepEqual(r.approval,{tool:'web_search',args:{query:'local-first desktop'},risk:'MEDIUM',mutating:false});
  assert.equal(searched,0);
  assert.equal(r.metadata.modelCalls,1);
});

test('승인된 도구는 호스트 검색 게이트웨이로 실행하고 결과를 모델에 돌려준다',async()=>{
  const queries:string[] = [];
  const mock = script(searchTurn(),done({summary:'요약'}));
  const r = await executeWorkStep(request,{env,transport:mock.transport,allowedTools:['web_search'],approvedTools:['web_search'],
    webSearch:async q=>{queries.push(q);return hits;}});
  assert.equal(r.status,'completed');
  assert.deepEqual(queries,['local-first desktop']);
  const tool = mock.bodies[1].messages.find((m:any)=>m.role==='tool');
  assert.deepEqual(JSON.parse(tool.content),{ok:true,data:{query:'local-first desktop',results:hits.results}});
  assert.deepEqual(r.metadata.toolCalls,[{name:'web_search',ok:true}]);
});

test('호스트가 ALLOW로 완화하면 승인 없이 실행하고, 잘못된 게이트웨이 응답은 GATEWAY_ERROR로 막는다',async()=>{
  const mock = script(searchTurn(),done({summary:'요약'}));
  const r = await executeWorkStep(request,{env,transport:mock.transport,allowedTools:['web_search'],toolPolicy:{web_search:'ALLOW'},
    webSearch:async()=>({ok:true,results:[{title:'x',url:'javascript:alert(1)',snippet:''}]}) as never});
  assert.equal(r.status,'completed');
  assert.deepEqual(r.metadata.toolCalls,[{name:'web_search',ok:false}]);
});

test('DENY 도구와 연결되지 않은 도구는 모델에 노출하지 않는다',async()=>{
  const auto = script(done({summary:'요약'}));
  await executeWorkStep({...request,tools:'Auto'},{env,transport:auto.transport,allowedTools:['web_search','text_stats'],
    toolPolicy:{text_stats:'DENY'}});
  assert.equal(auto.bodies[0].tools,undefined);
  const explicit = await executeWorkStep({...request,tools:['web_search']},{env,transport:async()=>assert.fail('호출 전 차단'),allowedTools:['web_search']});
  assert.equal(explicit.status,'failed');if (explicit.status==='failed') assert.equal(explicit.error.code,'TOOL_UNAVAILABLE');
});

test('질문 허용 단계는 자료가 부족하면 needs_input과 질문을 반환한다',async()=>{
  const step = {...request,execution:'Model' as const,tools:[],allowClarification:true};
  const ask = script(done({status:'needs_input',outputs:null,questions:['어느 플랫폼을 우선하나요?']}));
  const r = await executeWorkStep(step,{env,transport:ask.transport});
  assert.equal(r.status,'needs_input');
  if (r.status==='needs_input') assert.deepEqual(r.questions,['어느 플랫폼을 우선하나요?']);
  assert.equal(r.metadata.prompts?.[0]?.id,'work-step.clarification');
  const schema = ask.bodies[0].response_format.json_schema.schema;
  assert.deepEqual(schema.required.sort(),['outputs','questions','status']);

  const ok = await executeWorkStep(step,{env,transport:script(done({status:'completed',outputs:{summary:'요약'},questions:[]})).transport});
  assert.equal(ok.status,'completed');if (ok.status==='completed') assert.deepEqual(ok.outputs,{summary:'요약'});
  const mixed = await executeWorkStep(step,{env,transport:script(done({status:'needs_input',outputs:{summary:'요약'},questions:['?']})).transport});
  assert.equal(mixed.status,'failed');if (mixed.status==='failed') assert.equal(mixed.error.code,'INVALID_OUTPUT');
  const cited = await executeWorkStep(step,{env,transport:async()=>assert.fail('호출 전 차단'),citeInputs:['topic']});
  assert.equal(cited.status,'failed');if (cited.status==='failed') assert.equal(cited.error.code,'INVALID_CITATION_POLICY');
});

test('멱등 키: 같은 실행·단계·도구·인자면 키가 같고(인자 순서 무관), 하나라도 다르면 다르다. 변경 도구는 호스트에서만 실행',async()=>{
  const {toolIdempotencyKey}=await import('../src/tools/registry.js');
  const ctx={runId:'r1',stepId:'s1'};
  const a=toolIdempotencyKey(ctx,'file_write',{path:'a.md',text:'x'});
  assert.match(a,/^[0-9a-f]{64}$/);
  assert.equal(a,toolIdempotencyKey({stepId:'s1',runId:'r1'},'file_write',{text:'x',path:'a.md'}));
  for (const other of [toolIdempotencyKey({...ctx,runId:'r2'},'file_write',{path:'a.md',text:'x'}),toolIdempotencyKey({...ctx,stepId:'s2'},'file_write',{path:'a.md',text:'x'}),
    toolIdempotencyKey(ctx,'web_search',{path:'a.md',text:'x'}),toolIdempotencyKey(ctx,'file_write',{path:'a.md',text:'y'})]) assert.notEqual(other,a);
  for (const spec of toolSpecs) if (spec.mutating) assert.equal(spec.runsOn,'host',`${spec.name}: 변경 도구는 멱등 키로 중복 실행을 막는 호스트에서 실행`);
});

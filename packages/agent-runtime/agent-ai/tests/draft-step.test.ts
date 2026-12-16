import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeDraftStep, type DraftStepResult} from '../src/index.js';
import {sampleDraft,DEMO_REQUEST} from '../src/generator/demo.js';
import {patternCases,patternDemo} from '../src/evaluation/pattern.js';
import {generateWorkflow} from '../src/generator/generate.js';
import {patternSelection} from '../src/generator/pattern.js';
import type {Transport} from '../src/providers/http.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'test',OPENAI_MODEL:'fixture'};
const sourceValues = {input:{proposals:'  A·B·C 원문',requirements:'사용자 기준'},summarize:{result:'요약'},
  write:{result:'초안'},compare:{result:'비교표'},unrelated:{notes:'전송 금지 자료'}};
const directReply = {outputs:{result:'검토할 결과'},verdict:null,issues:[]};
const completion = (value:unknown) => Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const record = () => ({outcome:'draft',request:structuredClone(DEMO_REQUEST),response:sampleDraft()});
const never:Transport = async () => assert.fail('검사 단계에서 차단해야 합니다.');
function expectFailure(result:DraftStepResult,code:string,calls=0) {
  assert.ok(result.status === 'failed' || result.status === 'cancelled');
  assert.equal(result.error.code,code);assert.equal(result.metadata.modelCalls,calls);
  assert.ok(!('outputs' in result));
}

test('패턴 계획에서 선택된 단계의 연결과 지침만 모델에 전송한다',async () => {
  const plan = await generateWorkflow({...DEMO_REQUEST,pattern:patternSelection},patternDemo(patternCases[0]));
  const r = await executeDraftStep(plan,'compare',sourceValues,{env,allowedTools:['text_stats'],transport:async (_,init) => {
    const body=JSON.parse(String(init?.body)), ctx=JSON.parse(body.messages[1].content);
    assert.equal(body.tools,undefined);assert.equal(ctx.guidance.location,'compare');
    assert.deepEqual(ctx.inputs.map((i:any)=>[i.port,i.source.node,i.value]),[
      ['data','summarize','요약'],['requirements','input','사용자 기준']]);
    assert.ok(!JSON.stringify(ctx).includes('전송 금지 자료'));
    assert.deepEqual(ctx.requirements,DEMO_REQUEST.confirmed_requirements);
    return completion(directReply);
  }});
  assert.equal(r.status,'completed');
  if (r.status === 'completed') assert.deepEqual(r.outputs,{result:'검토할 결과'});
  assert.equal(r.metadata.modelCalls,1);
});

test('저장된 draft의 과거 통과 표시를 신뢰하지 않고 입력 노드·누락값·손상된 Edge를 검증한다',async () => {
  const plan = record();
  expectFailure(await executeDraftStep({...plan,outcome:'needs_clarification'},'compare',sourceValues,{transport:never}),'INVALID_DRAFT');
  expectFailure(await executeDraftStep(plan,'input',sourceValues,{transport:never}),'UNKNOWN_STEP');
  expectFailure(await executeDraftStep(plan,'compare',{input:sourceValues.input},{transport:never}),'MISSING_INPUT');
  expectFailure(await executeDraftStep(plan,'compare',{...sourceValues,summarize:{result:123}},{transport:never}),'INVALID_INPUT');
  plan.response.workflow!.edges[0]!.source_port='missing';
  expectFailure(await executeDraftStep({...plan,validation:{passed:true}},'summarize',sourceValues,{transport:never}),'INVALID_DRAFT');
});

test('v0.35 task의 user_request 자동 입력과 원문 덮어쓰기 거부',async () => {
  const plan = record();plan.request.execution_input_mode='request';
  const graph=plan.response.workflow!;
  graph.nodes[0]!.output_ports.find(p=>p.name==='requirements')!.name='user_request';
  for (const edge of graph.edges) if (edge.source_port==='requirements') edge.source_port='user_request';
  const r=await executeDraftStep(plan,'summarize',sourceValues,{env,transport:async (_,init)=>{
    const inputs=JSON.parse(JSON.parse(String(init?.body)).messages[1].content).inputs;
    assert.equal(inputs[0].value,sourceValues.input.proposals);
    assert.equal(inputs[1].value,DEMO_REQUEST.request);return completion(directReply);
  }});
  assert.equal(r.status,'completed');
  expectFailure(await executeDraftStep(plan,'summarize',{input:{...sourceValues.input,user_request:'대체'}},{transport:never}),'INVALID_INPUT');
});

test('입력 선행 조건은 확인하고 연결되지 않은 원문은 다음 단계 Context에서 제외한다',async()=>{
  const plan=record();
  plan.response.workflow!.nodes.find(n=>n.id==='compare')!.task!.prerequisites=[
    {kind:'input',input_port:'proposals',description:'원문 필요'}];
  expectFailure(await executeDraftStep(plan,'compare',{...sourceValues,input:{requirements:'기준'}},{transport:never}),'MISSING_INPUT');
  const r=await executeDraftStep(plan,'compare',sourceValues,{env,transport:async (_,init)=>{
    assert.ok(!String(init?.body).includes('A·B·C 원문'));return completion(directReply);
  }});
  assert.equal(r.status,'completed');
});

test('표의 필드 타입·선택값 검증 및 받는 포트 밖의 열 제외',async()=>{
  const plan=record(),graph=plan.response.workflow!;
  const output=graph.nodes.find(n=>n.id==='summarize')!.output_ports[0]!;
  output.type='table';output.fields=[{name:'score',type:'number',required:true},{name:'note',type:'text',required:false}];
  const input=graph.nodes.find(n=>n.id==='compare')!.input_ports[0]!;
  input.type='table';input.fields=[output.fields[0]!];
  const values={...sourceValues,summarize:{result:[{score:3,note:'비공개 열'}]}};
  const r=await executeDraftStep(plan,'compare',values,{env,transport:async (_,init)=>{
    assert.ok(!String(init?.body).includes('비공개 열'));
    return completion(directReply);
  }});
  assert.equal(r.status,'completed');
  expectFailure(await executeDraftStep(plan,'compare',{...values,summarize:{result:[{score:'3'}]}},{transport:never}),'INVALID_INPUT');
  const generate=(rows:unknown)=>executeDraftStep(plan,'summarize',values,{env,transport:async()=>completion({...directReply,outputs:{result:rows}})});
  const good=await generate([{score:0,note:null}]);assert.equal(good.status,'completed');
  expectFailure(await generate([{score:0,note:null,extra:1}]),'INVALID_OUTPUT',1);
});

test('최종 검토에서 원자료 직접 연결, 통과·수정 요구·판정 모순을 구분한다',async()=>{
  const run=(verdict:string,issues:string[])=>executeDraftStep(record(),'review',sourceValues,{env,transport:async (_,init)=>{
    const ctx=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.ok(ctx.inputs.some((i:any)=>i.port==='source'&&i.value===sourceValues.input.proposals));
    assert.ok(ctx.inputs.some((i:any)=>i.port==='data'&&i.value==='초안'));
    return completion({...directReply,verdict,issues});
  }});
  assert.equal((await run('pass',[])).status,'completed');
  const r=await run('needs_revision',['근거 보완']);assert.equal(r.status,'needs_review');
  if (r.status==='needs_review') {assert.deepEqual(r.issues,['근거 보완']);assert.ok(!('outputs' in r));}
  expectFailure(await run('pass',['미해결']),'INVALID_OUTPUT',1);
  expectFailure(await run('needs_revision',[]),'INVALID_OUTPUT',1);
});

test('필수 도구는 호스트 허용과 실제 성공 기록이 모두 있어야 완료한다',async()=>{
  const plan=record();
  plan.request.tools.push({id:'text_stats',description:'문자 통계',capabilities:['other']});
  plan.response.workflow!.nodes[1]!.task!.required_tools=['text_stats'];
  expectFailure(await executeDraftStep(plan,'summarize',sourceValues,{env,transport:never}),'TOOL_UNAVAILABLE');
  expectFailure(await executeDraftStep(plan,'summarize',sourceValues,{env,allowedTools:['text_stats'],transport:async()=>completion(directReply)}),'REQUIRED_TOOL_UNUSED',1);
  let calls=0;
  const r=await executeDraftStep(plan,'summarize',sourceValues,{env,allowedTools:['text_stats'],transport:async()=>{
    if (++calls===1) return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
      {id:'a',type:'function',function:{name:'text_stats',arguments:'{"text":"원고"}'}}]}}]});
    return completion(directReply);
  }});
  assert.equal(r.status,'completed');assert.deepEqual(r.metadata.toolCalls,[{name:'text_stats',ok:true}]);
});

test('파일 참조 발췌문만 입력하며, 파일 생성·미해결 선행 조건·취소를 호출 전에 처리한다',async()=>{
  const plan=record(),graph=plan.response.workflow!;
  graph.nodes[0]!.output_ports[0]!.type='file_ref';
  graph.nodes[1]!.input_ports[0]!.type='file_ref';
  graph.nodes.find(n=>n.id==='review')!.input_ports.find(p=>p.name==='source')!.type='file_ref';
  const src={input:{...sourceValues.input,proposals:{artifactId:'art-1',excerpt:'허용된 부분'}}};
  assert.equal((await executeDraftStep(plan,'summarize',src,{env,transport:async(_,init)=>{
    assert.ok(String(init?.body).includes('허용된 부분'));return completion(directReply);
  }})).status,'completed');
  graph.nodes[1]!.output_ports[0]!.type='file_ref';graph.nodes[2]!.input_ports[0]!.type='file_ref';
  expectFailure(await executeDraftStep(plan,'summarize',src,{transport:never}),'UNSUPPORTED_PORT');
  graph.nodes[1]!.task!.prerequisites=[{kind:'human',description:'인터뷰 진행',input_port:null}];
  expectFailure(await executeDraftStep(plan,'summarize',src,{transport:never}),'PREREQUISITE_REQUIRED');
  expectFailure(await executeDraftStep(plan,'summarize',src,{transport:never,signal:AbortSignal.abort()}),'CANCELLED');
});

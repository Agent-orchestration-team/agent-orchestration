import {test} from 'node:test';
import assert from 'node:assert/strict';
import {executeDraftStep,reviseDraftStep} from '../src/index.js';
import {DEMO_REQUEST,sampleDraft} from '../src/generator/demo.js';
import {revisionDemo} from '../src/step/revision-demo.js';
import type {Transport} from '../src/providers/http.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'test',OPENAI_MODEL:'test'};
const plan = () => ({run_id:'generation-1',outcome:'draft',request:structuredClone(DEMO_REQUEST),response:sampleDraft()});
const sources = () => ({
  input:{proposals:'원본 비공개 문장',requirements:'사용자 기준'}, compare:{result:'비교 근거'},
  recommend:{result:'근거 부족'},write:{result:'저장된 초안'},unused:{result:'숨겨진 단계'},
});
const mock = (value:unknown) => Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
async function review(record = plan(),values = sources()) {
  const r = await executeDraftStep(record,'review',values,{env,transport:async()=>mock({
    outputs:{result:'검토자 버전'},verdict:'needs_revision',issues:['추천 근거를 표시하세요.'],
  })});
  assert.equal(r.status,'needs_review');return r;
}
const never:Transport = async () => assert.fail('전송 전에 거부해야 합니다.');
test('단일 작성 단계에 검토된 원고·사유·작성 입력만 전달하고 재검토 대상을 반환',async()=>{
  const record=plan(), values=sources(), feedback=await review(record,values);
  const before=JSON.stringify({record,values,feedback});
  const result=await reviseDraftStep(record,values,JSON.parse(JSON.stringify(feedback)),{env,transport:async(_,init)=>{
    const ctx=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.deepEqual(ctx.revision.issues,feedback.issues);
    assert.deepEqual(ctx.revision.reviewedOutputs.map((p:any)=>[p.source,p.value]),[[{node:'write',port:'result'},'저장된 초안']]);
    const context=JSON.stringify(ctx);
    for (const excluded of ['검토자 버전','원본 비공개 문장','숨겨진 단계']) assert.ok(!context.includes(excluded));
    assert.ok(context.includes('비교 근거'));assert.deepEqual(ctx.policies,record.request.policies);
    return mock({outputs:{result:'수정 원고'},verdict:null,issues:[]});
  }});
  assert.equal(result.status,'revised');
  if (result.status==='revised') {
    assert.equal(result.nodeId,'write');assert.equal(result.reviewNodeId,'review');assert.equal(result.outputs.result,'수정 원고');
  }
  assert.equal(result.metadata.modelCalls,1);assert.equal(JSON.stringify({record,values,feedback}),before);
});

test('변경된 검토 자료·계획·생성 ID·검토 사유에는 과거 결과를 재사용하지 않는다',async()=>{
  const record=plan(),values=sources(), feedback=await review(record,values);
  const changed=structuredClone(record);
  changed.response.workflow!.nodes.find(n=>n.id==='write')!.task!.instructions+=' 형식을 변경한다.';
  for (const [r,s,f] of [
    [record,{...values,write:{result:'다른 원고'}},feedback],
    [record,{...values,input:{...values.input,proposals:'다른 근거'}},feedback],
    [changed,values,feedback],[{...record,run_id:'generation-2'},values,feedback],
    [record,values,{...feedback,issues:['다른 사유']}],
  ] as const) {
    const result=await reviseDraftStep(r,s,f,{env,transport:never});
    assert.equal(result.status,'failed');
    if (result.status==='failed') assert.equal(result.error.code,'STALE_REVIEW');
    assert.equal(result.metadata.modelCalls,0);
  }
});

test('검토 입력 객체 키의 저장 순서와 무관하며 검토에 연결되지 않은 최신 작성 입력을 사용',async()=>{
  const record=plan(), values=sources();
  const graph=record.response.workflow!, input=graph.nodes[0]!.output_ports[0]!;
  input.type='object';input.fields=[{name:'a',type:'text',required:true},{name:'b',type:'text',required:true}];
  for (const n of graph.nodes) for (const e of graph.edges.filter(e=>e.source_port===input.name && e.target_node===n.id)){
    const p=n.input_ports.find(p=>p.name===e.target_port)!;p.type='object';p.fields=structuredClone(input.fields);
  }
  const docs={...values,input:{...values.input,proposals:{a:'1',b:'2'}}};
  const feedback=await executeDraftStep(record,'review',docs,{env,transport:async()=>mock({
    outputs:{result:'검토본'},verdict:'needs_revision',issues:['다시 작성'],
  })});
  const updated={...docs,input:{...docs.input,proposals:{b:'2',a:'1'}},compare:{result:'갱신된 비교'},unused:{result:'다른 내용'}};
  const revised=await reviseDraftStep(record,updated,feedback,{env,transport:async(_,init)=>{
    assert.ok(String(init?.body).includes('갱신된 비교'));return mock({outputs:{result:'수정'},verdict:null,issues:[]});
  }});
  assert.equal(revised.status,'revised');
});

test('수정 대상은 노드 나열 순서와 무관하게 최종 검토에 가장 가까운 작성 단계',async()=>{
  const record=plan(),graph=record.response.workflow!, node=graph.nodes.find(n=>n.id==='review')!;
  node.input_ports.push({...node.input_ports[0]!,name:'extra_comparison'});
  graph.edges.push({source_node:'compare',source_port:'result',target_node:'review',target_port:'extra_comparison'});
  graph.nodes.reverse();
  const feedback=await review(record);
  const result=await reviseDraftStep(record,sources(),feedback,{env,transport:async(_,init)=>{
    const ctx=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.deepEqual(ctx.revision.reviewedOutputs.map((p:any)=>p.source.node),['write']);
    return mock({outputs:{result:'다시 작성'},verdict:null,issues:[]});
  }});
  assert.equal(result.status,'revised');
  if (result.status==='revised') assert.equal(result.nodeId,'write');
});

test('v0.37 검토 결과·이미 통과한 결과·취소는 모델 호출 없이 반환',async()=>{
  const record=plan(),feedback=await review(record);
  for (const raw of [null,{status:'completed'}, {...feedback,revision:undefined}, {...feedback,issues:[]}]) {
    const r=await reviseDraftStep(record,sources(),raw,{env,transport:never});
    assert.equal(r.status,'failed');
    if(r.status==='failed') assert.equal(r.error.code,'INVALID_REVIEW');
    assert.equal(r.metadata.modelCalls,0);
  }
  assert.equal((await reviseDraftStep(record,sources(),feedback,{env,transport:never,signal:AbortSignal.abort()})).status,'cancelled');
});

test('작성 입력 누락·필수 도구 미허용·출력 포트 오류 시 수정 결과를 배포하지 않는다',async()=>{
  const record=plan(), feedback=await review(record);
  const missing=await reviseDraftStep(record,{...sources(),recommend:{}},feedback,{env,transport:never});
  assert.equal(missing.status,'failed');if(missing.status==='failed')assert.equal(missing.error.code,'MISSING_INPUT');
  const malformed=await reviseDraftStep(record,sources(),feedback,{env,transport:async()=>mock({outputs:{other:'X'},verdict:null,issues:[]})});
  assert.equal(malformed.status,'failed');if(malformed.status==='failed')assert.equal(malformed.error.code,'INVALID_OUTPUT');
  record.request.tools.push({id:'text_stats',description:'문자 통계',capabilities:['other']});
  record.response.workflow!.nodes.find(n=>n.id==='write')!.task!.required_tools=['text_stats'];
  const blocked=await reviseDraftStep(record,sources(),await review(record),{env,transport:never});
  assert.equal(blocked.status,'failed');if(blocked.status==='failed')assert.equal(blocked.error.code,'TOOL_UNAVAILABLE');
  assert.ok(!('outputs' in blocked));
});

test('수정 데모는 새 작성 결과로 재검토까지 완료한다',async()=>{
  const run=await revisionDemo(new AbortController().signal);
  assert.equal(run.ok,true);assert.equal(run.first.status,'needs_review');
  assert.equal(run.revision?.status,'revised');assert.equal(run.final?.status,'completed');
  if (run.revision?.status==='revised' && run.final?.status==='completed') assert.deepEqual(run.final.outputs,run.revision.outputs);
});

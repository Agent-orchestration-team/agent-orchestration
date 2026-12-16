import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,registerGuidance,unregisterGuidance,findGuidance,latestGuidance,listGuidance,WorkStepSchema} from '../src/index.js';
import {GeneratorRequestSchema} from '../src/generator/schema.js';
import {buildContext} from '../src/generator/prompt.js';

// A test-only pattern. Real patterns (Double Diamond, Atlassian Playbook) need team review before registration.
const sample = {id:'sample-review',version:'1',source:'테스트용 절차',appliesTo:['검토 요청'],stages:[
  {location:'collect',kind:'work',content:'검토 대상을 모은다.'},
  {location:'check',kind:'final_review',content:'기준과 대조한다.'},
]} as const;
const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g'};

test('내장 패턴은 등록되어 있고 지울 수 없다',()=>{
  assert.equal(findGuidance({id:'decision-tradeoffs',version:'1'})?.stages.length,4);
  assert.equal(unregisterGuidance({id:'decision-tradeoffs',version:'1'}),false);
  assert.ok(listGuidance().some(p=>p.id==='decision-tradeoffs'));
});

test('새 패턴을 등록하면 스키마 수정 없이 생성 요청과 Work Step에서 쓸 수 있다',async t=>{
  registerGuidance(sample);t.after(()=>unregisterGuidance(sample));
  assert.throws(()=>registerGuidance(sample),/이미 등록/);
  assert.equal(GeneratorRequestSchema.safeParse({request:'검토해 줘',pattern:{id:'sample-review',version:'1'}}).success,true);
  assert.equal(GeneratorRequestSchema.safeParse({request:'검토해 줘',pattern:{id:'sample-review',version:'9'}}).success,false);
  const context=JSON.parse(buildContext(GeneratorRequestSchema.parse({request:'검토해 줘',pattern:{id:'sample-review',version:'1'}})));
  assert.equal(context.selected_pattern.reference_id,'sample-review@1');
  assert.deepEqual(context.selected_pattern.stages.map((s:{location:string})=>s.location),['collect','check']);

  const step={stepId:'s',prompt:'p',inputs:[],outputs:[{name:'o',type:'text'}],guidance:{id:'sample-review',version:'1',stage:'check'}};
  assert.equal(WorkStepSchema.safeParse(step).success,true);
  assert.equal(WorkStepSchema.safeParse({...step,guidance:{...step.guidance,stage:'scope'}}).success,false);
  let body:any;
  const r=await executeWorkStep(step,{env,transport:async(_,init)=>{body=JSON.parse(String(init?.body));
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"o":"x"}'}}]});}});
  assert.equal(r.status,'completed');
  assert.deepEqual(JSON.parse(body.messages[1].content).guidance,{id:'sample-review',version:'1',stage:'check',source:'테스트용 절차',procedure:'기준과 대조한다.'});
});

test('최신 버전 선택과 잘못된 패턴 거절',t=>{
  registerGuidance({...sample,version:'2'});registerGuidance({...sample,version:'10'});
  t.after(()=>{unregisterGuidance({...sample,version:'2'});unregisterGuidance({...sample,version:'10'});});
  assert.equal(latestGuidance('sample-review')?.version,'10');
  assert.throws(()=>registerGuidance({...sample,version:'3',stages:[{location:'a',kind:'final_review',content:'x'},{location:'b',kind:'work',content:'y'}]}));
  assert.throws(()=>registerGuidance({...sample,version:'4',stages:[{location:'a',kind:'work',content:'x'},{location:'a',kind:'work',content:'y'}]}));
});

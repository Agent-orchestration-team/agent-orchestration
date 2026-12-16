import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,executeDraftStep,reviseDraftStep,verifyDraftStepCitations,verifyWorkStepCitations} from '../src/index.js';
import {reviewCases,reviewPlan} from '../src/evaluation/revision-cases.js';
import {sampleDraft,DEMO_REQUEST} from '../src/generator/demo.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'test',OPENAI_MODEL:'test'};
const q='확정 수치 12';
const text='가'.repeat(20000)+'📋'+q;
const raw=(str:string,id='v1')=>({stepId:'write',prompt:'수치 요약',outputs:[{name:'answer',type:'text'}],inputs:[
  {type:'file',port:'log',source:{node:'input',port:'archive'},value:{artifactId:id,excerpt:str}},
]});
const options={citeInputs:['log'],passages:[{port:'log',mode:'terms',terms:[q],radius:0}]} as const;
const reply=(value:unknown)=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
async function saved() {
  const result=await executeWorkStep(raw(text),{...options,env,transport:async()=>reply({
    result:{answer:'12'},citations:[{inputPort:'log',outputPort:'answer',quote:q}],
  })});
  assert.equal(result.status,'completed');if(result.status!=='completed')throw Error('fixture');
  return JSON.parse(JSON.stringify(result)) as typeof result;
}

test('저장된 결과를 JSON 재로드 후 원본 파일 ID·범위·유일한 인용 위치로 검증한다',async()=>{
  const record=await saved();
  const v=verifyWorkStepCitations(raw(text),record,options);
  assert.equal(v.status,'verified');if(v.status!=='verified')return;
  assert.equal(v.citationCount,1);assert.deepEqual(v.snapshotPorts,['log']);assert.deepEqual(v.citedOutputPorts,['answer']);
  assert.equal(v.metadata.modelCalls,0);assert.equal(v.metadata.provider,null);
  assert.ok(!JSON.stringify(v).includes(q));
});

test('출처 노드·파일 ID·원문 좌표·출력 포트 바꿔치기와 숨은 구간만 바뀐 원본을 구분한다',async()=>{
  const record=await saved();
  for(const changes of [{start:0},{end:42},{source:{node:'other',port:'archive'}},{artifactId:'v2'},{outputPort:'foreign'}]) {
    const altered=structuredClone(record);Object.assign(altered.citations![0]!,changes);
    const v=verifyWorkStepCitations(raw(text),altered,options);
    assert.equal(v.status,'failed');if(v.status==='failed')assert.equal(v.error.code,'INVALID_CITATION');
  }
  for(const input of [raw(text.replace('가','나')),raw(text,'renamed')]) {
    const v=verifyWorkStepCitations(input,record,options);
    assert.equal(v.status,'failed');if(v.status==='failed')assert.equal(v.error.code,'SOURCE_VERSION_MISMATCH');
  }
  const missing=structuredClone(record);delete missing.metadata.contextSelection;
  assert.equal(verifyWorkStepCitations(raw(text),missing,options).status,'failed');
});

test('v0.40 형식은 호스트 출처로 검증하고 필수 출력이 없는 실패 기록과 잘못된 출력 타입은 거부한다',()=>{
  const small=raw(q);const opts={citeInputs:['log']};
  const record={status:'completed',outputs:{answer:'12'},metadata:{},citations:[
    {inputPort:'log',outputPort:'answer',quote:q,source:{node:'input',port:'archive'},artifactId:'v1',start:0,end:q.length},
  ]};
  const checked=verifyWorkStepCitations(small,record,opts);assert.equal(checked.status,'verified');
  if(checked.status==='verified')assert.deepEqual(checked.snapshotPorts,[]);
  for (const invalid of [{...record,outputs:{}},{...record,outputs:{answer:12}},{...record,status:'failed'},{...record,citations:undefined}]) {
    const result=verifyWorkStepCitations(small,invalid,opts);assert.equal(result.status,'failed');
    if(result.status==='failed')assert.equal(result.error.code,'INVALID_EVIDENCE_RECORD');
  }
  assert.equal(verifyWorkStepCitations(small,record).status,'failed');
  assert.equal(verifyWorkStepCitations(raw('X'+q),record,opts).status,'failed');
  const stronger=verifyWorkStepCitations({...small,inputs:[...small.inputs,{...small.inputs[0]!,port:'other'}]},record,
    {citeInputs:['log','other'],citationRequirements:[{outputPort:'answer',requiredInputs:['other']}]});
  assert.equal(stronger.status,'failed');
});

test('검토 기록과 수정 기록을 각 노드에 연결하며 선택 출력이 생략된 저장 결과도 읽는다',async()=>{
  const c=reviewCases[1]!;
  const sources={input:{evidence:c.evidence},write:{decision:c.draft}};
  const opts={citeInputs:['evidence']};
  const cite={inputPort:'evidence',outputPort:'decision',quote:'A 처리 시간 12분'};
  const provider=(verdict:string|null,issues:string[])=>async()=>reply({result:{outputs:{decision:c.reference},verdict,issues},citations:[cite]});
  const review=await executeDraftStep(reviewPlan,'review',sources,{...opts,env,transport:provider('needs_revision',['고치세요'])});
  assert.equal(verifyDraftStepCitations(reviewPlan,'review',sources,review,opts).status,'verified');
  assert.equal(verifyDraftStepCitations(reviewPlan,'write',sources,review,opts).status,'failed');
  const revised=await reviseDraftStep(reviewPlan,sources,review,{...opts,env,transport:provider(null,[])});
  assert.equal(verifyDraftStepCitations(reviewPlan,'write',sources,revised,opts).status,'verified');
  assert.equal(verifyDraftStepCitations(reviewPlan,'review',sources,revised,opts).status,'failed');
  const response=sampleDraft(),writer=response.workflow!.nodes.find(n=>n.id==='summarize')!;
  writer.output_ports.push({...writer.output_ports[0]!,name:'optional',required:false});
  const plan={outcome:'draft',request:DEMO_REQUEST,response},docs={input:{proposals:q,requirements:'조건'}};
  const opt={citeInputs:['data']};
  const first=await executeDraftStep(plan,'summarize',docs,{...opt,env,transport:async()=>reply({
    result:{outputs:{result:'12',optional:null},verdict:null,issues:[]},citations:[{inputPort:'data',outputPort:'result',quote:q}],
  })});
  assert.equal(verifyDraftStepCitations(plan,'summarize',docs,first,opt).status,'verified');
});

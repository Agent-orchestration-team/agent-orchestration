import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,executeDraftStep,reviseDraftStep} from '../src/index.js';
import {DEMO_REQUEST,sampleDraft} from '../src/generator/demo.js';
import {reviewPlan,reviewCases} from '../src/evaluation/revision-cases.js';
import type {StepDependencies} from '../src/step/execute.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'dummy',OPENAI_MODEL:'fixture'};
const notes = '📋 첫 줄\r\nA안은 12분이다. A안은 12분이다!\nB안은 18분이다.';
const source = {node:'input',port:'raw'};
const step = {stepId:'writer',prompt:'시간을 요약해 줘',
  inputs:[{type:'text',port:'notes',source,value:notes}],
  outputs:[{name:'answer',type:'text'}]};
const result = {answer:'A는 12분이다.'};
const citation = {inputPort:'notes',outputPort:'answer',quote:'A안은 12분이다.'};
const completion = (value:unknown) => Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
const deps = (reply:unknown,ports=['notes']):StepDependencies => ({
  env,citeInputs:ports,transport:async()=>completion(reply),
});
const never:StepDependencies = {env,transport:async()=>assert.fail('사전검사에서 차단해야 합니다.')};

test('텍스트 입력의 원본 좌표를 UTF-16으로 계산하고 제시되지 않은 좌표는 신뢰하지 않는다',async()=>{
  const r=await executeWorkStep(step,{env,citeInputs:['notes'],transport:async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.deepEqual(body.response_format.json_schema.schema.required,['result','citations']);
    return completion({result,citations:[citation]});
  }});
  assert.equal(r.status,'completed');
  if(r.status==='completed') {
    const c=r.citations![0]!;assert.deepEqual(c.source,source);
    assert.equal(c.start,notes.indexOf(citation.quote));assert.equal(notes.slice(c.start,c.end),c.quote);
    assert.ok(!('citations' in r.metadata));
  }
  const spoof=await executeWorkStep(step,deps({result,citations:[{...citation,start:0}]}));
  assert.equal(spoof.status,'failed');
});

test('파일은 발췌문 기준으로 위치를 계산하고 발췌문 없는 파일·URL·구조화 자료는 호출 전 거부한다',async()=>{
  const input={port:'notes',source,type:'file',value:{artifactId:'file-1',excerpt:notes}};
  const r=await executeWorkStep({...step,inputs:[input]},deps({result,citations:[citation]}));
  assert.equal(r.status,'completed');
  if(r.status==='completed') assert.equal(r.citations![0]!.artifactId,'file-1');
  for (const item of [{...input,value:{artifactId:'file-1'}},{...input,type:'url',value:'https://example.com'},{...input,type:'structured',value:{excerpt:notes}}]) {
    const b=await executeWorkStep({...step,inputs:[item]},{...never,citeInputs:['notes']});
    assert.equal(b.status,'failed');if(b.status==='failed')assert.equal(b.error.code,'EVIDENCE_UNAVAILABLE');
    assert.equal(b.metadata.modelCalls,0);
  }
});

test('인용 원문 불일치·중복 위치·불완전한 문자·공백·출처 바꿔치기·없는 출력은 모두 실패',async()=>{
  const other={...step.inputs[0]!,port:'other'};
  for(const item of [{quote:'A안은 21분이다.'},{quote:'A안은 12분이다'},{quote:'\ud83d'},{quote:' '},{inputPort:'other'},{outputPort:'unknown'}]){
    const r=await executeWorkStep({...step,inputs:[...step.inputs,other]},deps({result,citations:[{...citation,...item}]}));
    assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'INVALID_CITATION');
    assert.ok(!('outputs' in r));assert.equal(r.metadata.modelCalls,1);
  }
});

test('각 출력에 인용이 필요하고 호스트가 선택하지 않은 모드는 기존 응답 형식을 사용한다',async()=>{
  const multi={...step,outputs:[...step.outputs,{name:'other',type:'text'}]};
  const r=await executeWorkStep(multi,deps({result:{...result,other:'부가 결과'},citations:[citation]}));
  assert.equal(r.status,'failed');if(r.status==='failed')assert.match(r.error.message,/other/);
  for (const ports of [[],['unknown'],['notes','notes']]) {
    const b=await executeWorkStep(step,{...never,citeInputs:ports});
    assert.equal(b.status,'failed');assert.equal(b.metadata.modelCalls,0);
  }
  const old=await executeWorkStep(step,{env,transport:async()=>completion(result)});
  assert.deepEqual(old.status,'completed');assert.ok(!('citations' in old));
});

test('도구 왕복 후 최종 응답의 인용도 실제 입력과 대조한다',async()=>{
  let calls=0;
  const r=await executeWorkStep({...step,tools:['text_stats']},{env,citeInputs:['notes'],allowedTools:['text_stats'],
    transport:async()=>{
      if (++calls===1) return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
        {id:'call',type:'function',function:{name:'text_stats',arguments:JSON.stringify({text:notes})}}]}}]});
      return completion({result,citations:[citation]});
    }});
  assert.equal(r.status,'completed');assert.equal(r.metadata.modelCalls,2);
  if (r.status==='completed') assert.equal(r.citations?.length,1);
});

test('저장된 계획의 검토와 작성 단계가 각자 연결된 포트로 검증한 인용을 반환한다',async()=>{
  const c=reviewCases[1]!;
  const sources={input:{evidence:c.evidence},write:{decision:c.draft}};
  const cite={inputPort:'evidence',outputPort:'decision',quote:'A 처리 시간 12분'};
  const reply={outputs:{decision:c.reference},verdict:'needs_revision',issues:['수치 수정']};
  const feedback=await executeDraftStep(reviewPlan,'review',sources,deps({result:reply,citations:[cite]},['evidence']));
  assert.equal(feedback.status,'needs_review');
  if (feedback.status==='needs_review') assert.deepEqual(feedback.citations?.[0]?.source,{node:'input',port:'evidence'});
  const revision=await reviseDraftStep(reviewPlan,sources,feedback,deps({
    result:{...reply,verdict:null,issues:[]},citations:[cite],
  },['evidence']));
  assert.equal(revision.status,'revised');
  if (revision.status==='revised') assert.equal(revision.citations?.[0]?.quote,cite.quote);
  const staleEvidence=await reviseDraftStep(reviewPlan,sources,feedback,deps({
    result:{...reply,verdict:null,issues:[]},citations:[{...cite,quote:'A 처리 시간 21분'}],
  },['evidence']));
  assert.equal(staleEvidence.status,'failed');
  if(staleEvidence.status==='failed') assert.equal(staleEvidence.error.code,'INVALID_CITATION');
});

test('선택 출력의 null에는 인용을 요구하지 않으며 해당 빈 포트에 붙인 인용은 거부한다',async()=>{
  const response=sampleDraft();
  const writer=response.workflow!.nodes.find(n=>n.id==='summarize')!;
  writer.output_ports.push({...writer.output_ports[0]!,name:'optional',required:false});
  const record={outcome:'draft',request:DEMO_REQUEST,response};
  const sources={input:{proposals:notes,requirements:'조건'}};
  const value={outputs:{result:'요약',optional:null},verdict:null,issues:[]};
  const cite={...citation,inputPort:'data',outputPort:'result'};
  const r=await executeDraftStep(record,'summarize',sources,deps({result:value,citations:[cite]},['data']));
  assert.equal(r.status,'completed');if(r.status==='completed') assert.deepEqual(r.outputs,{result:'요약'});
  const bad=await executeDraftStep(record,'summarize',sources,deps({result:value,citations:[cite,{...cite,outputPort:'optional'}]},['data']));
  assert.equal(bad.status,'failed');if(bad.status==='failed') assert.equal(bad.error.code,'INVALID_CITATION');
});

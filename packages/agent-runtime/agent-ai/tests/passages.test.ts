import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  executeDraftStep,executeWorkStep,inspectDraftStepContext,inspectWorkStepContext,reviseDraftStep,
  type PassageSelection,type StepDependencies,
} from '../src/index.js';
import {DEMO_REQUEST,sampleDraft} from '../src/generator/demo.js';
import {reviewPlan,reviewCases} from '../src/evaluation/revision-cases.js';
import type {Transport} from '../src/providers/http.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'fixture',OPENAI_MODEL:'fixture'};
const source={node:'input',port:'report'};
const quote='최종 측정 시간은 12분이다.';
const hidden='배포 전 내부 메모';
const document=hidden+'\n'+quote+'\n'+'본문 '.repeat(12000)+'\r\n📌 '+quote+'\r\n완료';
const answer={summary:'최종 측정값은 12분이다.'};
const citation={inputPort:'notes',outputPort:'summary',quote};
const stepFor=(value:string)=>({stepId:'review',prompt:'선택된 구간의 측정값을 요약하세요.',
  inputs:[{port:'notes',source,type:'text',value}],outputs:[{type:'text',name:'summary'}]});
const byRange=(start:number,end:number):PassageSelection=>({port:'notes',mode:'ranges',ranges:[{start,end}]});
const byTerm=(term:string,radius=0):PassageSelection=>({port:'notes',mode:'terms',terms:[term],radius});
const completion=(reply:unknown)=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
const deps=(passages:PassageSelection[],reply:unknown={result:answer,citations:[citation]}):StepDependencies=>({
  passages,env,citeInputs:['notes'],transport:async()=>completion(reply),
});
const failTransport:Transport=async()=>{throw Error('unexpected transport');};

test('긴 파일에서 선택한 원문만 전송하고 반복 인용은 보이는 범위 안에서 유일하면 인정한다',async()=>{
  const start=document.lastIndexOf(quote);
  const step={...stepFor(document),inputs:[
    {port:'notes',type:'file',source,value:{artifactId:'report-07',excerpt:document}},
    {port:'label',type:'text',source:{node:'input',port:'label'},value:'시험 분류'},
  ]};
  const options=deps([byRange(start,start+quote.length)]);
  let body='';
  options.transport=async(_,init)=>{body=String(init?.body);return completion({result:answer,citations:[citation]});};
  const preview=inspectWorkStepContext(step,options);
  const run=await executeWorkStep(step,options);
  assert.equal(run.status,'completed');assert.equal(preview.status,'ready');
  if (run.status!=='completed' || preview.status!=='ready') return;
  assert.deepEqual(run.citations,[{...citation,source,start,end:start+quote.length,artifactId:'report-07'}]);
  assert.equal(document.slice(start,run.citations![0]!.end),quote);
  assert.ok(!body.includes(hidden));assert.ok(!body.includes('본문 '));
  const messages=JSON.parse(body).messages;
  const prompt=messages.find((m:{role:string})=>m.role==='user').content;
  assert.equal(preview.userMessageLength,prompt.length);
  assert.deepEqual(preview.metadata.contextSelection,run.metadata.contextSelection);
  assert.equal(run.metadata.modelCalls,1);assert.equal(preview.metadata.modelCalls,0);
  const selection=preview.metadata.contextSelection!.inputs[0]!;
  assert.deepEqual(selection,{port:'notes',source,artifactId:'report-07',sourceLength:document.length,sourceSha256:createHash('sha256').update(document).digest('hex'),
    selectedLength:quote.length,ranges:[{start,end:start+quote.length}]});
  assert.ok(!JSON.stringify(preview).includes(quote));
  const [file,label]=JSON.parse(prompt).inputs;
  assert.deepEqual(file.value,{artifactId:'report-07',passages:[{start,end:start+quote.length,text:quote}]});
  assert.equal(label.value,'시험 분류');
});

test('양쪽에 있는 서로게이트 쌍 전체를 포함하고 일치하는 모든 검색어와 겹치는 결과를 정렬·병합한다',async()=>{
  const text='앞🚀aba📋\r\n-----\r\n끝ab';
  const options=deps([{port:'notes',mode:'terms',terms:['ab','aba','ab'],radius:1}]);
  const preview=inspectWorkStepContext(stepFor(text),options);
  assert.equal(preview.status,'ready');
  if (preview.status==='ready') {
    const ranges=preview.metadata.contextSelection!.inputs[0]!.ranges;
    assert.deepEqual(ranges.map(r=>text.slice(r.start,r.end)),['🚀aba📋','끝ab']);
  }
  const adjacent=inspectWorkStepContext(stepFor(text),deps([{port:'notes',mode:'ranges',ranges:[
    {start:3,end:6},{start:0,end:3},{start:3,end:6},
  ]}]));
  assert.equal(adjacent.status,'ready');
  if (adjacent.status==='ready') assert.deepEqual(adjacent.metadata.contextSelection?.inputs[0]?.ranges,[{start:0,end:6}]);
  const overlap=inspectWorkStepContext(stepFor('aaaa'),deps([byTerm('aa')]));
  assert.equal(overlap.status,'ready');
  if (overlap.status==='ready') assert.deepEqual(overlap.metadata.contextSelection?.inputs[0]?.ranges,[{start:0,end:4}]);
});

test('숨은 원문·구간 사이를 이어 붙인 인용·보이는 범위의 반복 구절은 거부한다',async()=>{
  const text='일치 A 숨은 문장 일치 B';
  const ranges:PassageSelection={port:'notes',mode:'ranges',ranges:[{start:0,end:4},{start:text.lastIndexOf('일치'),end:text.length}]};
  for (const invalid of ['숨은 문장','A일치','일치']) {
    const r=await executeWorkStep(stepFor(text),deps([ranges],{result:answer,citations:[{...citation,quote:invalid}]}));
    assert.equal(r.status,'failed');if (r.status==='failed') assert.equal(r.error.code,'INVALID_CITATION');
    assert.equal(r.metadata.modelCalls,1);assert.ok(!('outputs' in r));
  }
});

test('범위·검색어·자료 종류 오류는 모델 호출 전에 식별된다',async()=>{
  const t='X😀Y';
  const cases:[unknown,string][]=[
    [[], 'INVALID_PASSAGE_SELECTION'],[[byTerm('X'),byTerm('Y')],'INVALID_PASSAGE_SELECTION'],
    [[byRange(2,4)],'INVALID_PASSAGE_SELECTION'],[[byRange(0,2)],'INVALID_PASSAGE_SELECTION'],
    [[byRange(1,5)],'INVALID_PASSAGE_SELECTION'],[[byRange(1,1)],'INVALID_PASSAGE_SELECTION'],
    [[{...byTerm('X'),port:'other'}],'INVALID_PASSAGE_SELECTION'],
    [[byTerm('Y',501)],'INVALID_PASSAGE_SELECTION'],[[byTerm(' ')],'INVALID_PASSAGE_SELECTION'],
    [[{mode:'terms',port:'notes',terms:['X','없음']}],'PASSAGE_NOT_FOUND'],
  ];
  let calls=0;
  for (const [raw,code] of cases) {
    const options={env,passages:raw as PassageSelection[],transport:async()=>{calls++;return completion(answer);}};
    const run=await executeWorkStep(stepFor(t),options);
    assert.equal(run.status,'failed'); if (run.status==='failed') assert.equal(run.error.code,code);
    assert.deepEqual(inspectWorkStepContext(stepFor(t),options),run);
  }
  assert.equal(calls,0);
  for (const [type,value] of [['file',{artifactId:'no-excerpt'}],['structured',{excerpt:t}],['url','https://example.org']]) {
    const r=inspectWorkStepContext({...stepFor(t),inputs:[{source,port:'notes',type,value}]},deps([byTerm('X')]));
    assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'INVALID_PASSAGE_SELECTION');
  }
});

test('검색 건수·원본 길이·선택 총 길이·JSON 이스케이프를 포함한 실제 메시지 길이를 제한한다',async()=>{
  for (const [text,policy,code] of [
    ['a'.repeat(257),byTerm('a'),'CONTEXT_LIMIT'],
    ['a'.repeat(256001),byRange(0,1),'INVALID_STEP'],
    ['a'.repeat(10001),byRange(0,10001),'CONTEXT_LIMIT'],
    ['"'.repeat(5000),byRange(0,5000),'CONTEXT_LIMIT'],
  ] as const) {
    const r=await executeWorkStep(stepFor(text),{...deps([policy]),transport:failTransport});
    assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,code);
    assert.equal(r.metadata.modelCalls,0);
    if(text.startsWith('"'))assert.ok(r.metadata.contextSelection!.userMessageLength>10000);
  }
  const max=inspectWorkStepContext(stepFor('a'.repeat(256000)),deps([byRange(255999,256000)]));
  assert.equal(max.status,'ready');
});

test('다른 포트·작업 지시를 조용히 잘라내지 않고 기본 입력 계약과 근거 모드 선택을 유지한다',async()=>{
  const step=stepFor(document);
  assert.equal(inspectWorkStepContext(step).status,'failed');
  const withOther={...step,inputs:[...step.inputs,{...step.inputs[0]!,port:'other',value:'b'.repeat(9900)}]};
  const tooLarge=inspectWorkStepContext(withOther,deps([byRange(0,3)]));
  assert.equal(tooLarge.status,'failed');if(tooLarge.status==='failed')assert.equal(tooLarge.error.code,'CONTEXT_LIMIT');
  const selectOnly=await executeWorkStep(step,{env,passages:[byTerm('최종 측정')],transport:async()=>completion(answer)});
  assert.equal(selectOnly.status,'completed');assert.ok(!('citations' in selectOnly));
  const blank=inspectWorkStepContext(stepFor('  Y'),deps([byRange(0,2)]));
  assert.equal(blank.status,'failed');if(blank.status==='failed')assert.equal(blank.error.code,'EVIDENCE_UNAVAILABLE');
});

test('저장된 계획에서 검토 → 수정 → 재검토에 같은 원본 좌표를 연결하고 숨은 구간만 바뀐 수정도 감지한다',async()=>{
  const c=reviewCases[1]!;
  const evidence=document+'\n'+c.evidence;
  const sources={input:{evidence},write:{decision:c.draft}};
  const q='A 처리 시간 12분';
  const cite={inputPort:'evidence',outputPort:'decision',quote:q};
  const options:StepDependencies={env,passages:[{port:'evidence',mode:'terms',terms:[q],radius:40}],citeInputs:['evidence']};
  const bodies:string[]=[];
  function provider(verdict:string|null,issues:string[]):Transport {
    return async(_,init)=>{
      bodies.push(String(init?.body));
      return completion({result:{outputs:{decision:c.reference},verdict,issues},citations:[cite]});
    };
  }
  const preview=inspectDraftStepContext(reviewPlan,'review',sources,options);
  const review=await executeDraftStep(reviewPlan,'review',sources,{...options,transport:provider('needs_revision',[c.issue])});
  assert.equal(preview.status,'ready');assert.equal(review.status,'needs_review');
  if (review.status!=='needs_review' || preview.status!=='ready') return;
  assert.deepEqual(review.metadata.contextSelection,preview.metadata.contextSelection);
  const stale=await reviseDraftStep(reviewPlan,{...sources,input:{evidence:evidence.replace(hidden,'새 메모')}},review,
    {...options,transport:failTransport});
  assert.equal(stale.status,'failed');if(stale.status==='failed')assert.equal(stale.error.code,'STALE_REVIEW');
  const revised=await reviseDraftStep(reviewPlan,sources,review,{...options,transport:provider(null,[])});
  assert.equal(revised.status,'revised');if(revised.status!=='revised')return;
  const last=await executeDraftStep(reviewPlan,'review',{...sources,write:revised.outputs},
    {...options,transport:provider('pass',[])});
  assert.equal(last.status,'completed');if(last.status!=='completed')return;
  for(const stage of [review,revised,last]) {
    assert.equal(stage.citations![0]!.start,evidence.indexOf(q));
    assert.deepEqual(stage.citations![0]!.source,{node:'input',port:'evidence'});
  }
  assert.equal(bodies.length,3);assert.ok(bodies.every(b=>!b.includes(hidden)));
  assert.ok(bodies[1]!.includes('reviewedOutputs'));
});

test('취소 신호가 있으면 발췌·미리보기·전송 전에 취소한다',async()=>{
  const cancelled={...deps([byTerm('없는 검색어')]),signal:AbortSignal.abort(),transport:failTransport};
  for (const result of [inspectWorkStepContext(stepFor(document),cancelled),await executeWorkStep(stepFor(document),cancelled)]) {
    assert.equal(result.status,'cancelled');assert.equal(result.metadata.modelCalls,0);
  }
});

test('미리보기의 SHA-256으로 원문을 고정하면 발췌 밖의 수정과 줄바꿈 변경도 호출 전에 감지한다',async()=>{
  const selected=byRange(document.lastIndexOf(quote),document.lastIndexOf(quote)+quote.length);
  const step=stepFor(document);
  const preview=inspectWorkStepContext(step,deps([selected]));
  assert.equal(preview.status,'ready');if(preview.status!=='ready')return;
  const pinned={...selected,expectedSha256:preview.metadata.contextSelection!.inputs[0]!.sourceSha256};
  const same=await executeWorkStep(step,deps([pinned]));
  assert.equal(same.status,'completed');
  for(const source of [document.replace(hidden,'길이가 다른 문서'),document.replaceAll('\r\n','\n')]) {
    const stale=await executeWorkStep(stepFor(source),{...deps([pinned]),transport:failTransport});
    assert.equal(stale.status,'failed');if(stale.status==='failed')assert.equal(stale.error.code,'SOURCE_VERSION_MISMATCH');
    assert.equal(stale.metadata.modelCalls,0);
  }
  const malformed=inspectWorkStepContext(stepFor('x\ud800y'),deps([byTerm('x')]));
  assert.equal(malformed.status,'failed');if(malformed.status==='failed')assert.equal(malformed.error.code,'INVALID_PASSAGE_SELECTION');
});

test('OpenAI Responses 및 Gemini 직접 어댑터에 동일한 발췌 구간과 출력 계약을 전송한다',async()=>{
  const payload=JSON.stringify({result:answer,citations:[citation]});
  for (const provider of ['openai','gemini'] as const) {
    let userMessage='';
    const result=await executeWorkStep({...stepFor(document),provider},{
      ...deps([byRange(document.lastIndexOf(quote),document.lastIndexOf(quote)+quote.length)]),
      env:{AI_BACKEND:'direct',OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',GEMINI_API_KEY:'fixture',GEMINI_MODEL:'fixture'},
      transport:async(_,init)=>{
        const body=JSON.parse(String(init?.body));
        if(provider==='openai') {
          userMessage=body.input;
          assert.deepEqual(body.text.format.schema.required,['result','citations']);
          return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:payload}]}]});
        }
        userMessage=body.contents[0].parts[0].text;
        assert.deepEqual(body.generationConfig.responseJsonSchema.required,['result','citations']);
        return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:payload}]}}]});
      },
    });
    assert.equal(result.status,'completed');assert.ok(!userMessage.includes(hidden));
    assert.equal(result.metadata.contextSelection!.userMessageLength,userMessage.length);
    assert.equal(JSON.parse(userMessage).inputs[0].value.passages[0].text,quote);
  }
});

test('Agent 도구 왕복 중 모든 요청에서 선택 범위를 유지하고 최종 인용을 원문에 연결한다',async()=>{
  const start=document.lastIndexOf(quote);
  const messages:string[]=[];
  const result=await executeWorkStep({...stepFor(document),tools:['text_stats']},{
    ...deps([byRange(start,start+quote.length)]),allowedTools:['text_stats'],transport:async(_,init)=>{
      const body=String(init?.body);messages.push(body);
      if(messages.length===1) return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{
        id:'stats-1',type:'function',function:{name:'text_stats',arguments:JSON.stringify({text:quote})},
      }]}}]});
      return completion({result:answer,citations:[citation]});
    },
  });
  assert.equal(result.status,'completed');
  if(result.status==='completed')assert.equal(result.citations![0]!.start,start);
  assert.equal(result.metadata.modelCalls,2);assert.deepEqual(result.metadata.toolCalls,[{name:'text_stats',ok:true}]);
  assert.equal(messages.length,2);assert.ok(messages.every(m=>!m.includes(hidden)));
});

test('검토가 본 작성 결과 구간만 수정으로 전달하며 피드백의 구간을 바꾸면 실행 전에 차단한다',async()=>{
  const plan={outcome:'draft',request:DEMO_REQUEST,response:sampleDraft()};
  const sources={input:{proposals:'A·B 원문',requirements:'조건'},compare:{result:'비교'},recommend:{result:'추천'},
    write:{result:document}};
  const start=document.lastIndexOf(quote);
  const reply={outputs:{result:'수정할 원고'},verdict:'needs_revision',issues:['수정 필요']};
  const review=await executeDraftStep(plan,'review',sources,{
    env,passages:[{port:'data',mode:'ranges',ranges:[{start,end:start+quote.length}]}],transport:async()=>completion(reply),
  });
  assert.equal(review.status,'needs_review');if(review.status!=='needs_review')return;
  const changed=structuredClone(review);
  changed.revision.viewed![0]!.ranges[0]!.start--;
  const stale=await reviseDraftStep(plan,sources,changed,{env,transport:failTransport});
  assert.equal(stale.status,'failed');if(stale.status==='failed')assert.equal(stale.error.code,'STALE_REVIEW');
  let body='';
  const result=await reviseDraftStep(plan,sources,review,{env,transport:async(_,init)=>{
    body=String(init?.body);
    return completion({outputs:{result:'수정본'},verdict:null,issues:[]});
  }});
  assert.equal(result.status,'revised',JSON.stringify(result));assert.ok(!body.includes(hidden));
  const message=JSON.parse(JSON.parse(body).messages[1].content);
  assert.deepEqual(message.revision.reviewedOutputs[0].value.passages,[{start,end:start+quote.length,text:quote}]);
});

test('계획의 file_ref 수신 포트에서 긴 발췌문을 선택하고 원본 파일 ID를 유지한다',async()=>{
  const response=sampleDraft(),graph=response.workflow!;
  graph.nodes[0]!.output_ports[0]!.type='file_ref';
  graph.nodes[1]!.input_ports[0]!.type='file_ref';
  graph.nodes.find(n=>n.id==='review')!.input_ports.find(p=>p.name==='source')!.type='file_ref';
  const result=await executeDraftStep({outcome:'draft',request:DEMO_REQUEST,response},'summarize',
    {input:{proposals:{artifactId:'long-report',excerpt:document},requirements:'요약'}},{
      env,passages:[{mode:'ranges',port:'data',ranges:[{start:document.lastIndexOf(quote),end:document.lastIndexOf(quote)+quote.length}]}],
      citeInputs:['data'],transport:async()=>completion({result:{outputs:{result:'12분'},verdict:null,issues:[]},
        citations:[{inputPort:'data',outputPort:'result',quote}]}),
    });
  assert.equal(result.status,'completed');
  if(result.status==='completed') {
    const c=result.citations![0]!;
    assert.deepEqual(c.source,{node:'input',port:'proposals'});assert.equal(c.artifactId,'long-report');
    assert.equal(c.start,document.lastIndexOf(quote));
  }
});

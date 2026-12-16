import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,executeDraftStep,inspectWorkStepContext,reviseDraftStep,type StepDependencies} from '../src/index.js';
import {DEMO_REQUEST,sampleDraft} from '../src/generator/demo.js';
import {reviewPlan,reviewCases} from '../src/evaluation/revision-cases.js';
import type {Transport} from '../src/providers/http.js';

const env={AI_BACKEND:'factchat',OPENAI_MODEL:'fixed',FACTCHAT_API_KEY:'fake'};
const left='A 처리 시간은 12분이다.',right='B 처리 시간은 18분이다.';
const hidden='내부 비공개 표식';
const original=hidden+'\n'+'x'.repeat(15000)+'\r\n📋'+right;
const step={stepId:'write',prompt:'A와 B의 시간을 비교하세요.',inputs:[
  {port:'a',type:'text',source:{node:'input',port:'a_log'},value:left},
  {port:'b',type:'file',source:{node:'input',port:'b_log'},value:{artifactId:'log-b',excerpt:original}},
  {port:'memo',type:'text',source:{node:'input',port:'memo'},value:'교정에서 제외하는 메모'},
],outputs:[{name:'summary',type:'text'}]};
const outputs={summary:'A가 6분 빠르다.'};
const ca={inputPort:'a',outputPort:'summary',quote:left};
const cb={inputPort:'b',outputPort:'summary',quote:right};
const options:StepDependencies={env,passages:[{port:'b',mode:'terms',terms:[right],radius:0}],
  citeInputs:['a','b'],citationRequirements:[{outputPort:'summary',requiredInputs:['a','b']}],repairCitations:true};
const initial={result:outputs,citations:[ca]};
const repaired={status:'repaired',citations:[ca,cb]};
const usage=(n:number)=>({prompt_tokens:n,completion_tokens:2,total_tokens:n+2});
const completion=(value:unknown,n?:number)=>Response.json({
  ...(n===undefined ? {} : {usage:usage(n)}),choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],
});
function sequence(...replies:Response[]) {
  const requests:Record<string,any>[]=[];
  const transport:Transport=async(_,init)=>{
    requests.push(JSON.parse(String(init?.body)));
    const next=replies[requests.length-1];
    if (!next) throw Error('unexpected extra request');
    return next;
  };
  return {transport,requests};
}

test('두 출처를 요구한 비교에서 근거만 교정하고 원고·실제 원문 좌표·호출별 사용량을 보존한다',async()=>{
  const mock=sequence(completion(initial,5),completion(repaired,7));
  const r=await executeWorkStep(step,{...options,transport:mock.transport});
  assert.equal(r.status,'completed');if(r.status!=='completed')return;
  assert.deepEqual(r.outputs,outputs);assert.equal(r.citations?.length,2);
  assert.deepEqual(r.citations![1],{...cb,start:original.indexOf(right),end:original.length,artifactId:'log-b',source:step.inputs[1]!.source});
  assert.deepEqual(r.metadata.usage,{input_tokens:12,output_tokens:4,total_tokens:16});
  assert.equal(r.metadata.modelCalls,2);assert.equal(mock.requests.length,2);
  const fix=mock.requests[1]!;
  const payload=JSON.parse(fix.messages[1].content);
  assert.deepEqual(payload.frozenOutputs,outputs);
  assert.deepEqual(payload.sources,[{inputPort:'a',passages:[left]},{inputPort:'b',passages:[right]}]);
  assert.deepEqual(payload.requiredSources,options.citationRequirements);
  assert.equal(payload.problem.code,'REQUIRED_SOURCE_MISSING');
  assert.deepEqual(fix.response_format.json_schema.schema.required,['status','citations']);
  assert.equal(fix.tools,undefined);assert.equal(fix.messages.length,2);
  for(const withheld of [hidden,'교정에서 제외하는 메모','A와 B의 시간을 비교하세요.','log-b'])
    assert.ok(!JSON.stringify(fix).includes(withheld));
  assert.deepEqual(r.metadata.citationRepair,{trigger:'REQUIRED_SOURCE_MISSING',status:'repaired',
    modelCalls:1,usage:{input_tokens:7,output_tokens:2,total_tokens:9},userMessageLength:fix.messages[1].content.length});
});

test('최초 인용이 유효하거나 교정을 끈 경우에는 한 번만 호출한다',async()=>{
  for(const [reply,enabled,status] of [[{result:outputs,citations:[ca,cb]},true,'completed'],[initial,false,'failed']] as const) {
    const mock=sequence(completion(reply));
    const r=await executeWorkStep(step,{...options,repairCitations:enabled,transport:mock.transport});
    assert.equal(r.status,status);assert.equal(mock.requests.length,1);
    assert.equal(r.metadata.citationRepair,undefined);
    if(r.status==='failed')assert.equal(r.error.code,'INVALID_CITATION');
  }
});

test('새 인용도 전체 계약으로 검사하고 근거 부족·결과 덮어쓰기·범위 밖 인용에는 출력이 없다',async()=>{
  for(const [answer,code] of [
    [{status:'insufficient_evidence',citations:[]},'INSUFFICIENT_EVIDENCE'],
    [{status:'insufficient_evidence',citations:[ca]},'INVALID_OUTPUT'],
    [{...repaired,result:{summary:'수정된 결론'}},'INVALID_OUTPUT'],
    [{status:'repaired',citations:[ca]},'INVALID_CITATION'],
    [{status:'repaired',citations:[ca,{...cb,quote:hidden}]},'INVALID_CITATION'],
    [{status:'repaired',citations:[ca,{...cb,start:1}]},'INVALID_OUTPUT'],
    [{status:'repaired',citations:[]},'INVALID_CITATION'],
  ] as const) {
    const mock=sequence(completion(initial),completion(answer));
    const r=await executeWorkStep(step,{...options,transport:mock.transport});
    assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,code);
    assert.ok(!('outputs' in r));assert.ok(!('citations' in r));
    assert.equal(r.metadata.modelCalls,2);assert.equal(mock.requests.length,2);
  }
});

test('처음부터 구조·자료형이 틀린 결과와 HTTP 오류는 교정을 시작하지 않는다',async()=>{
  for(const reply of [completion({result:{summary:12},citations:[]}),completion({result:outputs,citations:'bad'}),
    completion({result:outputs,citations:[{...ca,start:1}]}),new Response('',{status:429})]) {
    const mock=sequence(reply);
    // Automatic retry is covered in provider-retry.test.ts. Here one request must not start a repair.
    const r=await executeWorkStep(step,{...options,transport:mock.transport,providerRetry:{maxRetries:0}});
    assert.equal(r.status,'failed');assert.equal(mock.requests.length,1);assert.equal(r.metadata.citationRepair,undefined);
  }
});

test('첫 호출 또는 교정 호출의 토큰 계측이 누락되면 전체 합계를 미상으로 남긴다',async()=>{
  for(const [first,second] of [[undefined,2],[2,undefined],[undefined,undefined]]) {
    const mock=sequence(completion(initial,first),completion(repaired,second));
    const r=await executeWorkStep(step,{...options,transport:mock.transport});
    assert.equal(r.status,'completed');assert.equal(r.metadata.usage,null);
    assert.equal(r.metadata.citationRepair?.usage?.input_tokens,second);
  }
  const mock=sequence(completion(initial,2),new Response('',{status:503}));
  const r=await executeWorkStep(step,{...options,transport:mock.transport,providerRetry:{maxRetries:0}});
  assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'MODEL_ERROR');
  assert.equal(r.metadata.modelCalls,2);assert.equal(r.metadata.usage,null);
});

test('교정 문맥이 한도를 넘으면 유료 요청을 보내기 전에 중단하고 첫 호출의 사용량을 유지한다',async()=>{
  const mock=sequence(completion({result:{summary:'가'.repeat(10000)},citations:[]},3));
  const r=await executeWorkStep(step,{...options,transport:mock.transport});
  assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'CONTEXT_LIMIT');
  assert.ok(r.metadata.citationRepair!.userMessageLength>10000);
  assert.equal(r.metadata.citationRepair!.status,'context_limit');
  assert.equal(r.metadata.citationRepair!.modelCalls,0);
  assert.deepEqual(r.metadata.usage,{input_tokens:3,output_tokens:2,total_tokens:5});
  assert.equal(mock.requests.length,1);
});

test('호출 상한은 도구 왕복과 교정을 공유하며 마지막 차례의 도구는 실행하지 않는다',async()=>{
  const turn=()=>Response.json({usage:usage(2),choices:[{finish_reason:'tool_calls',message:{tool_calls:[
    {id:'stats',type:'function',function:{name:'text_stats',arguments:JSON.stringify({text:left})}},
  ]}}]});
  for(const limit of [1,2,3]) {
    const mock=sequence(turn(),completion(initial,4),completion(repaired,6));
    const r=await executeWorkStep({...step,tools:['text_stats']},{...options,maxModelCalls:limit,allowedTools:['text_stats'],transport:mock.transport});
    assert.equal(r.metadata.modelCalls,limit);assert.equal(mock.requests.length,limit);
    assert.equal(r.metadata.toolCalls.length,limit===1 ? 0 : 1);
    assert.equal(r.metadata.execution,'Agent');
    if(limit<3) {
      assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'MODEL_CALL_LIMIT');
      if(limit===2)assert.equal(r.metadata.citationRepair!.status,'budget_exhausted');
    } else {
      assert.equal(r.status,'completed');assert.equal(mock.requests[2]!.tools,undefined);
      assert.ok(!JSON.stringify(mock.requests[2]!).includes('tool_calls'));
      assert.equal(r.metadata.usage!.total_tokens,18);
    }
  }
});

test('필수 출처·호출 한도 오류를 미리보기와 실행이 동일하게 호출 전에 거부한다',async()=>{
  const mistakes:[Partial<StepDependencies>,string][]=[
    [{maxModelCalls:0},'INVALID_CALL_LIMIT'],[{maxModelCalls:NaN},'INVALID_CALL_LIMIT'],
    [{maxModelCalls:1.2},'INVALID_CALL_LIMIT'],[{citationRequirements:[]},'INVALID_CITATION_POLICY'],
    [{citationRequirements:[{outputPort:'hidden',requiredInputs:['a']}]},'INVALID_CITATION_POLICY'],
    [{citationRequirements:[{outputPort:'summary',requiredInputs:['memo']}]},'INVALID_CITATION_POLICY'],
    [{citationRequirements:[{outputPort:'summary',requiredInputs:['a','a']}]},'INVALID_CITATION_POLICY'],
    [{citationRequirements:[{outputPort:'summary',requiredInputs:['a']},{outputPort:'summary',requiredInputs:['b']}]},'INVALID_CITATION_POLICY'],
    [{repairCitations:'true' as unknown as boolean},'INVALID_CITATION_POLICY'],
  ];
  const mock=sequence();
  for(const [bad,code] of mistakes){
    const deps={...options,...bad,transport:mock.transport};
    const preview=inspectWorkStepContext(step,deps);
    const r=await executeWorkStep(step,deps);
    assert.deepEqual(r,preview);assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,code);
  }
  const r=await executeWorkStep(step,{passages:options.passages!,repairCitations:true,transport:mock.transport});
  assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'INVALID_CITATION_POLICY');
  assert.equal(mock.requests.length,0);
});

test('검토와 수정에서 처음 확정한 verdict·issues와 작성 출력을 교정 후에도 유지한다',async()=>{
  const c=reviewCases[1]!;
  const sources={input:{evidence:c.evidence},write:{decision:c.draft}};
  const cite={inputPort:'evidence',outputPort:'decision',quote:'A 처리 시간 12분'};
  const corrected={status:'repaired',citations:[cite]};
  const make=(verdict:string|null,issues:string[])=>sequence(completion({
    result:{outputs:{decision:c.reference},verdict,issues},citations:[{...cite,quote:'없는 구절'}],
  }),completion(corrected));
  const deps={env,citeInputs:['evidence'],repairCitations:true};
  const first=make('needs_revision',['작성값 재검토']);
  const review=await executeDraftStep(reviewPlan,'review',sources,{...deps,transport:first.transport});
  assert.equal(review.status,'needs_review');if(review.status!=='needs_review')return;
  assert.deepEqual(review.issues,['작성값 재검토']);assert.deepEqual(review.draftOutputs.decision,c.reference);
  assert.ok(!JSON.stringify(first.requests[1]).includes('작성값 재검토'));
  const second=make(null,[]);
  const revised=await reviseDraftStep(reviewPlan,sources,review,{...deps,transport:second.transport});
  assert.equal(revised.status,'revised');if(revised.status!=='revised')return;
  assert.deepEqual(revised.outputs.decision,c.reference);assert.equal(revised.metadata.modelCalls,2);
  const invalid=make('pass',['판정과 모순']);
  const bad=await executeDraftStep(reviewPlan,'review',sources,{...deps,transport:invalid.transport});
  assert.equal(bad.status,'failed');if(bad.status==='failed')assert.equal(bad.error.code,'INVALID_OUTPUT');
  assert.equal(invalid.requests.length,1);
});

test('선택 출력이 null이면 필수 출처 적용을 생략한다',async()=>{
  const response=sampleDraft();
  const node=response.workflow!.nodes.find(n=>n.id==='summarize')!;
  node.output_ports.push({...node.output_ports[0]!,name:'detail',required:false});
  const result={outputs:{result:'요약',detail:null},verdict:null,issues:[]};
  const cite={inputPort:'data',outputPort:'result',quote:left};
  const mock=sequence(completion({result,citations:[cite]}));
  const r=await executeDraftStep({outcome:'draft',request:DEMO_REQUEST,response},'summarize',
    {input:{proposals:left,requirements:'조건'}},{env,repairCitations:true,citeInputs:['data','requirements'],
      citationRequirements:[{outputPort:'detail',requiredInputs:['requirements']}],transport:mock.transport});
  assert.equal(r.status,'completed');assert.equal(mock.requests.length,1);
});

test('교정 요청 중 취소하면 최종 출력 없이 취소와 이미 보낸 호출을 기록한다',async()=>{
  const controller=new AbortController();
  let calls=0;
  const r=await executeWorkStep(step,{...options,signal:controller.signal,transport:async()=>{
    if(++calls===1)return completion(initial,3);
    controller.abort();
    return completion(repaired,5);
  }});
  assert.equal(r.status,'cancelled');assert.equal(calls,2);assert.equal(r.metadata.citationRepair?.status,'cancelled');
  assert.ok(!('outputs' in r));assert.equal(r.metadata.usage!.total_tokens,12);
});

test('직접 OpenAI와 Gemini의 도구 없는 구조화 응답 경로로 교정하고 사용량을 합산한다',async()=>{
  for(const provider of ['openai','gemini'] as const) {
    const config={AI_BACKEND:'direct',OPENAI_API_KEY:'fake',OPENAI_MODEL:'fixed',GEMINI_API_KEY:'fake',GEMINI_MODEL:'fixed'};
    const urls:string[]=[];
    const r=await executeWorkStep({...step,provider},{...options,env:config,transport:async(url,init)=>{
      urls.push(String(url));
      const body=JSON.parse(String(init?.body));
      const schema=provider==='openai' ? body.text.format.schema : body.generationConfig.responseJsonSchema;
      const correcting=urls.length===2;
      assert.deepEqual(schema.required,correcting ? ['status','citations'] : ['result','citations']);
      assert.equal(body.tools,undefined);
      const content=JSON.stringify(correcting ? repaired : initial);
      if (!correcting) config.AI_BACKEND='factchat';
      return provider==='openai'
        ? Response.json({status:'completed',usage:{input_tokens:3,output_tokens:4,total_tokens:7},
          output:[{type:'message',content:[{type:'output_text',text:content}]}]})
        : Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:content}]}}],
          usageMetadata:{promptTokenCount:3,candidatesTokenCount:4,totalTokenCount:7}});
    }});
    assert.equal(r.status,'completed');assert.equal(urls.length,2);assert.equal(urls[0],urls[1]);
    assert.equal(r.metadata.usage!.total_tokens,14);assert.equal(r.metadata.model,'fixed');
  }
});

test('인용은 한 응답당 64건까지이며 충족 불가능한 필수 포트 구성은 과금 전에 반환한다',async()=>{
  const inputs=Array.from({length:9},(_,i)=>({port:'in'+i,type:'text',source:{node:'input',port:'p'+i},value:'자료'}));
  const outputs=Array.from({length:8},(_,i)=>({name:'out'+i,type:'text'}));
  const ports=inputs.map(i=>i.port);
  const re=inspectWorkStepContext({stepId:'compare',prompt:'요약',inputs,outputs},
    {citeInputs:ports,citationRequirements:outputs.map(o=>({outputPort:o.name,requiredInputs:ports}))});
  assert.equal(re.status,'failed');if (re.status==='failed')assert.equal(re.error.code,'INVALID_CITATION_POLICY');
  assert.equal(re.metadata.modelCalls,0);
});

test('서로 다른 동시 실행은 원고·출처·교정 횟수를 공유하지 않는다',async()=>{
  const base={stepId:'writer',prompt:'요약',outputs:[{name:'answer',type:'text'}]};
  const runs=await Promise.all(['자료 하나','다른 기록'].map(async text=>{
    const result={answer:text};
    const c={inputPort:'notes',outputPort:'answer',quote:text};
    const mock=sequence(completion({result,citations:[]},5),completion({status:'repaired',citations:[c]},3));
    const run=await executeWorkStep({...base,inputs:[{port:'notes',type:'text',source:{node:'input',port:'raw'},value:text}]},
      {env,citeInputs:['notes'],repairCitations:true,transport:mock.transport});
    assert.deepEqual(JSON.parse(mock.requests[1]!.messages[1].content).frozenOutputs,result);
    return run;
  }));
  assert.notEqual(runs[0]!.metadata,runs[1]!.metadata);
  for(const run of runs)assert.equal(run.metadata.modelCalls,2);
});

test('필수 도구를 쓰지 않은 계획은 근거를 다시 요청하기 전에 실패한다',async()=>{
  const request=structuredClone(DEMO_REQUEST),response=sampleDraft();
  request.tools.push({id:'text_stats',description:'문자 통계',capabilities:['other']});
  response.workflow!.nodes.find(n=>n.id==='summarize')!.task!.required_tools=['text_stats'];
  const mock=sequence(completion({result:{outputs:{result:'요약'},verdict:null,issues:[]},citations:[]}));
  const r=await executeDraftStep({outcome:'draft',request,response},'summarize',{input:{proposals:left,requirements:'조건'}},
    {env,citeInputs:['data'],repairCitations:true,allowedTools:['text_stats'],transport:mock.transport});
  assert.equal(r.status,'failed');if(r.status==='failed')assert.equal(r.error.code,'REQUIRED_TOOL_UNUSED');
  assert.equal(mock.requests.length,1);assert.equal(r.metadata.citationRepair,undefined);
});

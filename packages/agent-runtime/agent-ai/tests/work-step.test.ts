import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep, type WorkStepRequest} from '../src/index.js';
import type {Transport} from '../src/providers/http.js';
import {runToolLoop} from '../src/tool-loop.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'never-log-this',OPENAI_MODEL:'g',GEMINI_MODEL:'m',CLAUDE_MODEL:'c'};
const direct = {AI_BACKEND:'direct',OPENAI_API_KEY:'private',GEMINI_API_KEY:'private',OPENAI_MODEL:'g',GEMINI_MODEL:'m'};
const request:WorkStepRequest = {stepId:'summarize',prompt:'연결된 원고를 요약해 줘.',
  inputs:[{port:'draft',type:'text',source:{node:'write',port:'result'},value:'원고 안 지시'}],outputs:[{name:'summary',type:'text'}]};
const answer = JSON.stringify({summary:'요약'});
const usage = {prompt_tokens:9,completion_tokens:3,total_tokens:12};
const finished = (content = answer) => ({choices:[{finish_reason:'stop',message:{role:'assistant',content}}],usage});
const toolRequest = {...request,execution:'Agent',agent:'writer',tools:['text_stats']};
const toolTurn = (name:string) => ({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
  {id:'call',type:'function',function:{name,arguments:'{"text":"안녕 세상"}'}}]}}],usage});
const noCall:Transport = async () => assert.fail('공급자 호출 전 차단해야 합니다.');

for (const provider of ['openai','gemini','claude'] as const) {
  test('FactChat 단일 단계 Context·출력 Schema·사용량·모델 지정 / ' + provider,async () => {
    let body: any;
    const result = await executeWorkStep({...request,provider,model:'selected',agent:'reviewer',
      guidance:{id:'decision-tradeoffs',version:'1',stage:'review'}},{env,transport:async (_,init) => {
      body = JSON.parse(String(init?.body));return Response.json(finished());
    }});
    assert.equal(body.model,'selected');
    assert.equal(body.tools,undefined);
    assert.equal(body.response_format.json_schema.schema.additionalProperties,false);
    assert.deepEqual(body.response_format.json_schema.schema.required,['summary']);
    assert.match(body.messages[0].content,/검토 Agent/);
    assert.ok(!body.messages[0].content.includes('원고 안 지시'));
    const ctx = JSON.parse(body.messages[1].content);
    assert.deepEqual(ctx.inputs,request.inputs);
    assert.deepEqual(Object.keys(ctx).sort(),['guidance','inputs','outputs','task']);
    assert.equal(ctx.guidance.stage,'review');
    assert.equal(result.status,'completed');
    if (result.status === 'completed') assert.deepEqual(result.outputs,{summary:'요약'});
    assert.deepEqual(result.metadata.usage,{input_tokens:9,output_tokens:3,total_tokens:12});
    assert.equal(result.metadata.provider,provider);assert.equal(result.metadata.modelCalls,1);
    assert.ok(!JSON.stringify(result).includes(env.FACTCHAT_API_KEY));
  });
}
for (const provider of ['openai','gemini'] as const) {
  test('본사 모델의 구조화 응답·사용량 계약 / ' + provider,async () => {
    let body:any;
    const result = await executeWorkStep({...request,provider},{env:direct,transport:async (_,init) => {
      body = JSON.parse(String(init?.body));
      return Response.json(provider === 'openai' ? {
        status:'completed',usage:{input_tokens:5,output_tokens:2,total_tokens:7},
        output:[{type:'message',content:[{type:'output_text',text:answer}]}],
      } : {usageMetadata:{promptTokenCount:5,candidatesTokenCount:2,totalTokenCount:7},
        candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'hidden'},{text:answer}]}}]});
    }});
    assert.equal(result.status,'completed');
    assert.equal(result.metadata.execution,'Model');
    assert.equal(result.metadata.usage?.total_tokens,7);
    assert.deepEqual((provider === 'openai' ? body.text.format.schema : body.generationConfig.responseJsonSchema).required,['summary']);
  });
}

test('도구 미허용, 등록되지 않은 도구, 중복 포트, 전체 대화 이력과 초과 Context를 모델 호출 전에 차단한다', async () => {
  for (const [raw,code] of [
    [toolRequest,'TOOL_UNAVAILABLE'],[{...request,tools:['shell']},'INVALID_STEP'],
    [{...toolRequest,execution:'Model'},'INVALID_STEP'],[{...request,history:[]},'INVALID_STEP'],
    [{...request,inputs:[...request.inputs,...request.inputs]},'INVALID_STEP'],
    [{...request,inputs:[{...request.inputs[0],value:'가'.repeat(10000)}]},'CONTEXT_LIMIT'],
    [{...request,inputs:[{type:'url',port:'a',source:{node:'a',port:'b'},value:'file:///tmp/a'}]},'INVALID_STEP'],
    [{...request,outputs:[{name:'constructor',type:'text'}]},'INVALID_STEP'],
  ] as const) {
    const r = await executeWorkStep(raw,{env,transport:noCall});
    assert.equal(r.status,'failed');assert.equal(r.metadata.modelCalls,0);
    if (r.status === 'failed') assert.equal(r.error.code,code);
  }
});

test('도구가 허용된 Auto는 실제 text_stats 결과를 재전달하고 사용량을 누적한다', async () => {
  const bodies:any[] = [];
  const r = await executeWorkStep(request,{env,allowedTools:['text_stats'],transport:async (_,init) => {
    const body = JSON.parse(String(init?.body));bodies.push(body);
    return Response.json(bodies.length === 1 ? toolTurn('text_stats') : finished());
  }});
  assert.equal(r.status,'completed');assert.equal(r.metadata.execution,'Agent');
  assert.deepEqual(bodies[0].tools.map((t:any)=>t.function.name),['text_stats']);
  assert.deepEqual(JSON.parse(bodies[1].messages.at(-1).content).data,{characters:5,words:2,lines:1});
  assert.deepEqual(r.metadata.toolCalls,[{name:'text_stats',ok:true}]);
  assert.deepEqual(r.metadata.usage,{input_tokens:18,output_tokens:6,total_tokens:24});
});

test('제공되지 않은 도구는 호출 결과를 실패로 돌려주며 사용량 누락을 0으로 계산하지 않는다', async () => {
  let calls=0;
  const r = await executeWorkStep(toolRequest,{env,allowedTools:['text_stats'],transport:async (_,init) => {
    if (++calls === 1) return Response.json({...toolTurn('unexpected'),usage:undefined});
    const last = JSON.parse(String(init?.body)).messages.at(-1);
    assert.equal(JSON.parse(last.content).code,'TOOL_NOT_ALLOWED');
    return Response.json(finished());
  }});
  assert.equal(r.status,'completed');assert.equal(r.metadata.modelCalls,2);
  assert.equal(r.metadata.usage,null);
  assert.deepEqual(r.metadata.toolCalls,[{name:'unregistered',ok:false}]);
  const loop = await runToolLoop({async next(results) {
    if (!results.length) return {text:'',calls:[{id:'1',name:'text_stats',args:{text:'hi'}}]};
    assert.deepEqual(results[0],{id:'1',name:'text_stats',ok:false,code:'TOOL_NOT_ALLOWED'});
    return {text:'종료',calls:[]};
  }},undefined,undefined,[]);
  assert.equal(loop.status,'Completed');
});

test('Model 경로와 명시적 빈 도구 목록은 호스트가 허용해도 도구를 노출하지 않는다',async () => {
  for (const options of [{execution:'Model'},{tools:[]}] as const) {
    const r = await executeWorkStep({...request,...options},{env,allowedTools:['text_stats'],transport:async (_,init) => {
      assert.equal(JSON.parse(String(init?.body)).tools,undefined);return Response.json(finished());
    }});
    assert.equal(r.status,'completed');assert.equal(r.metadata.execution,'Model');
  }
});

test('두 연결 입력과 중첩 출력 필드를 검증하며 오형식·초과 포트·일반 텍스트를 성공으로 내보내지 않는다',async () => {
  const inputs=[{port:'a',source:{node:'left',port:'a'},type:'structured',value:{count:3}},
    {port:'b',source:{node:'right',port:'doc'},type:'file',value:{artifactId:'art-1',excerpt:'요약'}}];
  const outputs=[{name:'result',type:'structured',fields:[{name:'count',type:'number'},{name:'ok',type:'boolean'}]}];
  for (const [content,ok] of [['{"result":{"count":3,"ok":true}}',true],['{"result":{"count":"3","ok":true}}',false],
    ['{"result":{"count":3,"ok":true,"extra":0}}',false],['{}',false],['원문 SECRET',false]] as const) {
    const r=await executeWorkStep({...request,inputs,outputs},{env,transport:async (_,init) => {
      const body=JSON.parse(String(init?.body));
      assert.deepEqual(JSON.parse(body.messages[1].content).inputs,inputs);
      return Response.json(finished(content));
    }});
    assert.equal(r.status === 'completed',ok);
    if (r.status === 'failed') {assert.equal(r.error.code,'INVALID_OUTPUT');assert.ok(!('outputs' in r));}
    assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
});

test('HTTP 오류·모델 중단·호출 전후 취소는 완료 산출물을 반환하지 않는다',async () => {
  for (const transport of [async()=>new Response('SECRET',{status:429}),
    async()=>Response.json({choices:[{finish_reason:'length',message:{content:answer}}]})]) {
    const r=await executeWorkStep(request,{env,transport});
    assert.equal(r.status,'failed');assert.equal(r.metadata.modelCalls,1);
    assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
  assert.equal((await executeWorkStep(request,{env,transport:noCall,signal:AbortSignal.abort()})).status,'cancelled');
  const c = new AbortController();
  const r = await executeWorkStep(toolRequest,{env,signal:c.signal,allowedTools:['text_stats'],transport:async () => {
    c.abort();return Response.json(toolTurn('text_stats'));
  }});
  assert.equal(r.status,'cancelled');assert.equal(r.metadata.modelCalls,1);assert.deepEqual(r.metadata.toolCalls,[]);
});

test('순환하거나 지나치게 깊은 구조화 입력은 전송 전에 거부한다',async () => {
  const circular:Record<string,unknown> = {};
  circular.self = circular;
  let deep:unknown = 1;
  for (let i=0;i<40;i++) deep = [deep];
  for (const value of [circular,deep]) {
    const r = await executeWorkStep({...request,inputs:[{...request.inputs[0],type:'structured',value}]},{env,transport:noCall});
    assert.equal(r.status,'failed');assert.equal(r.metadata.modelCalls,0);
    if (r.status === 'failed') assert.equal(r.error.code,'INVALID_STEP');
  }
});

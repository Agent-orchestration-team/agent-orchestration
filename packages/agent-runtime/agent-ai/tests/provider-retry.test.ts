import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep, type WorkStepRequest} from '../src/index.js';
import {post, ProviderError, type Transport} from '../src/providers/http.js';
import {retryAfterMs, retryingTransport, resolveRetryPolicy} from '../src/providers/retry.js';

const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'never-log-this',OPENAI_MODEL:'g',GEMINI_MODEL:'m',CLAUDE_MODEL:'c'};
const request:WorkStepRequest = {stepId:'summarize',prompt:'연결된 원고를 요약해 줘.',
  inputs:[{port:'draft',type:'text',source:{node:'write',port:'result'},value:'원고'}],outputs:[{name:'summary',type:'text'}]};
const usage = {prompt_tokens:9,completion_tokens:3,total_tokens:12};
const finished = () => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({summary:'요약'})}}],usage});
const toolTurn = () => Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[
  {id:'call',type:'function',function:{name:'text_stats',arguments:'{"text":"안녕 세상"}'}}]}}],usage});
const fast = {baseDelayMs:0,maxDelayMs:0};

function script(...replies:(Response|Error)[]) {
  let calls = 0;
  const transport:Transport = async () => {
    const next = replies[calls++];
    if (!next) throw Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  };
  return {transport,get calls(){return calls;}};
}

test('429·503·네트워크 오류는 최대 2회 재시도하고, 논리 호출 수와 사용량은 한 번만 센다',async()=>{
  for (const first of [new Response('SECRET',{status:429}),new Response('',{status:503}),new TypeError('fetch failed')]) {
    const mock = script(first,finished());
    const r = await executeWorkStep(request,{env,transport:mock.transport,providerRetry:fast});
    assert.equal(r.status,'completed');
    assert.equal(mock.calls,2);
    assert.equal(r.metadata.modelCalls,1);
    assert.equal(r.metadata.usage?.total_tokens,12);
    assert.equal(r.metadata.providerRetries?.length,1);
    assert.equal(r.metadata.providerRetries![0]!.reason,first instanceof Response ? (first.status===429 ? 'rate_limit' : 'unavailable') : 'network');
    assert.ok(!JSON.stringify(r).includes('SECRET'));
  }
});

test('재시도를 모두 쓰면 정규화된 공급자 오류로 실패한다',async()=>{
  const mock = script(...[1,2,3].map(()=>new Response('',{status:503})));
  const r = await executeWorkStep(request,{env,transport:mock.transport,providerRetry:fast});
  assert.equal(mock.calls,3);
  assert.equal(r.status,'failed');
  if (r.status==='failed') {
    assert.equal(r.error.code,'MODEL_ERROR');
    assert.deepEqual(r.error.provider,{code:'PROVIDER_UNAVAILABLE',retryable:true,status:503});
  }
  assert.equal(r.metadata.providerRetries?.length,2);
  assert.equal(r.metadata.modelCalls,1);
});

test('인증·요청 오류는 재시도하지 않는다',async()=>{
  for (const [status,code] of [[401,'PROVIDER_AUTH'],[400,'PROVIDER_BAD_REQUEST'],[404,'PROVIDER_BAD_REQUEST']] as const) {
    const mock = script(new Response('',{status}),finished());
    const r = await executeWorkStep(request,{env,transport:mock.transport,providerRetry:fast});
    assert.equal(mock.calls,1);
    assert.equal(r.status,'failed');
    if (r.status==='failed') assert.deepEqual(r.error.provider,{code,retryable:false,status});
    assert.equal(r.metadata.providerRetries,undefined);
  }
});

test('maxRetries 0은 재시도를 끄고, 잘못된 설정은 호출 전에 거절한다',async()=>{
  const mock = script(new Response('',{status:429}),finished());
  const r = await executeWorkStep(request,{env,transport:mock.transport,providerRetry:{maxRetries:0}});
  assert.equal(mock.calls,1);assert.equal(r.status,'failed');
  const bad = await executeWorkStep(request,{env,transport:async()=>assert.fail('호출 전 차단'),providerRetry:{maxRetries:9}});
  assert.equal(bad.status,'failed');if (bad.status==='failed') assert.equal(bad.error.code,'CONFIG_INVALID');
});

test('도구 루프 중 일시 오류는 해당 요청만 재시도하고 도구를 두 번 실행하지 않는다',async()=>{
  const mock = script(toolTurn(),new Response('',{status:502}),finished());
  const r = await executeWorkStep({...request,execution:'Agent',agent:'writer',tools:['text_stats']},
    {env,transport:mock.transport,allowedTools:['text_stats'],providerRetry:fast});
  assert.equal(r.status,'completed');
  assert.equal(mock.calls,3);
  assert.deepEqual(r.metadata.toolCalls,[{name:'text_stats',ok:true}]);
  assert.equal(r.metadata.modelCalls,2);
  assert.equal(r.metadata.providerRetries?.length,1);
});

test('도구 루프에서 재시도가 끝나면 AGENT_ERROR에 공급자 오류 정보를 남긴다',async()=>{
  const mock = script(new Response('',{status:429}),new Response('',{status:429}));
  const r = await executeWorkStep({...request,execution:'Agent',agent:'writer',tools:['text_stats']},
    {env,transport:mock.transport,allowedTools:['text_stats'],providerRetry:{...fast,maxRetries:1}});
  assert.equal(r.status,'failed');
  if (r.status==='failed') {
    assert.equal(r.error.code,'AGENT_ERROR');
    assert.equal(r.error.provider?.code,'PROVIDER_RATE_LIMIT');
  }
});

test('재시도 대기 중 취소하면 다음 요청을 보내지 않는다',async()=>{
  const c = new AbortController();
  let calls = 0;
  const pending = executeWorkStep(request,{env,signal:c.signal,providerRetry:{baseDelayMs:5000,maxDelayMs:5000},
    transport:async()=>{calls++;setTimeout(()=>c.abort(),10);return new Response('',{status:503});}});
  const r = await pending;
  assert.equal(r.status,'cancelled');
  assert.equal(calls,1);
});

test('스트리밍 응답이 열린 뒤 끊기면 재시도하지 않는다',async()=>{
  let calls = 0;
  const deltas:string[] = [];
  const r = await executeWorkStep(request,{env,providerRetry:fast,onDelta:d=>deltas.push(d),transport:async()=>{
    calls++;
    let sent = false;
    const body = new ReadableStream<Uint8Array>({pull(controller){
      if (sent) {controller.error(new TypeError('socket closed'));return;}
      sent = true;
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{\\"sum"}}]}\n\n'));
    }});
    return new Response(body,{headers:{'content-type':'text/event-stream'}});
  }});
  assert.equal(r.status,'failed');
  assert.equal(calls,1);
  assert.equal(deltas.join(''),'{"sum');
});

test('Retry-After는 초와 HTTP 날짜를 읽고 상한을 적용한다',async()=>{
  assert.equal(retryAfterMs('3'),3000);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(),4_000),6000);
  assert.equal(retryAfterMs('soon'),undefined);
  const waits:number[] = [];
  const mock = script(new Response('',{status:429,headers:{'retry-after':'120'}}),Response.json({}));
  const wrapped = retryingTransport(mock.transport,{maxRetries:1,baseDelayMs:0,maxDelayMs:5},r=>waits.push(r.delayMs));
  assert.equal((await wrapped('https://x.test',{})).status,200);
  assert.deepEqual(waits,[5]);
  assert.ok(!(resolveRetryPolicy({maxRetries:-1}) as object as {maxRetries?:number}).maxRetries);
});

test('post()는 상태 코드를 재시도 가능 여부와 함께 정규화한다',async()=>{
  for (const [status,code,retryable] of [[429,'PROVIDER_RATE_LIMIT',true],[500,'PROVIDER_UNAVAILABLE',true],
    [501,'PROVIDER_HTTP',false],[403,'PROVIDER_AUTH',false]] as const) {
    await assert.rejects(post('https://x.test',{},{},async()=>new Response('SECRET',{status})),
      (e:unknown)=>e instanceof ProviderError && e.code===code && e.retryable===retryable && e.status===status && !e.message.includes('SECRET'));
  }
  await assert.rejects(post('https://x.test',{},{},async()=>{throw new TypeError('down');}),
    (e:unknown)=>e instanceof ProviderError && e.code==='PROVIDER_NETWORK' && e.retryable);
  await assert.rejects(post('https://x.test',{},{},async()=>new Response('not json')),
    (e:unknown)=>e instanceof ProviderError && e.code==='PROVIDER_RESPONSE' && !e.retryable);
});

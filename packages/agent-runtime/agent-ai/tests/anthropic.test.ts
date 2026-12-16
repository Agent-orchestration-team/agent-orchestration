import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,mockTransport} from '../src/index.js';
import {runModel} from '../src/run.js';

const env={AI_BACKEND:'direct',CLAUDE_API_KEY:'sk-test-never-log',CLAUDE_MODEL:'claude-opus-5-5'};
const request={stepId:'s',prompt:'요약해 줘',inputs:[{port:'notes',type:'text' as const,source:{node:'input',port:'goal'},value:'12분'}],outputs:[{name:'summary',type:'text' as const}]};

test('Claude direct: Messages API로 구조화 출력과 서버 측 fallback을 요청하고 사용량을 기록한다',async()=>{
  const mock=mockTransport([{text:'{"summary":"요약"}',usage:{input:7,output:3}}]);
  const r=await executeWorkStep({...request,provider:'claude'},{env,transport:mock});
  assert.equal(r.status,'completed');
  if (r.status==='completed') assert.deepEqual(r.outputs,{summary:'요약'});
  const [sent]=mock.requests;
  assert.equal(sent!.wire,'anthropic');assert.match(sent!.url,/\/v1\/messages/);
  assert.match(sent!.headers.get('x-api-key') ?? sent!.headers.get('authorization') ?? '',/sk-test-never-log/);
  assert.match(sent!.headers.get('anthropic-beta') ?? '',/server-side-fallback-2026-07-01/);
  assert.equal(sent!.body.fallbacks,'default');
  assert.equal(sent!.body.model,'claude-opus-5-5');
  assert.equal(sent!.body.output_config.format.type,'json_schema');
  assert.deepEqual(sent!.body.output_config.format.schema.required,['summary']);
  assert.equal(sent!.body.thinking,undefined);
  assert.deepEqual(r.metadata.usage,{input_tokens:7,output_tokens:3,total_tokens:10});
  assert.ok(!JSON.stringify(r).includes('sk-test-never-log'));
});

test('Claude direct: fallback이 없는 모델에는 beta를 보내지 않는다',async()=>{
  const mock=mockTransport([{text:'안녕'}]);
  await runModel('claude','인사',{...env,CLAUDE_MODEL:'claude-haiku-4-5'},mock);
  assert.equal(mock.requests[0]!.body.fallbacks,undefined);
  assert.equal(mock.requests[0]!.headers.get('anthropic-beta'),null);
});

test('Claude direct: 도구 루프는 tool_result를 한 메시지로 돌려주고 assistant 내용을 그대로 이어 보낸다',async()=>{
  const mock=mockTransport([{toolCalls:[{id:'toolu_1',name:'text_stats',args:{text:'안녕 세상'}}]},{text:'{"summary":"두 단어"}'}]);
  const r=await executeWorkStep({...request,provider:'claude',execution:'Agent',tools:['text_stats']},{env,transport:mock,allowedTools:['text_stats']});
  assert.equal(r.status,'completed');
  const second=mock.requests[1]!.body;
  assert.equal(second.tools[0].strict,true);
  assert.equal(second.messages[1].role,'assistant');assert.equal(second.messages[1].content[0].type,'tool_use');
  assert.deepEqual(second.messages[2].content.map((b:any)=>[b.type,b.tool_use_id]),[['tool_result','toolu_1']]);
  assert.deepEqual(JSON.parse(second.messages[2].content[0].content),{ok:true,data:{characters:5,words:2,lines:1}});
});

test('Claude direct: 429는 공통 재시도로 처리하고, 401·거절은 정규화된 실패로 끝낸다',async()=>{
  const retry=mockTransport([{status:429,retryAfter:'0'},{text:'{"summary":"요약"}'}]);
  const ok=await executeWorkStep({...request,provider:'claude'},{env,transport:retry,providerRetry:{baseDelayMs:0,maxDelayMs:0}});
  assert.equal(ok.status,'completed');assert.equal(retry.requests.length,2);assert.equal(ok.metadata.providerRetries?.length,1);
  const auth=await executeWorkStep({...request,provider:'claude'},{env,transport:mockTransport([{status:401}])});
  assert.equal(auth.status,'failed');if (auth.status==='failed') assert.deepEqual(auth.error.provider,{code:'PROVIDER_AUTH',retryable:false,status:401});
  const refused=await executeWorkStep({...request,provider:'claude'},{env,transport:mockTransport([{refusal:true}])});
  assert.equal(refused.status,'failed');if (refused.status==='failed') assert.match(refused.error.message,/거절/);
});

test('Claude direct는 별도 키가 필요하고 학교 키를 쓰지 않는다',async()=>{
  const r=await executeWorkStep({...request,provider:'claude'},{env:{AI_BACKEND:'direct',FACTCHAT_API_KEY:'school',CLAUDE_MODEL:'m'},transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(r.status,'failed');if (r.status==='failed') {assert.equal(r.error.code,'CONFIG_INVALID');assert.match(r.error.message,/CLAUDE_API_KEY/);}
});

test('Mock Adapter는 공급자별 형식으로 응답한다',async()=>{
  for (const [env2,provider] of [[{AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'m'},'openai'],[{AI_BACKEND:'direct',GEMINI_API_KEY:'k',GEMINI_MODEL:'m'},'gemini'],
    [{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',GEMINI_MODEL:'m'},'gemini'],[env,'claude']] as const) {
    const mock=mockTransport([{text:'응답'}]);
    assert.equal((await runModel(provider,'질문',env2,mock)).text,'응답');
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runModel } from '../src/run.js';
import { MAX_RESPONSE_BYTES, parseRetryAfter, type Transport } from '../src/providers/http.js';
import { AgentError } from '../src/types.js';
import { modelFailure } from '../src/execution/errors.js';
import { createOpenAIProvider, GenerationError } from '../src/generator/provider.js';
const failureCode=async(p:Promise<unknown>)=>{try{await p;}catch(e){return modelFailure(e).code;} assert.fail('오류가 나야 합니다');};
const env = { OPENAI_API_KEY:'test-openai', OPENAI_MODEL:'test-gpt', GEMINI_API_KEY:'test-google', GEMINI_MODEL:'test-gemini' };
const outputs = {
 openai: {status:'completed', output:[{type:'reasoning'}, {type:'message',content:[{type:'output_text',text:'답변'}]}]},
 gemini: {candidates:[{finishReason:'STOP',content:{parts:[{thought:true,text:'비공개 추론'},{text:'답변'}]}}]},
};
for (const provider of ['openai','gemini'] as const) {
 test(`${provider}: 실제 요청 형식·인증 분리·답변 추출`, async () => {
  let calls=0;
  const transport: Transport=async (url, init) => {
   calls++;
   const body=JSON.parse(String(init?.body));
   const h=new Headers(init?.headers);
   if(provider==='openai') { assert.equal(String(url),'https://api.openai.com/v1/responses'); assert.equal(h.get('Authorization'),'Bearer test-openai'); assert.equal(body.input,'테스트 ✅'); assert.equal(body.store,false); }
   if(provider==='gemini') { assert.match(String(url),/models\/test-gemini:generateContent$/); assert.equal(h.get('x-goog-api-key'),'test-google'); assert.equal(body.contents[0].parts[0].text,'테스트 ✅'); }
   assert.ok(init?.signal); assert.equal(init?.redirect,'error');
   return Response.json(outputs[provider]);
  };
  assert.deepEqual(await runModel(provider,'테스트 ✅',env,transport),{provider,model:provider==='openai'?'test-gpt':`test-${provider}`,text:'답변'});
  assert.equal(calls,1);
 });
 test(`${provider}: 완료되지 않은 응답을 성공 처리하지 않음`, async () => {
  await assert.rejects(runModel(provider,'hello',env,async()=>Response.json({})),/완료/);
 });
}
test('설정 누락·잘못된 공급자·공백 입력은 네트워크 호출 전 거부',async()=>{
 const never:Transport=async()=>{throw new Error('must not call');};
 for(const [p,q,e] of [['bad','hi',env],['openai',' ',env],['openai','hi',{}],['openai','hi',{OPENAI_API_KEY:'x'}]] as const)
  await assert.rejects(runModel(p,q,e,never), /공급자|요청|입력하세요/);
});
test('401·429 오류 원문과 비밀정보를 표시하지 않음',async()=>{
 for(const status of [401,429]) {
  await assert.rejects(runModel('openai','hi',env,async()=>new Response('SECRET RAW ERROR',{status})), e=>e instanceof Error && e.message.includes(String(status)) && !e.message.includes('SECRET'));
 }
});
test('빈 텍스트와 연결 실패를 오류로 처리',async()=>{
 await assert.rejects(runModel('openai','hi',env,async()=>Response.json({status:'completed',output:[]})),/텍스트 답변/);
 await assert.rejects(runModel('openai','hi',env,async()=>{throw new Error('SECRET');}),/네트워크/);
});
test('OpenAI 미완료 응답은 MODEL_INCOMPLETE로 분류',async()=>{
 const incomplete={status:'incomplete',incomplete_details:{reason:'max_output_tokens'},output:[{type:'message',content:[{type:'output_text',text:'잘린 답'}]}]};
 assert.equal(await failureCode(runModel('openai','hi',env,async()=>Response.json(incomplete))),'MODEL_INCOMPLETE');
});
test('OpenAI 거절 응답은 MODEL_REFUSAL로 분류',async()=>{
 const refusal={status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'도울 수 없습니다'}]}]};
 assert.equal(await failureCode(runModel('openai','hi',env,async()=>Response.json(refusal))),'MODEL_REFUSAL');
});
test('응답 크기 상한을 넘으면 구분되는 오류',async()=>{
 const chunk=new Uint8Array(64*1024).fill(32);
 let pulled=0, cancelled=false;
 const big=()=>new Response(new ReadableStream({pull(c){pulled++; c.enqueue(chunk);}, cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}});
 await assert.rejects(runModel('openai','hi',env,async()=>big()),/응답 크기 한도/);
 assert.ok(cancelled,'남은 본문을 취소해야 합니다');
 assert.ok(pulled*chunk.byteLength<=MAX_RESPONSE_BYTES+2*chunk.byteLength,'상한 이후로 계속 읽지 않아야 합니다');
 // Content-Length로 미리 알 수 있으면 본문을 읽지 않는다.
 const declared=new Response('{}',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}});
 await assert.rejects(runModel('gemini','hi',env,async()=>declared),/응답 크기 한도/);
 // 상한 이하의 정상 응답은 그대로 처리한다.
 assert.equal((await runModel('openai','hi',env,async()=>Response.json(outputs.openai))).text,'답변');
});
test('응답 크기 초과는 연결 오류가 아니라 MODEL_RESPONSE_TOO_LARGE로 분류',async()=>{
 const chunk=new Uint8Array(64*1024).fill(32);
 const streamed=()=>new Response(new ReadableStream({pull(c){c.enqueue(chunk);}}),{headers:{'content-type':'application/json'}});
 const declared=()=>new Response('{}',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}});
 // Real errors from providers/http.ts, not a copied message.
 assert.equal(await failureCode(runModel('openai','hi',env,async()=>streamed())),'MODEL_RESPONSE_TOO_LARGE');
 assert.equal(await failureCode(runModel('gemini','hi',env,async()=>declared())),'MODEL_RESPONSE_TOO_LARGE');
 try{await runModel('openai','hi',env,async()=>declared());assert.fail('오류가 나야 합니다');}
 catch(e){const f=modelFailure(e);assert.match(f.message,/1MB/);assert.doesNotMatch(f.message,/네트워크/);}
});
test('본문 취소가 실패해도 원래 HTTP 상태 오류 유지',async()=>{
 const broken=(status:number)=>({ok:false,status,headers:new Headers(),body:{cancel:()=>Promise.reject(new Error('cancel failed'))}}) as unknown as Response;
 for(const status of [401,503]) {
  assert.equal(await failureCode(runModel('openai','hi',env,async()=>broken(status))),`API_HTTP_${status}`);
 }
});
test('계획 생성: 본문 취소가 실패해도 HTTP 상태 오류 유지',async()=>{
 const broken={ok:false,status:401,headers:new Headers(),body:{cancel:()=>Promise.reject(new Error('cancel failed'))}} as unknown as Response;
 const provider=createOpenAIProvider({key:'k',model:'m'},async()=>broken);
 await assert.rejects(provider.generate({system:'s',context:'c',maxOutputTokens:10,signal:new AbortController().signal}),
  e=>e instanceof GenerationError && e.code==='HTTP_401' && e.retryable===false);
});
test('Retry-After는 초와 HTTP-date를 밀리초로 바꾸고 읽을 수 없으면 대기 시간이 없다',()=>{
 const now=Date.parse('2026-12-22T00:00:00Z');
 assert.equal(parseRetryAfter('3',now),3000);
 assert.equal(parseRetryAfter(' 0 ',now),0);
 assert.equal(parseRetryAfter('Tue, 22 Dec 2026 00:00:05 GMT',now),5000);
 assert.equal(parseRetryAfter('Mon, 21 Dec 2026 23:59:00 GMT',now),0);
 for(const bad of [null,'','-1','1.5','soon','2026-12-22',`${'9'.repeat(30)}`]) assert.equal(parseRetryAfter(bad,now),undefined,String(bad));
});
test('429·5xx 오류는 서버 대기 시간을 담고 기존 API_HTTP 분류를 유지한다',async()=>{
 const cases:[number,Record<string,string>,number|undefined][]=[[429,{'retry-after':'7'},7000],[503,{'Retry-After':'2'},2000],[500,{},undefined],[429,{'retry-after':'later'},undefined]];
 for(const [status,headers,wait] of cases){
  let calls=0;
  const transport:Transport=async()=>{calls++;return new Response('SECRET RAW ERROR',{status,headers});};
  const error=await runModel('openai','hi',env,transport).then(()=>assert.fail('오류가 나야 합니다'),e=>e);
  assert.ok(error instanceof AgentError); assert.equal(error.retryAfterMs,wait);
  assert.equal(modelFailure(error).code,`API_HTTP_${status}`); assert.doesNotMatch(error.message,/SECRET/);
  assert.equal(calls,1,'Provider 계층은 스스로 재시도하지 않는다');
 }
});

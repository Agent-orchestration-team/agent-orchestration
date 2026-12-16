import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep, type WorkStepRequest} from '../src/index.js';
import {creditExhausted, post, ProviderError, type Transport} from '../src/providers/http.js';
import {createDirectProvider, createOpenAIProvider, GenerationError} from '../src/generator/provider.js';

// Error bodies in the shapes the providers returned in the direct probe of 2026-12-15 (texts shortened).
const openaiCredit = () => Response.json({error:{message:'no credits remaining',type:'insufficient_quota',code:'credit_balance_exhausted'}},{status:429});
const claudeCredit = () => Response.json({type:'error',error:{type:'invalid_request_error',message:'Your credit balance is too low to access the Anthropic API.'}},{status:400});
const request:WorkStepRequest = {stepId:'s',prompt:'요약해 줘',inputs:[{port:'n',type:'text',source:{node:'input',port:'goal'},value:'12분'}],outputs:[{name:'summary',type:'text'}]};
const counted = (reply:()=>Response) => { let calls=0; const transport:Transport=async()=>{calls++;return reply();}; return {transport,get calls(){return calls;}}; };

test('크레딧 부족 판정: OpenAI 429 insufficient_quota, Claude 400 "credit balance is too low", 402만 해당한다',()=>{
  assert.ok(creditExhausted(429,'{"error":{"type":"insufficient_quota"}}'));
  assert.ok(creditExhausted(400,'Your credit balance is too low'));
  assert.ok(creditExhausted(402));
  assert.ok(!creditExhausted(429,'{"error":{"status":"RESOURCE_EXHAUSTED"}}'),'요청 한도 429는 아니다');
  assert.ok(!creditExhausted(400,'{"error":{"message":"model not found"}}'));
  assert.ok(!creditExhausted(500,'insufficient_quota'));
});

test('post()는 크레딧 부족을 PROVIDER_CREDIT(재시도 안 함)로 정규화하고 응답 원문을 메시지에 넣지 않는다',async()=>{
  for (const [reply,status] of [[openaiCredit,429],[claudeCredit,400],[()=>new Response('SECRET',{status:402}),402]] as const)
    await assert.rejects(post('https://x.test',{},{},async()=>reply()),
      (e:unknown)=>e instanceof ProviderError && e.code==='PROVIDER_CREDIT' && !e.retryable && e.status===status
        && /크레딧/.test(e.message) && !/insufficient_quota|SECRET|too low/.test(e.message));
  await assert.rejects(post('https://x.test',{},{},async()=>new Response('',{status:429})),(e:unknown)=>e instanceof ProviderError && e.code==='PROVIDER_RATE_LIMIT');
});

test('단계 실행: OpenAI 크레딧 부족 429는 재시도하지 않고, Claude 크레딧 부족 400도 PROVIDER_CREDIT로 끝난다',async()=>{
  const openai = counted(openaiCredit);
  const r = await executeWorkStep(request,{env:{AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'m'},transport:openai.transport,providerRetry:{baseDelayMs:0,maxDelayMs:0}});
  assert.equal(openai.calls,1); assert.equal(r.metadata.providerRetries,undefined);
  assert.equal(r.status,'failed'); if (r.status==='failed') assert.deepEqual(r.error.provider,{code:'PROVIDER_CREDIT',retryable:false,status:429});
  const claude = counted(claudeCredit);
  const c = await executeWorkStep({...request,provider:'claude'},{env:{AI_BACKEND:'direct',CLAUDE_API_KEY:'k',CLAUDE_MODEL:'claude-haiku-5-5'},transport:claude.transport});
  assert.equal(claude.calls,1);
  assert.equal(c.status,'failed'); if (c.status==='failed') { assert.deepEqual(c.error.provider,{code:'PROVIDER_CREDIT',retryable:false,status:400}); assert.ok(!/too low/.test(c.error.message)); }
});

test('계획 생성: 크레딧 부족은 CREDIT_EXHAUSTED(재시도 안 함)로 끝난다',async()=>{
  const input = {system:'s',context:'c',maxOutputTokens:100,signal:new AbortController().signal};
  const openai = createOpenAIProvider({key:'k',model:'m'},async()=>openaiCredit());
  await assert.rejects(openai.generate(input),(e:unknown)=>e instanceof GenerationError && e.code==='CREDIT_EXHAUSTED' && !e.retryable && !/insufficient_quota/.test(e.message));
  const claude = createDirectProvider({model:'claude-haiku-5-5',provider:'claude'},{CLAUDE_API_KEY:'k',CLAUDE_MODEL:'claude-haiku-5-5'},async()=>claudeCredit());
  await assert.rejects(claude.generate(input),(e:unknown)=>e instanceof GenerationError && e.code==='CREDIT_EXHAUSTED' && !e.retryable);
  // 크레딧과 상관없는 429는 지금처럼 재시도할 수 있는 오류
  const busy = createOpenAIProvider({key:'k',model:'m'},async()=>new Response('',{status:429}));
  await assert.rejects(busy.generate(input),(e:unknown)=>e instanceof GenerationError && e.code==='HTTP_429' && e.retryable);
});

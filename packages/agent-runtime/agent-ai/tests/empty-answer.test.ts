import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep, type WorkStepRequest} from '../src/index.js';
import type {Transport} from '../src/providers/http.js';
import {generateWorkflow} from '../src/generator/generate.js';
import {createGenerationProvider} from '../src/generator/provider.js';
import {DEMO_REQUEST, sampleDraft} from '../src/generator/demo.js';

// gpt-oss-120b on the Hub once ended a reply normally with no text, and answered the same request the second time (2026-12-16).
const hub = {AI_BACKEND:'hub',HUB_API_KEY:'k',HUB_MODEL:'gpt-oss-120b'};
const factchat = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'f',OPENAI_MODEL:'g'};
const request:WorkStepRequest = {stepId:'s',prompt:'시행일을 찾아 적는다.',inputs:[{port:'n',type:'text',source:{node:'input',port:'goal'},value:'2027년 3월 2일부터 시행'}],outputs:[{name:'date',type:'text'}]};
const chat = (content:string,finish='stop') => Response.json({choices:[{finish_reason:finish,message:{role:'assistant',content}}],usage:{prompt_tokens:100,completion_tokens:12,total_tokens:112}});
function script(...replies:(()=>Response)[]) {
  let calls=0;
  const transport:Transport=async()=>{const next=replies[calls++];if(!next)throw Error('unexpected extra request');return next();};
  return {transport,get calls(){return calls;}};
}

test('정상 종료인데 본문이 비면 같은 요청을 1번 다시 보내고, 두 호출을 모두 기록한다',async()=>{
  const mock=script(()=>chat(''),()=>chat('{"date":"2027년 3월 2일"}'));
  const r=await executeWorkStep(request,{env:hub,transport:mock.transport});
  assert.equal(r.status,'completed',JSON.stringify(r));
  if (r.status==='completed') assert.deepEqual(r.outputs,{date:'2027년 3월 2일'});
  assert.equal(mock.calls,2);
  assert.equal(r.metadata.modelCalls,2,'다시 보낸 호출도 센다');
  assert.deepEqual(r.metadata.usage,{input_tokens:200,output_tokens:24,total_tokens:224});
});

test('hub가 아닌 연결은 두 번 다 비면 MODEL_ERROR로 끝나고, 더 보내지 않는다',async()=>{
  const mock=script(()=>chat(''),()=>chat('  '));
  const r=await executeWorkStep(request,{env:factchat,transport:mock.transport});
  assert.equal(mock.calls,2);
  assert.equal(r.status,'failed');
  if (r.status==='failed') { assert.equal(r.error.code,'MODEL_ERROR'); assert.match(r.error.message,/^텍스트 답변이 없습니다.* 같은 요청을 2번 보냈고 모두 비었습니다\.$/); }
});

test('hub는 빈 답을 3번까지 다시 보낸다(서버 하나가 무작위로 빈 답을 보내는 것으로 보여서)',async()=>{
  const late=script(()=>chat(''),()=>chat(''),()=>chat(''),()=>chat('{"date":"2027년 3월 2일"}'));
  const ok=await executeWorkStep(request,{env:hub,transport:late.transport});
  assert.equal(ok.status,'completed',JSON.stringify(ok));
  assert.equal(late.calls,4);
  assert.equal(ok.metadata.modelCalls,4);
  assert.deepEqual(ok.metadata.usage,{input_tokens:400,output_tokens:48,total_tokens:448});
  const never=script(()=>chat(''),()=>chat(''),()=>chat(''),()=>chat(''));
  const r=await executeWorkStep(request,{env:hub,transport:never.transport});
  assert.equal(never.calls,4,'4번째도 비면 더 보내지 않는다');
  assert.equal(r.status,'failed');
  if (r.status==='failed') { assert.equal(r.error.code,'MODEL_ERROR'); assert.match(r.error.message,/같은 요청을 4번 보냈고 모두 비었습니다\.$/); }
});

test('취소되면 빈 답이어도 다시 보내지 않는다',async()=>{
  const controller=new AbortController();
  const mock=script(()=>{controller.abort();return chat('');});
  const r=await executeWorkStep(request,{env:hub,transport:mock.transport,signal:controller.signal});
  assert.equal(mock.calls,1); assert.equal(r.status,'cancelled');
});

test('출력 한도 등 비정상 종료와 OpenAI 거절은 다시 보내지 않는다',async()=>{
  const cut=script(()=>chat('','length'));
  const r=await executeWorkStep(request,{env:hub,transport:cut.transport});
  assert.equal(cut.calls,1); assert.equal(r.status,'failed');
  if (r.status==='failed') assert.match(r.error.message,/종료 사유 length/);
  const refusal=script(()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'거절'}]}],usage:{input_tokens:5,output_tokens:1,total_tokens:6}}));
  const o=await executeWorkStep(request,{env:{AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'m'},transport:refusal.transport});
  assert.equal(refusal.calls,1); assert.equal(o.status,'failed');
  if (o.status==='failed') assert.match(o.error.message,/거절/);
});

// Shape of the empty Hub replies measured on 2026-12-16 (null content, empty reasoning, a few output tokens).
const hubEmpty = () => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:null,reasoning:'',tool_calls:[]}}],
  usage:{prompt_tokens:5772,completion_tokens:18,total_tokens:5790,prompt_tokens_details:{cached_tokens:5771},completion_tokens_details:{reasoning_tokens:0}}});

test('빈 답 오류에 종료 사유·출력 토큰·추론 글 길이를 남긴다(어떤 빈 답이었는지 기록에서 가리기 위해)',async()=>{
  const mock=script(hubEmpty,hubEmpty,hubEmpty,hubEmpty);
  const r=await executeWorkStep(request,{env:hub,transport:mock.transport});
  assert.equal(r.status,'failed');
  if (r.status==='failed') assert.equal(r.error.message,'텍스트 답변이 없습니다(종료 사유 stop, 출력 토큰 18, 추론 글 0자). 거부·필터링·출력 한도 또는 모델 지원 범위를 확인하세요. 같은 요청을 4번 보냈고 모두 비었습니다.');
  const direct={AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'m',GEMINI_API_KEY:'g',GEMINI_MODEL:'gm'};
  const openai=()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:''}]}],usage:{input_tokens:5,output_tokens:7,total_tokens:12,output_tokens_details:{reasoning_tokens:6}}});
  const o=await executeWorkStep(request,{env:direct,transport:script(openai,openai).transport});
  if (o.status==='failed') assert.match(o.error.message,/\(종료 사유 completed, 출력 토큰 7, 추론 토큰 6\)/); else assert.fail('openai');
  const gemini=()=>Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'생각',thought:true}]}}],usageMetadata:{promptTokenCount:5,candidatesTokenCount:0,thoughtsTokenCount:30,totalTokenCount:35}});
  const g=await executeWorkStep({...request,provider:'gemini'},{env:direct,transport:script(gemini,gemini).transport});
  if (g.status==='failed') assert.match(g.error.message,/\(종료 사유 STOP, 출력 토큰 0, 추론 토큰 30\)/); else assert.fail('gemini');
});

// Planning on the Hub came back empty after 3,132 output tokens (2026-12-16); the generator did not resend it.
const emptyPlan = () => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:null,reasoning:null,tool_calls:[]}}],
  usage:{prompt_tokens:3225,completion_tokens:3132,total_tokens:6357}});
const plan = () => Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(sampleDraft())}}],
  usage:{prompt_tokens:3225,completion_tokens:900,total_tokens:4125}});

test('계획 생성(hub): 빈 답이면 같은 요청을 3번까지 다시 보내 초안을 받는다. 다시 보낸 요청은 모델 호출로 세고 API 재시도로 세지 않는다', async () => {
  const s = script(emptyPlan, emptyPlan, emptyPlan, plan);
  const r = await generateWorkflow(structuredClone(DEMO_REQUEST), createGenerationProvider(hub, s.transport));
  assert.equal(r.outcome, 'draft', JSON.stringify(r.error));
  assert.equal(s.calls, 4); assert.equal(r.stats.model_calls, 4); assert.equal(r.stats.api_retries, 0); assert.equal(r.stats.repairs, 0);
  assert.equal(r.stats.usage.total_tokens, 6357 * 3 + 4125);
});

test('계획 생성(hub): 4번 모두 비면 멈추고, 종료 사유·출력 토큰·보낸 횟수를 오류에 남긴다', async () => {
  const s = script(emptyPlan, emptyPlan, emptyPlan, emptyPlan);
  const r = await generateWorkflow(structuredClone(DEMO_REQUEST), createGenerationProvider(hub, s.transport));
  assert.equal(r.error?.code, 'EMPTY_RESPONSE'); assert.equal(s.calls, 4); assert.equal(r.stats.model_calls, 4);
  assert.equal(r.error?.message, 'Hub 모델의 텍스트 출력이 없습니다(종료 사유 stop, 출력 토큰 3132). 같은 요청을 4번 보냈고 모두 비었습니다.');
});

test('계획 생성(FactChat): 빈 답은 1번만 다시 보내고, 잘린 답(length)은 다시 보내지 않는다', async () => {
  const env = {...factchat,WORKFLOW_PROVIDER:'openai'};
  const twice = script(emptyPlan, emptyPlan);
  const a = await generateWorkflow(structuredClone(DEMO_REQUEST), createGenerationProvider(env, twice.transport));
  assert.equal(a.error?.code, 'EMPTY_RESPONSE'); assert.equal(twice.calls, 2);
  assert.match(a.error!.message, /^학교 AI 텍스트 출력이 없습니다\(종료 사유 stop, 출력 토큰 3132\)\. 같은 요청을 2번 보냈고 모두 비었습니다\.$/);
  const cut = script(() => chat('{"partial":', 'length'));
  const b = await generateWorkflow(structuredClone(DEMO_REQUEST), createGenerationProvider(env, cut.transport));
  assert.equal(b.error?.code, 'INCOMPLETE_RESPONSE'); assert.equal(cut.calls, 1);
});

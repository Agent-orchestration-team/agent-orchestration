import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runModel } from '../src/run.js';
import { MAX_RESPONSE_BYTES, retryAfterMs, type Transport } from '../src/providers/http.js';
import { modelFailure } from '../src/execution/errors.js';
import { isRetryable } from '../src/execution/step.js';
import { stepResponseSchema } from '../src/execution/schema.js';
import { responseJsonSchema } from '../src/generator/schema.js';
import { anthropic } from '../src/providers/anthropic.js';
import { geminiSchema, relaxedSchema } from '../src/providers/structured.js';
import { openai } from '../src/providers/openai.js';
import { createToolSession } from '../src/providers/tool-session.js';
import { assertWorkflowConfig } from '../src/workflow/executors.js';
import { WorkflowSchema } from '../src/workflow/schema.js';
import { AgentError, ProviderError, type ProviderErrorCode } from '../src/types.js';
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
  assert.deepEqual(await runModel(provider,'테스트 ✅',env,transport),{provider,model:provider==='openai'?'test-gpt':`test-${provider}`,text:'답변',finish:'completed',usage:null,responseId:null});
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
// --- KAN-54: the server's wait time ---
test('Retry-After: 초 단위와 HTTP-date만 읽고, 지난 시각은 0, 그 밖의 값은 없음으로 본다',()=>{
 const now=Date.parse('Wed, 23 Dec 2026 10:00:00 GMT');
 for(const [value,expected] of [['0',0],['7',7000],[' 7 ',7000],['Wed, 23 Dec 2026 10:00:30 GMT',30_000],['Wed, 23 Dec 2026 09:59:00 GMT',0],
  [null,null],['',null],['-5',null],['1.5',null],['soon',null],['2026-12-23',null],['Wed, 99 Dec 2026 10:00:00 GMT',null]] as const)
  assert.equal(retryAfterMs(value,now),expected,String(value));
});
test('HTTP 오류는 서버 대기 시간을 담고 기존 분류를 유지한다',async()=>{
 const fail=(status:number,headers:Record<string,string>)=>providerError(runModel('openai','hi',env,async()=>new Response('SECRET RAW',{status,headers})));
 for(const [status,retryable] of [[429,true],[503,true],[400,false]] as const){
  const error=await fail(status,{'retry-after':'12'});
  assert.deepEqual([error.code,error.status,error.retryable,error.retryAfterMs],['http',status,retryable,12_000]);
  assert.equal(modelFailure(error).code,`API_HTTP_${status}`);assert.ok(!error.message.includes('SECRET'));
 }
 const dated=await fail(429,{'retry-after':new Date(Date.now()+3_600_000).toUTCString()});
 assert.ok(dated.retryAfterMs!>3_500_000&&dated.retryAfterMs!<=3_600_000,String(dated.retryAfterMs));
 assert.equal((await fail(429,{})).retryAfterMs,null);
 assert.equal((await fail(429,{'retry-after':'SECRET'})).retryAfterMs,null);
 assert.equal((await providerError(runModel('openai','hi',env,async()=>{throw new Error('x');}))).retryAfterMs,null);
});
// --- KAN-17: common contract and coded errors ---
const providerError=async(p:Promise<unknown>)=>{try{await p;}catch(e){assert.ok(e instanceof ProviderError,String(e));return e;} assert.fail('오류가 나야 합니다');};
const never:Transport=async()=>{throw new Error('must not call');};
test('공통 오류 코드는 문구와 관계없이 기존 화면 코드로 바뀐다',()=>{
 const expected:Record<Exclude<ProviderErrorCode,'http'>,string>={config:'MODEL_CONFIG_ERROR',timeout:'API_TIMEOUT',too_large:'MODEL_RESPONSE_TOO_LARGE',
  refused:'MODEL_REFUSAL',blocked:'MODEL_REFUSAL',incomplete:'MODEL_INCOMPLETE',empty:'MODEL_EMPTY_OUTPUT',unsupported_output:'STRUCTURED_OUTPUT_UNSUPPORTED',
  invalid_response:'MODEL_CONNECTION_ERROR',network:'MODEL_CONNECTION_ERROR',cancelled:'CANCELLED'};
 // The message names another failure on purpose: only the code decides.
 for(const [code,screen] of Object.entries(expected))assert.equal(modelFailure(new ProviderError(code as ProviderErrorCode,'거절 60초 .env API HTTP 500:')).code,screen);
 assert.equal(modelFailure(new ProviderError('http','거절',{status:429})).code,'API_HTTP_429');
 assert.equal(modelFailure(new AgentError('모델이 거절')).code,'MODEL_CONNECTION_ERROR');
 assert.equal(modelFailure(new Error('거절')).code,'MODEL_CALL_FAILED');
});
test('설정 오류·연결 실패·깨진 JSON·빈 답변의 코드',async()=>{
 assert.equal((await providerError(runModel('openai','hi',{},never))).code,'config');
 assert.equal((await providerError(runModel('openai','hi',{AI_BACKEND:'typo'},never))).code,'config');
 const network=await providerError(runModel('openai','hi',env,async()=>{throw new Error('SECRET');}));
 assert.equal(network.code,'network');assert.equal(network.retryable,true);
 assert.equal((await providerError(runModel('openai','hi',env,async()=>new Response('<html>')))).code,'invalid_response');
 assert.equal((await providerError(runModel('openai','hi',env,async()=>Response.json({status:'completed',output:[]})))).code,'empty');
});
test('안전 차단은 세 공급자 모두 MODEL_REFUSAL (일반 호출과 도구 호출)',async()=>{
 const school={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'m'};
 const cases:[string,NodeJS.ProcessEnv,unknown][]=[
  ['openai',env,{status:'incomplete',incomplete_details:{reason:'content_filter'},output:[]}],
  ['gemini',env,{candidates:[{finishReason:'SAFETY'}]}],
  ['gemini',env,{promptFeedback:{blockReason:'SAFETY'}}],
  ['openai',school,{choices:[{finish_reason:'content_filter',message:{content:''}}]}],
 ];
 for(const [provider,settings,payload] of cases)for(const pending of [runModel(provider,'hi',settings,async()=>Response.json(payload)),
  createToolSession(provider,'hi','지시',settings,async()=>Response.json(payload)).next([])]){
  const error=await providerError(pending);assert.equal(error.code,'blocked');assert.equal(modelFailure(error).code,'MODEL_REFUSAL');
 }
});
test('사용량·응답 ID를 공통 모양으로 돌려주고, 미완료 오류에도 사용량을 남긴다',async()=>{
 const usage={input_tokens:3,output_tokens:4,total_tokens:7};
 const o=await runModel('openai','hi',env,async()=>Response.json({...outputs.openai,id:'resp_1',usage}));
 assert.deepEqual([o.finish,o.usage,o.responseId],['completed',usage,'resp_1']);
 const g=await runModel('gemini','hi',env,async()=>Response.json({...outputs.gemini,responseId:'g1',usageMetadata:{promptTokenCount:3,candidatesTokenCount:1,thoughtsTokenCount:3,totalTokenCount:7}}));
 assert.deepEqual([g.usage,g.responseId],[usage,'g1']);
 const f=await runModel('gemini','hi',{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',GEMINI_MODEL:'m'},async()=>Response.json({id:'c1',choices:[{finish_reason:'stop',message:{content:'답변'}}],usage:{prompt_tokens:3,completion_tokens:4,total_tokens:7}}));
 assert.deepEqual([f.usage,f.responseId],[usage,'c1']);
 assert.deepEqual((await providerError(runModel('openai','hi',env,async()=>Response.json({status:'incomplete',output:[],usage})))).usage,usage);
});
test('출력 토큰 한도: 직접 8,192, Gateway 16,384, 호출하는 쪽 값 우선',async()=>{
 const direct={...env,AI_BACKEND:'direct',CLAUDE_API_KEY:'k',CLAUDE_MODEL:'m'},school={...direct,AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k'};
 const sent=async(provider:string,settings:NodeJS.ProcessEnv,options={})=>{
  let body:any;await assert.rejects(runModel(provider,'hi',settings,async(_u,init)=>{body=JSON.parse(String(init?.body));return Response.json({});},options));
  return body.max_output_tokens??body.max_tokens??body.generationConfig.maxOutputTokens;
 };
 for(const provider of ['openai','gemini','claude']){
  assert.equal(await sent(provider,direct),8192);assert.equal(await sent(provider,school),16384);
  assert.equal(await sent(provider,direct,{maxOutputTokens:1234}),1234);assert.equal(await sent(provider,school,{maxOutputTokens:1234}),1234);
 }
});
test('계획 생성 요청도 같은 계약에 담긴다 (이름·스키마를 호출하는 쪽이 정함)',async()=>{
 let body:any;
 await openai({key:'k',model:'m'},async(_u,init)=>{body=JSON.parse(String(init?.body));return Response.json(outputs.openai);})
  .generate({system:'s',prompt:'c',maxOutputTokens:10,output:{name:'workflow_draft',schema:responseJsonSchema()}});
 assert.deepEqual(body.text.format,{type:'json_schema',name:'workflow_draft',strict:true,schema:responseJsonSchema()});
});

// --- KAN-17: Anthropic direct. Response shapes follow the official docs:
// https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
const claudeEnv={AI_BACKEND:'direct',CLAUDE_API_KEY:'test-anthropic',CLAUDE_MODEL:'test-claude',OPENAI_API_KEY:'test-openai',FACTCHAT_API_KEY:'test-school'};
const message=(extra:object={})=>({id:'msg_1',type:'message',role:'assistant',content:[{type:'thinking',thinking:'비공개 추론'},{type:'text',text:'답변'}],
 stop_reason:'end_turn',stop_sequence:null,stop_details:null,usage:{input_tokens:10,cache_creation_input_tokens:null,cache_read_input_tokens:2,output_tokens:5},...extra});
test('claude 직접 연결: 요청 형식·인증 분리·답변 추출',async()=>{
 let calls=0;
 const result=await runModel('claude','테스트 ✅',claudeEnv,async(url,init)=>{
  calls++;const h=new Headers(init?.headers);
  assert.equal(String(url),'https://api.anthropic.com/v1/messages');assert.equal(init?.method,'POST');
  assert.equal(h.get('x-api-key'),'test-anthropic');assert.equal(h.get('anthropic-version'),'2026-10-21');assert.equal(h.get('authorization'),null);
  assert.deepEqual(JSON.parse(String(init?.body)),{model:'test-claude',max_tokens:8192,system:'지시',messages:[{role:'user',content:'테스트 ✅'}]});
  assert.ok(init?.signal);assert.equal(init?.redirect,'error');
  return Response.json(message());
 },{system:'지시'});
 assert.deepEqual(result,{provider:'claude',model:'test-claude',text:'답변',finish:'completed',usage:{input_tokens:12,output_tokens:5,total_tokens:17},responseId:'msg_1'});
 assert.equal(calls,1);
});
test('claude 직접 연결: 단계 스키마를 output_config로 보내고 개수·길이 제한은 설명으로 옮긴다',async()=>{
 const schema=stepResponseSchema([{name:'report',required:true},{name:'note',required:false}],true),before=structuredClone(schema);
 let body:any;
 await runModel('claude','작업',claudeEnv,async(_u,init)=>{body=JSON.parse(String(init?.body));return Response.json(message({content:[{type:'text',text:'{}'}]}));},{output:{name:'workflow_step',schema}});
 assert.deepEqual(body.output_config,{format:{type:'json_schema',schema:{
  type:'object',additionalProperties:false,required:['review_notes','outputs','verdict','issues'],properties:{
   review_notes:{type:'array',items:{type:'string',description:'{minLength: 1}'},description:'{maxItems: 30}'},
   outputs:{type:'object',additionalProperties:false,required:['report','note'],properties:{
    report:{type:'string',description:'{minLength: 1, maxLength: 20000}'},note:{type:'string',description:'{maxLength: 20000}'}}},
   verdict:{type:'string',enum:['pass','needs_revision']},
   issues:{type:'array',items:{type:'string',description:'{minLength: 1}'},description:'{maxItems: 30}'}}}}});
 assert.deepEqual(schema,before,'호출한 쪽의 스키마를 바꾸지 않는다');
});
test('claude 직접 연결: 옮길 수 없는 스키마는 호출 전에 STRUCTURED_OUTPUT_UNSUPPORTED',async()=>{
 for(const schema of [{type:'object',additionalProperties:true},{type:'object',properties:{a:{oneOf:[{type:'string'}]}}},{$ref:'https://example.com/x'},
  {type:'string',nullable:true},{type:'string',anyOf:[{type:'null'}]},{enum:[{a:1}]},{type:'array',items:[{type:'string'}]}]){
  assert.throws(()=>relaxedSchema(schema),{code:'unsupported_output'},JSON.stringify(schema));
  assert.equal(await failureCode(runModel('claude','작업',claudeEnv,never,{output:{name:'workflow_step',schema}})),'STRUCTURED_OUTPUT_UNSUPPORTED');
 }
 assert.deepEqual(relaxedSchema({type:'object',description:'설명',properties:{when:{type:'string',format:'date'},code:{type:'string',format:'custom'}},$defs:{a:{type:'null'}}}),
  {type:'object',description:'설명',additionalProperties:false,properties:{when:{type:'string',format:'date'},code:{type:'string',description:'{format: "custom"}'}},$defs:{a:{type:'null'}}});
});
test('claude 직접 연결: 거절·미완료·빈 답변·깨진 응답 분류',async()=>{
 for(const [payload,code,screen] of [
  [message({stop_reason:'refusal',stop_details:{type:'refusal',category:'cyber',explanation:'RAW'}}),'refused','MODEL_REFUSAL'],
  ...['max_tokens','model_context_window_exceeded','schema_enforcement_failed','pause_turn','tool_use','new_reason',null]
   .map(stop_reason=>[message({stop_reason}),'incomplete','MODEL_INCOMPLETE'] as const),
  [{},'incomplete','MODEL_INCOMPLETE'],
  [message({content:[]}),'empty','MODEL_EMPTY_OUTPUT'],
 ] as const){
  const error=await providerError(runModel('claude','hi',claudeEnv,async()=>Response.json(payload)));
  assert.equal(error.code,code);assert.equal(modelFailure(error).code,screen);assert.ok(!error.message.includes('RAW'));
  if('usage' in payload)assert.equal(error.usage?.total_tokens,17);
 }
 assert.equal(await failureCode(runModel('claude','hi',claudeEnv,async()=>new Response('not json'))),'MODEL_CONNECTION_ERROR');
});
test('claude 직접 연결: HTTP 401·429·529와 크기 초과',async()=>{
 for(const [status,retryable] of [[401,false],[429,true],[529,true]] as const){
  const error=await providerError(runModel('claude','hi',claudeEnv,async()=>new Response('SECRET RAW ERROR',{status})));
  assert.deepEqual([error.code,error.status,error.retryable],['http',status,retryable]);
  assert.equal(modelFailure(error).code,`API_HTTP_${status}`);assert.equal(isRetryable(modelFailure(error).code),retryable);
  assert.ok(!error.message.includes('SECRET'));
 }
 const chunk=new Uint8Array(64*1024).fill(32);
 for(const big of [()=>new Response(new ReadableStream({pull(c){c.enqueue(chunk);}})),()=>new Response('{}',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}})])
  assert.equal(await failureCode(runModel('claude','hi',claudeEnv,async()=>big())),'MODEL_RESPONSE_TOO_LARGE');
});
test('claude 직접 연결: 취소 신호를 전달하고, 이미 취소했으면 호출하지 않는다',async()=>{
 const c=new AbortController();
 const pending=providerError(runModel('claude','hi',claudeEnv,(_u,init)=>new Promise((_r,reject)=>{init!.signal!.addEventListener('abort',()=>reject(init!.signal!.reason));queueMicrotask(()=>c.abort());}),{signal:c.signal}));
 assert.equal((await pending).code,'cancelled');
 assert.equal((await providerError(anthropic({key:'k',model:'m'},never).generate({prompt:'p',system:'s',maxOutputTokens:1,signal:c.signal}))).code,'cancelled');
});
test('claude 직접 연결: 키·모델 누락은 호출 전 안내, 학교 키로 대체하지 않음',async()=>{
 const missing=await providerError(runModel('claude','hi',{...claudeEnv,CLAUDE_API_KEY:' '},never));
 assert.equal(missing.message,'.env에 CLAUDE_API_KEY를 입력하세요.');assert.equal(modelFailure(missing).code,'MODEL_CONFIG_ERROR');
 assert.match((await providerError(runModel('claude','hi',{...claudeEnv,CLAUDE_MODEL:''},never))).message,/CLAUDE_MODEL/);
});
test('claude 직접 연결: 도구 단계는 호출·저장 전에 막는다 (키가 다른 공급자로 가지 않음)',()=>{
 assert.throws(()=>createToolSession('claude','hi','지시',claudeEnv,never),{code:'config'});
 const workflow=(tools:boolean)=>WorkflowSchema.parse({schemaVersion:1,id:'w',name:'w',steps:[{id:'a',agent:'writer',provider:'claude',...(tools?{tools:{maxModelCalls:2,maxToolCalls:1}}:{})}]});
 assert.throws(()=>assertWorkflowConfig(workflow(true),claudeEnv),{code:'config'});
 assert.doesNotThrow(()=>assertWorkflowConfig(workflow(false),claudeEnv));
});

// --- KAN-18: Gemini direct structured output and stop reasons. Shapes follow the official v1beta description:
// https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta (ResponseFormatConfig, TextResponseFormat, Candidate, PromptFeedback)
const geminiText=(...texts:string[])=>({candidates:[{finishReason:'STOP',content:{parts:texts.map(text=>({text}))}}]});
const stepSchema=stepResponseSchema([{name:'report',required:true},{name:'note',required:false}],true);
test('gemini 직접 연결: 단계 스키마를 responseFormat으로 보내고 강제되지 않는 제한은 설명으로 옮긴다',async()=>{
 const before=structuredClone(stepSchema),raw=JSON.stringify({outputs:{report:'결과',note:''},verdict:'pass',issues:[]}),cut=raw.indexOf('결과')+1;
 let body:any;
 const send=(payload:unknown):Transport=>async(_u,init)=>{body=JSON.parse(String(init?.body));return Response.json(payload);};
 // The answer is one JSON value even when a part boundary falls inside a string.
 assert.equal((await runModel('gemini','작업',env,send(geminiText(raw.slice(0,cut),raw.slice(cut))),{output:{name:'workflow_step',schema:stepSchema}})).text,raw);
 assert.deepEqual(body.generationConfig,{maxOutputTokens:8192,responseFormat:{text:{mimeType:'APPLICATION_JSON',schema:{
  type:'object',additionalProperties:false,required:['review_notes','outputs','verdict','issues'],properties:{
   review_notes:{type:'array',maxItems:30,items:{type:'string',description:'{minLength: 1}'}},
   outputs:{type:'object',additionalProperties:false,required:['report','note'],properties:{
    report:{type:'string',description:'{minLength: 1, maxLength: 20000}'},note:{type:'string',description:'{maxLength: 20000}'}}},
   verdict:{type:'string',enum:['pass','needs_revision']},
   issues:{type:'array',maxItems:30,items:{type:'string',description:'{minLength: 1}'}}}}}}});
 assert.deepEqual(stepSchema,before,'호출한 쪽의 스키마를 바꾸지 않는다');
 // A plain request keeps its earlier body and part separator.
 assert.equal((await runModel('gemini','작업',env,send(geminiText('가','나')))).text,'가\n나');
 assert.deepEqual(body.generationConfig,{maxOutputTokens:8192});
});
test('gemini 직접 연결: 옮길 수 없는 스키마는 호출 전에 STRUCTURED_OUTPUT_UNSUPPORTED',async()=>{
 const nested=(child:unknown)=>({type:'object',properties:{a:child}});
 for(const schema of [{},{type:'date'},{type:[]},nested({$ref:'#/$defs/a'}),nested({type:'string',const:'x'}),nested({type:'string',nullable:true}),
  nested({allOf:[{type:'string'}]}),nested({type:'string',oneOf:[{type:'string'}]}),nested({type:'string',anyOf:[{type:'null'}]}),nested({anyOf:[]}),
  {type:'array',items:[{type:'string'}]},{type:'string',enum:[null]},{type:'object',properties:[]},{type:'object',additionalProperties:{not:{}}}]){
  assert.throws(()=>geminiSchema(schema),{code:'unsupported_output'},JSON.stringify(schema));
  assert.equal(await failureCode(runModel('gemini','작업',env,never,{output:{name:'workflow_step',schema}})),'STRUCTURED_OUTPUT_UNSUPPORTED');
 }
 assert.deepEqual(geminiSchema({$schema:'x',type:'object',description:'설명',properties:{when:{type:'string',format:'date'},code:{type:'string',format:'custom'},
  maxLength:{anyOf:[{type:'integer',minimum:1},{type:'null'}]}},additionalProperties:{type:['string','null']}}),
  {type:'object',description:'설명',properties:{when:{type:'string',format:'date'},code:{type:'string',description:'{format: "custom"}'},
   maxLength:{anyOf:[{type:'integer',minimum:1},{type:'null'}]}},additionalProperties:{type:['string','null']}});
});
test('gemini 직접 연결: 차단과 출력 한도 초과를 일반·구조화·도구 호출이 같게 분류하고 차단 종류를 남긴다',async()=>{
 const stopped=(finishReason:string)=>({candidates:[{finishReason,content:{parts:[{text:'잘린 답'},{functionCall:{name:'text_stats',args:{text:'x'}}}]}}],
  usageMetadata:{promptTokenCount:3,totalTokenCount:7}});
 const cases:[unknown,string,string|null][]=[
  ...['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT','SPII','IMAGE_SAFETY','ESCALATION'].map((r):[unknown,string,string]=>[stopped(r),'MODEL_REFUSAL',r]),
  [{promptFeedback:{blockReason:'SAFETY'}},'MODEL_REFUSAL','PROMPT_SAFETY'],
  [{promptFeedback:{blockReason:'SECRET raw'}},'MODEL_REFUSAL','PROMPT_UNKNOWN'],
  ...['MAX_TOKENS','OTHER','MALFORMED_RESPONSE','SECRET raw'].map((r):[unknown,string,null]=>[stopped(r),'MODEL_INCOMPLETE',null]),
  [{promptFeedback:{blockReason:'BLOCK_REASON_UNSPECIFIED'}},'MODEL_INCOMPLETE',null],[{},'MODEL_INCOMPLETE',null],
 ];
 for(const [payload,screen,kind] of cases){
  const transport:Transport=async()=>Response.json(payload);
  for(const pending of [runModel('gemini','hi',env,transport),runModel('gemini','hi',env,transport,{output:{name:'workflow_step',schema:stepSchema}}),createToolSession('gemini','hi','지시',env,transport).next([])]){
   const error=await providerError(pending),failure=modelFailure(error);
   assert.equal(failure.code,screen,JSON.stringify(payload));assert.equal(error.blockKind,kind);
   if(kind)assert.ok(failure.message.endsWith(`(차단: ${kind})`));else assert.doesNotMatch(failure.message,/차단/);
   assert.doesNotMatch(error.message+failure.message,/SECRET/);
   if(payload&&typeof payload==='object'&&'usageMetadata' in payload)assert.equal(error.usage?.total_tokens,7);
  }
 }
});
test('gemini 직접 연결 구조화 호출: 빈 답변·깨진 응답·HTTP 401·429·크기 초과',async()=>{
 const code=(response:Response)=>failureCode(runModel('gemini','hi',env,async()=>response,{output:{name:'workflow_step',schema:stepSchema}}));
 assert.equal(await code(Response.json(geminiText(''))),'MODEL_EMPTY_OUTPUT');
 assert.equal(await code(new Response('not json')),'MODEL_CONNECTION_ERROR');
 for(const status of [401,429])assert.equal(await code(new Response('SECRET RAW ERROR',{status})),`API_HTTP_${status}`);
 assert.equal(await code(new Response('{}',{headers:{'content-length':String(MAX_RESPONSE_BYTES+1)}})),'MODEL_RESPONSE_TOO_LARGE');
});

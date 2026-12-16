import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep} from '../src/index.js';
import {estimateTokens,inputLimit,planBudget} from '../src/step/context-budget.js';
import {createToolSession} from '../src/providers/tool-session.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g'};
const step=(value:string)=>({stepId:'s',prompt:'요약해 줘',inputs:[{port:'notes',type:'text' as const,source:{node:'input',port:'goal'},value}],outputs:[{name:'o',type:'text' as const}]});
const ok=async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'{"o":"x"}'}}]});

test('토큰 추정은 한국어를 보수적으로 센다',()=>{
  assert.equal(estimateTokens('abcd'),1);
  assert.equal(estimateTokens('가나다'),3);
  assert.equal(estimateTokens('ab가'),2);
  const plan=planBudget({window:10_000,outputReserve:1000,system:'가'.repeat(100),definitions:'x'.repeat(400),prompt:'나'.repeat(50),inputs:[]});
  assert.deepEqual([plan.systemTokens,plan.definitionTokens,plan.margin,plan.budget,plan.fits],[100,100,500,8300,true]);
});

test('실행 기록에 ContextManifest를 남기고 입력별 해시로 변경 여부를 알 수 있다',async()=>{
  const a=await executeWorkStep(step('첫 측정 12분'),{env,transport:ok});
  const b=await executeWorkStep(step('첫 측정 13분'),{env,transport:ok});
  const m=a.metadata.context!;
  assert.equal(m.window,128_000);assert.equal(m.outputReserve,16384);assert.equal(m.trustBoundary,'inputs-are-data');
  assert.deepEqual(m.inputs.map(i=>[i.port,i.length,i.estimatedTokens]),[['notes',8,5]]);
  assert.match(m.inputs[0]!.sha256,/^[0-9a-f]{64}$/);
  assert.notEqual(m.inputs[0]!.sha256,b.metadata.context!.inputs[0]!.sha256);
  assert.ok(m.inputTokens>0 && m.inputTokens<=m.budget);
});

test('작은 컨텍스트 모델에서는 호출 전에 CONTEXT_BUDGET으로 막는다',async()=>{
  // A local 8k model: 16,384 tokens are reserved for output on the school gateway, so nothing fits.
  const small={...env,OPENAI_CONTEXT_TOKENS:'8000'};
  const r=await executeWorkStep(step('가'.repeat(100)),{env:small,transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(r.status,'failed');if (r.status==='failed') assert.equal(r.error.code,'CONTEXT_BUDGET');
  assert.ok(r.metadata.context!.budget<0);
  const direct={AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'g',OPENAI_CONTEXT_TOKENS:'9000'};
  const fits=await executeWorkStep(step('가'.repeat(100)),{env:direct,transport:async()=>Response.json({status:'completed',
    output:[{type:'message',content:[{type:'output_text',text:'{"o":"x"}'}]}]})});
  assert.equal(fits.status,'completed');
  const tooBig=await executeWorkStep(step('가'.repeat(9000)),{env:direct,transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(tooBig.status,'failed');if (tooBig.status==='failed') assert.equal(tooBig.error.code,'CONTEXT_BUDGET');
  const bad=await executeWorkStep(step('가'),{env:{...env,OPENAI_CONTEXT_TOKENS:'lots'},transport:async()=>assert.fail('x')});
  assert.equal(bad.status,'failed');if (bad.status==='failed') assert.equal(bad.error.code,'CONFIG_INVALID');
});

test('입력 길이 한도: 모델 문맥 크기에서 계산하고(FactChat 97,216 · direct 109,504), AGENT_MAX_INPUT_CHARS로 직접 정한다',()=>{
  assert.equal(inputLimit(env,'OPENAI'),128_000-16_384-6_400-8_000);
  assert.equal(inputLimit({AI_BACKEND:'direct',OPENAI_API_KEY:'k'},'OPENAI'),128_000-4_096-6_400-8_000);
  assert.equal(inputLimit({...env,GEMINI_CONTEXT_TOKENS:'1000000'},'GEMINI'),1_000_000-16_384-50_000-8_000);
  assert.equal(inputLimit({...env,OPENAI_CONTEXT_TOKENS:'8000'},'OPENAI'),1_000);          // 하한. 실제로 들어가는지는 예산 검사가 본다
  assert.equal(inputLimit({...env,AGENT_MAX_INPUT_CHARS:'12000'},'OPENAI'),12_000);
  for (const bad of ['0','999','lots','1.5']) assert.equal(inputLimit({...env,AGENT_MAX_INPUT_CHARS:bad},'OPENAI'),null);
  assert.equal(inputLimit({...env,OPENAI_CONTEXT_TOKENS:'lots'},'OPENAI'),null);
});

test("inputLimit 'window': 10,000자를 넘는 입력도 발췌 없이 그대로 보내고, 기본값(10,000)이면 발췌한다",async()=>{
  const long='측정 결과 행 '.repeat(4_000);                    // 약 32,000자
  let sent='';
  const capture=async(_u:string,init?:RequestInit)=>{sent=String(init?.body);return ok();};
  const whole=await executeWorkStep(step(long),{env,inputLimit:'window',autoExcerpt:true,transport:capture as typeof fetch});
  assert.equal(whole.status,'completed');
  assert.equal(whole.metadata.contextSelection,undefined);
  assert.ok(sent.includes(long));
  const cut=await executeWorkStep(step(long),{env,autoExcerpt:true,transport:ok});
  assert.equal(cut.status,'completed');
  assert.ok(cut.metadata.contextSelection?.auto);
  const capped=await executeWorkStep(step(long),{env:{...env,AGENT_MAX_INPUT_CHARS:'12000'},inputLimit:'window',autoExcerpt:true,transport:ok});
  assert.ok(capped.metadata.contextSelection!.userMessageLength<=12_000);
  const bad=await executeWorkStep(step(long),{env:{...env,AGENT_MAX_INPUT_CHARS:'x'},inputLimit:'window',transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(bad.status,'failed');if (bad.status==='failed') assert.equal(bad.error.code,'CONFIG_INVALID');
});

test("inputLimit 'window': 도구를 쓰는 단계도 10,000자를 넘는 요청을 보낸다",async()=>{
  const long='가'.repeat(30_000);
  assert.throws(()=>createToolSession('openai',long,'sys',env,ok as typeof fetch),/10,000/);
  assert.doesNotThrow(()=>createToolSession('openai',long,'sys',env,ok as typeof fetch,undefined,undefined,['text_stats'],{maxPromptLength:97_216}));
  const r=await executeWorkStep({...step(long),execution:'Agent',tools:['text_stats']},{env,inputLimit:'window',allowedTools:['text_stats'],transport:ok});
  assert.equal(r.status,'completed',JSON.stringify(r.status==='failed' && r.error));
});

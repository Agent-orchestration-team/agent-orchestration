import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,PROMPTS,fingerprint} from '../src/index.js';
import {repairInstructions} from '../src/step/citation-repair.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g'};
const request={stepId:'s',prompt:'p',inputs:[{port:'a',type:'text',source:{node:'input',port:'goal'},value:'가나다라'}],outputs:[{name:'o',type:'text'}]} as const;
const ok=async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({o:'x'})}}]});

// If one of these fails, you changed prompt wording: bump its version in src/prompts/registry.ts,
// then update the fingerprint here. Evaluation results are compared by prompt version.
const pinned = {
  'work-step@3': 'efdebccdb4d91d14',
  'work-step+work-step.citations@3': '02a223f1ead8a102',
  'citation-repair@1': '32e6df52de7cc660',
};

test('단계 실행 기록에 보낸 프롬프트의 ID·버전·지문을 남긴다',async()=>{
  const plain=await executeWorkStep(request,{env,transport:ok});
  assert.deepEqual(plain.metadata.prompts,[{id:'work-step',version:PROMPTS['work-step'],sha256:pinned['work-step@3']}]);
  const cited=await executeWorkStep(request,{env,transport:ok,citeInputs:['a']});
  assert.deepEqual(cited.metadata.prompts?.map(p=>p.id),['work-step','work-step.citations']);
  assert.equal(cited.metadata.prompts?.[0]?.sha256,pinned['work-step+work-step.citations@3']);
});

test('프롬프트 문구를 바꾸면 버전도 올려야 한다',()=>{
  assert.equal(PROMPTS['work-step'],'3');
  assert.equal(PROMPTS['citation-repair'],'1');
  assert.equal(fingerprint(repairInstructions),pinned['citation-repair@1']);
});

test('호출 전에 끝난 단계에는 프롬프트 기록이 없다',async()=>{
  const r=await executeWorkStep(request,{env,transport:ok,signal:AbortSignal.abort()});
  assert.equal(r.metadata.prompts,undefined);
});

test('단계 지시는 답할 언어를 task에 맞추게 하고, 원문 인용은 예외로 둔다(work-step 3)',async()=>{
  let system='';
  const capture=(async(_url:string,init?:RequestInit)=>{system=JSON.parse(String(init?.body)).messages[0].content;return ok();}) as typeof fetch;
  await executeWorkStep({...request,inputs:[{...request.inputs[0],value:'The release date is June 10.'}]},{env,transport:capture});
  assert.match(system,/결과는 task와 같은 언어로 쓰세요\. 자료가 다른 언어로 되어 있어도 같습니다\. 원문을 인용할 때는 원문 그대로 두세요\./);
});

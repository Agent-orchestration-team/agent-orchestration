import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeWorkStep} from '../src/index.js';
import {saveProbe,probedCapabilities} from '../src/providers/probe-store.js';
import type {ProbeResult} from '../src/providers/capabilities.js';

const dir=mkdtempSync(join(tmpdir(),'probe-'));
test.after(()=>rmSync(dir,{recursive:true,force:true}));
const file=join(dir,'caps.json');
const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'gpt-x',AGENT_CAPABILITIES_FILE:file};
const probe=(over:Partial<ProbeResult>):ProbeResult=>({provider:'openai',model:'gpt-x',strictSchema:'ok',relaxedSchema:'skipped',tools:'ok',streaming:'ok',failures:[],usage:10,...over});
const step={stepId:'s',prompt:'요약',inputs:[],outputs:[{name:'summary',type:'text' as const}]};
const reply=(content:string)=>Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});

test('점검 결과를 모델별로 저장·병합하고, 손상된 파일은 무시한다',()=>{
  saveProbe(env,probe({}));saveProbe(env,probe({provider:'claude',model:'haiku',strictSchema:'rejected',relaxedSchema:'ok'}));
  assert.equal(probedCapabilities(env,'openai','gpt-x')?.strictSchema,'ok');
  assert.equal(probedCapabilities(env,'claude','haiku')?.relaxedSchema,'ok');
  assert.equal(JSON.parse(readFileSync(file,'utf8')).version,1);
  const bad=join(dir,'bad.json');writeFileSync(bad,'{not json');
  assert.equal(probedCapabilities({...env,AGENT_CAPABILITIES_FILE:bad},'openai','gpt-x'),null);
});

test('엄격 스키마를 거부한 모델에는 제약을 뺀 스키마를 보내고, 로컬 검증은 그대로 한다',async()=>{
  saveProbe(env,probe({strictSchema:'rejected',relaxedSchema:'ok'}));
  let schema:any;
  const r=await executeWorkStep(step,{env,transport:async(_u,init)=>{schema=JSON.parse(String(init?.body)).response_format.json_schema.schema;return reply('{"summary":"요약"}');}});
  assert.equal(r.status,'completed');
  assert.ok(!JSON.stringify(schema).includes('maxLength'));
  assert.deepEqual(r.metadata.capabilityAdjustments,['relaxed_schema']);
  const tooLong=await executeWorkStep(step,{env,transport:async()=>reply(JSON.stringify({summary:'가'.repeat(20001)}))});
  assert.equal(tooLong.status,'failed');
});

test('스트리밍을 못 하는 모델은 델타 없이 실행하고, 도구를 못 쓰는 모델은 Auto 단계에서 도구를 끈다',async()=>{
  saveProbe(env,probe({streaming:'rejected',tools:'no_call'}));
  let body:any;const deltas:string[]=[];
  const r=await executeWorkStep(step,{env,onDelta:d=>deltas.push(d),allowedTools:['text_stats'],transport:async(_u,init)=>{body=JSON.parse(String(init?.body));return reply('{"summary":"요약"}');}});
  assert.equal(r.status,'completed',JSON.stringify(r));
  assert.equal(body.stream,false);assert.equal(body.tools,undefined);assert.deepEqual(deltas,[]);
  assert.deepEqual(r.metadata.capabilityAdjustments,['tools_off','streaming_off']);
  assert.equal(r.metadata.execution,'Model');
  const explicit=await executeWorkStep({...step,execution:'Agent',tools:['text_stats']},{env,allowedTools:['text_stats'],transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(explicit.status,'failed');
  if(explicit.status==='failed')assert.equal(explicit.error.code,'TOOL_UNAVAILABLE');
});

test('점검 기록이 없으면 아무것도 바꾸지 않는다',async()=>{
  const r=await executeWorkStep(step,{env:{...env,OPENAI_MODEL:'never-probed'},transport:async()=>reply('{"summary":"요약"}')});
  assert.equal(r.status,'completed');assert.equal(r.metadata.capabilityAdjustments,undefined);
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep} from '../src/index.js';

const env={AI_BACKEND:'direct',CLAUDE_API_KEY:'sk-test-never-log',CLAUDE_MODEL:'claude-haiku-5-5'};
const step={stepId:'one',prompt:'답변',inputs:[],outputs:[{name:'summary',type:'text' as const}],provider:'claude' as const};
// Anthropic Messages SSE carries `event:` lines; the payload type repeats inside `data:`, which is what the parser reads.
function wire(events:Record<string,unknown>[]) {
  const data=events.map(x=>`event: ${x.type}\ndata: ${JSON.stringify(x)}\n\n`).join('');
  const bytes=new TextEncoder().encode(data);let i=0;
  return new Response(new ReadableStream({pull(c){if(i>=bytes.length)c.close();else{c.enqueue(bytes.slice(i,i+7));i+=7;}}}),
    {headers:{'content-type':'text/event-stream'}});
}
const start={type:'message_start',message:{id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[],stop_reason:null,stop_sequence:null,
  usage:{input_tokens:10,output_tokens:1}}};
const end=(stop:string)=>[{type:'message_delta',delta:{stop_reason:stop,stop_sequence:null},usage:{output_tokens:6}},{type:'message_stop'}];

test('Claude direct 스트리밍: 텍스트 델타를 그대로 보여주고, 최종 결과·사용량은 일반 응답과 같다',async()=>{
  const chunks=['{"summary":"','한글📌 요약"}'];
  const seen:string[]=[];let body:any,url='';
  const r=await executeWorkStep(step,{env,onDelta:s=>seen.push(s),transport:async(u,init)=>{
    url=String(u);body=JSON.parse(String(init?.body));
    return wire([start,{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'',signature:''}},
      {type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'비공개 사고'}},
      {type:'content_block_delta',index:0,delta:{type:'signature_delta',signature:'sig'}},{type:'content_block_stop',index:0},
      {type:'content_block_start',index:1,content_block:{type:'text',text:''}},
      ...chunks.map(text=>({type:'content_block_delta',index:1,delta:{type:'text_delta',text}})),
      {type:'ping'},{type:'content_block_stop',index:1},...end('end_turn')]);
  }});
  assert.match(url,/\/v1\/messages/);assert.equal(body.stream,true);assert.equal(body.stream_options,undefined);
  assert.equal(r.status,'completed',JSON.stringify(r));
  assert.deepEqual(seen,chunks,'사고 내용은 델타로 내보내지 않는다');
  if(r.status==='completed')assert.deepEqual(r.outputs,{summary:'한글📌 요약'});
  assert.equal(r.metadata.usage?.input_tokens,10);assert.equal(r.metadata.usage?.output_tokens,6);assert.equal(r.metadata.modelCalls,1);
});

test('Claude direct 스트리밍: 도구 호출 인수가 조각으로 와도 합쳐서 한 번 실행한다',async()=>{
  let turn=0;
  const r=await executeWorkStep({...step,execution:'Agent',tools:['text_stats']},{env,onDelta:()=>{},allowedTools:['text_stats'],transport:async()=>{
    turn++;
    if(turn===1)return wire([start,{type:'content_block_start',index:0,content_block:{type:'tool_use',id:'toolu_1',name:'text_stats',input:{}}},
      {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{"text":"가'}},
      {type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'나다"}'}},{type:'content_block_stop',index:0},...end('tool_use')]);
    return wire([start,{type:'content_block_start',index:0,content_block:{type:'text',text:''}},
      {type:'content_block_delta',index:0,delta:{type:'text_delta',text:'{"summary":"세 글자"}'}},{type:'content_block_stop',index:0},...end('end_turn')]);
  }});
  assert.equal(r.status,'completed',JSON.stringify(r));assert.equal(turn,2);
  assert.equal(r.metadata.toolCalls.length,1);
});

test('Claude direct 스트리밍: message_stop 전에 끊기거나 error 이벤트가 오면 실패로 끝내고 다시 보내지 않는다',async()=>{
  for (const events of [[start,{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'{"su'}}],
    [start,{type:'error',error:{type:'overloaded_error',message:'x'}}]]) {
    let calls=0;
    const r=await executeWorkStep(step,{env,onDelta:()=>{},transport:async()=>{calls++;return wire(events);}});
    assert.equal(r.status,'failed');assert.equal(calls,1);
  }
});

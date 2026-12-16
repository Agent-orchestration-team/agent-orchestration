import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,type StepDependencies} from '../src/index.js';
const step={stepId:'one',prompt:'답변',inputs:[],outputs:[{name:'summary',type:'text'}]};
function wire(events:(unknown|'[DONE]')[]) {
  const data=': heartbeat\r\n\r\n'+events.map(x=>'data: '+(x==='[DONE]'?x:JSON.stringify(x))+'\r\n\r\n').join('');
  const bytes=new TextEncoder().encode(data);let i=0;
  return new Response(new ReadableStream({pull(c){if(i===bytes.length)c.close();else c.enqueue(bytes.slice(i,++i));}}),
    {headers:{'content-type':'text/event-stream; charset=utf-8'}});
}
test('UTF-8·CRLF가 1바이트로 잘려도 세 공급자의 공개 델타와 최종 사용량이 일치한다',async()=>{
  const chunks=['{"summary":"','한글📌"}'];
  for(const mode of ['responses','chat','gemini']){
    const seen:string[]=[];
    const env={AI_BACKEND:mode==='chat'?'factchat':'direct',FACTCHAT_API_KEY:'fixture',OPENAI_API_KEY:'fixture',
      OPENAI_MODEL:'fixture',GEMINI_API_KEY:'fixture',GEMINI_MODEL:'fixture'};
    const r=await executeWorkStep({...step,provider:mode==='gemini'?'gemini':'openai'},
      {env,onDelta:s=>seen.push(s),transport:async(url,init)=>{
        const b=JSON.parse(String(init?.body));
        if(mode==='gemini'){
          assert.match(String(url),/:streamGenerateContent\?alt=sse$/);
          return wire([{candidates:[{content:{parts:[{thought:true,text:'비공개 사고'}]}}]},
            ...chunks.map((s,i)=>({candidates:[{content:{parts:[{text:s,...(!i && {thoughtSignature:'opaque'})}]},...(i && {finishReason:'STOP'})}],
              usageMetadata:{promptTokenCount:3,candidatesTokenCount:2,totalTokenCount:5}}))]);
        }
        assert.equal(b.stream,true);
        if(mode==='chat')return wire([...chunks.map((s,i)=>({choices:[{delta:{content:s},finish_reason:i?'stop':null}]})),
          {choices:[],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}},'[DONE]']);
        return wire([...chunks.map(delta=>({type:'response.output_text.delta',delta})),{type:'response.completed',response:{
          status:'completed',usage:{input_tokens:3,output_tokens:2,total_tokens:5},
          output:[{type:'message',content:[{type:'output_text',text:chunks.join('')}]}]}}]);
      }});
    assert.equal(r.status,'completed');assert.deepEqual(seen,chunks);
    if(r.status==='completed')assert.deepEqual(r.outputs,{summary:'한글📌'});
    assert.equal(r.metadata.usage?.total_tokens,5);assert.equal(r.metadata.modelCalls,1);
  }
});
test('도구 인수가 여러 조각으로 들어와도 권한과 바인딩을 검사한 후 한 번만 읽는다',async()=>{
  let turns=0;
  const ids:string[]=[],seen:string[]=[];
  const deps:StepDependencies={env:{AI_BACKEND:'factchat',OPENAI_MODEL:'fixture',FACTCHAT_API_KEY:'fixture'},
    onDelta:s=>seen.push(s),allowedTools:['read_artifact'],readArtifact:async id=>{ids.push(id);return {ok:true,text:'자료'};},
    transport:async(_,init)=>{
      if(++turns===1)return wire([{choices:[{delta:{tool_calls:[{index:0,id:'call1',type:'function',
        function:{name:'read_artifact',arguments:'{"artifact'}}]}}]},
        {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'Id":"bound"}'}}]},finish_reason:'tool_calls'}]},'[DONE]']);
      const history=JSON.parse(String(init?.body)).messages;
      assert.equal(JSON.parse(history.at(-1).content).data.text,'자료');
      return wire([{choices:[{delta:{content:'{"summary":"끝"}'},finish_reason:'stop'}]},'[DONE]']);
    }};
  const r=await executeWorkStep({...step,tools:['read_artifact'],inputs:[{type:'file',port:'doc',value:{artifactId:'bound'},source:{node:'input',port:'doc'}}]},deps);
  assert.equal(r.status,'completed');assert.deepEqual(ids,['bound']);assert.deepEqual(seen,['{"summary":"끝"}']);
});
test('발췌 입력과 동일한 파일의 전체 원문은 도구로 읽을 수 없다',async()=>{
  let turns=0,reads=0;
  const deps:StepDependencies={env:{AI_BACKEND:'factchat',OPENAI_MODEL:'fixture',FACTCHAT_API_KEY:'fixture'},
    allowedTools:['read_artifact'],passages:[{port:'doc',mode:'terms',terms:['공개'],radius:0}],
    readArtifact:async()=>{reads++;return {ok:true,text:'전체 파일'};},transport:async(_,init)=>{
      if(++turns===1)return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{type:'function',id:'r',
        function:{name:'read_artifact',arguments:'{"artifactId":"b"}'}}]}}]});
      const msg=JSON.parse(String(init?.body)).messages.at(-1);
      assert.equal(JSON.parse(msg.content).code,'PERMISSION_DENIED');
      return Response.json({choices:[{finish_reason:'stop',message:{content:'{"summary":"발췌만"}'}}]});
    }};
  const r=await executeWorkStep({...step,tools:['read_artifact'],inputs:[{type:'file',port:'doc',
    value:{artifactId:'b',excerpt:'공개 내용만'},source:{node:'input',port:'doc'}}]},deps);
  assert.equal(r.status,'completed');assert.equal(reads,0);
});

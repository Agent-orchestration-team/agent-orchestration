import assert from 'node:assert/strict';
import {test} from 'node:test';
import {capabilitiesOf,probeModel} from '../src/providers/capabilities.js';

const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'secret-key',CLAUDE_MODEL:'claude-haiku',OPENAI_MODEL:'gpt-mini'};
const chat=(message:Record<string,unknown>)=>Response.json({choices:[{finish_reason:'stop',message}],usage:{total_tokens:30}});

test('기능표: Claude 게이트웨이는 단계 relaxed·생성기 prompt, direct는 스트리밍 없음',()=>{
  assert.deepEqual([capabilitiesOf('claude','factchat').stepOutput,capabilitiesOf('claude','factchat').generatorOutput],['relaxed','prompt']);
  assert.equal(capabilitiesOf('claude','direct').streaming,true);
  assert.equal(capabilitiesOf('openai','factchat').stepOutput,'strict');
});

test('점검: 엄격 스키마를 거부하면 제약을 뺀 스키마를 다시 확인하고, 도구·스트리밍 결과와 사용 토큰을 모은다',async()=>{
  const bodies:any[]=[];
  const r=await probeModel(env,'claude',undefined,async(_url,init)=>{
    const body=JSON.parse(String(init?.body));bodies.push(body);
    assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer secret-key');
    if (body.response_format) {
      const strict=JSON.stringify(body.response_format).includes('minLength');
      return strict ? new Response('{"error":"bad schema"}',{status:400}) : chat({content:'{"answer":"ok","count":1}'});
    }
    if (body.tools) return chat({content:null,tool_calls:[{id:'t',type:'function',function:{name:'echo',arguments:'{"text":"hi"}'}}]});
    return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  });
  assert.deepEqual({s:r.strictSchema,r:r.relaxedSchema,t:r.tools,st:r.streaming},{s:'rejected',r:'ok',t:'ok',st:'ok'});
  assert.deepEqual(r.failures,[{check:'strict_schema',status:400}]);
  assert.equal(r.usage,60);assert.equal(r.model,'claude-haiku');
  assert.equal(bodies.length,4);
  assert.ok(bodies.every(b=>b.model==='claude-haiku'));
});

test('점검: 엄격 스키마가 되면 제약 없는 스키마는 건너뛰고, 도구를 안 부르면 no_call',async()=>{
  const r=await probeModel(env,'openai','gpt-other',async(_url,init)=>{
    const body=JSON.parse(String(init?.body));
    if (body.response_format) return chat({content:'{"answer":"ok","count":1}'});
    if (body.tools) return chat({content:'hi'});
    return new Response('nope',{status:500});
  });
  assert.equal(r.relaxedSchema,'skipped');assert.equal(r.tools,'no_call');assert.equal(r.streaming,'error');assert.equal(r.model,'gpt-other');
});

test('점검은 factchat 연결에서만',async()=>{
  await assert.rejects(probeModel({AI_BACKEND:'direct',OPENAI_API_KEY:'k',OPENAI_MODEL:'m'},'openai',undefined,async()=>assert.fail()),/factchat/);
});

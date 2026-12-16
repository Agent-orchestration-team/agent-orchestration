import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,Memory,InMemoryBackend,MemoryError,memorySearcher,viewOf,type WorkStepRequest} from '../src/index.js';
import {memorySearch} from '../src/tools/memory-tool.js';

let tick=0;
const fresh=()=>new Memory(new InMemoryBackend(),()=>new Date(Date.UTC(2026,11,1,0,0,tick++)));

test('확정 사실은 사용자·문서 출처만, 추론은 신뢰도와 실행 출처 또는 근거가 있어야 저장된다',()=>{
  const m=fresh();
  const fact=m.add({id:'deadline',kind:'fact',text:'발표일은 12월 18일이다.',tags:['일정','Deadline'],source:{type:'user'}});
  assert.deepEqual(fact.tags,['일정','deadline']);
  assert.equal(fact.confidence,null);
  m.add({id:'doc',kind:'fact',text:'예산은 50만 원',source:{type:'document',name:'회의록.md',quote:'예산 50만 원으로 확정'}});
  assert.throws(()=>m.add({kind:'fact',text:'실행이 만든 결론',source:{type:'run',runId:'r',stepId:'s'}}),/사용자가 확인하기 전까지 추론/);
  assert.throws(()=>m.add({kind:'inference',text:'근거 없는 추측',source:{type:'user'},confidence:'low'}),/근거 항목/);
  assert.throws(()=>m.add({kind:'inference',text:'신뢰도 없음',source:{type:'run',runId:'r',stepId:'s'}}),/confidence/);
  assert.throws(()=>m.add({kind:'inference',text:'없는 근거',source:{type:'user'},basis:['nope'],confidence:'low'}),/근거 항목이 없습니다: nope/);
  assert.throws(()=>m.add({id:'deadline',kind:'fact',text:'중복',source:{type:'user'}}),(e:unknown)=>e instanceof MemoryError&&e.code==='DUPLICATE');
  const inf=m.add({id:'risky',kind:'inference',text:'일정이 빠듯하다.',basis:['deadline'],source:{type:'user'},confidence:'medium'});
  assert.equal(inf.kind,'inference');
});

test('추론은 사용자가 확인해야 확정 사실이 되고, 철회·대체해도 기록은 남는다',()=>{
  const m=fresh();
  m.add({id:'a',kind:'inference',text:'사용자는 오프라인 기능을 원한다.',source:{type:'run',runId:'run1',stepId:'extract'},confidence:'medium'});
  const confirmed=m.confirm('a');
  assert.equal(confirmed.kind,'fact');
  assert.equal(confirmed.confidence,null);
  assert.ok(confirmed.confirmedAt);
  assert.match(viewOf(confirmed).source,/실행 run1\/extract \(사용자 확인/);
  assert.throws(()=>m.confirm('a'),/이미 확정 사실/);
  const next=m.supersede('a',{id:'b',kind:'fact',text:'사용자는 오프라인 동기화를 원한다.',source:{type:'user'}});
  assert.equal(m.get('a')!.status,'superseded');
  assert.equal(m.get('a')!.supersededBy,next.id);
  m.retract('b');
  assert.equal(m.search({text:'오프라인'}).length,0);
  assert.deepEqual(m.search({text:'오프라인',includeInactive:true}).map(h=>h.entry.id).sort(),['a','b']);
  assert.throws(()=>m.retract('b'),/retracted 상태/);
});

test('검색: ID 정확 일치가 먼저, 태그는 모두 맞아야 하고, 키워드는 태그 가중·사실 우선·최신 순, 한국어 조사도 찾는다',()=>{
  const m=fresh();
  m.add({id:'i1',kind:'inference',text:'인터뷰에서 알림 기능 요구가 많았다.',tags:['인터뷰'],source:{type:'run',runId:'r',stepId:'s'},confidence:'high'});
  m.add({id:'f1',kind:'fact',text:'인터뷰는 5명과 진행했다.',tags:['인터뷰'],source:{type:'user'}});
  m.add({id:'f2',kind:'fact',text:'알림은 하루 1회로 제한한다.',tags:['정책'],source:{type:'user'}});
  assert.deepEqual(m.search({text:'인터뷰를'}).map(h=>h.entry.id),['f1','i1']);
  assert.deepEqual(m.search({text:'알림'}).map(h=>h.entry.id),['f2','i1']);
  assert.deepEqual(m.search({tags:['인터뷰'],kind:'inference'}).map(h=>h.entry.id),['i1']);
  assert.deepEqual(m.search({tags:['인터뷰','정책']}),[]);
  assert.equal(m.search({text:'f2'})[0]!.entry.id,'f2');
  assert.deepEqual(m.search({}).map(h=>h.entry.id),['f2','f1','i1']);
  assert.equal(m.search({text:'없는단어'}).length,0);
});

test('memory_search 도구: 인자 검증, 연결 없으면 거부, 결과에 확정 사실/추론 표시',async()=>{
  const m=fresh();
  m.add({id:'f1',kind:'fact',text:'발표는 12월 18일',tags:['일정'],source:{type:'user'}});
  m.add({id:'i1',kind:'inference',text:'발표 준비가 빠듯하다',basis:['f1'],source:{type:'user'},confidence:'low'});
  const search=memorySearcher(m);
  const ok=await memorySearch({id:'c',name:'memory_search',args:{query:'발표',tags:[]}},search);
  assert.equal(ok.ok,true);
  assert.deepEqual(ok.ok&&'entries' in ok.data&&ok.data.entries.map(e=>[e.id,e.kind]),[['f1','확정 사실'],['i1','추론']]);
  assert.deepEqual(await memorySearch({id:'c',name:'memory_search',args:{query:'',tags:[]}},search),{id:'c',name:'memory_search',ok:false,code:'INVALID_TOOL_INPUT'});
  assert.deepEqual(await memorySearch({id:'c',name:'memory_search',args:{query:'발표',tags:[]}},undefined),{id:'c',name:'memory_search',ok:false,code:'PERMISSION_DENIED'});
  assert.deepEqual(await memorySearch({id:'c',name:'memory_search',args:{query:'x',tags:[]}},()=>{throw Error('db');}),{id:'c',name:'memory_search',ok:false,code:'GATEWAY_ERROR'});
});

test('Work Step에서 memory_search는 LOW라 승인 없이 실행되고, 메모리가 연결되지 않으면 쓸 수 없다',async()=>{
  const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g'};
  const request:WorkStepRequest={stepId:'plan',prompt:'발표 일정에 맞춰 계획을 세워 줘.',execution:'Agent',tools:['memory_search'],
    inputs:[{port:'goal',type:'text',source:{node:'input',port:'goal'},value:'발표 준비'}],outputs:[{name:'plan',type:'text'}]};
  const usage={prompt_tokens:1,completion_tokens:1,total_tokens:2};
  const bodies:any[]=[],replies=[
    Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[{id:'m1',type:'function',function:{name:'memory_search',arguments:'{"query":"발표","tags":[]}'}}]}}],usage}),
    Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({plan:'12월 18일 전까지 준비'})}}],usage}),
  ];
  const m=fresh();m.add({id:'f1',kind:'fact',text:'발표는 12월 18일',source:{type:'user'}});
  const r=await executeWorkStep(request,{env,allowedTools:['memory_search'],memory:memorySearcher(m),
    transport:async(_:unknown,init?:RequestInit)=>{bodies.push(JSON.parse(String(init?.body)));return replies.shift()!;}});
  assert.equal(r.status,'completed');
  assert.deepEqual(r.metadata.toolCalls,[{name:'memory_search',ok:true}]);
  const tool=JSON.parse(bodies[1].messages.find((x:any)=>x.role==='tool').content);
  assert.equal(tool.data.entries[0].kind,'확정 사실');
  const blocked=await executeWorkStep(request,{env,allowedTools:['memory_search'],transport:async()=>assert.fail('호출 전 차단')});
  assert.equal(blocked.status,'failed');
  assert.equal(blocked.status==='failed'&&blocked.error.code,'TOOL_UNAVAILABLE');
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,type WorkStepRequest} from '../src/index.js';
import {autoExcerpt,excerptChunks} from '../src/step/auto-excerpt.js';
import {rerankMode} from '../src/step/excerpt-rerank.js';

// 2026-12-16 measurement on the Hub: word overlap kept 1 of 6 answers written in other words than the task; fused with the
// Hub reranker it kept all 6. Here the answer (제250조) shares no word with the task, and a distractor (제12조) does.
const TASK='규정집에서 노트북을 대여했을 때 반납 기한이 며칠인지 찾아 적는다.';
const line=(n:number)=>n===12 ? '제12조(노트북 반납 장소) 대여한 노트북의 반납 장소는 본관 3층 자산관리실이다.'
  : n===250 ? '제250조(휴대용 전산기기의 회수) 휴대용 컴퓨터를 빌려 간 구성원은 열나흘이 지나기 전까지 자산관리 담당에게 돌려놓아야 한다.'
  : `제${n}조(회의실 예약) 회의실은 최대 ${2+n%3}주 앞까지 예약할 수 있고, 예약 후 ${10+n%3*5}분 안에 입실하지 않으면 자동으로 취소된다.`;
const DOC=Array.from({length:700},(_,i)=>line(i+1)).join('\n');
const request:WorkStepRequest={stepId:'s',prompt:TASK,inputs:[{port:'rulebook',type:'text',source:{node:'input',port:'rulebook'},value:DOC}],outputs:[{name:'answer',type:'text'}]};
const HUB={AI_BACKEND:'hub',HUB_API_KEY:'k',HUB_MODEL:'m',AGENT_MAX_INPUT_CHARS:'10000'};
const FACTCHAT={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'f',OPENAI_MODEL:'g',AGENT_MAX_INPUT_CHARS:'10000'};

function hubMock(rerank:(documents:string[])=>Response|Promise<Response>=documents=>Response.json({
  results:documents.map((d,index)=>({index,relevance_score:d.includes('열나흘') ? 0.9 : 0.01})),usage:{total_tokens:100}})) {
  const reranks:{url:string;auth:string|null;body:{model:string;query:string;documents:string[]}}[]=[], chats:{system:string;user:string}[]=[];
  const transport=(async (url:string,init?:RequestInit)=>{
    const body=JSON.parse(String(init?.body));
    if (url.endsWith('/rerank')) { reranks.push({url,auth:new Headers(init?.headers).get('authorization'),body}); return rerank(body.documents); }
    chats.push({system:body.messages[0].content,user:body.messages[1].content});
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({answer:'14일'})}}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}});
  }) as typeof fetch;
  return {transport,reranks,chats};
}

test('hub에서는 발췌할 조각을 리랭커로도 매겨 단어 겹침과 합치고, 다른 말로 쓴 정답 문단을 남긴다',async()=>{
  const m=hubMock();
  const r=await executeWorkStep(request,{env:HUB,transport:m.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(r.status,'completed',JSON.stringify(r));
  const chunks=excerptChunks({task:TASK,inputs:request.inputs as never,outputs:request.outputs},10_000)!;
  assert.ok(chunks.length>64,'조각이 64개를 넘으면 나눠 보낸다');
  assert.equal(m.reranks.length,Math.ceil(chunks.length/64));
  assert.deepEqual(m.reranks.flatMap(x=>x.body.documents),chunks);
  assert.deepEqual([m.reranks[0]!.url,m.reranks[0]!.auth,m.reranks[0]!.body.model,m.reranks[0]!.body.query],
    ['https://open.hasa.re.kr/v1/rerank','Bearer k','bge-reranker-v2-m3-ko',TASK]);
  assert.ok(m.chats[0]!.user.includes('열나흘'),'다른 말로 쓴 정답 문단이 발췌에 남는다');
  assert.ok(m.chats[0]!.user.includes('본관 3층'),'단어가 겹치는 문단도 남는다');
  assert.deepEqual(r.metadata.excerptRanking,{method:'bm25+rerank',rerank:{model:'bge-reranker-v2-m3-ko',status:'used',tokens:100*m.reranks.length}});
  assert.equal(r.metadata.usage?.total_tokens,15,'리랭커 토큰은 모델 사용량에 넣지 않는다');
});

test('발췌 안내: 못 찾으면 "발췌한 구간에서 찾지 못함"이라고 쓰게 하고, 프롬프트 버전을 남긴다',async()=>{
  const m=hubMock();
  const r=await executeWorkStep(request,{env:HUB,transport:m.transport,autoExcerpt:true,inputLimit:'window'});
  assert.match(m.chats[0]!.system,/자료에 없다고 단정하지 말고 '발췌한 구간에서 찾지 못함'이라고 쓰세요/);
  assert.deepEqual(r.metadata.prompts?.map(p=>`${p.id}@${p.version}`),['work-step@3','work-step.passages@2']);
});

test('리랭커가 실패하면 단계는 그대로 진행하고, 단어 겹침으로만 고른 이유를 남긴다',async()=>{
  const m=hubMock(()=>new Response('busy',{status:500}));
  const r=await executeWorkStep(request,{env:HUB,transport:m.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(r.status,'completed');
  assert.equal(m.reranks.length,1,'실패하면 남은 묶음은 보내지 않는다');
  assert.deepEqual(r.metadata.excerptRanking,{method:'bm25',rerank:{model:'bge-reranker-v2-m3-ko',status:'failed',reason:'HTTP 500'}});
  assert.ok(!m.chats[0]!.user.includes('열나흘'),'단어 겹침만으로는 다른 말로 쓴 문단을 놓친다');
  const partial=hubMock(documents=>Response.json({results:documents.slice(1).map((_,i)=>({index:i+1,relevance_score:0.5}))}));
  const p=await executeWorkStep(request,{env:HUB,transport:partial.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(p.metadata.excerptRanking?.rerank?.reason,'응답에 점수가 빠진 조각이 있음');
});

test('hub가 아닌 연결은 설정으로 켤 때만 리랭커를 쓴다(문서 조각이 hub로도 가므로)',async()=>{
  const off=hubMock();
  const a=await executeWorkStep(request,{env:FACTCHAT,transport:off.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(off.reranks.length,0);
  assert.deepEqual(a.metadata.excerptRanking,{method:'bm25'});
  const on=hubMock();
  const b=await executeWorkStep(request,{env:{...FACTCHAT,AGENT_EXCERPT_RERANK:'hub',HUB_API_KEY:'k'},transport:on.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(b.metadata.excerptRanking?.method,'bm25+rerank');
  assert.equal(on.reranks[0]!.url,'https://open.hasa.re.kr/v1/rerank');
  const noKey=hubMock();
  const c=await executeWorkStep(request,{env:{...FACTCHAT,AGENT_EXCERPT_RERANK:'hub'},transport:noKey.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(c.status,'completed'); assert.equal(noKey.reranks.length,0);
  assert.equal(c.metadata.excerptRanking?.rerank?.status,'skipped');
  const hubOff=hubMock();
  const d=await executeWorkStep(request,{env:{...HUB,AGENT_EXCERPT_RERANK:'off'},transport:hubOff.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(hubOff.reranks.length,0); assert.deepEqual(d.metadata.excerptRanking,{method:'bm25'});
});

test('잘못된 AGENT_EXCERPT_RERANK는 호출 전에 CONFIG_INVALID, 발췌가 필요 없으면 리랭커를 부르지 않는다',async()=>{
  assert.equal(rerankMode({AGENT_EXCERPT_RERANK:'HUB'}),'hub');
  assert.deepEqual(rerankMode({AGENT_EXCERPT_RERANK:'yes'}),{error:'AGENT_EXCERPT_RERANK는 hub 또는 off여야 합니다.'});
  const bad=hubMock();
  const r=await executeWorkStep(request,{env:{...HUB,AGENT_EXCERPT_RERANK:'yes'},transport:bad.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(r.status,'failed'); if (r.status==='failed') assert.equal(r.error.code,'CONFIG_INVALID');
  assert.equal(bad.reranks.length+bad.chats.length,0);
  const short=hubMock();
  const s=await executeWorkStep({...request,inputs:[{...request.inputs[0]!,value:'짧은 규정'}]} as WorkStepRequest,{env:HUB,transport:short.transport,autoExcerpt:true,inputLimit:'window'});
  assert.equal(short.reranks.length,0); assert.equal(s.metadata.excerptRanking,undefined);
});

test('autoExcerpt: 리랭커 점수가 조각 수와 다르면 무시하고 단어 겹침 순서를 쓴다',()=>{
  const message={task:TASK,inputs:request.inputs as never,outputs:request.outputs};
  const kept=(a:ReturnType<typeof autoExcerpt>)=>a!.selections[0]!.mode==='ranges' ? a!.selections[0]!.ranges.map(x=>DOC.slice(x.start,x.end)).join('') : '';
  const chunks=excerptChunks(message,10_000)!;
  const scores=chunks.map(c=>c.includes('열나흘') ? 1 : 0);
  assert.ok(kept(autoExcerpt(message,10_000,scores)).includes('열나흘'));
  assert.deepEqual(autoExcerpt(message,10_000,scores.slice(1)),autoExcerpt(message,10_000));
  assert.ok(!kept(autoExcerpt(message,10_000)).includes('열나흘'));
});

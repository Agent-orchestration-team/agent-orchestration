import assert from 'node:assert/strict';
import {test} from 'node:test';
import {executeWorkStep,type WorkStepRequest} from '../src/index.js';
import {autoExcerpt,chunksOf,keywordsOf,scoreChunks} from '../src/step/auto-excerpt.js';

const filler=(n:number,tag:string)=>Array.from({length:n},(_,i)=>`${tag} ${i}번째 줄: 회의 일정과 장소 안내, 다과 준비, 주차 공지 등 일반 공지입니다.`).join('\n');
// 25,000+ characters. The only sentences about refunds are in the middle.
const transcript=[filler(150,'앞'),'고객 A: 환불 요청을 세 번 했는데 처리 기한을 안내받지 못했어요.','고객 B: 환불 절차가 너무 복잡하고 서류가 많아요.',filler(150,'뒤')].join('\n');
const step=(value:string):WorkStepRequest=>({stepId:'refunds',prompt:'인터뷰 원문에서 환불 관련 불만을 찾아 요구사항으로 정리한다.',
  inputs:[{port:'transcript',type:'text',source:{node:'input',port:'transcript'},value}],outputs:[{name:'refund_requirements',type:'text'}]});

test('키워드는 작업 지시와 출력 이름에서 뽑고 흔한 말은 뺀다',()=>{
  const k=keywordsOf({task:'인터뷰 원문에서 환불 관련 불만을 찾아 요구사항으로 정리한다.',outputs:[{name:'refund_requirements'}]});
  assert.ok(k.includes('환불'));assert.ok(k.includes('refund'));assert.ok(!k.includes('정리'));
});

test('조각은 700자 이하, 줄바꿈에서 자르고 원문 전체를 빈틈없이 덮는다',()=>{
  const parts=chunksOf(transcript);
  assert.equal(parts[0]!.start,0);assert.equal(parts.at(-1)!.end,transcript.length);
  for (let i=1;i<parts.length;i++) assert.equal(parts[i]!.start,parts[i-1]!.end);
  assert.ok(parts.every(p=>p.end-p.start<=700));
  assert.ok(parts.slice(0,-1).every(p=>transcript[p.end-1]==='\n'));
});

test('한 번에 들어가면 발췌하지 않고, 넘치면 관련 조각과 첫 조각을 골라 10,000자 안에 맞춘다',()=>{
  const short=step('짧은 원문');
  assert.equal(autoExcerpt({task:short.prompt,inputs:short.inputs as never,outputs:short.outputs}),null);
  const long=step(transcript);
  const r=autoExcerpt({task:long.prompt,inputs:long.inputs as never,outputs:long.outputs})!;
  const ranges=r.selections[0]!.mode==='ranges'?r.selections[0]!.ranges:[];
  const picked=ranges.map(x=>transcript.slice(x.start,x.end)).join('');
  assert.match(picked,/환불 요청을 세 번/);assert.match(picked,/환불 절차가 너무 복잡/);
  assert.equal(ranges[0]!.start,0,'첫 조각 포함');
  assert.ok(picked.length<10000);
});

test('Work Step: autoExcerpt를 켜면 긴 원문도 실행되고, 발췌 사실과 키워드를 기록한다. 끄면 기존처럼 거부한다',async()=>{
  const env={AI_BACKEND:'factchat',FACTCHAT_API_KEY:'k',OPENAI_MODEL:'g'};
  const bodies:any[]=[];
  const r=await executeWorkStep(step(transcript),{env,autoExcerpt:true,transport:async(_:unknown,init?:RequestInit)=>{
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({refund_requirements:'환불 기한 안내, 절차 간소화'})}}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}});
  }});
  assert.equal(r.status,'completed',JSON.stringify(r));
  const sel=r.metadata.contextSelection!;
  assert.ok(sel.auto!.keywords.includes('환불'));
  assert.equal(sel.inputs[0]!.sourceLength,transcript.length);
  assert.ok(sel.inputs[0]!.selectedLength<transcript.length);
  const sent=bodies[0].messages;
  assert.match(JSON.stringify(sent),/환불 요청을 세 번/);
  assert.match(sent[0].content,/발췌한 구간만/);
  const off=await executeWorkStep(step(transcript),{env,transport:async()=>assert.fail('호출 전 거부')});
  assert.equal(off.status,'failed');
  assert.equal(off.status==='failed'&&off.error.code,'INVALID_STEP');
});

// Meeting notes where every filler line repeats the topic word (회의) and even 변경. Counting raw hits, those filler
// chunks outscored the one section about the budget, and the excerpt left it out.
test('문서 전체에 흔한 단어보다 드문 단어가 있는 조각을 먼저 고른다',()=>{
  const fill=(n:number,tag:string)=>Array.from({length:n},(_,i)=>`${tag} ${i}: 이번 회의 일정은 회의실 사정으로 변경될 수 있으며 회의 자료는 회의 전날 공유합니다.`).join('\n');
  const budget=['[재정 논의]','결정: 예산을 300만 원에서 250만 원으로 줄인다.',...Array.from({length:10},(_,i)=>`세부 ${i}: 서버 비용과 인쇄비 항목의 금액을 다시 배분한다. 담당자는 지은이며 영수증은 공유 폴더에 둔다.`),'남는 금액은 발표 준비에 쓴다.'].join('\n');
  const doc=[fill(120,'A'),budget,fill(200,'B')].join('\n');
  const r=autoExcerpt({task:'회의록에서 회의 중 결정된 예산 변경 사항을 정리한다.',inputs:[{port:'notes',type:'text',source:{node:'input',port:'notes'},value:doc}] as never,outputs:[{name:'budget_changes'}]})!;
  const ranges=r.selections[0]!.mode==='ranges'?r.selections[0]!.ranges:[];
  const at=doc.indexOf('결정: 예산을');
  assert.ok(ranges.some(x=>x.start<=at&&at<x.end));
});

test('점수: 모든 조각에 있는 단어는 0점, 한 단어 반복보다 서로 다른 드문 단어가 높다',()=>{
  const s=scoreChunks(['회의 회의 예산','회의 회의 회의','회의 예산 예산 예산 예산 예산','회의 서버 예산','회의'],['회의','예산','서버']);
  assert.equal(s[1],0); assert.equal(s[4],0);
  assert.ok(s[3]!>s[2]!); assert.ok(s[2]!>s[0]!);
});

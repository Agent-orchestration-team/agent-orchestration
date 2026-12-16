import {test} from 'node:test';
import assert from 'node:assert/strict';
import {demoReviewTransport,reviewCases,type Decision,type ReviewCase} from '../src/evaluation/revision-cases.js';
import {evaluateReviewCase,reviewSummary} from '../src/evaluation/revision.js';
import type {Transport} from '../src/providers/http.js';

const [good,number,unsupported] = [reviewCases[0]!,reviewCases[1]!,reviewCases[2]!];
const env = {AI_BACKEND:'factchat',FACTCHAT_API_KEY:'fixture',OPENAI_MODEL:'fixture'};
function reply(value:Decision,verdict:'pass'|'needs_revision'|null) {
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
    outputs:{decision:value},verdict,issues:verdict==='needs_revision'?['근거 확인']:[],
  })}}]});
}
async function scripted(c:ReviewCase,turns:Array<()=>Response>) {
  let index=0;
  const result=await evaluateReviewCase(c,{env,transport:async()=>turns[index++]!()});
  assert.equal(index,turns.length);
  return result;
}

test('고정 사례 3개의 최초 판정·수정본 필드·최종 결과·호출 수를 동시에 확인한다',async()=>{
  const rows=[];
  for (const c of reviewCases) rows.push(await evaluateReviewCase(c,{env,transport:demoReviewTransport(c)}));
  assert.deepEqual(rows.map(r=>r.calls),[1,3,3]);
  assert.ok(rows.every(r=>r.outcome==='pass' && r.matched===true));
  assert.deepEqual(rows.map(r=>r.revisionMismatches),[null,[],[]]);
  assert.match(reviewSummary(rows,3,'demo',false),/최초 판정 일치 3\/3건/);
});

test('잘못된 원고를 조용히 고쳐 통과시켜도 최초 오승인을 집계한다',async()=>{
  const row=await scripted(number,[()=>reply(number.reference,'pass')]);
  assert.equal(row.matched,false);assert.deepEqual(row.finalMismatches,[]);assert.equal(row.outcome,'mismatch');
  assert.match(reviewSummary([row],1,'live',false),/잘못된 통과 1건/);
});

test('정상 초안에 수정 요청을 하면 재검토 통과 후에도 과잉 수정을 집계한다',async()=>{
  const row=await scripted(good,[()=>reply(good.draft,'needs_revision'),()=>reply(good.reference,null),()=>reply(good.reference,'pass')]);
  assert.equal(row.outcome,'mismatch');assert.match(reviewSummary([row],1,'live',false),/불필요한 수정 요청 1건/);
});

test('모델이 통과시킨 잘못된 수정본과 검토 중 새로 생긴 오류를 별도로 표시한다',async()=>{
  const row=await scripted(unsupported,[
    ()=>reply(unsupported.draft,'needs_revision'),()=>reply(unsupported.draft,null),
    ()=>reply({...unsupported.reference,b_minutes:99},'pass'),
  ]);
  assert.equal(row.matched,true);assert.equal(row.outcome,'mismatch');
  assert.deepEqual(row.revisionMismatches,['recommendation']);
  assert.deepEqual(row.finalMismatches,['b_minutes']);
});

test('재검토가 수정을 재요청하면 세 번째 호출에서 평가를 끝낸다',async()=>{
  const row=await scripted(number,[()=>reply(number.draft,'needs_revision'),()=>reply(number.reference,null),()=>reply(number.reference,'needs_revision')]);
  assert.equal(row.recheck?.status,'needs_review');assert.equal(row.finalMismatches,null);
  assert.equal(row.outcome,'mismatch');assert.equal(row.calls,3);
});

test('전송 오류와 취소를 오판 통계에서 분리한다',async()=>{
  const row=await scripted(number,[()=>new Response('test',{status:403})]);
  const cancelled=await evaluateReviewCase(good,{env,signal:AbortSignal.abort(),transport:async()=>assert.fail()});
  assert.equal(row.matched,null);assert.equal(row.outcome,'error');
  assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.calls,0);
  const summary=reviewSummary([row,cancelled],3,'live',true);
  assert.match(summary,/2\/3건 · 중단/);assert.match(summary,/최초 판정 일치 0\/0건/);assert.match(summary,/실행 오류 1건/);
});

test('평가 정답·예상 판정·사례 ID를 실제 모델 입력에 섞지 않는다',async()=>{
  const transport:Transport=async(_url,init)=>{
    const step=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const context=JSON.stringify(step);
    for (const key of ['reference','expected','unsupported_choice',unsupported.reference.reason,unsupported.issue])
      assert.ok(!context.includes(key),key);
    assert.ok(context.includes(unsupported.evidence));
    return reply(unsupported.draft,'pass');
  };
  const r=await evaluateReviewCase(unsupported,{env,transport});
  assert.equal(r.first.status,'completed');assert.deepEqual(r.finalMismatches,['recommendation']);
});

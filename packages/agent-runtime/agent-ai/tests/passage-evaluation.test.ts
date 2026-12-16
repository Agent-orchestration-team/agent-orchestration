import assert from 'node:assert/strict';
import {test} from 'node:test';
import {demoPassageTransport,evaluatePassageCase,passageCases} from '../src/evaluation/passages.js';

const env={AI_BACKEND:'factchat',OPENAI_MODEL:'fixture',FACTCHAT_API_KEY:'demo'};
test('긴 기록 평가에서 검색어·범위 사례의 값과 인용 위치를 채점하고 근거 누락은 호출 0회로 채점한다',async()=>{
  for(const id of passageCases) {
    const row=await evaluatePassageCase(id,{env,transport:demoPassageTransport});
    assert.equal(row.ok,true);
    assert.ok(row.sourceLength>30000);
    assert.equal(row.metadata.modelCalls,id==='missing_record' ? 0 : 1);
  }
});
test('실행 계약을 통과해도 측정값이 틀리거나 요청된 측정 줄 일부만 인용하면 평가에 실패한다',async()=>{
  for(const [minutes,quote] of [[99,'[최종 확정 측정] 소요 시간 12분.'],[12,'소요 시간 12분.']]) {
    const row=await evaluatePassageCase('final_terms',{env,transport:async()=>Response.json({
      choices:[{finish_reason:'stop',message:{content:JSON.stringify({result:{measurement:{minutes}},
        citations:[{inputPort:'notes',outputPort:'measurement',quote}]})}}],
    })});
    assert.equal(row.status,'completed');assert.equal(row.ok,false);
  }
});

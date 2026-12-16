import {test} from 'node:test';
import assert from 'node:assert/strict';
import {previewGeneration} from '../src/generator/preview.js';
import {sampleDraft,DEMO_REQUEST} from '../src/generator/demo.js';
const saved=()=>({outcome:'draft',request:DEMO_REQUEST,response:sampleDraft()});
test('배열 나열 순서 대신 의존 관계로 정렬하고 원문 검토 연결을 표시',()=>{
 const a=saved();a.response.workflow!.nodes.reverse();
 const p=previewGeneration(a);
 assert.deepEqual(p.node_order,['input','summarize','compare','recommend','write','review','output']);
 assert.match(p.markdown,/1번 단계의 proposals → source/);
 assert.match(p.markdown,/최종 검토/);assert.match(p.markdown,/모델 제안/);
 assert.equal(p.readiness?.status,'blocked');
});
test('질문 상태는 작업 순서를 만들지 않고 질문을 전달',()=>{
 const a=saved();a.outcome='needs_clarification';a.response.status='needs_clarification';a.response.workflow=null;a.response.questions=['어떤 보고서가 필요한가요?'];
 const p=previewGeneration(a);assert.deepEqual(p.node_order,[]);assert.equal(p.readiness,null);assert.match(p.markdown,/어떤 보고서/);
});
test('깨진 그래프·상태 불일치·response 단독을 거부',()=>{
 assert.throws(()=>previewGeneration(saved().response));
 assert.throws(()=>previewGeneration({...saved(),outcome:'needs_clarification'}));
 const a=saved();a.response.workflow!.edges=[];assert.throws(()=>previewGeneration(a));
});
test('모델 텍스트를 HTML·링크·표 구문으로 해석하지 않고 원본 보존',()=>{
 const a=saved();a.response.workflow!.nodes[1]!.name='<script>alert(1)</script> | [링크](https://example.com)';
 const before=JSON.stringify(a),p=previewGeneration(a);
 assert.equal(JSON.stringify(a),before);assert.ok(!p.markdown.includes('<script>'));assert.ok(!p.markdown.includes('[링크](https://'));
 assert.ok(p.markdown.includes('\\|'));assert.ok(p.markdown.includes('&lt;script&gt;'));
});
test('사람 작업·도구 제약을 숨기거나 승인 완료로 표시하지 않음',()=>{
 const a=saved();a.response.workflow!.nodes[1]!.task!.prerequisites=[{kind:'human',description:'인터뷰 진행',input_port:null},{kind:'tool',description:'PDF 기능 연결',input_port:null}];
 const p=previewGeneration(a);assert.match(p.markdown,/HUMAN\\_ACTION\\_REQUIRED/);assert.match(p.markdown,/TOOL\\_CONNECTION\\_REQUIRED/);
 assert.match(p.markdown,/승인한 것으로 기록하지 않습니다/);
});
test('병렬 초안(topology=dag)은 함께 실행할 수 있는 묶음을 표시',()=>{
 const a=saved();a.request={...DEMO_REQUEST,topology:'dag'};
 a.response.workflow!.edges.find(e=>e.target_node==='recommend'&&e.target_port==='data')!.source_node='summarize';
 const p=previewGeneration(a);
 assert.deepEqual(p.node_order,['input','summarize','compare','recommend','write','review','output']);
 assert.deepEqual(p.groups,[1,2,3,3,4,5,6]);
 assert.match(p.markdown,/같은 묶음의 단계는 서로의 결과를 쓰지 않아/);
 assert.doesNotMatch(previewGeneration(saved()).markdown,/묶음/);
});
test('확인이 필요한 점: 자동 검사 경고를 실행 전에 보여 준다',()=>{
 const a=saved();a.response.workflow!.nodes[1]!.task!.missing_capabilities=['담당자 자료 수집 필요'];
 assert.match(previewGeneration(a).markdown,/## 확인이 필요한 점\n\n- summarize: 실행 전에 필요한 능력/);
 const b=saved();b.request={...DEMO_REQUEST,request:'첨부한 인터뷰 기록으로 문제를 정의하고 해결안을 추천하는 절차를 만들어줘.',confirmed_requirements:[]};
 b.response.intent.assumptions.push('가정한 평가 기준: 구현 난이도와 효과(사용자가 바꿀 수 있음)');
 b.response.workflow!.nodes.find(n=>n.id==='compare')!.task!.instructions+=' 구현 난이도와 효과를 평가 기준으로 비교한다.';
 assert.match(previewGeneration(b).markdown,/사용자가 정하지 않은 평가 기준을 가정했습니다/);
 assert.match(previewGeneration(saved()).markdown,/자동 검사에서 찾은 문제는 없습니다/);
});

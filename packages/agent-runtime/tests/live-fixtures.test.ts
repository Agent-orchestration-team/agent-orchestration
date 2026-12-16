// Offline regression tests on real model output. Each fixture is a response that Claude Haiku produced through the school
// FactChat gateway (prompts 0.1.6, 0.1.7 and 0.1.8) and that passed automatic and human review (see tests/fixtures/live-generation/manifest.json).
// They cost no credits. A failure here means a change to validation, scoring or conversion now rejects output that was good.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {SuiteSchema,evaluateSuite} from '../src/evaluation/generator.js';
import {parseLooseJson,type GenerationProvider} from '../src/generator/provider.js';
import {proposalToWorkflow} from '../src/workflow/proposal.js';
import {prepareRun} from '../src/workflow/request.js';
import {generateWorkflow} from '../src/generator/generate.js';

const dir=new URL('./fixtures/live-generation/',import.meta.url);
const manifest:{file:string;case:string;prompt_version:string;status:string}[]=JSON.parse(readFileSync(new URL('manifest.json',dir),'utf8'));
const cases=SuiteSchema.parse(JSON.parse(readFileSync(new URL('../examples/generator/evaluation-cases.json',import.meta.url),'utf8')));
const load=(file:string)=>JSON.parse(readFileSync(new URL(file,dir),'utf8'));
const replay=(value:unknown):GenerationProvider=>({model:'replay',mode:'demo',async generate(){return {value:structuredClone(value),usage:null,response_id:null};}});

const V6='workflow-generator-0.1.6', V7='workflow-generator-0.1.7', V8='workflow-generator-0.1.8', V9='workflow-generator-0.1.9', V10='workflow-generator-0.1.10';
test('고정 자료: 0.1.6 사례 5개 × 3회, 0.1.7·0.1.8·0.1.9 clear·ambiguous·conflict × 3회, 0.1.10 clear 5회',()=>{
  assert.equal(manifest.length,47);
  assert.equal(manifest.filter(m=>m.prompt_version===V10&&m.case==='clear').length,5);
  for (const c of cases) assert.equal(manifest.filter(m=>m.prompt_version===V6&&m.case===c.id).length,3,c.id);
  for (const id of ['clear','ambiguous','conflict']) for (const v of [V7,V8,V9]) assert.equal(manifest.filter(m=>m.prompt_version===v&&m.case===id).length,3,`${v} ${id}`);
});

for (const m of manifest) {
  test(`${m.file}: 현재 검증기·채점기로 첫 시도에 자동 기준을 통과한다`,async()=>{
    const c=cases.find(x=>x.id===m.case)!;
    const report=await evaluateSuite([c],{mode:'demo'},()=>replay(load(m.file)),new AbortController().signal,async()=>{});
    const row=report.rows[0]!;
    assert.equal(row.outcome,m.status);
    assert.equal(row.first_structure_passed,true,JSON.stringify(row.error_codes));
    assert.equal(row.automatic_passed,true,JSON.stringify(row));
  });
}

const inputValues=(draft:any)=>Object.fromEntries(draft.workflow.nodes.filter((n:any)=>n.type==='input')
  .flatMap((n:any)=>n.output_ports).map((p:any)=>[p.name,`${p.name} 원문 자료`]));

for (const m of manifest.filter(x=>x.case==='clear'||x.case==='missing_material')) {
  test(`${m.file}: Runtime workflow로 변환되고 모든 단계 지시에 목표·가정이 들어간다`,()=>{
    const draft=load(m.file);
    const r=proposalToWorkflow(draft,{provider:'claude',values:inputValues(draft)});
    assert.ok(r.workflow.steps.length>=3);
    assert.equal(r.workflow.steps.at(-1)!.agent,'reviewer');
    for (const s of r.workflow.steps) {
      assert.match(s.workStep!.prompt,/작업 전체 목표/);
      if (draft.intent.assumptions.length) assert.match(s.workStep!.prompt,/가정/);
    }
    assert.ok(r.outputs.length>=1);
  });
}

test('missing_material 초안은 request 실행에서 자료가 없으면 멈추고, 요청 문장을 인터뷰 자료 자리에 넣지 않는다',()=>{
  const draft=load('missing_material-1.json');
  const port=draft.workflow.nodes.find((n:any)=>n.type==='input').output_ports[0];
  const r=prepareRun({outcome:'draft',response:draft},{provider:'claude',values:{}});
  assert.deepEqual(r.kind==='needs_input'&&r.needs.map(n=>n.port),[port.name]);
  const ready=prepareRun({outcome:'draft',response:draft},{provider:'claude',values:{[port.name]:'인터뷰 원문'}});
  assert.equal(ready.kind==='ready'&&ready.conversion.goalPort,null);
});

for (const m of manifest.filter(x=>x.case==='missing_tool')) {
  test(`${m.file}: 파일 출력이 있어 Runtime 변환을 거부한다 (파일 도구 연결 전까지 의도된 동작)`,()=>{
    const draft=load(m.file);
    assert.throws(()=>proposalToWorkflow(draft,{provider:'claude',values:inputValues(draft)}),/파일 출력은 아직 Runtime에서 지원하지 않습니다/);
  });
}

// 0.1.7 rules, checked on the user-facing text of real 0.1.7 output: no input JSON field names, no neutral filler scores.
const userText=(r:any)=>[...r.questions,...r.intent.assumptions,...(r.workflow?.nodes??[]).filter((n:any)=>n.task)
  .flatMap((n:any)=>[n.task.purpose,n.task.instructions,...n.task.completion_criteria])].join('\n');
for (const m of manifest.filter(x=>[V7,V8,V9].includes(x.prompt_version))) {
  test(`${m.file}: 질문·가정·단계 지시에 입력 JSON 필드 이름이 없다 (0.1.7 규칙)`,()=>{
    assert.doesNotMatch(userText(load(m.file)),/policies|allow_external_search|execution_input_mode|capabilities\.|materials/);
  });
}
for (const m of manifest.filter(x=>x.prompt_version===V7&&x.case==='clear')) {
  test(`${m.file}: 근거 없는 칸은 '자료 부족', 합계는 '비교 불가'로 처리한다 (0.1.7 규칙)`,()=>{
    const t=userText(load(m.file));
    assert.match(t,/자료 부족/); assert.match(t,/비교 불가/);
  });
}
// 0.1.8 clear drafts: two of three compare criterion by criterion without a total (the request asks for none). Any
// draft that adds up scores must still mark incomplete rows '비교 불가' and invert the difficulty.
for (const m of manifest.filter(x=>(x.prompt_version===V8||x.prompt_version===V9)&&x.case==='clear')) {
  test(`${m.file}: '자료 부족'을 쓰고, 합계를 내면 '비교 불가'와 (6 - 개발 난이도)를 쓴다`,()=>{
    const t=userText(load(m.file));
    assert.match(t,/자료 부족/);
    if (/합계는/.test(t)) { assert.match(t,/비교 불가/); assert.match(t,/6 - 개발 난이도/); }
  });
}

// clear-2 under 0.1.7 drew the edge into the final review but never declared that input port (INVALID_REFERENCE, then
// NON_SEQUENTIAL_GRAPH and REVIEW_RESULT_MISSING), which cost a second model call. v0.48.0 fixed it as a local repair;
// since prompt 0.1.8 inputs are declared by edges, so the port is filled in before validation and the draft passes first.
test('최종 검토의 입력 포트 선언이 빠진 실제 응답은 연결선에서 포트가 채워져 첫 시도에 통과한다',async()=>{
  const good=load('clear-2.v0.1.7.json'), bad=structuredClone(good);
  const review=bad.workflow.nodes.find((n:any)=>n.id==='final_review');
  review.input_ports=review.input_ports.filter((p:any)=>p.name!=='recommendation_draft');
  const c=cases.find(x=>x.id==='clear')!;
  let calls=0;
  const provider:GenerationProvider={model:'replay',mode:'demo',async generate(){calls++;return {value:structuredClone(bad),usage:null,response_id:'r1'};}};
  const r=await generateWorkflow(c.input,provider);
  assert.equal(r.outcome,'draft'); assert.equal(calls,1); assert.equal(r.stats.repairs,0); assert.equal(r.stats.local_repairs,undefined);
  assert.deepEqual(r.attempts.map(a=>a.validation.passed),[true]);
  assert.deepEqual(r.attempts[0]!.filled_input_ports,['final_review.input_ports.recommendation_draft']);
  const fixed=(r.response as any).workflow.nodes.find((n:any)=>n.id==='final_review').input_ports;
  const want=good.workflow.nodes.find((n:any)=>n.id==='final_review').input_ports;
  assert.deepEqual(fixed.map((p:any)=>[p.name,p.type,p.required]).sort(),want.map((p:any)=>[p.name,p.type,p.required]).sort());
});

// The 0.1.8 compact format: every live 0.1.7 draft with all non-Input input ports removed still passes unchanged.
test('0.1.7 실제 초안에서 입력 포트를 모두 지워도 연결선으로 채워 같은 초안이 된다',async()=>{
  for (const m of manifest.filter(x=>x.prompt_version===V7)) {
    const full=load(m.file), compact=structuredClone(full);
    if (!full.workflow) continue;
    for (const n of compact.workflow.nodes) if (n.type!=='input') n.input_ports=[];
    const c=cases.find(x=>x.id===m.case)!;
    const r=await generateWorkflow(c.input,replay(compact));
    assert.equal(r.outcome,'draft',m.file); assert.equal(r.stats.model_calls,1,m.file);
    const ports=(d:any)=>d.workflow.nodes.map((n:any)=>[n.id,n.input_ports.map((p:any)=>[p.name,p.type,p.required,p.fields.map((f:any)=>f.name).join()]).sort()]);
    assert.deepEqual(ports(r.response),ports(full),m.file);
    assert.ok(JSON.stringify(compact).length<JSON.stringify(full).length*0.85,m.file);
  }
});

test('로컬 보정은 출처 포트가 없는 참조는 건드리지 않는다',async()=>{
  const bad=structuredClone(load('clear-2.v0.1.7.json'));
  bad.workflow.edges[0].source_port='no_such_port';
  const r=await generateWorkflow({request:'기획안 비교',confirmed_requirements:[],policies:{}},{model:'replay',mode:'demo',async generate(){return {value:structuredClone(bad),usage:null,response_id:null};}},{maxRepairs:0});
  assert.equal(r.outcome,'failed'); assert.equal(r.stats.local_repairs,undefined);
});

// 0.1.9 asks the model to label criteria it chose as "가정한 평가 기준". All three clear drafts also put that label on
// the criteria the user gave (개발 난이도·사용자 가치·차별성): the reason for the 0.1.10 wording. Kept here as the record.
test('0.1.9 clear 응답 3개는 사용자가 준 기준에도 "가정한 평가 기준"을 붙였다 (0.1.10에서 고친 부작용)',()=>{
  for (const m of manifest.filter(x=>x.prompt_version===V9&&x.case==='clear')) {
    const assumed=load(m.file).intent.assumptions.find((a:string)=>/가정한 평가 기준/.test(a));
    assert.ok(assumed && /개발 난이도/.test(assumed),m.file);
  }
});

// 0.1.10 fixes that: the user's three criteria stay requirements, and only the scale and the sum are labelled as assumed.
test('0.1.10 clear 응답은 사용자가 준 기준을 "가정한 평가 기준"으로 부르지 않고 채점 세부만 가정으로 적는다',()=>{
  for (const m of manifest.filter(x=>x.prompt_version===V10&&x.case==='clear')) {
    const d=load(m.file);
    assert.ok(d.intent.requirements.includes('개발 난이도·사용자 가치·차별성으로 비교'),m.file);
    assert.ok(!d.intent.assumptions.some((a:string)=>/가정한 평가 기준/.test(a)),m.file);
    assert.ok(d.intent.assumptions.some((a:string)=>/^가정한 (채점|합계) 방식/.test(a)),m.file);
  }
});

// The one 0.1.10 clear run that failed: Haiku closed the object, then repeated `,"questions":[],"workflow":null}`. The parser
// handed the whole text over as a string, the repair prompt only said "expected object, received string", and the model
// repeated the same tail three times. Replayed through the current parser it becomes a draft after one repair.
test('0.1.10 clear 실패 기록: 객체 뒤에 붙은 키를 떼어 내면 보정 1회로 초안이 된다',async()=>{
  const rec=JSON.parse(readFileSync(new URL('./fixtures/live-failures/clear-2.v0.1.10.record.json',import.meta.url),'utf8'));
  for (const a of rec.attempts) assert.match(a.candidate,/\}\},"questions":\[\],"workflow":null\}$/);
  let i=0;
  const r=await generateWorkflow(rec.request,{model:'replay',mode:'demo',async generate(){return {value:parseLooseJson(rec.attempts[i++].candidate),usage:null,response_id:null};}});
  assert.equal(r.outcome,'draft'); assert.equal(r.stats.model_calls,2);
  assert.deepEqual(r.attempts[0]!.validation.errors.map(e=>e.code),['INVALID_PREREQUISITE']);
});

test('JSON으로 해석되지 않는 출력은 JSON_INVALID와 고칠 방법을 보정 문맥에 넘긴다',async()=>{
  const r=await generateWorkflow({request:'기획안 비교',confirmed_requirements:[],policies:{}},{model:'replay',mode:'demo',async generate(){return {value:'{"a":1} 그리고 {',usage:null,response_id:null};}},{maxRepairs:0});
  assert.equal(r.outcome,'failed');
  const e=r.attempts[0]!.validation.errors;
  assert.deepEqual(e.map(x=>x.code),['JSON_INVALID']);
  assert.match(e[0]!.message,/JSON 객체 하나만 출력/);
});

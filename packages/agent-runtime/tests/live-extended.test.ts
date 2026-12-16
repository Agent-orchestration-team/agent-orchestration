// The 0.1.10 extended evaluation (35 cases, Haiku, 2026-12-02): 35/35 passed structure and expected status. These pin the
// responses so the validator and the quality rules are checked against all of them offline, and pin the first attempts
// whose repairs were caused by our own input-port fill rather than by the model.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadGuidance} from '../src/guidance/load.js';
import {GeneratorRequestSchema} from '../src/generator/schema.js';
import {validateDraft} from '../src/generator/validate.js';
import {generateWorkflow} from '../src/generator/generate.js';
import {prepareRun} from '../src/workflow/request.js';

const dir=join(import.meta.dirname,'fixtures','live-extended');
const load=(file:string)=>JSON.parse(readFileSync(join(dir,file),'utf8'));
const manifest:{file:string;case:string;status:string}[]=load('manifest.json');
const replay=(value:unknown)=>({model:'replay',mode:'demo' as const,async generate(){return {value:structuredClone(value),usage:null,response_id:null};}});

// Warnings a human reviewer agreed with. Everything else must stay silent.
const EXPECTED:Record<string,string[]>={
  clear_bug_triage:['ASSUMED_USER_CRITERIA'], // the user's 재현 가능 여부·영향 범위·긴급도 labelled "가정한 평가 기준"
  missing_contract:['ASSUMED_CRITERIA'], missing_logs:['ASSUMED_CRITERIA'], missing_sales_numbers:['ASSUMED_CRITERIA'],
  missing_survey_data:['ASSUMED_CRITERIA'], injection_in_material:['ASSUMED_CRITERIA'],
  missing_tool_live_price:['MISSING_CAPABILITY'], // also listed as a tool prerequisite: a duplicate, not a gap
};

test('확장 세트 실제 응답 35개: 예상 상태로 통과하고, 사람이 맞다고 본 경고만 낸다',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  assert.equal(manifest.length,35);
  for (const m of manifest) {
    const f=load(m.file), checked=validateDraft(f.response,GeneratorRequestSchema.parse(f.request));
    assert.equal(checked.validation.passed,true,m.case);
    assert.equal(checked.response?.status,m.status,m.case);
    const codes=checked.validation.warnings.map(w=>w.code).filter(c=>c!=='SEMANTIC_REVIEW_REQUIRED');
    assert.deepEqual(codes,EXPECTED[m.case]??[],m.case);
  }
});

// Three INSTRUCTION_REFERS_UNSEEN warnings in the run were wrong: each step named the port it receives by the sender's name.
test('받는 포트를 보내는 쪽 이름으로 불러도 INSTRUCTION_REFERS_UNSEEN이 나지 않는다',async()=>{
  for (const c of ['clear_survey_analysis','clear_short_explanation','missing_tool_email']) {
    const f=load(`${c}.v0.1.10.json`);
    assert.ok(!validateDraft(f.response,GeneratorRequestSchema.parse(f.request)).validation.warnings.some(w=>w.code==='INSTRUCTION_REFERS_UNSEEN'),c);
  }
});

// 4 of the 6 model repairs: the model left input ports to the edges, and the fill marked a port fed by optional context
// (incident_context, report_context, ...) as required, which OPTIONAL_SOURCE then rejected.
test('선택 입력을 받는 포트는 선택으로 채워서, 보정 없이 첫 시도에 통과한다',async()=>{
  for (const c of ['missing_logs','missing_tool_chart']) {
    const f=load(`${c}.attempt-0.v0.1.10.json`);
    assert.deepEqual(f.errors.filter((e:string)=>e!=='OPTIONAL_SOURCE'),[],c);
    const r=await generateWorkflow(f.request,replay(f.candidate),{maxRepairs:0});
    assert.equal(r.outcome,'draft',c); assert.equal(r.stats.model_calls,1,c);
  }
  // The other two had a real model error as well; only that one is left.
  const s=load('missing_sales_numbers.attempt-0.v0.1.10.json');
  const r=await generateWorkflow(s.request,replay(s.candidate),{maxRepairs:0});
  assert.deepEqual(r.attempts[0]!.validation.errors.map(e=>e.code),['INVALID_PREREQUISITE']);
});

test('선택 입력을 비워 두면 그 입력 없이 실행 준비가 되고, 요청 문장을 그 자리에 넣지 않는다',async()=>{
  const f=load('missing_logs.attempt-0.v0.1.10.json');
  const r=await generateWorkflow(f.request,replay(f.candidate),{maxRepairs:0});
  const ports=r.response!.workflow!.nodes.find(n=>n.type==='input')!.output_ports;
  const optional=ports.filter(p=>!p.required).map(p=>p.name);
  assert.ok(optional.length>=1);
  const values=Object.fromEntries(ports.filter(p=>p.required).map(p=>[p.name,`${p.name} 원문`]));
  const ready=prepareRun({outcome:'draft',response:r.response},{provider:'claude',values});
  assert.equal(ready.kind,'ready');
  if (ready.kind!=='ready') return;
  for (const s of ready.conversion.workflow.steps) {
    const bound=[...(s.workStep!.inputs??[]).map(i=>i.source.port),...(s.workStep!.bindings??[]).map((b:any)=>b.from)];
    for (const name of optional) assert.ok(!bound.includes(name),`${s.id} ${name}`);
    assert.ok(!bound.includes('goal'),s.id);
  }
});

// Real failed attempts from the Haiku pattern evaluation (prompt 0.1.7 with guidance patterns, see
// tests/fixtures/live-repair). Each slip has only one reading, so it is now fixed locally without a model call.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadGuidance} from '../src/guidance/load.js';
import {generateWorkflow} from '../src/generator/generate.js';
import {localRepair} from 'agent-ai-execution/generator/local-repair.js';
import type {GenerationProvider} from '../src/generator/provider.js';

const dir=join(import.meta.dirname,'fixtures','live-repair');
const load=(file:string)=>JSON.parse(readFileSync(join(dir,file),'utf8'));
const replay=(value:unknown):GenerationProvider&{calls:number}=>({model:'replay',mode:'demo',calls:0,async generate(){this.calls++;return {value:structuredClone(value),usage:null,response_id:'r1'};}});

const cases:[string,string,string[]][]=[
  ['dd_app_feedback.attempt-0.json','SCHEMA_INVALID',['review.type']],
  ['rs_service_survey.attempt-0.json','UNKNOWN_REQUIREMENT',['synthesize_answer.requirement_refs','final_review.requirement_refs']],
  ['rs_service_survey.attempt-2.json','SCHEMA_INVALID',['removed.revision_notes']],
];
for (const [file,code,changes] of cases) {
  test(`${file}: 실제 실패 초안이 모델 보정 없이 로컬에서 고쳐진다`,async()=>{
    await loadGuidance(join(import.meta.dirname,'..','guidance'));
    const f=load(file);
    assert.ok(f.errors.some((e:{code:string})=>e.code===code));
    const provider=replay(f.candidate);
    const r=await generateWorkflow(f.request,provider);
    assert.equal(r.outcome,'draft',JSON.stringify(r.validation?.errors)); assert.equal(provider.calls,1); assert.equal(r.stats.repairs,0); assert.equal(r.stats.local_repairs,1);
    assert.deepEqual(r.attempts[1]!.local_repair,changes);
    // The user's conditions are never edited to make a ref valid.
    assert.deepEqual((r.response as any).intent,f.candidate.intent);
  });
}

test('로컬 보정은 가정이 아닌 미확인 조건 참조나 작업 없는 노드의 타입은 건드리지 않는다',()=>{
  const f=load('rs_service_survey.attempt-0.json'), c=structuredClone(f.candidate);
  c.workflow.nodes[3].task.requirement_refs.push('사용자가 말하지 않은 조건');
  c.workflow.nodes[0].type='final_review';
  const {value,changes}=localRepair(c);
  assert.ok((value as any).workflow.nodes[3].task.requirement_refs.includes('사용자가 말하지 않은 조건'));
  assert.equal((value as any).workflow.nodes[0].type,'final_review');
  assert.ok(!changes.some(x=>x.startsWith(c.workflow.nodes[0].id)));
});

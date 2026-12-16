import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {findGuidance,latestGuidance,listGuidance,isProvided,GuidancePatternSchema} from 'agent-ai-execution';
import {loadGuidance} from '../src/guidance/load.js';
import {buildContext} from '../src/generator/prompt.js';
import {validateDraft} from '../src/generator/validate.js';
import {GeneratorRequestSchema} from '../src/generator/schema.js';

const ids=['decision-tradeoffs','document-drafting','double-diamond','research-synthesis'];

test('guidance/ 폴더의 팀 패턴 초안 4개가 형식 검사를 통과하고 등록된다',async()=>{
  const loaded=await loadGuidance(join(import.meta.dirname,'..','guidance'));
  assert.deepEqual(loaded.map(p=>p.id),ids);
  for (const id of ids) {
    const p=latestGuidance(id)!;
    assert.ok(p.appliesTo?.length,id);
    assert.equal(p.stages.at(-1)!.kind,'final_review',id);
  }
  assert.ok(listGuidance().some(p=>p.id==='decision-tradeoffs'));
  // Loading again is harmless: same id@version is skipped, not an error.
  assert.equal((await loadGuidance(join(import.meta.dirname,'..','guidance'))).length,4);
});

test('패턴을 고르면 생성 문맥에 단계가 들어가고, 단계를 연결하지 않은 초안은 검증에서 막힌다',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const request=GeneratorRequestSchema.parse({request:'사용자 인터뷰로 문제를 찾고 개선안을 제안해줘',pattern:{id:'double-diamond',version:'0.1'}});
  const context=JSON.parse(buildContext(request));
  assert.deepEqual(context.selected_pattern.stages.map((s:any)=>s.location),['discover','define','develop','deliver','review']);
  const draft=JSON.parse(readFileSync(join(import.meta.dirname,'fixtures','live-generation','clear-1.v0.1.7.json'),'utf8'));
  const checked=validateDraft(draft,request);
  assert.equal(checked.validation.passed,false);
  assert.ok(checked.validation.errors.some(e=>e.code==='PATTERN_STAGE_MAPPING'));
});

test('폴더가 없으면 빈 목록, 형식이 틀린 파일은 파일 이름과 함께 거부한다',async t=>{
  assert.deepEqual(await loadGuidance(join(tmpdir(),'no-such-guidance-dir-xyz')),[]);
  const dir=await mkdtemp(join(tmpdir(),'guidance-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'bad.json'),JSON.stringify({id:'bad',version:'1',source:'x',stages:[{location:'a',kind:'final_review',content:'x'},{location:'b',kind:'work',content:'y'}]}));
  await assert.rejects(loadGuidance(dir),/bad\.json/);
  assert.equal(findGuidance({id:'bad',version:'1'}),undefined);
});

test('패턴 평가 사례 6개(패턴마다 2개)는 데모 생성에서 단계 연결 검증을 통과한다',async()=>{
  const {SuiteSchema,evaluateSuite,fixtureProvider}=await import('../src/evaluation/generator.js');
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const cases=SuiteSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname,'..','examples','generator','evaluation-cases-guidance.json'),'utf8')));
  assert.equal(cases.length,6);
  for (const id of ids.filter(id=>id!=='decision-tradeoffs')) assert.equal(cases.filter(c=>c.input.pattern?.id===id).length,2,id);
  const report=await evaluateSuite(cases,{mode:'demo'},fixtureProvider,new AbortController().signal,async()=>{});
  assert.ok(report.rows.every(r=>r.automatic_passed && r.first_structure_passed),JSON.stringify(report.rows.map(r=>[r.case_id,r.error_codes])));
});

test('Provided Guidance는 Reference가 있는 패턴만: double-diamond, decision-tradeoffs@2',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const provided=listGuidance().filter(isProvided).map(p=>p.id+'@'+p.version).sort();
  assert.deepEqual(provided,['decision-tradeoffs@2','double-diamond@0.1']);
  for (const p of listGuidance().filter(isProvided)) assert.match(p.reference!.url,/^https:\/\//);
  assert.equal(latestGuidance('decision-tradeoffs')!.version,'2');
  assert.deepEqual(latestGuidance('decision-tradeoffs')!.stages.map(s=>s.location),['background','options','recommendation','review']);
  // A pattern cannot claim to be Provided Guidance without a Reference; internal is the default.
  assert.throws(()=>GuidancePatternSchema.parse({id:'x',version:'1',kind:'provided',source:'s',stages:[{location:'a',kind:'work',content:'c'}]}));
  assert.equal(GuidancePatternSchema.parse({id:'x',version:'1',source:'s',stages:[{location:'a',kind:'work',content:'c'}]}).kind,undefined);
});

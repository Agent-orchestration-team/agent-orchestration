// Rule-based content checks (agent-ai/src/generator/quality.ts). Precision first: no pinned live draft that passed
// human review may raise a warning, and each rule must fire on the real problem it was written for.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {loadGuidance} from '../src/guidance/load.js';
import {qualityWarnings} from 'agent-ai-execution/generator/quality.js';
import {DraftResponseSchema,GeneratorRequestSchema} from '../src/generator/schema.js';
import {validateDraft} from '../src/generator/validate.js';
import {SuiteSchema,evaluateSuite,summaryMarkdown} from '../src/evaluation/generator.js';

const fx=join(import.meta.dirname,'fixtures');
const load=(...p:string[])=>JSON.parse(readFileSync(join(fx,...p),'utf8'));
const cases=SuiteSchema.parse(JSON.parse(readFileSync(join(import.meta.dirname,'..','examples','generator','evaluation-cases.json'),'utf8')));
const manifest:{file:string;case:string}[]=load('live-generation','manifest.json');
const clear=GeneratorRequestSchema.parse(cases.find(c=>c.id==='clear')!.input);
const codes=(v:unknown,req=clear)=>qualityWarnings(DraftResponseSchema.parse(v),req).map(w=>w.code);
const base=()=>load('live-generation','clear-1.v0.1.7.json');
const node=(d:any,id:string)=>d.workflow.nodes.find((n:any)=>n.id===id);

// The 0.1.9 clear drafts labelled the user's criteria as assumed (the side effect fixed in 0.1.10): ASSUMED_USER_CRITERIA.
test('고정한 실제 응답 47개(기본 세트): 0.1.9 clear의 기준 오표기와 clear-5(0.1.10)의 합계 열 누락만 경고한다',()=>{
  const expected=(file:string)=>file==='clear-5.v0.1.10.json'?['TOTAL_FIELD_MISSING']:/^clear-\d\.v0\.1\.9\.json$/.test(file)?['ASSUMED_USER_CRITERIA']:[];
  for (const m of manifest) {
    const req=GeneratorRequestSchema.parse(cases.find(c=>c.id===m.case)!.input);
    assert.deepEqual(codes(load('live-generation',m.file),req),expected(m.file),m.file);
  }
});

// Human review of the 0.1.10 re-run: score_plans is told to compute the total and write '비교 불가' in it, but its table
// has no total column, and write_report is told to use totals it never receives.
test('TOTAL_FIELD_MISSING: 합계를 계산하라면서 출력 표에 합계 열이 없는 실제 응답(clear-5)',()=>{
  const d=load('live-generation','clear-5.v0.1.10.json');
  assert.deepEqual(qualityWarnings(DraftResponseSchema.parse(d),clear).map(w=>[w.code,w.node_id]),[['TOTAL_FIELD_MISSING','score_plans']]);
  for (const n of d.workflow.nodes) for (const p of [...n.input_ports,...n.output_ports]) if (p.name==='score_table') p.fields.push({name:'total',type:'text',required:true});
  assert.deepEqual(codes(d),[]);
});

test('ASSUMED_CRITERIA: 사용자가 기준을 주지 않았는데 비교 기준을 가정한 실제 응답(dd_interview)',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const f=load('live-quality','dd_interview.v0.1.7.json'), req=GeneratorRequestSchema.parse(f.request);
  const checked=validateDraft(f.response,req);
  assert.equal(checked.validation.passed,true);
  assert.deepEqual(checked.validation.warnings.filter(w=>w.code==='ASSUMED_CRITERIA').length,1);
  // Once the user names the criteria, the same draft is fine.
  assert.deepEqual(codes(f.response,GeneratorRequestSchema.parse({...f.request,confirmed_requirements:['해결안은 구현 부담과 효과로 비교']})),[]);
});

test('UNUSED_OUTPUT: 아무도 받지 않는 출력 포트',()=>{
  const d=base(); node(d,'score_plans').output_ports.push({name:'notes',type:'text',description:'메모',required:true,fields:[]});
  assert.deepEqual(codes(d),['UNUSED_OUTPUT']);
});

test('QUOTE_WITHOUT_SOURCE: 원문 인용을 요구하지만 원본도 인용 필드도 받지 않는 단계',()=>{
  const d=base(), w=node(d,'write_report');
  for (const p of w.input_ports) p.fields=p.fields.filter((f:any)=>!/quote/.test(f.name));
  for (const p of node(d,'score_plans').output_ports) p.fields=p.fields.filter((f:any)=>!/quote/.test(f.name));
  for (const p of node(d,'final_review').input_ports) p.fields=p.fields.filter((f:any)=>!/quote/.test(f.name));
  w.task.instructions=w.task.instructions.replace(/source_quote/g,'근거')+' 각 주장에 원문 인용을 붙인다.';
  assert.deepEqual(codes(d),['QUOTE_WITHOUT_SOURCE']);
});

// The gap human review found in dd_app_feedback (0.1.8, again in 0.1.10): develop is told to quote the source for each
// score but only receives the problem table, whose evidence_refs point at earlier quotes without carrying them.
test('QUOTE_WITHOUT_SOURCE: 참조 번호(evidence_refs)만 받고 원문 인용을 요구하는 실제 응답(dd_app_feedback develop)',()=>{
  for (const v of ['0.1.8','0.1.10']) {
    const f=load('live-patterns',`dd_app_feedback.v${v}.json`), req=GeneratorRequestSchema.parse(f.request);
    const w=qualityWarnings(DraftResponseSchema.parse(f.response),req);
    assert.deepEqual(w.map(x=>[x.code,x.node_id]),[['QUOTE_WITHOUT_SOURCE','develop']],v);
  }
  // A field that carries quoted text (evidence_quote) still counts as a source.
  const f=load('live-patterns','dd_app_feedback.v0.1.10.json'), req=GeneratorRequestSchema.parse(f.request);
  for (const n of f.response.workflow.nodes) for (const p of [...n.input_ports,...n.output_ports]) for (const x of p.fields) if (x.name==='evidence_refs') x.name='evidence_quotes';
  assert.deepEqual(qualityWarnings(DraftResponseSchema.parse(f.response),req).map(x=>x.code),[]);
});

test('INSTRUCTION_REFERS_UNSEEN: 연결되지 않은 포트를 작업 지시에서 언급',()=>{
  const d=base(); node(d,'write_report').task.instructions+=' 필요하면 plan_documents를 다시 확인한다.';
  assert.deepEqual(codes(d),['INSTRUCTION_REFERS_UNSEEN']);
});

test('SCORE_DIRECTION: 높을수록 어려운 기준을 뒤집지 않고 합계',()=>{
  const d=base();
  for (const n of d.workflow.nodes) if (n.task) {
    n.task.instructions=n.task.instructions.replace(/개발 난이도는 방향이 반대이므로[^.]*\.\s*/,'').replace(/\(6 - 개발 난이도\)/g,'개발 난이도').replace(/환산/g,'계산');
    n.task.completion_criteria=n.task.completion_criteria.filter((c:string)=>!/6에서 뺀|환산/.test(c));
    n.task.purpose=n.task.purpose.replace(/환산/g,'');
  }
  assert.deepEqual(codes(d),['SCORE_DIRECTION']);
});

test('평가 요약에 품질 경고 수와 내용을 따로 보여 준다',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const f=load('live-quality','dd_interview.v0.1.7.json');
  const suite=SuiteSchema.parse([{id:'dd_interview',input:f.request,expected_status:'draft',review:['검토']}]);
  const report=await evaluateSuite(suite,{mode:'demo'},()=>({model:'replay',mode:'demo',async generate(){return {value:structuredClone(f.response),usage:null,response_id:null};}}),new AbortController().signal,async()=>{});
  assert.equal(report.rows[0]!.automatic_passed,true);
  assert.deepEqual(report.rows[0]!.quality_warnings?.map(w=>w.code),['ASSUMED_CRITERIA']);
  const md=summaryMarkdown(report);
  assert.match(md,/규칙 기반 품질 경고: 1건 \(사례 1건\)/);
  assert.match(md,/## 품질 경고[\s\S]*ASSUMED_CRITERIA/);
});

test('0.1.8·0.1.9·0.1.10 패턴 평가의 실제 응답 14개: dd_interview는 가정한 기준, dd_app_feedback은 원본 없는 인용(0.1.8·0.1.10)과 기준 오표기(0.1.9)를 경고한다',async()=>{
  await loadGuidance(join(import.meta.dirname,'..','guidance'));
  const got:Record<string,string[]>={};
  for (const m of load('live-patterns','manifest.json') as {file:string;case:string}[]) {
    const f=load('live-patterns',m.file), req=GeneratorRequestSchema.parse(f.request);
    const checked=validateDraft(f.response,req);
    assert.equal(checked.validation.passed,true,m.file);
    got[m.file]=checked.validation.warnings.map(w=>w.code).filter(c=>c!=='SEMANTIC_REVIEW_REQUIRED');
  }
  assert.equal(Object.keys(got).length,14);
  const expected=(file:string)=>file.startsWith('dd_interview')?['ASSUMED_CRITERIA']
    :['dd_app_feedback.v0.1.8.json','dd_app_feedback.v0.1.10.json'].includes(file)?['QUOTE_WITHOUT_SOURCE']
    :file==='dd_app_feedback.v0.1.9.json'?['ASSUMED_USER_CRITERIA']:[];
  for (const [file,codes] of Object.entries(got)) assert.deepEqual(codes,expected(file),file);
});

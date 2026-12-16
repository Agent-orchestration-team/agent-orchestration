import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GeneratorRequestSchema} from '../src/generator/schema.js';
import {goalOf,prepareRun} from '../src/workflow/request.js';
import {currentAssumptions,materialDeclarations} from '../src/workflow/proposal.js';

const port=(name:string)=>({name,type:'text',description:`${name} 설명`,required:true,fields:[]});
const task=(kind:'work'|'final_review')=>({kind,purpose:'목적',instructions:'지시',completion_criteria:['기준'],
  rationale:{kind:'model_proposal',reference_id:null,location:null,reason:'제안'},prerequisites:[],required_tools:[],missing_capabilities:[],requirement_refs:[]});
// input(user_request, transcripts) → analyze → review → output
function record(){
  return {outcome:'draft',request:GeneratorRequestSchema.parse({request:'인터뷰를 분석해 요구사항 보고서를 써줘',execution_input_mode:'request'}),
    response:{schema_version:'0.1',status:'draft',intent:{goal:'g',requirements:[],assumptions:[],deliverable:'d'},questions:[],workflow:{name:'인터뷰 분석',
      nodes:[
        {id:'input',type:'input',name:'입력',input_ports:[],output_ports:[port('user_request'),port('transcripts')],task:null},
        {id:'analyze',type:'work_step',name:'분석',input_ports:[port('user_request'),port('transcripts')],output_ports:[port('report')],task:task('work')},
        {id:'review',type:'work_step',name:'검토',input_ports:[port('user_request'),port('transcripts'),port('report')],output_ports:[port('result')],task:task('final_review')},
        {id:'output',type:'output',name:'결과',input_ports:[port('result')],output_ports:[],task:null},
      ],
      edges:[
        {source_node:'input',source_port:'user_request',target_node:'analyze',target_port:'user_request'},
        {source_node:'input',source_port:'transcripts',target_node:'analyze',target_port:'transcripts'},
        {source_node:'input',source_port:'user_request',target_node:'review',target_port:'user_request'},
        {source_node:'input',source_port:'transcripts',target_node:'review',target_port:'transcripts'},
        {source_node:'analyze',source_port:'report',target_node:'review',target_port:'report'},
        {source_node:'review',source_port:'result',target_node:'output',target_port:'result'},
      ]}}};
}

test('요청 문장은 user_request로 가고, 나머지 필수 자료가 없으면 실행하지 않고 필요한 입력을 알려준다',()=>{
  const r=prepareRun(record(),{provider:'openai',values:{}});
  assert.equal(r.kind,'needs_input');
  assert.deepEqual(r.kind==='needs_input'&&r.needs,[{port:'transcripts',description:'transcripts 설명'}]);
});

test('자료가 있으면 변환하고 요청 문장은 목표로, 자료는 고정 입력으로 들어간다',()=>{
  const r=prepareRun(record(),{provider:'claude',model:'m',values:{transcripts:'인터뷰 원문'}});
  assert.equal(r.kind,'ready');
  if(r.kind!=='ready')return;
  assert.equal(r.conversion.goalPort,'user_request');
  assert.equal(r.remapped,null);
  const analyze=r.conversion.workflow.steps[0]!.workStep!;
  assert.deepEqual(analyze.bindings,[{port:'user_request',from:'goal'}]);
  assert.equal(analyze.inputs[0]!.value,'인터뷰 원문');
  assert.equal(analyze.model,'m');
});

test('자료가 제공된 실행에서는 계획의 "아직 첨부되지 않았다" 문장만 프롬프트에서 뺀다',()=>{
  const stale='첨부 자료 원문은 실행 시 제공되며, 아직 첨부되지 않았다. 자료에 없는 정보는 추정하지 않는다.';
  const rec=record();
  (rec.response.intent as {assumptions:string[]}).assumptions=[stale,'점수는 매기지 않는다.'];
  const r=prepareRun(rec,{provider:'openai',values:{transcripts:'인터뷰 원문'}});
  assert.equal(r.kind,'ready');
  if(r.kind!=='ready')return;
  for(const step of r.conversion.workflow.steps){
    const prompt=step.workStep!.prompt;
    assert.ok(!prompt.includes('아직 첨부되지 않았다')&&!prompt.includes('실행 시 제공'));
    assert.ok(prompt.includes('- 자료에 없는 정보는 추정하지 않는다.')&&prompt.includes('- 점수는 매기지 않는다.'));
  }
  // 자료가 없는 변환(계획만 볼 때)과, 그 문장만으로 된 가정은 다르게 다룬다.
  assert.deepEqual(currentAssumptions([stale],false),[stale]);
  assert.deepEqual(currentAssumptions(['원문은 아직 제공되지 않았다.'],true),[]);
});

test('입력 이름이 하나만 어긋나면 그 자료를 연결하고 알려준다. 여러 개가 어긋나면 오류',()=>{
  const r=prepareRun(record(),{provider:'openai',values:{interviews:'원문'}});
  assert.equal(r.kind,'ready');
  assert.deepEqual(r.kind==='ready'&&r.remapped,{from:'interviews',to:'transcripts'});
  assert.throws(()=>prepareRun(record(),{provider:'openai',values:{transcripts:'원문',extra:'x'}}),/계획에 없는 입력 이름입니다: extra/);
  assert.throws(()=>prepareRun(record(),{provider:'openai',values:{user_request:'x',transcripts:'원문'}}),/자동으로 들어갑니다/);
});

test('확인 질문 답변은 실행 목표에 함께 들어간다',()=>{
  const request=GeneratorRequestSchema.parse({request:'뭐 좀 만들어줘',clarifications:[{questions:['무엇을?'],answer:'보고서'}]});
  assert.equal(goalOf(request),'뭐 좀 만들어줘\n\n확인 질문 답변:\n- 무엇을? → 보고서');
});

const cwd=fileURLToPath(new URL('..',import.meta.url));
const cli=(args:string[],dir:string)=>spawnSync(process.execPath,['--import','tsx','src/workflow/request-cli.ts',...args],
  {cwd,encoding:'utf8',timeout:30000,env:{...process.env,AGENT_RUNTIME_DB:join(dir,'db.sqlite'),FACTCHAT_API_KEY:'',OPENAI_API_KEY:''}});

test('--demo는 API 없이 계획 생성부터 실행 완료까지 한 번에 간다',()=>{
  const dir=mkdtempSync(join(tmpdir(),'request-'));
  const r=cli(['--demo','--dir',join(dir,'gen')],dir);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/워크플로: Completed/);
  assert.match(r.stdout,/=== 최종 결과 \(review\.result\) ===/);
  const [id]=readdirSync(join(dir,'gen'));
  assert.equal(JSON.parse(readFileSync(join(dir,'gen',id!,'workflow.json'),'utf8')).steps.length,5);
});

test('--plan으로 저장된 계획을 다시 쓰고, 자료가 없으면 다음 명령을 안내하며 API를 부르지 않는다',()=>{
  const dir=mkdtempSync(join(tmpdir(),'request-'));
  const plan=join(dir,'record.json');writeFileSync(plan,JSON.stringify(record()));
  const missing=cli(['--plan',plan],dir);
  assert.equal(missing.status,0,missing.stderr);
  assert.match(missing.stdout,/- transcripts: transcripts 설명/);
  assert.match(missing.stdout,/--plan .*--file transcripts=자료\.txt/);
  const file=join(dir,'t.txt');writeFileSync(file,'인터뷰 원문');
  const planned=cli(['--plan',plan,'--file',`transcripts=${file}`,'--plan-only'],dir);
  assert.equal(planned.status,0,planned.stderr);
  assert.match(planned.stdout,/요청 문장 → user_request/);
  assert.match(planned.stdout,/실행하지 않았습니다/);
  assert.equal(JSON.parse(readFileSync(join(dir,'workflow.json'),'utf8')).steps.length,2);
});
test('직접 입력한 값과 파일 모두 생성기에 제공 자료로 알리고 내용은 보내지 않는다',()=>{
 const m=materialDeclarations([{port:'자료',name:'a.txt',length:1234,kind:'file'},{port:'기준',name:'기준 (직접 입력한 값)',length:7,kind:'value'}]);
 assert.deepEqual(m.map(x=>[x.id,x.availability]),[['material_1','provided'],['material_2','provided']]);
 assert.match(m[0]!.description,/텍스트 자료 \(1,234자\)/);assert.match(m[1]!.description,/직접 입력하는 텍스트 값 \(7자\)/);
 assert.ok(!JSON.stringify(m).includes('secret-value'));
});
test('한글 입력 이름도 생성기 자료 id 규칙(영문 소문자 식별자)에 맞게 바꾸고 이름은 설명에 남긴다',()=>{
 const m=materialDeclarations([{port:'자료',name:'a.txt',length:5,kind:'file'},{port:'기준',name:'b',length:3,kind:'value'},{port:'notes',name:'n',length:1,kind:'file'}]);
 assert.deepEqual(m.map(x=>x.id),['material_1','material_2','notes']);
 for(const x of m)assert.match(x.id,/^[a-z][a-z0-9_-]{0,63}$/);
 assert.match(m[0]!.description,/입력 이름 material_1 \(사용자가 부른 이름: 자료\)\./);assert.match(m[1]!.description,/입력 이름 material_2 \(사용자가 부른 이름: 기준\)\./);
});

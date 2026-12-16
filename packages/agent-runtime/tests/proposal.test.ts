import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import expected from '../examples/generator/expected-draft.json' with {type:'json'};
import {proposalToWorkflow} from '../src/workflow/proposal.js';
import {runWorkflow} from '../src/workflow/runner.js';
import {workflowExecutor} from '../src/workflow/executors.js';

const port=(name:string,type='text',fields:unknown[]=[])=>({name,type,description:name,required:true,fields});
const task=(kind:'work'|'final_review',extra:Record<string,unknown>={})=>({kind,purpose:'목적',instructions:'지시',completion_criteria:['기준'],
  rationale:{kind:'model_proposal',reference_id:null,location:null,reason:'제안'},prerequisites:[],required_tools:[],missing_capabilities:[],requirement_refs:[],...extra});
// input → (pros, cons) in parallel → merge → output
function diamond(overrides:{edges?:unknown[];pros?:Record<string,unknown>}={}) {
  return {schema_version:'0.1',status:'draft',intent:{goal:'g',requirements:[],assumptions:[],deliverable:'d'},questions:[],workflow:{name:'장단점 비교',
    nodes:[
      {id:'input',type:'input',name:'입력',input_ports:[],output_ports:[port('topic')],task:null},
      {id:'pros',type:'work_step',name:'장점',input_ports:[port('topic')],output_ports:[port('list','table')],task:task('work',overrides.pros)},
      {id:'cons',type:'work_step',name:'단점',input_ports:[port('topic')],output_ports:[port('score','object',[{name:'risk',type:'number',required:true}])],task:task('work')},
      {id:'merge',type:'work_step',name:'정리',input_ports:[port('pros'),port('cons')],output_ports:[port('report')],task:task('final_review')},
      {id:'output',type:'output',name:'결과',input_ports:[port('report')],output_ports:[],task:null},
    ],
    edges:overrides.edges ?? [
      {source_node:'input',source_port:'topic',target_node:'pros',target_port:'topic'},
      {source_node:'input',source_port:'topic',target_node:'cons',target_port:'topic'},
      {source_node:'pros',source_port:'list',target_node:'merge',target_port:'pros'},
      {source_node:'cons',source_port:'score',target_node:'merge',target_port:'cons'},
      {source_node:'merge',source_port:'report',target_node:'output',target_port:'report'},
    ]}};
}

test('생성기 예제 초안을 Runtime Workflow로 바꾸고 데모 실행이 끝까지 완료된다',async()=>{
  const r=proposalToWorkflow(expected,{provider:'openai',id:'proposal-demo',values:{requirements:'개발 난이도·사용자 가치·차별성'}});
  assert.deepEqual(r.workflow.steps.map(s=>s.id),['summarize','compare','recommend','write','review']);
  const first=r.workflow.steps[0]!.workStep!;
  assert.deepEqual(first.bindings,[{port:'data',from:'goal'}]);
  assert.deepEqual(first.inputs,[{port:'requirements',type:'text',source:{node:'input',port:'requirements'},value:'개발 난이도·사용자 가치·차별성'}]);
  assert.match(first.prompt,/^목적: /);
  assert.equal(r.workflow.steps.at(-1)!.agent,'reviewer');
  assert.deepEqual(r.outputs,[{node:'output',port:'report',stepId:'review',outputPort:'result'}]);
  const run=await runWorkflow(r.workflow,'기획안 A·B·C',workflowExecutor('demo',{}),undefined,{mode:'demo'});
  assert.equal(run.status,'Completed');
});

test('Fan-out·Fan-in DAG는 위상 순서로 배치하고 병렬 가능 묶음을 알려준다',async()=>{
  const r=proposalToWorkflow(diamond(),{provider:'gemini'});
  assert.deepEqual(r.levels,[['pros','cons'],['merge']]);
  assert.deepEqual(r.workflow.steps.map(s=>s.id),['pros','cons','merge']);
  const merge=r.workflow.steps[2]!.workStep!;
  assert.deepEqual(merge.bindings,[{port:'pros',from:'step',stepId:'pros',outputPort:'list'},{port:'cons',from:'step',stepId:'cons',outputPort:'score'}]);
  assert.deepEqual(r.workflow.steps[1]!.workStep!.outputs,[{name:'score',type:'structured',fields:[{name:'risk',type:'number'}]}]);
  assert.match(r.workflow.steps[0]!.workStep!.prompt,/list는 Markdown 표/);
  const run=await runWorkflow(r.workflow,'원격 근무',workflowExecutor('demo',{}),undefined,{mode:'demo'});
  assert.equal(run.status,'Completed');
});

test('뒤에 나열된 노드가 먼저 필요해도 의존성 순서로 정렬한다',()=>{
  const d=diamond();
  d.workflow.nodes=[d.workflow.nodes[0]!,d.workflow.nodes[3]!,d.workflow.nodes[1]!,d.workflow.nodes[2]!,d.workflow.nodes[4]!];
  assert.deepEqual(proposalToWorkflow(d,{provider:'openai'}).workflow.steps.map(s=>s.id),['pros','cons','merge']);
});

test('순환·누락 입력·미등록 도구·질문 상태는 변환하지 않는다',()=>{
  const cyc=diamond({edges:[
    {source_node:'input',source_port:'topic',target_node:'pros',target_port:'topic'},
    {source_node:'merge',source_port:'report',target_node:'cons',target_port:'topic'},
    {source_node:'pros',source_port:'list',target_node:'merge',target_port:'pros'},
    {source_node:'cons',source_port:'score',target_node:'merge',target_port:'cons'},
  ]});
  assert.throws(()=>proposalToWorkflow(cyc,{provider:'openai'}),/순환/);
  assert.throws(()=>proposalToWorkflow(expected,{provider:'openai'}),/requirements/);
  assert.throws(()=>proposalToWorkflow(diamond({pros:{required_tools:['browser']}}),{provider:'openai'}),/등록되지 않은 도구/);
  assert.throws(()=>proposalToWorkflow({...diamond(),status:'needs_clarification',workflow:null,questions:['?']},{provider:'openai'}),/질문 상태/);
  const tool=proposalToWorkflow(diamond({pros:{required_tools:['web_search']}}),{provider:'openai'});
  assert.deepEqual([tool.workflow.steps[0]!.workStep!.execution,tool.workflow.steps[0]!.workStep!.tools],['Agent',['web_search']]);
});

test('등록된 패턴 단계를 근거로 둔 노드는 workStep.guidance로 연결한다',()=>{
  const d=diamond({pros:{rationale:{kind:'reference_adapted',reference_id:'decision-tradeoffs@1',location:'compare',reason:'패턴'}}});
  assert.deepEqual(proposalToWorkflow(d,{provider:'openai'}).workflow.steps[0]!.workStep!.guidance,{id:'decision-tradeoffs',version:'1',stage:'compare'});
});

test('CLI는 생성기 기록을 읽어 새 파일에만 쓴다',()=>{
  const dir=mkdtempSync(join(tmpdir(),'plan-'));
  const plan=join(dir,'record.json'),out=join(dir,'wf.json');
  writeFileSync(plan,JSON.stringify({outcome:'draft',request:{request:'r'},response:diamond()}));
  const cwd=fileURLToPath(new URL('../',import.meta.url));
  const run=()=>spawnSync(process.execPath,['--import','tsx','src/workflow/proposal-cli.ts','--plan',plan,'--out',out],{cwd,encoding:'utf8',timeout:15000});
  const first=run();
  assert.equal(first.status,0,first.stderr);
  assert.match(first.stderr,/\[pros, cons\] → \[merge\]/);
  assert.equal(JSON.parse(readFileSync(out,'utf8')).steps.length,3);
  assert.notEqual(run().status,0);
});

test('--value로 준 포트는 목표보다 우선하고, 목표는 남은 포트로 간다',()=>{
  // Regression: the first input port used to take the goal even when a value was given for it.
  const both=proposalToWorkflow(expected,{provider:'claude',values:{proposals:'A안 본문',requirements:'조건'}});
  const first=both.workflow.steps[0]!.workStep!;
  assert.deepEqual(first.bindings,[]);
  assert.deepEqual(first.inputs.map(i=>[i.port,i.value]),[['data','A안 본문'],['requirements','조건']]);
  assert.equal(both.goalPort,null);
  const one=proposalToWorkflow(expected,{provider:'claude',values:{proposals:'A안 본문'}});
  assert.equal(one.goalPort,'requirements');
  assert.deepEqual(one.workflow.steps[0]!.workStep!.bindings,[{port:'requirements',from:'goal'}]);
  assert.throws(()=>proposalToWorkflow(expected,{provider:'claude',goalPort:'proposals',values:{proposals:'x'}}),/동시에 지정/);
});

test('모든 단계 지시에 전체 목표·가정·다른 조건과 표 열 이름이 들어간다',()=>{
  // PoC finding: a later step lost "higher difficulty = harder" and a table came back with different columns.
  const draft=structuredClone(expected) as any;
  draft.intent={...draft.intent,goal:'세 안 비교',assumptions:['난이도는 높을수록 어렵다'],requirements:['조건1','조건2']};
  const node=draft.workflow.nodes.find((n:any)=>n.id==='compare');
  node.task.requirement_refs=['조건1'];
  node.output_ports[0]={...node.output_ports[0],type:'table',fields:[{name:'plan_id',type:'text',required:true},{name:'score',type:'number',required:true}]};
  const next=draft.workflow.nodes.find((n:any)=>draft.workflow.edges.some((e:any)=>e.source_node==='compare'&&e.target_node===n.id&&n.type==='work_step'));
  const edge=draft.workflow.edges.find((e:any)=>e.source_node==='compare'&&e.target_node===next.id);
  const inPort=next.input_ports.find((p:any)=>p.name===edge.target_port); Object.assign(inPort,{type:'table',fields:node.output_ports[0].fields});
  const r=proposalToWorkflow(draft,{provider:'claude',values:{requirements:'x'}});
  const prompt=(id:string)=>r.workflow.steps.find(s=>s.id===id)!.workStep!.prompt;
  for (const s of r.workflow.steps) { assert.match(s.workStep!.prompt,/작업 전체 목표: 세 안 비교/); assert.match(s.workStep!.prompt,/- 난이도는 높을수록 어렵다/); }
  assert.match(prompt('compare'),/다른 사용자 조건[^]*- 조건2/);
  assert.doesNotMatch(prompt('compare'),/다른 사용자 조건[^]*- 조건1/);
  assert.match(prompt('compare'),/열은 이 순서와 이름 그대로 쓰세요: plan_id\(텍스트\), score\(숫자\)/);
  assert.match(prompt('compare'),/서로 다른 대상을 한 행으로 합치지도 마세요\(첫 열 plan_id 값이 이름·ID처럼 대상마다 다르면 값 하나당 한 행입니다\)/);
  assert.doesNotMatch(prompt('compare'),/값 하나당 한 행만 쓰고/);
  assert.match(prompt(next.id),/입력 [a-z_]+는 열이 plan_id\(텍스트\), score\(숫자\)인 Markdown 표입니다/);
});

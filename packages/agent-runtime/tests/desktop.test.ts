import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {desktopTask,desktopDemoProvider} from '../src/task/desktop.js';

test('desktop demo persists plan, waits for explicit run, then saves final answer',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  const plan=await desktopTask({action:'plan',request:'개념을 설명해줘',mode:'demo'},{root,env:{}});
  assert.equal(plan.status,'draft');assert.equal(plan.mode,'demo');assert.ok(plan.markdown);assert.deepEqual(plan.inputs,[]);
  await assert.rejects(readFile(join(root,plan.taskId,'answer.md')));
  const result=await desktopTask({action:'run',taskId:plan.taskId,inputs:{}},{root,env:{}});
  assert.equal(JSON.parse(await readFile(result.recordPath,'utf8')).id,result.runId);
  assert.equal(result.artifacts.length,1);
  assert.equal(result.artifacts[0].name,'answer.md');
  assert.equal(result.artifacts[0].path,join(root,plan.taskId,'runs',result.runId,'answer.md'));
  assert.equal(await readFile(result.artifacts[0].path,'utf8'),result.markdown);
  assert.equal(result.status,'completed');assert.match(result.markdown,/고정 응답/);
  assert.equal(JSON.parse(await readFile(result.recordPath,'utf8')).status,'completed');
  await assert.rejects(desktopTask({action:'run',taskId:plan.taskId,inputs:{user_request:'덮어쓰기'}},{root,env:{}}));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('desktop rejects arbitrary paths and never executes a clarification response',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  await assert.rejects(desktopTask({action:'run',taskId:'../../.env',inputs:{}},{root,env:{}}));
  const provider=desktopDemoProvider();
  const plan=await desktopTask({action:'plan',request:'요청',mode:'demo'},{root,env:{},provider:{...provider,async generate(){
   return {value:{schema_version:'0.1',status:'needs_clarification',intent:{goal:'',requirements:[],assumptions:[],deliverable:''},questions:['어떤 결과물이 필요한가요?'],workflow:null},usage:null,response_id:null};
  }}});
  assert.equal(plan.status,'needs_clarification');
  await assert.rejects(desktopTask({action:'run',taskId:plan.taskId,inputs:{}},{root,env:{}}));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('missing required material returns readiness failure before model execution',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  const fixture=desktopDemoProvider();
  const plan=await desktopTask({action:'plan',request:'자료를 설명해줘',mode:'demo'},{root,env:{},provider:{...fixture,async generate(call){
   const r=await fixture.generate(call);const v=r.value as any;
   v.workflow.nodes.find((n:any)=>n.type==='input').output_ports.push({name:'source',type:'text',description:'원문',required:true,fields:[]});
   const review=v.workflow.nodes.find((n:any)=>n.task?.kind==='final_review');
   review.input_ports.push({name:'source2',type:'text',description:'원문',required:true,fields:[]});
   v.workflow.edges.push({source_node:'input',source_port:'source',target_node:review.id,target_port:'source2'});
   return r;
  }}});
  assert.equal(plan.status,'draft');assert.equal(plan.inputs[0].name,'source');assert.equal(plan.inputs[0].type,'text');assert.deepEqual(plan.blockers,[]);
  const result=await desktopTask({action:'run',taskId:plan.taskId,inputs:{}},{root,env:{}});
  assert.equal(result.error,'MISSING_INPUT');assert.equal(result.markdown,'');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('demo run ignores WORKFLOW_PROVIDER, live run rejects it before saving a run record',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  const bad={WORKFLOW_PROVIDER:'OpenAI-typo',WORKFLOW_MODEL:'  m  '};
  const plan=await desktopTask({action:'plan',request:'개념을 설명해줘',mode:'demo'},{root,env:bad});
  const result=await desktopTask({action:'run',taskId:plan.taskId,inputs:{}},{root,env:bad});
  assert.equal(result.status,'completed');assert.equal(result.error,null);
  const live=await desktopTask({action:'plan',request:'개념을 설명해줘',mode:'live'},{root,env:{},provider:desktopDemoProvider()});
  assert.equal(live.status,'draft');
  await assert.rejects(desktopTask({action:'run',taskId:live.taskId,inputs:{}},{root,env:bad}),/공급자/);
  await assert.rejects(readdir(join(root,live.taskId,'runs')));
 }finally{await rm(root,{recursive:true,force:true});}
});
test('live run trims WORKFLOW_PROVIDER before choosing the provider',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  const live=await desktopTask({action:'plan',request:'개념을 설명해줘',mode:'live'},{root,env:{},provider:desktopDemoProvider()});
  // A trimmed provider passes the check; the run then fails at the missing model key, inside a saved run.
  const result=await desktopTask({action:'run',taskId:live.taskId,inputs:{}},{root,env:{WORKFLOW_PROVIDER:' openai '}});
  assert.equal(result.status,'failed');assert.equal(result.error,'MODEL_CONFIG_ERROR');assert.ok(result.runId);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('12,001자와 20,000자 요청도 계획을 만들고 Demo 실행이 CONTEXT_LIMIT 없이 끝난다',async()=>{
 const root=await mkdtemp(join(tmpdir(),'desktop-task-'));
 try{
  const over=await desktopTask({action:'plan',request:'가'.repeat(12001),mode:'demo'},{root,env:{}});
  assert.equal(over.status,'draft');assert.equal(over.error,null);
  const request=('요청 문단입니다.\n'.repeat(2000)).slice(0,20000);
  assert.equal(request.length,20000);
  const plan=await desktopTask({action:'plan',request,mode:'demo'},{root,env:{}});
  assert.equal(plan.status,'draft');assert.equal(plan.error,null);
  const result=await desktopTask({action:'run',taskId:plan.taskId,inputs:{}},{root,env:{}});
  assert.equal(result.error,null);assert.equal(result.status,'completed');
  await assert.rejects(desktopTask({action:'plan',request:'가'.repeat(20001),mode:'demo'},{root,env:{}}));
 }finally{await rm(root,{recursive:true,force:true});}
});

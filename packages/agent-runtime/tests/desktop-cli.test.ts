import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../',import.meta.url));
// Start from a clean environment so local .env values or shell keys never leak into the child.
const base=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(AI_BACKEND|WORKFLOW_|FACTCHAT_|OPENAI_|GEMINI_|CLAUDE_)/.test(k)));
function cli(input:string,env:Record<string,string>,root:string){
 const r=spawnSync(process.execPath,['--import','tsx','src/task/desktop-cli.ts'],{cwd,input,encoding:'utf8',timeout:20000,env:{...base,...env,AGENT_DESKTOP_TASKS_DIR:root}});
 return {status:r.status,reply:JSON.parse(r.stdout),stderr:r.stderr};
}
async function inRoot(fn:(root:string)=>Promise<void>){
 const root=await mkdtemp(join(tmpdir(),'desktop-cli-'));
 try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}
}
const livePlan=JSON.stringify({action:'plan',request:'개념을 설명해줘',mode:'live'});

test('desktop-cli: live plan without an API key returns CONFIG_INVALID and saves nothing',()=>inRoot(async root=>{
 const r=cli(livePlan,{},root);
 assert.equal(r.status,1,r.stderr);
 assert.equal(r.reply.status,'failed');assert.equal(r.reply.error,'CONFIG_INVALID');assert.equal(typeof r.reply.message,'string');
 assert.deepEqual(await readdir(root),[]);
}));
// Direct Gemini planning is supported since runtime 0.58, so a wrong setting stands in for the unsupported provider.
test('desktop-cli: a generator settings error returns its CONFIG code without leaking the key',()=>inRoot(async root=>{
 const r=cli(livePlan,{AI_BACKEND:'direct',WORKFLOW_PROVIDER:'gemini',WORKFLOW_SCHEMA_MODE:'bogus',GEMINI_API_KEY:'private-gemini-key',GEMINI_MODEL:'test-gemini'},root);
 assert.equal(r.status,1,r.stderr);assert.equal(r.reply.error,'CONFIG_INVALID');
 assert.ok(!JSON.stringify(r.reply).includes('private-gemini-key'));
}));
test('desktop-cli: other failures stay RUNTIME_ERROR',()=>inRoot(async root=>{
 const r=cli('{"action":"plan"}',{},root);
 assert.equal(r.status,1,r.stderr);assert.equal(r.reply.error,'RUNTIME_ERROR');
}));

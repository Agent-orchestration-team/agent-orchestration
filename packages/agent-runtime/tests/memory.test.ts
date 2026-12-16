import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Memory} from 'agent-ai-execution';
import {SqliteMemoryBackend} from '../src/memory/sqlite-store.js';

test('SQLite 메모리는 다시 열어도 항목과 상태를 유지한다',()=>{
  const path=join(mkdtempSync(join(tmpdir(),'memory-')),'m.sqlite');
  const first=new SqliteMemoryBackend(path);
  const m=new Memory(first);
  m.add({id:'a',kind:'inference',text:'오프라인 요구',source:{type:'run',runId:'r',stepId:'s'},confidence:'low'});
  m.confirm('a');first.close();
  const again=new SqliteMemoryBackend(path);
  assert.equal(new Memory(again).get('a')!.kind,'fact');
  again.close();
});

const cwd=fileURLToPath(new URL('..',import.meta.url));
const run=(script:string,args:string[],db:string)=>spawnSync(process.execPath,['--import','tsx',script,...args],
  {cwd,encoding:'utf8',timeout:30000,env:{...process.env,AGENT_RUNTIME_DB:db,AGENT_MEMORY_DB:'',FACTCHAT_API_KEY:'',OPENAI_API_KEY:''}});

test('memory CLI: 저장·검색·확인, 그리고 완료된 실행 결과를 추론으로 가져온다',()=>{
  const dir=mkdtempSync(join(tmpdir(),'memory-')),db=join(dir,'db.sqlite');
  const cli=(...a:string[])=>run('src/memory/cli.ts',a,db);
  let r=cli('add','--kind','fact','--text','발표일은 12월 18일','--tag','일정','--id','deadline');
  assert.equal(r.status,0,r.stderr);
  r=cli('add','--kind','inference','--text','일정이 빠듯하다','--basis','deadline','--confidence','medium','--id','tight');
  assert.equal(r.status,0,r.stderr);
  r=cli('search','--text','일정');
  assert.match(r.stdout,/\[확정 사실\] deadline #일정[\s\S]*\[추론 medium\] tight/);
  r=cli('add','--kind','inference','--text','근거 없음','--confidence','low');
  assert.equal(r.status,1);assert.match(r.stderr,/근거 항목/);
  const demo=run('src/workflow/request-cli.ts',['--demo','--dir',join(dir,'gen')],db);
  assert.equal(demo.status,0,demo.stderr);
  const runId=demo.stdout.match(/실행 ID: ([0-9a-f-]+)/)![1]!;
  r=cli('from-run',runId);
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/추론 5개를 가져왔습니다/);
  assert.match(cli('from-run',runId).stdout,/추론 0개를 가져왔습니다. 건너뜀 5개/);
  const id=r.stdout.match(/\[추론 medium\] (run-[a-z0-9-]+-review-result)/)![1]!;
  r=cli('confirm',id);
  assert.match(r.stdout,/확정 사실로 바꿨습니다/);
  assert.match(cli('search','--kind','fact','--tag','review').stdout,new RegExp(`\\[확정 사실\\] ${id}`));
});

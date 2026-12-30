import {ExecutionSaveError} from '../execution/store.js';
import {GenerationError} from '../generator/provider.js';
import {redactSecrets} from '../execution/report.js';
import {desktopTask} from './desktop.js';
import {PlanUnreadableError} from './saved-plan.js';
// The screen explains these settings errors by code; any other failure stays RUNTIME_ERROR.
const CONFIG_ERRORS=new Set(['CONFIG_MISSING','CONFIG_INVALID','CONFIG_UNSUPPORTED']);
function failure(error:unknown){
 if(error instanceof ExecutionSaveError)return {status:'failed',error:'SAVE_ERROR',message:'실행 기록을 저장할 수 없습니다. 디스크 공간과 쓰기 권한을 확인하세요.'};
 if(error instanceof GenerationError&&CONFIG_ERRORS.has(error.code))return {status:'failed',error:error.code,message:redactSecrets(error.message,process.env)};
 if(error instanceof PlanUnreadableError)return {status:'failed',taskId:error.taskId,error:'PLAN_UNREADABLE',message:error.message};
 return {status:'failed',error:'RUNTIME_ERROR',message:'API 설정·모델 ID·입력 자료를 확인하세요. agent-runtime에서 npm run doctor로 설정을 검사할 수 있습니다.'};
}
// One request per child process. stdout is reserved for one JSON response.
// Exit only after the timeout response has been flushed to the pipe.
const watchdog=setTimeout(()=>{process.stdout.write(JSON.stringify({status:'failed',error:'RUNTIME_TIMEOUT'}),()=>process.exit(1));},330000);
try {
 process.stdin.setEncoding('utf8');
 let input='';
 for await(const chunk of process.stdin){input+=chunk.toString();if(Buffer.byteLength(input)>1_000_000)throw Error('REQUEST_LIMIT');}
 // The desktop app passes its OS app data folder; the CLI alone keeps the package-local default.
 const root=process.env.AGENT_DESKTOP_TASKS_DIR?.trim();
 const result=await desktopTask(JSON.parse(input),root?{root}:{});
 process.stdout.write(JSON.stringify(result));
}catch(error){
 process.stdout.write(JSON.stringify(failure(error)));
 process.exitCode=1;
}finally{clearTimeout(watchdog);}

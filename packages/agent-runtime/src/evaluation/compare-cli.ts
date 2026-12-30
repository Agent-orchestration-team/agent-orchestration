import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { compareReports, comparisonMarkdown, ComparisonError } from './compare.js';
import { points } from './content.js';
import { compareResults, isResultReport, resultComparisonMarkdown } from './result-compare.js';
import { readJson } from './saved.js';
import { atomicWrite } from '../execution/store.js';
import { redactSecrets } from '../execution/report.js';
async function main(){
 const {values:v}=parseArgs({options:{before:{type:'string'},after:{type:'string'},help:{type:'boolean'}},strict:true});
 if(v.help){console.log('npm.cmd run compare:generation -- --before 이전/report.json --after 이후/report.json\n결과물 평가는 compare:results에 같은 옵션을 씁니다. 요청, 자료, 채점 기준이 같아야 비교합니다. 계획은 달라도 되며, 다르면 요청마다 평균을 내서 비교하고 계획이 다르다고 표시합니다.\nAPI를 호출하지 않습니다. 같은 채점 버전·동일 기준·완료된 평가만 비교합니다. 구조 보정 한도가 다르면 결과에 조건이 다르다고 표시합니다.\n내용 점수는 두 평가의 채점 모델과 채점 기준이 같을 때만 비교합니다.');return;}
 if(!v.before||!v.after)throw new Error('ARGS');
 const [before,after]=await Promise.all([readJson(v.before),readJson(v.after)]);
 const dir=resolve('.local/comparisons',randomUUID());
 if(isResultReport(before)||isResultReport(after)){
  const result=compareResults(before,after),{all}=result;
  await atomicWrite(resolve(dir,'comparison.json'),redactSecrets(JSON.stringify(result,null,2),process.env));
  await atomicWrite(resolve(dir,'comparison.md'),redactSecrets(resultComparisonMarkdown(result),process.env));
  if(result.plans_differ.length)console.log(`계획이 다릅니다: ${result.plans_differ.join(', ')}. 요청마다 평균을 내서 비교합니다.`);
  console.log(`결과물 점수: ${points(all.before.mean)} → ${points(all.after.mean)} / 양쪽 다 채점한 ${result.plans_differ.length?'요청':'실행'} ${all.both}개의 변화 ${all.delta===null?'없음':(all.delta*100).toFixed(1)} / 완료 ${all.before.completed} → ${all.after.completed}, 채점 ${all.before.scored} → ${all.after.scored} (고른 실행 ${all.before.runs})\n결과: ${resolve(dir,'comparison.md')}`);
  return;
 }
 const result=compareReports(before,after);
 await atomicWrite(resolve(dir,'comparison.json'),redactSecrets(JSON.stringify(result,null,2),process.env));
 await atomicWrite(resolve(dir,'comparison.md'),redactSecrets(comparisonMarkdown(result),process.env));
 if(result.conditions.differ)console.log(`조건이 다릅니다: 구조 보정 최대 ${result.conditions.before.max_repairs}회 → ${result.conditions.after.max_repairs}회`);
 console.log(`개선 ${result.improved}건 / 악화 ${result.regressed}건 / 자동 통과율 변화 ${result.delta_percentage_points.toFixed(1)}%p\n결과: ${resolve(dir,'comparison.md')}`);
 if(result.content)console.log(`내용 점수(채점한 것만): ${points(result.content.all.before.mean_scored)} → ${points(result.content.all.after.mean_scored)} / 실패를 0점으로: ${points(result.content.all.before.mean_with_failures)} → ${points(result.content.all.after.mean_with_failures)}`);
 if(result.regressed)process.exitCode=1;
}
main().catch(e=>{console.error(e instanceof ComparisonError?e.message:'비교 옵션·입력 파일·저장 권한을 확인하세요. npm.cmd run compare:generation -- --help');process.exitCode=1;});

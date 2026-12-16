import {jsonFile} from './json-file.js';
import {CitationOptionError,citationFlags,citationOptions} from './citation-cli-options.js';
import { parseArgs } from 'node:util';
import {PassageFileError,passageOptions} from './passage-cli.js';
import { verifyWorkStepCitations,inspectWorkStepContext,executeWorkStep } from './execute.js';
import type { Transport } from '../providers/http.js';
import { printArgError } from '../cli-args.js';

const example = new URL('../../examples/step/text-stats.json',import.meta.url);
// Scripted provider replies, with the actual registered tool and normal step executor.
const demoTransport:Transport = async (_url,init) => {
  const body = JSON.parse(String(init?.body));
  const last = body.messages.at(-1);
  if (last.role === 'user') {
    const value = JSON.parse(last.content).inputs[0].value;
    return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,
      tool_calls:[{id:'demo-call',type:'function',function:{name:'text_stats',arguments:JSON.stringify({text:value})}}]}}]});
  }
  const {characters,words} = JSON.parse(last.content).data;
  return Response.json({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify({stats:{characters,words}})}}]});
};

async function main() {
  const {values} = parseArgs({options:{...citationFlags,'verify-citations':{type:'string'},passages:{type:'string'},'inspect-context':{type:'boolean'},'cite-input':{type:'string',multiple:true},input:{type:'string'},demo:{type:'boolean'},'allow-text-stats':{type:'boolean'},help:{type:'boolean'}}});
  if (values.help) {
    console.log('npm run step:demo\nnpm run step -- --input examples/step/text-stats.json --allow-text-stats\nnpm run step -- --input examples/step/citation.json --cite-input notes [--passages examples/step/passages.json] [--inspect-context | --verify-citations result.json] [--repair-citations] [--require-citation 출력포트=입력포트] [--max-model-calls 횟수]');
    return;
  }
  const citationSettings=citationOptions(values);
  if ((values.demo && (Object.keys(citationSettings).length || values['cite-input'] || values.passages || values['inspect-context'] || values['verify-citations']!==undefined)) || Boolean(values.demo) === (values.input !== undefined)) throw new Error('데모 또는 --input 파일 하나를 선택하세요.');
  const path = values.demo ? example : values.input!;
  if (values['verify-citations']!==undefined && values['inspect-context']) throw new Error('ARGS');
  const input=await jsonFile(path,values.passages ? 2_000_000 : 128_000);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT',cancel);
  try {
    if (values.demo) console.error('[DEMO] 모의 공급자와 실제 text_stats 도구를 사용합니다.');
    const options = {...citationSettings,...await passageOptions(values.passages),signal:controller.signal,
      ...(values['cite-input'] && {citeInputs:values['cite-input']})};
    let result;
    if (values['verify-citations']!==undefined) {
      result=verifyWorkStepCitations(input,await jsonFile(values['verify-citations']),options);
    } else if (values['inspect-context']) {
      result=inspectWorkStepContext(input,options);
    } else {
      result=await executeWorkStep(input,{
        ...options,allowedTools:values.demo || values['allow-text-stats'] ? ['text_stats'] : [],
        ...(values.demo && {env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'demo',OPENAI_MODEL:'demo-fixture'},transport:demoTransport}),
      });
    }
    console.log(JSON.stringify(result,null,2));
    if (result.status !== 'completed' && result.status !== 'ready' && result.status !== 'verified') process.exitCode = result.status === 'cancelled' ? 130 : 1;
  } finally { process.removeListener('SIGINT',cancel); }
}
main().catch((error: unknown) => { if (printArgError(error)) return; console.error(error instanceof PassageFileError || error instanceof CitationOptionError ? error.message : '요청 파일·크기·JSON·옵션을 확인하세요. npm run step -- --help');process.exitCode=1;});

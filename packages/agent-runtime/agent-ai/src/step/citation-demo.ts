import {readFile} from 'node:fs/promises';
import {executeWorkStep} from './execute.js';

const example = new URL('../../examples/step/citation.json',import.meta.url);
const input:unknown = JSON.parse(await readFile(example,'utf8'));
async function trial(quote:string) {
  return executeWorkStep(input,{
    env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'demo',OPENAI_MODEL:'fixture'},
    citeInputs:['notes'],
    transport:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({
      result:{summary:quote},citations:[{inputPort:'notes',outputPort:'summary',quote}],
    })}}]}),
  });
}
const original = await trial('A안의 처리 시간은 12분이다.');
const altered = await trial('A안의 처리 시간은 21분이다.');
console.log(JSON.stringify({original,altered},null,2));
if (original.status!=='completed' || altered.status!=='failed' || altered.error.code!=='INVALID_CITATION') process.exitCode=1;

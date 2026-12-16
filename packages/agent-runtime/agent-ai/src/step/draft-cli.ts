import {jsonFile} from './json-file.js';
import {CitationOptionError,citationFlags,citationOptions} from './citation-cli-options.js';
import {parseArgs} from 'node:util';
import {DEMO_REQUEST,demoProvider} from '../generator/demo.js';
import {generateWorkflow} from '../generator/generate.js';
import {revisionDemo} from './revision-demo.js';
import {PassageFileError,passageOptions} from './passage-cli.js';
import {verifyDraftStepCitations,inspectDraftStepContext,executeDraftStep,reviseDraftStep} from './draft.js';
import type {Transport} from '../providers/http.js';
import { printArgError } from '../cli-args.js';

async function main() {
  const {values:v} = parseArgs({options:{...citationFlags,'verify-citations':{type:'string'},
    passages:{type:'string'},'inspect-context':{type:'boolean'},'cite-input':{type:'string',multiple:true},record:{type:'string'},node:{type:'string'},sources:{type:'string'},
    feedback:{type:'string'},'revision-demo':{type:'boolean'},demo:{type:'boolean'},help:{type:'boolean'},'allow-text-stats':{type:'boolean'},
  }});
  if (v.help) {
    console.log('npm run draft-step:demo\nnpm run draft-step -- --record record.json --node summarize --sources sources.json [--allow-text-stats] [--cite-input 입력포트] [--passages selection.json] [--inspect-context | --verify-citations result.json] [--repair-citations] [--require-citation 출력포트=입력포트] [--max-model-calls 횟수]\nnpm run revision:demo\nnpm run draft-step -- --record record.json --sources sources.json --feedback review.json [--cite-input 작성단계입력포트] [--passages selection.json] [--repair-citations] [--require-citation 출력포트=입력포트] [--max-model-calls 횟수]');
    return;
  }
  const citationSettings=citationOptions(v);
  const demo = v.demo || v['revision-demo'];
  if (demo) {
    if (Object.keys(citationSettings).length || v.demo && v['revision-demo'] || v.record || v.node || v.sources || v.feedback || v['cite-input'] || v['allow-text-stats'] || v.passages || v['inspect-context'] || v['verify-citations']!==undefined) throw new Error('ARGS');
  } else if (!v.record || !v.sources || Boolean(v.node) === Boolean(v.feedback) || (v.feedback && v['inspect-context'])) throw new Error('ARGS');
  if (v['verify-citations']!==undefined && (v.feedback || v['inspect-context'])) throw new Error('ARGS');
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  process.once('SIGINT',stop);
  try {
    if (v['revision-demo']) {
      console.error('[DEMO] 고정 응답으로 검토 → 수정 → 재검토를 실행합니다.');
      const report = await revisionDemo(cancel.signal);
      console.log(JSON.stringify(report,null,2));
      if (!report.ok) process.exitCode = cancel.signal.aborted ? 130 : 1;
      return;
    }
    let record:unknown, sources:unknown;
    if (v.demo) {
      console.error('[DEMO] 고정 응답으로 생성한 계획에서 summarize 한 단계만 실행합니다.');
      record = await generateWorkflow(DEMO_REQUEST,demoProvider('valid'),{},cancel.signal);
      sources = await jsonFile(new URL('../../examples/step/draft-sources.json',import.meta.url));
    } else {
      [record,sources] = await Promise.all([jsonFile(v.record!),jsonFile(v.sources!)]);
    }
    const transport:Transport = async (_url,init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      const {inputs} = JSON.parse(messages.at(-1).content);
      const source = inputs.find((input:{port:string}) => input.port === 'data');
      const answer = {outputs:{result:'[고정 응답] 전달된 기획안 원문\n' + source.value},verdict:null,issues:[]};
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]});
    };
    const deps = {
      ...citationSettings,...await passageOptions(v.passages),signal:cancel.signal,...(v['cite-input'] && {citeInputs:v['cite-input']}),allowedTools:v['allow-text-stats'] ? ['text_stats'] as const : [],
      ...(v.demo && {env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'demo',OPENAI_MODEL:'demo-fixture'},transport}),
    };
    let result;
    if (v['verify-citations']!==undefined) {
      result=verifyDraftStepCitations(record,v.node!,sources,await jsonFile(v['verify-citations']),deps);
    } else if (v['inspect-context']) {
      result=inspectDraftStepContext(record,v.node!,sources,deps);
    } else if (v.feedback) {
      result=await reviseDraftStep(record,sources,await jsonFile(v.feedback),deps);
    } else {
      result=await executeDraftStep(record,v.demo ? 'summarize' : v.node!,sources,deps);
    }
    console.log(JSON.stringify(result,null,2));
    if (result.status !== 'completed' && result.status !== 'revised' && result.status !== 'ready' && result.status !== 'verified') process.exitCode = result.status === 'cancelled' ? 130 : result.status === 'needs_review' ? 2 : 1;
  } finally { process.removeListener('SIGINT',stop); }
}
main().catch((error: unknown) => { if (printArgError(error)) return; 
  console.error(error instanceof PassageFileError || error instanceof CitationOptionError ? error.message : '옵션·JSON 파일·파일 크기(2 MB 이하)를 확인하세요. npm run draft-step -- --help');
  process.exitCode = 1;
});

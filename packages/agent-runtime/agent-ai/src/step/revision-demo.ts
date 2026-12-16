import {DEMO_REQUEST,demoProvider} from '../generator/demo.js';
import {generateWorkflow} from '../generator/generate.js';
import type {Transport} from '../providers/http.js';
import {executeDraftStep,reviseDraftStep} from './draft.js';

export async function revisionDemo(signal:AbortSignal) {
  const record = await generateWorkflow(DEMO_REQUEST,demoProvider('valid'),{},signal);
  const sources = {
    input:{proposals:'A: 예약 시각 충돌 검사. B: 일정 조율. C: 학습 자료 검색.',requirements:'추천의 근거와 자료의 한계를 설명한다.'},
    compare:{result:'세 안의 기능만 확인됐다. 사용자 가치와 개발 난이도를 비교할 자료가 없다.'},
    recommend:{result:'비교 근거가 부족해 추천을 유보한다.'},
    write:{result:'A안을 추천한다.'},
  };
  const revisedText = '기획안의 기능만 제시되어 있어 개발 난이도와 사용자 가치를 비교할 수 없다. 추천을 유보한다.';
  const transport:Transport = async (_url,init) => {
    const messages = JSON.parse(String(init?.body)).messages;
    const step = JSON.parse(messages.at(-1).content);
    let text:string, verdict:'pass'|'needs_revision'|null = null;
    const issues:string[] = [];
    if (step.review) {
      text = step.inputs.find((i:{source:{node:string}}) => i.source.node === 'write').value;
      if (text === revisedText) verdict = 'pass';
      else {
        verdict = 'needs_revision';
        issues.push('추천 근거가 없으므로 비교 자료의 한계를 설명하고 결론을 유보하세요.');
      }
    } else {
      if (!step.revision?.issues.length || !step.revision.reviewedOutputs.length) throw new Error('DEMO_REVISION_CONTEXT');
      text = revisedText;
    }
    const reply = {outputs:{result:text},verdict,issues};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
  };
  const deps = {env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'demo',OPENAI_MODEL:'demo-fixture'},transport,signal};
  const first = await executeDraftStep(record,'review',sources,deps);
  if (first.status !== 'needs_review') return {ok:false,first};
  const revision = await reviseDraftStep(record,sources,first,deps);
  if (revision.status !== 'revised') return {ok:false,first,revision};
  const updated = {...sources,[revision.nodeId]:revision.outputs};
  const final = await executeDraftStep(record,revision.reviewNodeId,updated,deps);
  return {ok:final.status === 'completed',first,revision,final};
}

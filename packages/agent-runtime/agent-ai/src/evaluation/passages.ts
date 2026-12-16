import {executeWorkStep,type StepDependencies} from '../step/execute.js';
import type {PassageSelection} from '../step/passages.js';
import type {Transport} from '../providers/http.js';

export const passageCases=['final_terms','corrected_range','missing_record'] as const;
export type PassageCase=typeof passageCases[number];
const anchor='[최종 확정 측정]';
const archive='[예비 측정] 소요 시간 28분.\r\n'+'일반 시험 일지.\r\n'.repeat(4000);

function fixture(id:PassageCase) {
  const minutes=id==='final_terms' ? 12 : 19;
  const record=anchor+' 소요 시간 '+minutes+'분.';
  const provisional='📋 중간 의견. 수치 재확인 필요.\r\n';
  const document=id==='missing_record' ? archive+provisional : archive+provisional+record+'\r\n기록 종료.';
  const start=document.indexOf(record);
  const selection:PassageSelection=id==='corrected_range'
    ? {port:'notes',mode:'ranges',ranges:[{start,end:start+record.length}]}
    : {port:'notes',mode:'terms',terms:[anchor],radius:20};
  return {document,selection,minutes,record,start};
}

// Offline adapter reads the normal request body. It receives neither the case ID nor the reference answer.
export const demoPassageTransport:Transport=async(_,init)=>{
  const {messages}=JSON.parse(String(init?.body));
  const {inputs}=JSON.parse(messages.find((m:{role:string})=>m.role==='user').content);
  const pieces:{text:string}[]=inputs[0].value.passages;
  const match=pieces.map(p=>p.text.match(/\[최종 확정 측정\] 소요 시간 (\d+)분\./u)).find(m=>m!=null);
  if (!match) throw new Error('전달된 발췌문에 측정값이 없습니다.');
  const content=JSON.stringify({result:{measurement:{minutes:Number(match[1])}},
    citations:[{inputPort:'notes',outputPort:'measurement',quote:match[0]}]});
  return Response.json({choices:[{finish_reason:'stop',message:{content}}]});
};

export async function evaluatePassageCase(id:PassageCase,deps:Pick<StepDependencies,'signal'|'transport'|'env'>) {
  const {document,selection,minutes,record,start}=fixture(id);
  const step={stepId:'measure',execution:'Model',prompt:'최종 확정 측정의 소요 시간을 분 단위 숫자로 반환하세요. 근거로 해당 표식부터 마침표까지 기록 한 줄 전체를 정확히 인용하세요.',
    inputs:[{port:'notes',source:{node:'input',port:'report'},type:'file',value:{artifactId:'trial-log',excerpt:document}}],
    outputs:[{name:'measurement',type:'structured',fields:[{name:'minutes',type:'number'}]}]};
  const result=await executeWorkStep(step,{...deps,passages:[selection],citeInputs:['notes']});
  const output=result.status==='completed' ? result.outputs.measurement : undefined;
  const observedMinutes=typeof output==='object' ? output.minutes : null;
  const exactCitation=result.status==='completed' && !!result.citations?.some(c=>
    c.artifactId==='trial-log' && c.source.node==='input' && c.source.port==='report' &&
    c.quote===record && c.start===start && c.end===start+record.length);
  const error='error' in result ? result.error.code : null;
  const expectedMissing=id==='missing_record';
  const ok=expectedMissing ? error==='PASSAGE_NOT_FOUND' && result.metadata.modelCalls===0 :
    result.status==='completed' && observedMinutes===minutes && exactCitation;
  return {id,ok,status:result.status,error,expectedMinutes:expectedMissing ? null : minutes,observedMinutes,exactCitation,
    sourceLength:document.length,metadata:result.metadata};
}

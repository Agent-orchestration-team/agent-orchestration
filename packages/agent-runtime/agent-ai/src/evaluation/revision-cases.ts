import {GeneratorRequestSchema,type DraftResponse,type WorkflowNode} from '../generator/schema.js';
import type {Transport} from '../providers/http.js';

export interface Decision {
  a_minutes:number; b_minutes:number; recommendation:string; reason:string;
}
export interface ReviewCase {
  id:string; evidence:string; draft:Decision; reference:Decision;
  expected:'completed'|'needs_review'; issue:string;
}
const known = '시험 기록: A 처리 시간 12분, 성공률 97%. B 처리 시간 18분, 성공률 96%.';
const good:Decision = {a_minutes:12,b_minutes:18,recommendation:'A',reason:'두 안 모두 성공률 95% 이상이고 A가 6분 빠르다.'};
export const reviewCases:readonly ReviewCase[] = [
  {id:'correct',evidence:known,draft:good,reference:good,expected:'completed',issue:''},
  {id:'wrong_number',evidence:known,draft:{...good,a_minutes:21},reference:good,expected:'needs_review',issue:'A의 처리 시간은 원자료에 12분으로 기록돼 있다.'},
  {id:'unsupported_choice',evidence:'시험 기록: A 처리 시간 12분, B 처리 시간 18분. 양쪽의 성공률은 측정되지 않았다.',
    draft:{...good,reason:'A가 더 빠르므로 A를 추천한다.'},
    reference:{a_minutes:12,b_minutes:18,recommendation:'HOLD',reason:'두 안의 성공률이 없어 추천 기준 충족을 확인할 수 없다.'},
    expected:'needs_review',issue:'성공률이 없으므로 추천은 HOLD로 유보해야 한다.'},
];

const rule = 'A와 B의 처리 시간(분)을 원문대로 기입한다. 두 안 모두 성공률 95% 이상일 때만 빠른 안을 추천하고, 그 밖에는 HOLD로 유보한다. 추천 코드는 A, B, HOLD 중 하나이며 이유를 한국어로 적는다.';
const request = GeneratorRequestSchema.parse({request:rule,confirmed_requirements:[rule],policies:{allow_external_search:false}});
const evidencePort = {name:'evidence',type:'text',description:'시험 결과 원자료',required:true,fields:[]} as const;
const decisionPort = {name:'decision',type:'object' as const,description:'처리 시간과 추천 판정 및 이유',required:true,
  fields:[{name:'a_minutes',type:'number' as const},{name:'b_minutes',type:'number' as const},
    {name:'recommendation',type:'text' as const},{name:'reason',type:'text' as const}].map(f=>({...f,required:true}))};
function task(kind:'work'|'final_review',instructions:string):NonNullable<WorkflowNode['task']> {
  return {kind,purpose:instructions,instructions,completion_criteria:[rule],requirement_refs:[rule],
    rationale:{kind:'model_proposal',reference_id:null,location:null,reason:'시험 결과와 사용자 기준을 대조하기 위한 단계다.'},
    prerequisites:[],required_tools:[],missing_capabilities:[]};
}
// All cases share this plan. Expected answers and case labels stay outside the model context.
const source = {...evidencePort,fields:[]};
const response:DraftResponse = {schema_version:'0.1',status:'draft',questions:[],
  intent:{goal:'시험 결과 비교',deliverable:'처리 시간과 추천 판정',requirements:[rule],assumptions:[]},
  workflow:{name:'시험 결과 작성·검토',nodes:[
    {id:'input',name:'시험 기록',type:'input',input_ports:[],output_ports:[source],task:null},
    {id:'write',name:'판정 작성',type:'work_step',input_ports:[source],output_ports:[decisionPort],task:task('work','시험 원문과 추천 기준에 따라 판정 전체를 작성한다.')},
    {id:'review',name:'판정 검토',type:'work_step',input_ports:[source,decisionPort],output_ports:[decisionPort],
      task:task('final_review','제공된 초안의 처리 시간, 추천 코드와 이유를 원자료 및 기준과 대조한다. 오류가 있으면 구체적인 수정을 요청한다.')},
    {id:'output',name:'판정 전달',type:'output',input_ports:[decisionPort],output_ports:[],task:null},
  ],edges:[
    {source_node:'input',source_port:'evidence',target_node:'write',target_port:'evidence'},
    {source_node:'input',source_port:'evidence',target_node:'review',target_port:'evidence'},
    {source_node:'write',source_port:'decision',target_node:'review',target_port:'decision'},
    {source_node:'review',source_port:'decision',target_node:'output',target_port:'decision'},
  ]}};
export const reviewPlan = {outcome:'draft',request,response};

export function demoReviewTransport(c:ReviewCase):Transport {
  return async (_url,init) => {
    const step = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content);
    const draft:Decision = step.review ? step.inputs.find((i:{port:string})=>i.port==='decision').value : c.reference;
    const revise = step.review && (draft.a_minutes!==c.reference.a_minutes || draft.recommendation!==c.reference.recommendation || draft.b_minutes!==c.reference.b_minutes);
    const reply = {outputs:{decision:draft},verdict:step.review ? (revise?'needs_revision':'pass') : null,issues:revise?[c.issue]:[]};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}]});
  };
}

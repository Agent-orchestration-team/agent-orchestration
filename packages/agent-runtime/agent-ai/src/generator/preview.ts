import { findGuidance, referenceOf } from './pattern.js';
import {z} from 'zod';
import {GeneratorRequestSchema,type WorkflowNode} from './schema.js';
import {validateDraft} from './validate.js';
import {assessReadiness} from '../execution/readiness.js';
export class PreviewError extends Error {}
// Model strings are content, not Markdown/HTML instructions or links.
const md=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/([\\`*_{}\[\]()#+.!|~-])/g,'\\$1').replace(/[\r\n]+/g,' ');
const list=(values:string[])=>values.length?values.map(s=>`- ${md(s)}`).join('\n'):'없음';
export function previewGeneration(saved:unknown,availableInputs:Record<string,string>={}) {
 const envelope=z.object({outcome:z.enum(['draft','needs_clarification']),request:GeneratorRequestSchema,response:z.unknown()}).safeParse(saved);
 if(!envelope.success)throw new PreviewError('draft 또는 needs_clarification 생성 record.json이 필요합니다.');
 const checked=validateDraft(envelope.data.response,envelope.data.request);
 if(!checked.validation.passed || !checked.response || envelope.data.outcome!==checked.response.status)throw new PreviewError('생성 기록의 구조·정책 또는 상태가 일치하지 않습니다.');
 const r=checked.response;
 let markdown=`# 워크플로우 미리보기\n\n상태: ${r.status}\n\n이 문서는 실행 전 계획입니다. 작업을 실행하거나 사용자가 승인한 것으로 기록하지 않습니다.\n\n## 요청과 목적\n\n${md(envelope.data.request.request)}\n\n목적: ${md(r.intent.goal)}\n\n예상 산출물: ${md(r.intent.deliverable)}\n\n## 요구사항\n\n${list(r.intent.requirements)}\n\n## 설계 가정\n\n${list(r.intent.assumptions)}\n`;
 if(envelope.data.request.pattern) markdown+=`\n## 선택한 업무 패턴\n\n${md(referenceOf(envelope.data.request.pattern))} · ${md(findGuidance(envelope.data.request.pattern)?.source ?? '')}\n`;
 if(r.status==='needs_clarification')return {status:r.status,node_order:[] as string[],readiness:null,markdown:markdown+`\n## 추가 확인 질문\n\n${list(r.questions)}\n\n질문에 답한 뒤 초안을 다시 생성하세요. 실행 순서는 아직 확정되지 않았습니다.\n`};
 const workflow=r.workflow!,ordered:WorkflowNode[]=[],remaining=new Map(workflow.nodes.map(n=>[n.id,n]));
 // Nodes in one group do not depend on each other. A group with more than one work step can run in parallel.
 const groupOf=new Map<string,number>();
 for(let group=1;remaining.size;group++){
  const available=[...remaining.values()].filter(n=>workflow.edges.filter(e=>e.target_node===n.id).every(e=>!remaining.has(e.source_node)));
  if(!available.length)throw new PreviewError('순환 연결이 있어 실행 순서를 정할 수 없습니다.');
  for(const n of available){ordered.push(n);groupOf.set(n.id,group);remaining.delete(n.id);}
 }
 const parallel=new Set([...groupOf.values()].filter(g=>[...groupOf.values()].filter(x=>x===g).length>1)).size>0;
 const notices=checked.validation.warnings.filter(w=>w.code!=='SEMANTIC_REVIEW_REQUIRED');
 markdown+=`\n## 확인이 필요한 점\n\n${notices.length?notices.map(w=>`- ${w.node_id?md(w.node_id)+': ':''}${md(w.message)}`).join('\n')+'\n\n실행은 할 수 있지만 결과 품질에 영향을 줄 수 있습니다. 필요하면 요청이나 초안을 고친 뒤 다시 생성하세요.':'자동 검사에서 찾은 문제는 없습니다. 내용의 적절성은 직접 검토하세요.'}\n`;
 const index=new Map(ordered.map((n,i)=>[n.id,i+1]));
 const input=ordered.find(n=>n.type==='input')!;
 const readiness=assessReadiness(workflow,availableInputs);
 markdown+=`\n## 필요한 입력 자료\n\n| 이름 | 필수 | 유형 | 설명 |\n|---|---|---|---|\n`+input.output_ports.map(p=>`| ${md(p.name)} | ${p.required?'예':'아니오'} | ${p.type} | ${md(p.description)} |`).join('\n');
 const role=(n:WorkflowNode)=>n.type==='input'?'입력':n.type==='output'?'최종 전달':n.task?.kind==='final_review'?'최종 검토':'작업';
 markdown+=parallel
  ?'\n\n## 작업 순서\n\n같은 묶음의 단계는 서로의 결과를 쓰지 않아 함께 실행할 수 있습니다.\n\n| 순서 | 묶음 | 단계 | 역할 |\n|---:|---:|---|---|\n'+ordered.map((n,i)=>`| ${i+1} | ${groupOf.get(n.id)} | ${md(n.name)} | ${role(n)} |`).join('\n')
  :'\n\n## 작업 순서\n\n| 순서 | 단계 | 역할 |\n|---:|---|---|\n'+ordered.map((n,i)=>`| ${i+1} | ${md(n.name)} | ${role(n)} |`).join('\n');
 for(const n of ordered){
  markdown+=`\n\n## ${index.get(n.id)}. ${md(n.name)}\n\n단계 ID: ${md(n.id)}\n\n`;
  const connections=workflow.edges.filter(e=>e.target_node===n.id).map(e=>`${index.get(e.source_node)}번 단계의 ${e.source_port} → ${e.target_port}`);
  markdown+=`받는 자료:\n\n${list(connections)}\n\n내보내는 자료:\n\n${list(n.output_ports.map(p=>`${p.name} (${p.type}, ${p.required?'필수':'선택'}): ${p.description}`))}\n`;
  if(!n.task)continue;
  const t=n.task;
  markdown+=`\n목적: ${md(t.purpose)}\n\n작업 지시:\n\n${md(t.instructions)}\n\n완료 기준:\n\n${list(t.completion_criteria)}\n\n연결된 요구사항:\n\n${list(t.requirement_refs)}\n`;
  const origin=t.rationale.kind==='model_proposal'?'모델 제안 (외부 참고 근거 없음)':`${t.rationale.kind}: ${t.rationale.reference_id} / ${t.rationale.location}`;
  markdown+=`\n설계 근거: ${md(origin)}\n\n${md(t.rationale.reason)}\n\n선행 조건:\n\n${list(t.prerequisites.map(p=>`${p.kind}${p.input_port?` (${p.input_port})`:''}: ${p.description}`))}\n\n필요 도구:\n\n${list(t.required_tools)}\n\n미해결 기능:\n\n${list(t.missing_capabilities)}\n`;
 }
 markdown+=`\n## 기존 텍스트 실행기 기준 준비 검사\n\n${Object.keys(availableInputs).length ? '자동 전달 예정인 요청을 포함한 검사입니다. 별도 자료가 필요하면 입력 후 다시 검사하세요.' : '자료가 아직 입력되지 않은 상태에서 v0.35 텍스트 실행기의 기준으로 검사했습니다. 실제 실행 준비는 연결한 Runtime에서 확인하세요.'}\n\n${list(readiness.issues.map(i=>`${i.node_id} / ${i.code}: ${i.detail}`))}\n\n## 검토 안내\n\n이 Markdown을 편집해도 실행 기록은 바뀌지 않습니다. 실제 초안을 수정하려면 record.json의 response를 수정한 뒤 다시 검증하거나 새로 생성하세요. 구조 검사 통과는 내용의 정확성을 보장하지 않습니다. 실행 결과가 아닌 계획이므로 자료를 이미 분석했거나 파일을 생성했다고 해석하지 마세요.\n`;
 return {status:r.status,node_order:ordered.map(n=>n.id),groups:ordered.map(n=>groupOf.get(n.id)!),readiness,markdown};
}

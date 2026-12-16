import type {CitationRequirement} from './citation-policy.js';
import {textSource,type VisiblePiece} from './passages.js';
import {z} from 'zod';

export interface BoundInput {
  port:string;
  type:string;
  source:{node:string;port:string};
  value:unknown;
}
export interface Citation {
  outputPort:string;
  inputPort:string;
  source:BoundInput['source'];
  artifactId?:string;
  quote:string;
  start:number;
  end:number;
}
export const citationSchema = z.object({
  inputPort:z.string().min(1).max(64),
  outputPort:z.string().min(1).max(64),
  quote:z.string().min(1).max(2000),
}).strict();
type Proposed = z.infer<typeof citationSchema>;
export interface CitationSource {
  source:BoundInput['source']; pieces:readonly VisiblePiece[]; artifactId?:string;
}

export function citationSources(ports:readonly string[],inputs:readonly BoundInput[],visible?:ReadonlyMap<string,VisiblePiece[]>) {
  if (!Array.isArray(ports) || !ports.length || ports.length>inputs.length || new Set(ports).size!==ports.length)
    return null;
  const sources = new Map<string,CitationSource>();
  for (const name of ports) {
    const input = inputs.find(i=>i.port===name);
    if (!input) return null;
    const original = textSource(input);
    if (!original) return null;
    const pieces = visible?.get(name) ?? [{start:0,end:original.text.length,text:original.text}];
    if (!pieces.some(p=>p.text.trim())) return null;
    sources.set(name,{source:input.source,pieces,...(original.artifactId!==undefined && {artifactId:original.artifactId})});
  }
  return sources;
}

export type CitationIssueCode = 'INPUT_NOT_ALLOWED'|'OUTPUT_NOT_PRESENT'|'INVALID_QUOTE'|'AMBIGUOUS_QUOTE'|
  'QUOTE_NOT_FOUND'|'OUTPUT_UNCITED'|'REQUIRED_SOURCE_MISSING';
function invalid(issue:CitationIssueCode,message:string) {
  return {ok:false as const,issue,message};
}

export function resolveCitations(proposals:readonly Proposed[],sources:ReadonlyMap<string,CitationSource>,
  outputs:Record<string,unknown>,requirements:readonly CitationRequirement[] = []) {
  const uncovered = new Set(Object.keys(outputs).filter(key=>outputs[key]!=null));
  const citations:Citation[] = [];
  for (const item of proposals) {
    const passage = sources.get(item.inputPort);
    if (!passage) return invalid('INPUT_NOT_ALLOWED','인용이 허용된 입력 포트를 참조해야 합니다.');
    if (!Object.hasOwn(outputs,item.outputPort) || outputs[item.outputPort]==null)
      return invalid('OUTPUT_NOT_PRESENT','인용이 실제로 반환된 출력 포트를 참조해야 합니다.');
    if (!item.quote.trim() || /\p{Surrogate}/u.test(item.quote))
      return invalid('INVALID_QUOTE','인용문에 유효한 원문이 필요합니다.');
    let start = -1;
    for (const piece of passage.pieces) {
      const match = piece.text.indexOf(item.quote);
      if (match<0) continue;
      if (start>=0 || piece.text.indexOf(item.quote,match+1)>=0)
        return invalid('AMBIGUOUS_QUOTE',item.inputPort+' 입력에서 인용 위치가 여러 곳입니다. 앞뒤 원문을 포함하세요.');
      start = piece.start+match;
    }
    if (start<0) return invalid('QUOTE_NOT_FOUND',item.inputPort+' 입력의 제공된 구간에서 인용문을 찾지 못했습니다.');
    const end = start + item.quote.length;
    citations.push({...item,source:passage.source,...(passage.artifactId!==undefined && {artifactId:passage.artifactId}),start,end});
    uncovered.delete(item.outputPort);
  }
  if (uncovered.size) return invalid('OUTPUT_UNCITED','근거 누락 출력 포트: '+[...uncovered].join(', '));
  for (const {outputPort,requiredInputs} of requirements) {
    if (outputs[outputPort]==null) continue;
    const used=new Set(citations.filter(c=>c.outputPort===outputPort).map(c=>c.inputPort));
    const missing=requiredInputs.filter(port=>!used.has(port));
    if (missing.length) return invalid('REQUIRED_SOURCE_MISSING',outputPort+' 출력에 필요한 출처: '+missing.join(', '));
  }
  return {ok:true as const,citations};
}

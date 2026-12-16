import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {BoundInput} from './citations.js';

export const maxSourceLength = 256_000;
/** Default message length limit. A runtime step sets its own from the model's context window (StepDependencies.inputLimit). */
export const maxUserMessageLength = 10_000;
const interval = z.object({start:z.int().nonnegative(),end:z.int().positive()}).strict();
const port = z.string().min(1).max(64);
const pinnedSource = {port,expectedSha256:z.string().regex(/^[a-f0-9]{64}$/).optional()};
const term = z.string().max(160).refine(s => !!s.trim() && !/\p{Surrogate}/u.test(s));
export const ViewedPortSchema=z.object({port,ranges:z.array(interval).min(1).max(256)}).strict();
export const PassageSelectionsSchema = z.array(z.discriminatedUnion('mode',[
  z.object({...pinnedSource,mode:z.literal('ranges'),ranges:ViewedPortSchema.shape.ranges}).strict(),
  z.object({...pinnedSource,mode:z.literal('terms'),terms:z.array(term).min(1).max(16),
    radius:z.int().min(0).max(500).optional()}).strict(),
])).min(1).max(30);
type SelectionInput=z.input<typeof PassageSelectionsSchema>[number];
type RangeInput=Extract<SelectionInput,{mode:'ranges'}>;
type TermInput=Extract<SelectionInput,{mode:'terms'}>;
export type PassageSelection =
  | (Omit<RangeInput,'ranges'> & {ranges:readonly Range[]})
  | (Omit<TermInput,'terms'> & {terms:readonly string[]});
type Range = z.infer<typeof interval>;
export interface VisiblePiece extends Range {text:string}
export interface PassageReport {
  port:string; source:BoundInput['source']; artifactId?:string;
  sourceSha256:string; sourceLength:number; selectedLength:number; ranges:Range[];
}

export function textSource(input:BoundInput) {
  const value = input.value;
  if (input.type==='text' && typeof value==='string') return {text:value};
  if ((input.type==='file' || input.type==='file_ref') && value && typeof value==='object' &&
      'artifactId' in value && typeof value.artifactId==='string' &&
      'excerpt' in value && typeof value.excerpt==='string') return {text:value.excerpt,artifactId:value.artifactId};
  return undefined;
}

type SelectionError = {ok:false;code:'INVALID_PASSAGE_SELECTION'|'PASSAGE_NOT_FOUND'|'CONTEXT_LIMIT'|'SOURCE_VERSION_MISMATCH';message:string};
function failure(code:SelectionError['code'],message:string):SelectionError {return {ok:false,code,message};}
function splitsPair(text:string,index:number) {
  const left=text.charCodeAt(index-1), right=text.charCodeAt(index);
  return left>=0xd800 && left<=0xdbff && right>=0xdc00 && right<=0xdfff;
}

function locate(text:string,selection:PassageSelection):Range[]|SelectionError {
  const ranges:Range[]=[];
  if (selection.mode==='ranges') {
    for (const {start,end} of selection.ranges) {
      if (start>=end || end>text.length || splitsPair(text,start) || splitsPair(text,end))
        return failure('INVALID_PASSAGE_SELECTION',selection.port+'의 범위 또는 문자 경계를 확인하세요.');
      ranges.push({start,end});
    }
  } else {
    const radius=selection.radius ?? 100;
    for (const term of new Set(selection.terms)) {
      let match=text.indexOf(term);
      if (match<0) return failure('PASSAGE_NOT_FOUND',selection.port+'에서 요청한 검색어를 모두 찾을 수 없습니다.');
      while (match>=0) {
        if (ranges.length>=256) return failure('CONTEXT_LIMIT',selection.port+'의 검색 결과가 256건을 초과했습니다. 검색어 또는 범위를 좁히세요.');
        let start=Math.max(0,match-radius), end=Math.min(text.length,match+term.length+radius);
        if (splitsPair(text,start)) start--;
        if (splitsPair(text,end)) end++;
        ranges.push({start,end});
        match=text.indexOf(term,match+1);
      }
    }
  }
  ranges.sort((a,b)=>a.start-b.start || a.end-b.end);
  const merged:Range[]=[];
  for (const range of ranges) {
    const last=merged.at(-1);
    if (last && range.start<=last.end) last.end=Math.max(last.end,range.end);
    else merged.push(range);
  }
  return merged;
}

export function compilePassages(raw:unknown,inputs:readonly BoundInput[],limit:number=maxUserMessageLength) {
  const parsed=PassageSelectionsSchema.safeParse(raw);
  if (!parsed.success) return failure('INVALID_PASSAGE_SELECTION','발췌할 입력 포트와 검색어 또는 범위를 확인하세요.');
  const visible=new Map<string,VisiblePiece[]>();
  const reports:PassageReport[]=[];
  const projected=new Map<string,BoundInput>();
  let total=0;
  for (const selection of parsed.data) {
    const input=inputs.find(i=>i.port===selection.port);
    const original=input && textSource(input);
    if (!input || !original || visible.has(selection.port))
      return failure('INVALID_PASSAGE_SELECTION','발췌할 포트는 텍스트 또는 파일 발췌문에 한 번만 지정할 수 있습니다.');
    if (/\p{Surrogate}/u.test(original.text))
      return failure('INVALID_PASSAGE_SELECTION',input.port+'에 짝이 없는 UTF-16 서로게이트 문자가 있습니다.');
    const sourceSha256=createHash('sha256').update(original.text,'utf8').digest('hex');
    if (selection.expectedSha256!==undefined && selection.expectedSha256!==sourceSha256)
      return failure('SOURCE_VERSION_MISMATCH',input.port+'의 원문이 지정한 버전과 다릅니다. 발췌 범위를 다시 확인하세요.');
    const ranges=locate(original.text,selection);
    if (!Array.isArray(ranges)) return ranges;
    const selectedLength=ranges.reduce((sum,r)=>sum+r.end-r.start,0);
    total+=selectedLength;
    if (total>limit) return failure('CONTEXT_LIMIT',`선택된 원문의 합계가 ${limit.toLocaleString('en-US')} UTF-16 단위를 초과했습니다.`);
    const pieces=ranges.map(r=>({...r,text:original.text.slice(r.start,r.end)}));
    const file=original.artifactId===undefined ? {} : {artifactId:original.artifactId};
    visible.set(input.port,pieces);
    projected.set(input.port,{...input,value:{...file,passages:pieces}});
    reports.push({port:input.port,source:input.source,...file,sourceSha256,sourceLength:original.text.length,selectedLength,ranges});
  }
  return {ok:true as const,inputs:inputs.map(i=>projected.get(i.port) ?? i),visible,reports};
}

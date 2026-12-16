import type {StepDependencies} from './execute.js';

export class CitationOptionError extends Error {}

export const citationFlags={
  'repair-citations':{type:'boolean'},
  'require-citation':{type:'string',multiple:true},
  'max-model-calls':{type:'string'},
} as const;

interface Values {
  'repair-citations'?:boolean;
  'require-citation'?:string[];
  'max-model-calls'?:string;
}

export function citationOptions(values:Values):Pick<StepDependencies,'citationRequirements'|'repairCitations'|'maxModelCalls'> {
  const entries=new Map<string,string[]>();
  for (const pair of values['require-citation'] ?? []) {
    const names=pair.split('=');
    if (names.length!==2 || !names[0] || !names[1]) throw new CitationOptionError('--require-citation 출력포트=입력포트 형식을 확인하세요.');
    const [output,input]=names as [string,string];
    const ports=entries.get(output) ?? [];
    ports.push(input);
    entries.set(output,ports);
  }
  const limit=values['max-model-calls'];
  return {
    ...(entries.size>0 && {citationRequirements:[...entries].map(([outputPort,requiredInputs])=>({outputPort,requiredInputs}))}),
    ...(values['repair-citations'] && {repairCitations:true}),
    ...(limit!==undefined && {maxModelCalls:/^[0-9]+$/.test(limit) ? Number(limit) : NaN}),
  };
}

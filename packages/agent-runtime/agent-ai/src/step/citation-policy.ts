import {z} from 'zod';

export interface CitationRequirement {
  outputPort:string;
  requiredInputs:readonly string[];
}

const name = z.string().min(1).max(64);
const schema = z.array(z.object({
  outputPort:name,requiredInputs:z.array(name).min(1).max(30),
}).strict()).min(1).max(64);

export const maxCitations = 64;

export function minimumCitations(outputNames:readonly string[],requirements:readonly CitationRequirement[]) {
  const counts=new Map(requirements.map(r=>[r.outputPort,r.requiredInputs.length]));
  return outputNames.reduce((sum,name)=>sum+(counts.get(name) ?? 1),0);
}

export function checkRequirements(raw:unknown,outputs:readonly {name:string;required?:boolean}[],ports:readonly string[]) {
  if (raw===undefined) return {ok:true as const,requirements:[] as CitationRequirement[]};
  const parsed=schema.safeParse(raw);
  const invalid=(message:string)=>({ok:false as const,message});
  if (!parsed.success) return invalid('출력별 필수 인용 설정의 형식과 포트명을 확인하세요.');
  const seen=new Set<string>();
  for (const {outputPort,requiredInputs} of parsed.data) {
    if (!outputs.some(port=>port.name===outputPort) || seen.has(outputPort))
      return invalid('필수 인용 설정은 선언된 출력 포트마다 한 번만 지정하세요.');
    if (new Set(requiredInputs).size!==requiredInputs.length || requiredInputs.some(port=>!ports.includes(port)))
      return invalid('필수 입력은 citeInputs에 있는 포트 중에서 중복 없이 지정하세요.');
    seen.add(outputPort);
  }
  const minimum=minimumCitations(outputs.filter(p=>p.required!==false).map(p=>p.name),parsed.data);
  if (minimum>maxCitations) return invalid('필수 출력에 필요한 인용이 응답 한도 64건을 초과합니다.');
  return {ok:true as const,requirements:parsed.data};
}

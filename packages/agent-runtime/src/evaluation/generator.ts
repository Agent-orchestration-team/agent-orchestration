import { createHash } from 'node:crypto';
import { z } from 'zod';
import { GeneratorRequestSchema } from '../generator/schema.js';
import { generateWorkflow, LimitsSchema, type GenerationRecord, type Limits } from '../generator/generate.js';
import type { GenerationProvider } from '../generator/provider.js';
import { sampleDraft } from '../generator/demo.js';
import { assessReadiness, type ReadinessIssue } from '../execution/readiness.js';
export const SCORING_VERSION = '3';
export const MAX_CASES = 100;
// 준비 검사 이유 코드 전체. readiness.ts에 코드가 추가되면 아래 never 검사로 타입 오류가 난다.
export const READINESS_CODES = ['TEXT_PORTS_ONLY','TOOLS_NOT_SUPPORTED','MISSING_INPUT','CAPABILITY_REVIEW_REQUIRED','HUMAN_ACTION_REQUIRED','TOOL_CONNECTION_REQUIRED'] as const satisfies readonly ReadinessIssue['code'][];
type ReadinessCode = typeof READINESS_CODES[number];
const _allCodesListed: Exclude<ReadinessIssue['code'], ReadinessCode> extends never ? true : never = true; void _allCodesListed;
const portName = z.string().min(1).max(64);
const ReadinessChecksSchema = z.object({
  expected_status: z.enum(['ready','blocked']),
  expected_codes: z.array(z.enum(READINESS_CODES)).max(READINESS_CODES.length).optional(),
  inputs: z.record(portName, z.string().max(20_000)).optional(),
  fill_inputs: z.boolean().optional(),
}).strict().superRefine((r, ctx) => {
  if (r.expected_codes && new Set(r.expected_codes).size !== r.expected_codes.length) ctx.addIssue({code:'custom',message:'expected_codes에 중복이 있습니다.'});
  if (r.expected_codes && (r.expected_status === 'ready') !== (r.expected_codes.length === 0)) ctx.addIssue({code:'custom',message:'ready는 expected_codes가 비어 있어야 하고, blocked는 하나 이상 있어야 합니다.'});
  if (r.fill_inputs && r.inputs) ctx.addIssue({code:'custom',message:'inputs와 fill_inputs는 함께 쓸 수 없습니다.'});
});
const prerequisiteKind = z.enum(['input', 'human', 'tool']);
export const CaseSchema = z.object({ id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), input: GeneratorRequestSchema, expected_status: z.enum(['draft','needs_clarification']), prerequisite_checks: z.object({ required_any: z.array(prerequisiteKind).max(3), forbidden: z.array(prerequisiteKind).max(3), allow_unclassified: z.boolean() }).strict().optional(), readiness_checks: ReadinessChecksSchema.optional(), review: z.array(z.string().min(1)).min(1).max(20) }).strict();
export const SuiteSchema = z.array(CaseSchema).min(1).max(MAX_CASES).superRefine((cases, ctx) => {
  if (new Set(cases.map(c=>c.id)).size !== cases.length) ctx.addIssue({code:'custom',message:'평가 사례 ID가 중복되었습니다.'});
});
export type EvaluationCase = z.infer<typeof CaseSchema>;
export interface EvaluationRow {
  case_fingerprint: string;
  case_id: string; repetition: number; expected_status: string; outcome: string;
  structure_passed: boolean; first_structure_passed: boolean; expected_status_matched: boolean; automatic_passed: boolean;
  duration_ms: number; model_calls: number; repairs: number; api_retries: number; error_codes: string[];
  model: string; prompt_version: string; generation_id: string;
  prerequisite_checks: { rule: string; passed: boolean }[];
  prerequisites_passed: boolean | null;
  human_review: { criterion: string; status: 'pending' }[];
  // 사례에 readiness_checks가 없으면 null. 계획이 없으면(evaluated=false) 판정하지 않는다.
  readiness: ReadinessRow | null;
}
export interface ReadinessRow {
  evaluated: boolean; expected_status: 'ready'|'blocked'; actual_status: 'ready'|'blocked'|null; status_matched: boolean|null;
  expected_codes: ReadinessCode[]|null; actual_codes: ReadinessCode[];
}
export interface EvaluationSummary { scoring_version: typeof SCORING_VERSION; mode: 'demo'|'live'; max_repairs: number; planned: number; evaluated: number; cancelled: boolean; scope: string; rows: EvaluationRow[]; metrics: ReturnType<typeof metrics> }
const fraction=(n:number,total:number)=>total?n/total:null;
export function metrics(rows:EvaluationRow[]) {
  const n=rows.length;
  const checked = rows.filter(r => r.prerequisites_passed !== null);
  return { prerequisites_evaluated: checked.length, prerequisites_pass_rate: fraction(checked.filter(r => r.prerequisites_passed).length, checked.length), structure_pass_rate:fraction(rows.filter(r=>r.structure_passed).length,n), first_structure_pass_rate:fraction(rows.filter(r=>r.first_structure_passed).length,n), expected_status_match_rate:fraction(rows.filter(r=>r.expected_status_matched).length,n), automatic_pass_rate:fraction(rows.filter(r=>r.automatic_passed).length,n), failed_count:rows.filter(r=>r.outcome==='failed').length,
    mean_duration_ms:n?rows.reduce((s,r)=>s+r.duration_ms,0)/n:null, model_calls:rows.reduce((s,r)=>s+r.model_calls,0), repairs:rows.reduce((s,r)=>s+r.repairs,0), api_retries:rows.reduce((s,r)=>s+r.api_retries,0), human_quality_score:null,
    readiness: readinessMetrics(rows) };
}
const ratio=(count:number,denominator:number)=>({count,denominator,rate:fraction(count,denominator)});
export function readinessMetrics(rows:EvaluationRow[]) {
  const specified=rows.flatMap(r=>r.readiness?[r.readiness]:[]), judged=specified.filter(r=>r.evaluated), coded=judged.filter(r=>r.expected_codes);
  const codes=Object.fromEntries(READINESS_CODES.map(code=>{
    let tp=0,fp=0,fn=0;
    for(const r of coded){const e=r.expected_codes!.includes(code),a=r.actual_codes.includes(code);if(e&&a)tp++;else if(a)fp++;else if(e)fn++;}
    // precision 분모 = 실제로 이 코드가 나온 행, recall 분모 = 이 코드를 기대한 행.
    return [code,{precision:ratio(tp,tp+fp),recall:ratio(tp,tp+fn)}];
  })) as Record<ReadinessCode,{precision:ReturnType<typeof ratio>;recall:ReturnType<typeof ratio>}>;
  const expectReady=judged.filter(r=>r.expected_status==='ready');
  return { specified:specified.length, evaluated:judged.length, not_evaluated:specified.length-judged.length, codes_evaluated:coded.length,
    status_match:ratio(judged.filter(r=>r.status_matched).length,judged.length),
    over_block:ratio(expectReady.filter(r=>r.actual_status==='blocked').length,expectReady.length),
    codes };
}
const FILL_TEXT='평가 도구가 넣은 자리 표시 자료';
function readinessRow(c:EvaluationCase, r:GenerationRecord):ReadinessRow|null {
  const spec=c.readiness_checks; if(!spec)return null;
  const workflow=r.outcome==='draft'&&r.validation?.passed===true?r.response?.workflow:null;
  const base={expected_status:spec.expected_status,expected_codes:spec.expected_codes?[...spec.expected_codes].sort():null};
  if(!workflow)return {...base,evaluated:false,actual_status:null,status_matched:null,actual_codes:[]};
  const inputs=spec.fill_inputs?Object.fromEntries(workflow.nodes.filter(n=>n.type==='input').flatMap(n=>n.output_ports.map(p=>[p.name,FILL_TEXT]))):spec.inputs??{};
  const result=assessReadiness(workflow,inputs);
  return {...base,evaluated:true,actual_status:result.status,status_matched:result.status===spec.expected_status,actual_codes:[...new Set(result.issues.map(i=>i.code))].sort()};
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function caseFingerprint(c: EvaluationCase): string {
  return createHash('sha256').update(canonical(c)).digest('hex');
}
export function score(c:EvaluationCase, r:GenerationRecord, repetition:number):EvaluationRow {
  const structure=r.validation?.passed===true && r.outcome!=='failed', matched=r.outcome===c.expected_status;
  const checks: { rule: string; passed: boolean }[] = [];
  if (c.prerequisite_checks) {
    const tasks = r.response?.workflow?.nodes.flatMap(n => n.task ? [n.task] : []) ?? [];
    const kinds = new Set(tasks.flatMap(t => (t.prerequisites ?? []).map(p => p.kind)));
    const valid = structure && r.outcome === 'draft';
    const spec = c.prerequisite_checks;
    if (spec.required_any.length) checks.push({ rule: `선행 조건 중 하나 필요: ${spec.required_any.join(', ')}`, passed: valid && spec.required_any.some(k => kinds.has(k)) });
    for (const kind of spec.forbidden) checks.push({ rule: `불필요한 선행 조건 금지: ${kind}`, passed: valid && !kinds.has(kind) });
    if (!spec.allow_unclassified) checks.push({ rule: '분류되지 않은 missing_capabilities 없음', passed: valid && tasks.every(t => !t.missing_capabilities.length) });
  }
  const prerequisitesPassed = checks.length ? checks.every(c => c.passed) : null;
  return {case_fingerprint:caseFingerprint(c),prerequisite_checks:checks,prerequisites_passed:prerequisitesPassed,case_id:c.id,repetition,expected_status:c.expected_status,outcome:r.outcome,structure_passed:structure,first_structure_passed:r.attempts[0]?.validation.passed===true,expected_status_matched:matched,automatic_passed:structure&&matched&&prerequisitesPassed!==false,duration_ms:r.duration_ms,model_calls:r.stats.model_calls,repairs:r.stats.repairs,api_retries:r.stats.api_retries,error_codes:[...(r.error?[r.error.code]:[]),...(r.validation?.errors.map(e=>e.code)??[])],model:r.model,prompt_version:r.prompt_version,generation_id:r.run_id,human_review:c.review.map(criterion=>({criterion,status:'pending'})),readiness:readinessRow(c,r)};
}
export function fixtureProvider(c:EvaluationCase):GenerationProvider {
  return { model:'fixture-no-model',mode:'demo',async generate(){
    const value=sampleDraft(c.input);
    // Deliberately constructed fixture; never used in live generation or its prompt.
    if(c.prerequisite_checks?.required_any.length) {
      const kind = c.prerequisite_checks.required_any[0]!;
      value.workflow!.nodes.find(n => n.task)!.task!.prerequisites = [{ kind, description:'평가 도구 검사용 고정 선행 조건', input_port:kind==='input'?'proposals':null }];
    }
    if(c.expected_status==='needs_clarification'){value.status='needs_clarification';value.workflow=null;value.questions=['작업 목적 또는 충돌하는 조건을 확인해 주세요.'];}
    return {value,usage:null,response_id:null};
  }};
}
export async function evaluateSuite(raw:unknown, settings:{mode:'demo'|'live';repeat?:number;limits?:Partial<Limits>}, provider:(c:EvaluationCase)=>GenerationProvider, signal:AbortSignal, save:(row:EvaluationRow,record:GenerationRecord,summary:EvaluationSummary)=>Promise<void>) {
  const cases=SuiteSchema.parse(raw),repeat=z.number().int().min(1).max(5).parse(settings.repeat??1),limits=LimitsSchema.parse(settings.limits??{});
  const rows:EvaluationRow[]=[];
  const report=():EvaluationSummary=>({scoring_version:SCORING_VERSION,mode:settings.mode,max_repairs:limits.maxRepairs,planned:cases.length*repeat,evaluated:rows.length,cancelled:signal.aborted,scope:settings.mode==='demo'?'고정 fixture를 사용한 평가 도구 동작 검사. 자연어 생성 성능 평가 아님.':'구조·명시 정책, 예상 응답 상태 및 지정된 선행 조건을 자동 평가. 절차 적절성은 사람 검토 필요.',rows:[...rows],metrics:metrics(rows)});
  for(const c of cases)for(let repetition=1;repetition<=repeat;repetition++){
    if(signal.aborted)return report();
    const p=provider(c);
    if((settings.mode==='demo')!==(p.mode==='demo'))throw new Error('EVALUATION_MODE_MISMATCH');
    const record=await generateWorkflow(c.input,p,limits,signal);
    const row=score(c,record,repetition);rows.push(row);await save(row,record,report());
  }
  return report();
}
function readinessMarkdown(r:EvaluationSummary):string {
  const m=r.metrics.readiness;
  if(!m.specified)return '## 준비 검사\n\n준비 검사 기대값(readiness_checks)을 지정한 사례가 없습니다.\n\n';
  const pct=(x:{count:number;denominator:number;rate:number|null})=>`${x.rate===null?'미측정':`${(x.rate*100).toFixed(1)}%`} (${x.count}/${x.denominator})`;
  return `## 준비 검사\n\n기대값 지정 ${m.specified}건 중 계획이 만들어져 판정한 ${m.evaluated}건이 분모입니다. 계획이 없어 판정하지 못한 ${m.not_evaluated}건은 제외합니다. 자동 기준 통과(automatic_passed)에는 반영하지 않습니다.\n\n- 판정 일치율: ${pct(m.status_match)}\n- 과잉 차단률(기대 ready → 실제 blocked): ${pct(m.over_block)}\n- 이유 코드 채점 대상: ${m.codes_evaluated}건 (expected_codes 지정)\n\n| 이유 코드 | 정밀도 | 재현율 |\n|---|---|---|\n`+READINESS_CODES.map(code=>`| ${code} | ${pct(m.codes[code].precision)} | ${pct(m.codes[code].recall)} |`).join('\n')+'\n\n| 사례 | 반복 | 기대 | 실제 | 일치 | 기대 코드 | 실제 코드 |\n|---|---:|---|---|---|---|---|\n'+r.rows.filter(x=>x.readiness).map(x=>{const d=x.readiness!;return `| ${x.case_id} | ${x.repetition} | ${d.expected_status} | ${d.actual_status??'판정 안 함'} | ${d.status_matched===null?'-':d.status_matched?'예':'아니오'} | ${d.expected_codes?d.expected_codes.join(', ')||'없음':'미지정'} | ${d.evaluated?d.actual_codes.join(', ')||'없음':'-'} |`;}).join('\n')+'\n\n';
}
export function summaryMarkdown(r:EvaluationSummary):string {
  const percent=(v:number|null)=>v===null?'미측정':`${(v*100).toFixed(1)}%`;
  return `# Workflow 생성 평가 (${r.mode})\n\n${r.scope}\n\n평가 ${r.evaluated}/${r.planned}건 · 중단 ${r.cancelled?'예':'아니오'} · 구조 보정 최대 ${r.max_repairs}회 · 채점 버전 ${r.scoring_version}\n비율 분모는 시도한 ${r.evaluated}건이며 API 실패도 포함합니다. 미시도 사례는 비율에서 제외합니다.\n\n- 구조 통과율: ${percent(r.metrics.structure_pass_rate)}\n- 최초 구조 통과율: ${percent(r.metrics.first_structure_pass_rate)}\n- 예상 상태 일치율: ${percent(r.metrics.expected_status_match_rate)}\n- 자동 기준 동시 통과율: ${percent(r.metrics.automatic_pass_rate)}\n- 모델 호출: ${r.metrics.model_calls} / 보정: ${r.metrics.repairs} / API 재시도: ${r.metrics.api_retries}\n- 선행 조건 검사 통과율: ${percent(r.metrics.prerequisites_pass_rate)} (검사 대상 ${r.metrics.prerequisites_evaluated}건)\n- 내용 품질 점수: 미평가\n\n| 사례 | 반복 | 예상 | 결과 | 자동 통과 | 보정 |\n|---|---:|---|---|---|---:|\n`+r.rows.map(x=>`| ${x.case_id} | ${x.repetition} | ${x.expected_status} | ${x.outcome} | ${x.automatic_passed?'예':'아니오'} | ${x.repairs} |`).join('\n')+'\n\n'+readinessMarkdown(r)+'## 선행 조건 검사\n\n'+r.rows.map(x=>`### ${x.case_id} / ${x.repetition}\n\n`+(x.prerequisite_checks.length?x.prerequisite_checks.map(c=>`- ${c.passed?'통과':'미통과'}: ${c.rule}`).join('\n'):'검사 기준 미지정')).join('\n\n')+'\n\n## 사람 검토 항목\n\n'+r.rows.map(x=>`### ${x.case_id} / ${x.repetition}\n\n`+x.human_review.map(h=>`- [ ] ${h.criterion}`).join('\n')).join('\n\n')+'\n';
}

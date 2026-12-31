import { createHash } from 'node:crypto';
import { z } from 'zod';
import { GeneratorRequestSchema, hitlPolicy } from '../generator/schema.js';
import { generateWorkflow, LimitsSchema, type GenerationRecord, type Limits } from '../generator/generate.js';
import type { GenerationProvider } from '../generator/provider.js';
import { sampleDraft } from '../generator/demo.js';
import { assessReadiness, type ReadinessIssue } from '../execution/readiness.js';
import { BUDGET_STOPPED, Ledger, meteredGenerator, meteredProvider, type LedgerSnapshot } from './budget.js';
import { contentMarkdown, contentMetrics, points, type ContentRow } from './content.js';
import type { Judge } from './judge.js';
import { judgeIdentity, judgePlan } from './plan-judge.js';
import { KINDS, keys, SETS, TRAITS, type Kind, type SetName, type Trait } from './labels.js';
import { runPool } from './pool.js';
export const SCORING_VERSION = '4';
export const MAX_REPEAT = 5;
export const MAX_CONCURRENCY = 5;
export const MAX_CASES = 100;
export const MAX_CASE_CRITERIA = 6;
export const MAX_CRITERION_CHARS = 400;
// 준비 검사 이유 코드 전체. readiness.ts에 코드가 추가되면 아래 never 검사로 타입 오류가 난다.
export const READINESS_CODES = ['TEXT_PORTS_ONLY','TOOLS_NOT_SUPPORTED','MISSING_INPUT','CAPABILITY_REVIEW_REQUIRED','HUMAN_ACTION_REQUIRED','TOOL_CONNECTION_REQUIRED'] as const satisfies readonly ReadinessIssue['code'][];
type ReadinessCode = typeof READINESS_CODES[number];
const _allCodesListed: Exclude<ReadinessIssue['code'], ReadinessCode> extends never ? true : never = true; void _allCodesListed;
const ReadinessChecksSchema = z.object({
  expected_status: z.enum(['ready','blocked']),
  expected_codes: z.array(z.enum(READINESS_CODES)).max(READINESS_CODES.length).optional(),
  // 계획이 요청한 자료를 사용자가 모두 넣은 상태로 볼지. 포트 이름은 모델이 정하므로 이름으로 자료를 넣는 방법은 두지 않는다.
  fill_inputs: z.boolean().optional(),
}).strict().superRefine((r, ctx) => {
  if (r.expected_codes && new Set(r.expected_codes).size !== r.expected_codes.length) ctx.addIssue({code:'custom',message:'expected_codes에 중복이 있습니다.'});
  if (r.expected_codes && (r.expected_status === 'ready') !== (r.expected_codes.length === 0)) ctx.addIssue({code:'custom',message:'ready는 expected_codes가 비어 있어야 하고, blocked는 하나 이상 있어야 합니다.'});
});
const prerequisiteKind = z.enum(['input', 'human', 'tool']);
// 계획을 보고 코드가 확실히 가릴 수 있는 것. materials: 사용자가 넣을 필수 자료를 요청하는지, approvals: 실행 전 확인이 있는지, parallel: 서로 기다리지 않는 작업이 있는지.
const expectation = z.enum(['required', 'none']).optional();
const PlanChecksSchema = z.object({ materials: expectation, approvals: expectation, parallel: expectation }).strict();
// 앱은 항상 request 방식으로 계획을 만든다(task/session.ts의 planTask). 사례에 적지 않으면 앱과 같게 평가한다.
const CaseInputSchema = GeneratorRequestSchema.transform(r => ({ ...r, execution_input_mode: r.execution_input_mode ?? 'request' as const }));
export const CaseSchema = z.object({ id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), set: z.enum(keys(SETS)).optional(), kind: z.enum(keys(KINDS)).optional(), traits: z.array(z.enum(keys(TRAITS))).max(10).optional(), criteria: z.array(z.string().trim().min(1).max(MAX_CRITERION_CHARS)).max(MAX_CASE_CRITERIA).optional(), plan_checks: PlanChecksSchema.optional(), input: CaseInputSchema, expected_status: z.enum(['draft','needs_clarification']), prerequisite_checks: z.object({ required_any: z.array(prerequisiteKind).max(3), forbidden: z.array(prerequisiteKind).max(3), allow_unclassified: z.boolean() }).strict().optional(), readiness_checks: ReadinessChecksSchema.optional(), review: z.array(z.string().min(1)).min(1).max(20) }).strict();
export const SuiteSchema = z.array(CaseSchema).min(1).max(MAX_CASES).superRefine((cases, ctx) => {
  if (new Set(cases.map(c=>c.id)).size !== cases.length) ctx.addIssue({code:'custom',message:'평가 사례 ID가 중복되었습니다.'});
});
export type EvaluationCase = z.infer<typeof CaseSchema>;
/** 묶음을 적지 않은 사례는 튜닝 묶음으로 본다. */
export const setOf = (c: EvaluationCase): SetName => c.set ?? 'tune';
export const selectSet = (cases: EvaluationCase[], set: SetName | 'all') => set === 'all' ? cases : cases.filter(c => setOf(c) === set);
export interface EvaluationRow {
  case_fingerprint: string;
  case_id: string; repetition: number; expected_status: string; outcome: string;
  structure_passed: boolean; first_structure_passed: boolean; expected_status_matched: boolean; automatic_passed: boolean;
  duration_ms: number; model_calls: number; repairs: number; api_retries: number;
  /** 오류 코드마다 나온 횟수. 전에는 중복까지 늘어놓은 error_codes 목록이었고, 오류가 수천 개면 보고서가 읽기 한도를 넘었다. */
  error_code_counts: Record<string, number>;
  model: string; prompt_version: string; generation_id: string;
  prerequisite_checks: { rule: string; passed: boolean }[];
  prerequisites_passed: boolean | null;
  human_review: { criterion: string; status: 'pending' }[];
  // 사례에 readiness_checks가 없으면 null. 계획이 없으면(evaluated=false) 판정하지 않는다.
  readiness: ReadinessRow | null;
  kind: Kind | null; traits: Trait[]; set: SetName;
  plan_checks: { rule: string; passed: boolean }[];
  plan_checks_passed: boolean | null;
  usage: GenerationRecord['stats']['usage'] & { complete: boolean };
  // 채점 모델의 점수. 채점을 켜지 않았으면 null. 사람의 평가(human_review)와 섞지 않는다.
  content: ContentRow | null;
}
/** 도중에 멈춰 결과라고 볼 수 없는 요청. 지표에 넣지 않는다. */
export interface InterruptedItem { case_id: string; repetition: number; code: string }
export interface ReadinessRow {
  evaluated: boolean; expected_status: 'ready'|'blocked'; actual_status: 'ready'|'blocked'|null; status_matched: boolean|null;
  expected_codes: ReadinessCode[]|null; actual_codes: ReadinessCode[];
}
export interface EvaluationSummary { scoring_version: typeof SCORING_VERSION; mode: 'demo'|'live'; max_repairs: number; planned: number; evaluated: number; cancelled: boolean; scope: string; rows: EvaluationRow[]; metrics: ReturnType<typeof metrics>;
  repeat: number; concurrency: number; sets: SetName[]; judge: (ReturnType<typeof judgeIdentity> & { mode: Judge['mode'] }) | null; usage: LedgerSnapshot; interrupted: InterruptedItem[];
  /** 저장된 계획을 다시 채점한 보고서면 원래 평가 ID. */
  rejudged_from: string | null }
const fraction=(n:number,total:number)=>total?n/total:null;
export function metrics(rows:EvaluationRow[]) {
  const n=rows.length;
  const checked = rows.filter(r => r.prerequisites_passed !== null);
  const plans = rows.filter(r => r.plan_checks_passed !== null);
  return { content: contentMetrics(rows), plan_checks_evaluated: plans.length, plan_checks_pass_rate: fraction(plans.filter(r => r.plan_checks_passed).length, plans.length), prerequisites_evaluated: checked.length, prerequisites_pass_rate: fraction(checked.filter(r => r.prerequisites_passed).length, checked.length), structure_pass_rate:fraction(rows.filter(r=>r.structure_passed).length,n), first_structure_pass_rate:fraction(rows.filter(r=>r.first_structure_passed).length,n), expected_status_match_rate:fraction(rows.filter(r=>r.expected_status_matched).length,n), automatic_pass_rate:fraction(rows.filter(r=>r.automatic_passed).length,n), failed_count:rows.filter(r=>r.outcome==='failed').length,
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
  // 앱과 같이 user_request는 요청 문장으로 늘 채운다(task/session.ts의 runTask).
  const filled=spec.fill_inputs?workflow.nodes.filter(n=>n.type==='input').flatMap(n=>n.output_ports.map(p=>[p.name,FILL_TEXT])):[];
  const inputs={...Object.fromEntries(filled),user_request:c.input.request};
  const result=assessReadiness(workflow,inputs);
  return {...base,evaluated:true,actual_status:result.status,status_matched:result.status===spec.expected_status,actual_codes:[...new Set(result.issues.map(i=>i.code))].sort()};
}
type Workflow = NonNullable<NonNullable<GenerationRecord['response']>['workflow']>;
/** 서로의 결과를 (사이에 다른 작업을 두고서라도) 받지 않는 작업이 둘 이상 있는가. 최종 검토는 뺀다. */
export function hasParallelWork({ nodes, edges }: Workflow): boolean {
  const after = (start: string) => {
    const seen = new Set<string>(), left = [start];
    for (let id = left.pop(); id !== undefined; id = left.pop())
      for (const e of edges) if (e.source_node === id && !seen.has(e.target_node)) { seen.add(e.target_node); left.push(e.target_node); }
    return seen;
  };
  const work = nodes.filter(n => n.task?.kind === 'work').map(n => ({ id: n.id, after: after(n.id) }));
  return work.some((a, i) => work.slice(i + 1).some(b => !a.after.has(b.id) && !b.after.has(a.id)));
}
function planChecks(c: EvaluationCase, workflow: Workflow | null): { rule: string; passed: boolean }[] {
  const spec = c.plan_checks ?? {}, checks: { rule: string; passed: boolean }[] = [];
  const add = (expected: 'required' | 'none' | undefined, found: (w: Workflow) => boolean, required: string, none: string) => {
    if (expected) checks.push({ rule: expected === 'required' ? required : none, passed: !!workflow && found(workflow) === (expected === 'required') });
  };
  add(spec.materials, w => w.nodes.some(n => n.type === 'input' && n.output_ports.some(p => p.required && p.name !== 'user_request')), '사용자가 넣을 자료를 요청함', '이미 있는 자료를 다시 요구하지 않음');
  add(spec.approvals, w => w.nodes.some(n => hitlPolicy(n.task) === 'before_run'), '사용자가 말한 중간 확인이 있음', '요청하지 않은 중간 확인이 없음');
  add(spec.parallel, hasParallelWork, '서로 기다리지 않는 작업을 갈래로 나눔', '차례로 이어야 하는 작업을 갈래로 나누지 않음');
  return checks;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function caseFingerprint(c: EvaluationCase): string {
  return createHash('sha256').update(canonical(c)).digest('hex');
}
function countCodes(codes: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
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
  const plans = planChecks(c, structure && r.outcome === 'draft' ? r.response?.workflow ?? null : null), plansPassed = plans.length ? plans.every(x => x.passed) : null;
  const prerequisitesPassed = checks.length ? checks.every(c => c.passed) : null;
  return {case_fingerprint:caseFingerprint(c),prerequisite_checks:checks,prerequisites_passed:prerequisitesPassed,case_id:c.id,repetition,expected_status:c.expected_status,outcome:r.outcome,structure_passed:structure,first_structure_passed:r.attempts[0]?.validation.passed===true,expected_status_matched:matched,automatic_passed:structure&&matched&&prerequisitesPassed!==false&&plansPassed!==false,plan_checks:plans,plan_checks_passed:plansPassed,kind:c.kind??null,traits:c.traits??[],set:setOf(c),usage:{...r.stats.usage,complete:r.stats.usage_complete},content:null,duration_ms:r.duration_ms,model_calls:r.stats.model_calls,repairs:r.stats.repairs,api_retries:r.stats.api_retries,error_code_counts:countCodes([...(r.error?[r.error.code]:[]),...(r.validation?.errors.map(e=>e.code)??[])]),model:r.model,prompt_version:r.prompt_version,generation_id:r.run_id,human_review:c.review.map(criterion=>({criterion,status:'pending'})),readiness:readinessRow(c,r)};
}
/** Demo plan that fits what the case expects. Deliberately constructed; never used in live generation or its prompt. */
export function fixtureProvider(c:EvaluationCase):GenerationProvider {
  return { model:'fixture-no-model',mode:'demo',async generate(){
    const value=sampleDraft(c.input),{nodes,edges}=value.workflow!,node=(id:string)=>nodes.find(n=>n.id===id)!;
    if(c.expected_status==='needs_clarification'){value.status='needs_clarification';value.workflow=null;value.questions=['작업 목적 또는 충돌하는 조건을 확인해 주세요.'];return {value,usage:null,response_id:null};}
    if(c.input.execution_input_mode==='request'){
      node('input').output_ports.find(p=>p.name==='requirements')!.name='user_request';
      for(const e of edges)if(e.source_node==='input'&&e.source_port==='requirements')e.source_port='user_request';
    }
    if(c.plan_checks?.materials==='none'){
      node('input').output_ports=node('input').output_ports.filter(p=>p.name!=='proposals');
      node('review').input_ports=node('review').input_ports.filter(p=>p.name!=='source');
      value.workflow!.edges=edges.filter(e=>e.target_port!=='source').map(e=>e.source_port==='proposals'?{...e,source_port:node('input').output_ports[0]!.name}:e);
    }
    // 비교를 기다리지 않게 하면 비교와 추천이 두 갈래가 되고 보고서 작성에서 만난다.
    if(c.plan_checks?.parallel==='required')for(const e of value.workflow!.edges)if(e.source_node==='compare'&&e.target_node==='recommend')e.source_node='summarize';
    if(c.plan_checks?.approvals==='required')Object.assign(node('write').task!,{hitl_policy:'before_run',hitl_reason:'고정 예시의 확인 지점'});
    const kind=c.prerequisite_checks?.required_any[0];
    if(kind)node('summarize').task!.prerequisites=[{kind,description:'평가 도구 검사용 고정 선행 조건',input_port:kind==='input'?'proposals':null}];
    return {value,usage:null,response_id:null};
  }};
}
export interface EvaluationSettings { mode: 'demo'|'live'; repeat?: number; limits?: Partial<Limits>; concurrency?: number; judge?: Judge|null; ledger?: Ledger }
type Save=(row:EvaluationRow,record:GenerationRecord,summary:EvaluationSummary)=>Promise<void>;
/** 결과로 세지 않는 중단. 기록은 남겨 쓴 토큰을 잃지 않는다. */
type Interrupted=(item:InterruptedItem,record:GenerationRecord,summary:EvaluationSummary)=>Promise<void>;
export interface PlannedItem { c: EvaluationCase; repetition: number }
const SCOPES={demo:'고정 fixture를 사용한 평가 도구 동작 검사. 자연어 생성 성능 평가 아님.',live:'구조·명시 정책, 예상 응답 상태, 지정된 선행 조건과 계획 검사를 자동 평가. 내용 점수는 채점 모델이 매긴 것이며 절차가 실제로 알맞은지는 사람 검토 필요.'};

/** 저장된 계획이든 새로 만든 계획이든 채점하고 모으는 과정은 같다. obtain만 다르다. */
async function runItems(items:PlannedItem[], obtain:(item:PlannedItem,signal:AbortSignal)=>Promise<GenerationRecord>, meta:Pick<EvaluationSummary,'mode'|'max_repairs'|'planned'|'repeat'|'rejudged_from'>, settings:{concurrency:number;judge:Judge|null;ledger:Ledger}, signal:AbortSignal, save:Save, onInterrupted?:Interrupted):Promise<EvaluationSummary> {
  const {ledger,concurrency}=settings,rows:(EvaluationRow|undefined)[]=items.map(()=>undefined),interrupted:InterruptedItem[]=[];
  const judge=settings.judge&&{...settings.judge,provider:meteredProvider(settings.judge.provider,'judge',ledger)};
  const report=():EvaluationSummary=>{const done=rows.flatMap(r=>r?[r]:[]);return {scoring_version:SCORING_VERSION,...meta,evaluated:done.length,cancelled:signal.aborted,scope:SCOPES[meta.mode],rows:done,metrics:metrics(done),concurrency,sets:[...new Set(items.map(i=>setOf(i.c)))].sort(),judge:judge&&{...judgeIdentity(judge),mode:judge.mode},usage:ledger.snapshot(),interrupted:[...interrupted]};};
  // 저장은 한 번에 하나씩. 보고서는 저장할 차례가 왔을 때 만들어, 먼저 끝난 것이 나중 것을 덮지 않는다.
  // 결과도 자기 차례에 넣는다. 먼저 넣으면 아직 저장되지 않은 계획이 보고서에 들어가고, 그 저장이 실패하면 폴더를 다시 읽을 수 없다.
  let saving:Promise<void>=Promise.resolve();
  const inTurn=(write:()=>Promise<void>)=>saving=saving.then(write);
  const content=async(c:EvaluationCase,row:EvaluationRow,record:GenerationRecord,stop:AbortSignal):Promise<ContentRow|null>=>{
    if(!judge)return null;
    if(!row.structure_passed||!record.response)return {status:'no_result',code:row.outcome==='failed'?record.error?.code??'FAILED':'STRUCTURE_INVALID',score:null,verdicts:[]};
    if(!row.expected_status_matched)return {status:'no_result',code:'STATUS_MISMATCH',score:null,verdicts:[]};
    const r=await judgePlan(judge,c.input,record.response,c.criteria??[],stop);
    return r.status==='scored'?{status:r.status,code:null,score:r.score,verdicts:r.verdicts}:{status:r.status,code:r.code,score:null,verdicts:[]};
  };
  const runOne=async(index:number,stop:AbortSignal)=>{
    const item=items[index]!,record=await obtain(item,stop),code=record.error?.code;
    if(code===BUDGET_STOPPED||code==='CANCELLED'){
      const stopped={case_id:item.c.id,repetition:item.repetition,code};
      await inTurn(async()=>{interrupted.push(stopped);await onInterrupted?.(stopped,record,report());});return;
    }
    const row=score(item.c,record,item.repetition);
    row.content=await content(item.c,row,record,stop);
    await inTurn(()=>{rows[index]=row;return save(row,record,report());});
  };
  await runPool(items.length,concurrency,signal,()=>ledger.stopped,runOne);
  return report();
}
const concurrencyOf=(n:number|undefined)=>z.number().int().min(1).max(MAX_CONCURRENCY).parse(n??1);
export async function evaluateSuite(raw:unknown, settings:EvaluationSettings, provider:(c:EvaluationCase)=>GenerationProvider, signal:AbortSignal, save:Save, onInterrupted?:Interrupted) {
  const cases=SuiteSchema.parse(raw),repeat=z.number().int().min(1).max(MAX_REPEAT).parse(settings.repeat??1),limits=LimitsSchema.parse(settings.limits??{});
  const ledger=settings.ledger??new Ledger(),judge=settings.judge??null;
  // 상한이나 단가 없이는 실제 모델을 한 번도 부르지 않는다.
  if(settings.mode==='live'&&(!ledger.covers('generator')||(judge&&!ledger.covers('judge'))))throw new Error('EVALUATION_BUDGET_REQUIRED');
  if(judge&&(settings.mode==='demo')!==(judge.mode==='demo'))throw new Error('EVALUATION_MODE_MISMATCH');
  const items=cases.flatMap(c=>Array.from({length:repeat},(_,i)=>({c,repetition:i+1})));
  return runItems(items,async({c},stop)=>{
    const p=provider(c);
    if((settings.mode==='demo')!==(p.mode==='demo'))throw new Error('EVALUATION_MODE_MISMATCH');
    return generateWorkflow(c.input,meteredGenerator(p,ledger),limits,stop);
  },{mode:settings.mode,max_repairs:limits.maxRepairs,planned:items.length,repeat,rejudged_from:null},{concurrency:concurrencyOf(settings.concurrency),judge,ledger},signal,save,onInterrupted);
}
export interface SavedEvaluation { id: string; mode: 'demo'|'live'; max_repairs: number; planned: number; repeat: number; items: { case_id: string; repetition: number; record: GenerationRecord }[] }
export class RejudgeError extends Error {}
/** 저장된 계획을 다시 만들지 않고 지금 사례 파일의 기준으로 다시 채점한다. 요청이 달라진 사례는 다른 문제이므로 거부한다. */
export async function rejudgeSuite(raw:unknown, saved:SavedEvaluation, settings:{judge:Judge;ledger?:Ledger;concurrency?:number}, signal:AbortSignal, save:Save) {
  const cases=new Map(SuiteSchema.parse(raw).map(c=>[c.id,c])),ledger=settings.ledger??new Ledger(),{judge}=settings;
  if((saved.mode==='demo')!==(judge.mode==='demo'))throw new RejudgeError('고정 예시 평가는 --demo로, 실제 모델 평가는 --live로만 다시 채점할 수 있습니다.');
  if(saved.mode==='live'&&!ledger.covers('judge'))throw new Error('EVALUATION_BUDGET_REQUIRED');
  const records=new Map<PlannedItem,GenerationRecord>(),changed=new Set<string>();
  for(const s of saved.items){
    const c=cases.get(s.case_id);
    if(!c||canonical(c.input)!==canonical(s.record.request)){changed.add(s.case_id);continue;}
    records.set({c,repetition:s.repetition},s.record);
  }
  if(changed.size)throw new RejudgeError(`사례 파일에 없거나 요청이 달라진 사례가 있어 다시 채점할 수 없습니다: ${[...changed].join(', ')}`);
  return runItems([...records.keys()],async item=>records.get(item)!,{mode:saved.mode,max_repairs:saved.max_repairs,planned:saved.planned,repeat:saved.repeat,rejudged_from:saved.id},{concurrency:concurrencyOf(settings.concurrency),judge,ledger},signal,save);
}
function readinessMarkdown(r:EvaluationSummary):string {
  const m=r.metrics.readiness;
  if(!m.specified)return '## 준비 검사\n\n준비 검사 기대값(readiness_checks)을 지정한 사례가 없습니다.\n\n';
  const pct=(x:{count:number;denominator:number;rate:number|null})=>`${x.rate===null?'미측정':`${(x.rate*100).toFixed(1)}%`} (${x.count}/${x.denominator})`;
  return `## 준비 검사\n\n기대값 지정 ${m.specified}건 중 계획이 만들어져 판정한 ${m.evaluated}건이 분모입니다. 계획이 없어 판정하지 못한 ${m.not_evaluated}건은 제외합니다. 자동 기준 통과(automatic_passed)에는 반영하지 않습니다.\n\n- 판정 일치율: ${pct(m.status_match)}\n- 과잉 차단률(기대 ready → 실제 blocked): ${pct(m.over_block)}\n- 이유 코드 채점 대상: ${m.codes_evaluated}건 (expected_codes 지정)\n\n| 이유 코드 | 정밀도 | 재현율 |\n|---|---|---|\n`+READINESS_CODES.map(code=>`| ${code} | ${pct(m.codes[code].precision)} | ${pct(m.codes[code].recall)} |`).join('\n')+'\n\n| 사례 | 반복 | 기대 | 실제 | 일치 | 기대 코드 | 실제 코드 |\n|---|---:|---|---|---|---|---|\n'+r.rows.filter(x=>x.readiness).map(x=>{const d=x.readiness!;return `| ${x.case_id} | ${x.repetition} | ${d.expected_status} | ${d.actual_status??'판정 안 함'} | ${d.status_matched===null?'-':d.status_matched?'예':'아니오'} | ${d.expected_codes?d.expected_codes.join(', ')||'없음':'미지정'} | ${d.evaluated?d.actual_codes.join(', ')||'없음':'-'} |`;}).join('\n')+'\n\n';
}
function usageMarkdown(r:EvaluationSummary):string {
  const u=r.usage,usd=(v:number|null)=>v===null?'계산 안 함':`$${v.toFixed(4)}`;
  const line=(name:string,role:'generator'|'judge')=>`| ${name} | ${u[role].calls} | ${u[role].input_tokens} | ${u[role].output_tokens} | ${u[role].unknown_usage_calls} | ${u.prices[role]?`$${u.prices[role].input} / $${u.prices[role].output}`:'-'} | ${usd(u[role].usd)} |`;
  const stopped=r.usage.budget_stopped?'\n\n**비용 상한 때문에 멈췄습니다.** 아래 결과는 멈추기 전까지의 것입니다.':'';
  const cut=r.interrupted.length?`\n\n도중에 멈춰 결과로 세지 않은 요청: ${r.interrupted.map(i=>`${i.case_id} / ${i.repetition} (${i.code})`).join(', ')}`:'';
  return `## 쓴 토큰과 비용\n\n상한 ${usd(u.limit_usd)} · 쓴 비용 ${usd(u.spent_usd)}. 사용량을 알 수 없는 호출은 가장 비싼 경우로 계산합니다.${r.rejudged_from?` 다시 채점한 보고서라 채점에 쓴 것만 셉니다(원래 평가 ${r.rejudged_from}).`:''}${stopped}${cut}\n\n| 모델 | 호출 | 입력 토큰 | 출력 토큰 | 사용량 모름 | 100만 토큰당 입력 / 출력 | 비용 |\n|---|---:|---:|---:|---:|---|---:|\n${line('만드는 모델','generator')}\n${line('채점 모델','judge')}\n\n`;
}
export function summaryMarkdown(r:EvaluationSummary):string {
  const percent=(v:number|null)=>v===null?'미측정':`${(v*100).toFixed(1)}%`;
  return `# Workflow 생성 평가 (${r.mode})\n\n${r.scope}\n\n평가 ${r.evaluated}/${r.planned}건 · 중단 ${r.cancelled?'예':'아니오'} · 구조 보정 최대 ${r.max_repairs}회 · 채점 버전 ${r.scoring_version}\n비율 분모는 시도한 ${r.evaluated}건이며 API 실패도 포함합니다. 미시도 사례는 비율에서 제외합니다.\n\n- 구조 통과율: ${percent(r.metrics.structure_pass_rate)}\n- 최초 구조 통과율: ${percent(r.metrics.first_structure_pass_rate)}\n- 예상 상태 일치율: ${percent(r.metrics.expected_status_match_rate)}\n- 자동 기준 동시 통과율: ${percent(r.metrics.automatic_pass_rate)}\n- 모델 호출: ${r.metrics.model_calls} / 보정: ${r.metrics.repairs} / API 재시도: ${r.metrics.api_retries}\n- 선행 조건 검사 통과율: ${percent(r.metrics.prerequisites_pass_rate)} (검사 대상 ${r.metrics.prerequisites_evaluated}건)\n- 계획 검사 통과율: ${percent(r.metrics.plan_checks_pass_rate)} (검사 대상 ${r.metrics.plan_checks_evaluated}건)\n- 내용 점수(채점 모델): ${r.metrics.content?`채점한 것만 평균 ${points(r.metrics.content.all.mean_scored)}, 실패를 0점으로 넣은 평균 ${points(r.metrics.content.all.mean_with_failures)}`:'채점 안 함'}\n- 내용 점수(사람): 미평가\n\n| 사례 | 반복 | 예상 | 결과 | 자동 통과 | 보정 |\n|---|---:|---|---|---|---:|\n`+r.rows.map(x=>`| ${x.case_id} | ${x.repetition} | ${x.expected_status} | ${x.outcome} | ${x.automatic_passed?'예':'아니오'} | ${x.repairs} |`).join('\n')+'\n\n'+usageMarkdown(r)+contentMarkdown(r.rows,r.judge)+readinessMarkdown(r)+'## 선행 조건·계획 검사\n\n'+r.rows.map(x=>`### ${x.case_id} / ${x.repetition}\n\n`+(x.prerequisite_checks.length+x.plan_checks.length?[...x.prerequisite_checks,...x.plan_checks].map(c=>`- ${c.passed?'통과':'미통과'}: ${c.rule}`).join('\n'):'검사 기준 미지정')).join('\n\n')+'\n\n## 사람 검토 항목\n\n'+r.rows.map(x=>`### ${x.case_id} / ${x.repetition}\n\n`+x.human_review.map(h=>`- [ ] ${h.criterion}`).join('\n')).join('\n\n')+'\n';
}

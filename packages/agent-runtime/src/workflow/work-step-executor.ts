import {createHash} from 'node:crypto';
import {executeWorkStep,PROMPTS,type ProviderFailure,type MemorySearcher,type ToolName,type ToolPolicy,type ArtifactReply,type WebSearchReply,type StepDependencies,type WorkStepRequest} from 'agent-ai-execution';
import type {StepInput,StepOutput} from './schema.js';
import {searchConfig} from './web-search.js';
const emptyMetadata=()=>({provider:null,model:null,execution:null,modelCalls:0,toolCalls:[],usage:null});
import type {RunDependencies} from '../agent-runner.js';
import {resolveSettings} from '../providers/config.js';

/**
 * The run record keeps the codes of the IPC contract (docs/ipc-contract.md). Credit exhaustion has no code there yet, so it is
 * recorded as PROVIDER_HTTP, not retryable, and flagged apart for the agent (fallback to another provider, user message).
 */
function providerFields(p:ProviderFailure):Pick<Extract<StepOutput,{ok:false}>,'providerError'|'creditExhausted'> {
  if (p.code!=='PROVIDER_CREDIT') return {providerError:{...p,code:p.code}};
  return {providerError:{code:'PROVIDER_HTTP',retryable:false,...(p.status!==undefined && {status:p.status})},creditExhausted:true};
}
export interface ArtifactContext {runId:string;stepId:string;artifactId:string}
export interface WorkflowDependencies extends RunDependencies {
  allowedTools?:readonly ToolName[];
  readArtifact?:(context:ArtifactContext,signal:AbortSignal)=>Promise<ArtifactReply>;
  onDelta?:(event:{runId:string;stepId:string;delta:string})=>void;
  /** Host override of automatic provider retry. Default: 2 retries for 408, 429, 5xx and network failures. */
  providerRetry?:StepDependencies['providerRetry'];
  /** Host tool policy. MEDIUM tools such as web_search default to ASK. */
  toolPolicy?:Partial<Record<ToolName,ToolPolicy>>;
  /** Host search gateway for web_search, correlated to the run and step that asked. */
  webSearch?:(context:{runId:string;stepId:string},query:string,signal:AbortSignal)=>Promise<WebSearchReply>;
  /** Let the step's model provider run web_search itself (see web-search.ts). Ignored when `webSearch` is given. */
  nativeSearch?:boolean;
  /** Claude's built-in search: searches per request. */
  maxSearches?:number;
  /** Project memory for memory_search (LOW, read-only). */
  memory?:MemorySearcher;
  /** Pass the start of an answer that failed the output contract back with the failure (the agent keeps it in its attempt log). */
  keepRejectedText?:boolean;
  /**
   * Reuse a saved result when a step's input key is unchanged. The key covers the step definition, the resolved model,
   * every bound input value, earlier answers and the executor prompt versions. Return undefined to execute normally.
   */
  reuse?:(context:{stepId:string;inputKey:string})=>StepOutput|undefined;
}

/** SHA-256 over everything that decides a step's answer. Null when the model cannot be resolved (the step will fail anyway). */
export function stepInputKey(input:StepInput,inputs:readonly unknown[],env:NodeJS.ProcessEnv):string|null {
  let model:string;
  try { model=resolveSettings(input.step.provider,env,input.step.workStep?.model).model; } catch { return null; }
  const body=JSON.stringify({v:1,step:input.step,model,inputs,clarifications:input.clarifications ?? [],prompts:PROMPTS});
  return createHash('sha256').update(body,'utf8').digest('hex');
}

export function hostTools(deps:WorkflowDependencies):readonly ToolName[] {
  if (deps.allowedTools) return deps.allowedTools;
  const env=deps.env ?? process.env;
  const names=env.AGENT_RUNTIME_ALLOWED_TOOLS?.split(',').map(name=>name.trim()) ?? [];
  // The providers' own search makes web_search available without listing it (direct: all providers; FactChat: Gemini).
  if (searchConfig(env)) names.push('web_search');
  return (['text_stats','read_artifact','web_search','memory_search'] as const).filter(t=>names.includes(t));
}

// Permission comes from the host. A workflow can request a tool, but cannot grant it.
export async function executeConnectedStep(input:StepInput,deps:WorkflowDependencies):Promise<StepOutput> {
  const spec=input.step.workStep!;
  const inputs:WorkStepRequest['inputs']=[...spec.inputs];
  for (const binding of spec.bindings) {
    if (binding.from==='goal') {
      inputs.push({port:binding.port,type:'text',source:{node:'input',port:'goal'},value:input.goal});
      continue;
    }
    const upstream=input.previous.find(p=>p.stepId===binding.stepId);
    const source={node:binding.stepId,port:binding.outputPort};
    const type=upstream?.outputTypes?.get(binding.outputPort) ?? 'text';
    const value=upstream?.outputs ? upstream.outputs[binding.outputPort] : binding.outputPort==='output' ? upstream?.output : undefined;
    if (value===undefined) return {ok:false,errorCode:'MISSING_INPUT',error:binding.stepId+'.'+binding.outputPort+' 출력이 없습니다.'};
    if (type==='structured') inputs.push({port:binding.port,type,source,value});
    else if (typeof value==='string') inputs.push({port:binding.port,type,source,value});
    else return {ok:false,errorCode:'INVALID_INPUT',error:binding.port+' 입력 자료형이 원본 포트와 다릅니다.'};
  }
  // Earlier answers are a separate input, so the model sees them as user data next to the original task.
  if (input.clarifications?.length) inputs.push({port:'user_clarification',type:'structured',
    source:{node:'input',port:'user_clarification'},value:{answers:input.clarifications.map(c=>({questions:c.questions,answer:c.answer}))}});
  const env=deps.env ?? process.env;
  const inputKey=stepInputKey(input,inputs,env);
  if (inputKey && deps.reuse) {
    const saved=deps.reuse({stepId:input.step.id,inputKey});
    // No request is sent, so this step adds no calls or tokens to the run.
    if (saved?.ok) return {...structuredClone(saved),metadata:{...structuredClone(saved.metadata ?? emptyMetadata()),modelCalls:0,toolCalls:[],usage:null,inputKey}};
  }
  const allowedTools=hostTools(deps);
  const signal=input.signal && deps.signal ? AbortSignal.any([input.signal,deps.signal]) : input.signal ?? deps.signal;
  const runId=input.runId,stepId=input.step.id;
  const read=deps.readArtifact, delta=deps.onDelta, search=deps.webSearch;
  // Message length from the step model's context window, not the library's 10,000 default (v0.58.42).
  const options:StepDependencies={env,allowedTools,autoExcerpt:true,inputLimit:'window',
    ...(runId && read && signal && {readArtifact:(artifactId:string)=>read({runId,stepId,artifactId},signal)}),
    ...(spec.evidence && {citeInputs:spec.evidence.citeInputs,
      ...(spec.evidence.citationRequirements && {citationRequirements:spec.evidence.citationRequirements}),
      ...(spec.evidence.repairCitations!==undefined && {repairCitations:spec.evidence.repairCitations})}),
    ...(spec.maxModelCalls!==undefined && {maxModelCalls:spec.maxModelCalls}),
    // A search needs no signal of its own: without one it simply cannot be cancelled early.
    ...(runId && search && {webSearch:(query:string)=>search({runId,stepId},query,signal ?? new AbortController().signal)}),
    ...(!search && deps.nativeSearch && {nativeSearch:true,...(deps.maxSearches!==undefined && {maxSearches:deps.maxSearches})}),
    ...(deps.memory && {memory:deps.memory}),...(deps.keepRejectedText && {keepRejected:true}),
    ...(deps.toolPolicy && {toolPolicy:deps.toolPolicy}),...(input.approvedTools?.length && {approvedTools:input.approvedTools}),
    ...(deps.providerRetry && {providerRetry:deps.providerRetry}),
    ...(spec.stream && {onDelta:(content:string)=>{
      if (delta && runId && !signal?.aborted) delta({runId,stepId,delta:content});
    }}),...(deps.transport && {transport:deps.transport}),...(signal && {signal})};
  const result=await executeWorkStep({stepId:input.step.id,agent:input.step.agent,provider:input.step.provider,
    execution:spec.execution,guidance:spec.guidance,prompt:spec.prompt,model:spec.model,tools:spec.tools,inputs,outputs:spec.outputs,
    ...(spec.allowClarification && {allowClarification:true})},options);
  // How the excerpt was ranked, what the tools returned and the built-in search's URLs are not in the run record schema (the
  // app contract): they go to the step result, for the agent report and the model reviewer. searchSources in the record made
  // the store refuse to save any run with a built-in search step.
  const {excerptRanking,toolResults,searchSources,...metadata}=result.metadata;
  const resolved={...(metadata.execution && {resolvedExecution:metadata.execution}),metadata:{...structuredClone(metadata),...(inputKey && {inputKey})},
    ...(excerptRanking && {excerptRanking:structuredClone(excerptRanking)}),...(toolResults && {toolResults:structuredClone(toolResults)}),
    ...(searchSources?.length && {searchSources:[...searchSources]})};
  if (result.status==='needs_input') return {ok:false,...resolved,error:'단계를 계속하려면 사용자 답변이 필요합니다.',attention:{kind:'input',questions:result.questions}};
  if (result.status==='needs_approval') return {ok:false,...resolved,error:result.approval.tool+' 도구 실행에 사용자 승인이 필요합니다.',
    attention:{kind:'approval',...structuredClone(result.approval) as typeof result.approval & {args:never}}};
  if (result.status!=='completed') return {ok:false,...resolved,errorCode:result.error.code,error:result.error.message,cancelled:result.status==='cancelled',
    ...(result.error.provider && providerFields(result.error.provider)),
    ...('rejected' in result.error && typeof result.error.rejected==='string' && {rejectedText:result.error.rejected})};
  const values=Object.values(result.outputs);
  // The old text view is still used by the report and by legacy steps.
  const text=values.length===1 && typeof values[0]==='string' ? values[0] : JSON.stringify(result.outputs);
  return {ok:true,...resolved,text,outputs:result.outputs,...(result.citations && {citations:structuredClone(result.citations)})};
}

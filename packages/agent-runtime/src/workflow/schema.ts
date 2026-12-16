import { RuntimeWorkStep,type PortValues } from './work-step-contract.js';
import { z } from 'zod';
import type { ToolTrace } from './tool-trace.js';
import type { ExcerptRanking } from 'agent-ai-execution/step/excerpt-rerank.js';
import type { ToolResultSummary } from 'agent-ai-execution/step/execute.js';
import type { StepMetadata, StepCitation, StepProviderFailure, StepAttention, ToolApproval, Clarification } from './step-metadata.js';
export type { StepAttention, ToolApproval, Clarification };
// 제품 소유 계약의 순차 실행 부분집합. LangGraph 타입은 이 파일에 포함하지 않습니다.
export const WorkflowSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  name: z.string().trim().min(1).max(100),
  steps: z.array(z.object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    agent: z.enum(['planner', 'writer', 'reviewer']).optional(),
    provider: z.enum(['openai', 'gemini', 'claude']),
    workStep: RuntimeWorkStep.optional(),
    reviewBefore: z.boolean().optional(),
    timeoutMs: z.number().int().min(100).max(300_000).optional(),
    tools: z.object({ maxModelCalls: z.number().int().min(1).max(10).default(4), maxToolCalls: z.number().int().min(0).max(20).default(8) }).strict().optional(),
  }).strict()).min(1).max(10),
}).strict().refine(w => new Set(w.steps.map(s => s.id)).size === w.steps.length, '단계 ID는 중복될 수 없습니다.').superRefine((workflow,ctx) => {
  for (const [index, step] of workflow.steps.entries()) {
    if (!step.workStep) {
      if (!step.agent) ctx.addIssue({code:'custom',path:['steps',index,'agent'],message:'기존 단계에는 역할이 필요합니다.'});
      continue;
    }
    const {execution,tools}=step.workStep;
    if (execution==='Model' && (step.agent || (tools!=='Auto' && tools.length)))
      ctx.addIssue({code:'custom',path:['steps',index,'workStep','execution'],message:'Model 모드에는 역할이나 명시적 도구를 지정할 수 없습니다.'});
    if (step.tools) ctx.addIssue({code:'custom',path:['steps',index,'tools'],message:'Work Step 도구는 workStep.tools에 지정하세요.'});
    for (const [i,binding] of step.workStep.bindings.entries()) {
      if (binding.from==='goal') continue;
      const source=workflow.steps.slice(0,index).find(s=>s.id===binding.stepId);
      if (!source || !(source.workStep ? source.workStep.outputs.some(p=>p.name===binding.outputPort) : binding.outputPort==='output'))
        ctx.addIssue({code:'custom',path:['steps',index,'workStep','bindings',i],message:'앞 단계의 선언된 출력 포트가 필요합니다.'});
    }
  }
});
export type Workflow = z.infer<typeof WorkflowSchema>;
export type Step = Workflow['steps'][number];
export interface StepResult {
  id: string; agent?: Step['agent']; provider: Step['provider'];
  status: 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Skipped' | 'Attention' | 'Cancelled';
  resolvedExecution?:'Model'|'Agent'; output?: string; outputs?: PortValues; error?: string; errorCode?: string; agentRunId?: string; toolTrace?: ToolTrace;
  /** Work Step only: provider, model, logical model calls, tool calls, token usage and retries of this step. */
  metadata?: StepMetadata;
  /** Work Step only, Completed: verified quotations linking each output port to its input source. */
  citations?: StepCitation[];
  /** Work Step only, Failed: normalized provider failure behind MODEL_ERROR or AGENT_ERROR. */
  providerError?: StepProviderFailure;
  /** Work Step only, Attention: the step stopped for an answer or a tool approval. */
  attention?: StepAttention;
}
export interface StepInput { runId?:string; signal?: AbortSignal; step: Step; goal: string;
  /** Tools the user approved for this step in an earlier run. */
  approvedTools?: ToolApproval['tool'][];
  /** Answers the user gave to this step's questions, oldest first. */
  clarifications?: Pick<Clarification,'questions'|'answer'>[]; previous: { stepId: string; output: string; outputs?:PortValues; outputTypes?:ReadonlyMap<string,'text'|'url'|'structured'> }[] }
export type StepOutput = ({ ok: true; text: string; outputs?:PortValues; agentRunId?: string; citations?: StepCitation[] } |
  { ok: false; error: string; errorCode?:string; cancelled?:boolean; providerError?: StepProviderFailure; attention?: StepAttention;
    /** The provider account has no credit left (recorded as PROVIDER_HTTP; not saved in the run record). */ creditExhausted?: true;
    /** INVALID_OUTPUT: the start of the answer the model sent (kept in the attempt log only when the host asks for it). */ rejectedText?: string }) &
  { resolvedExecution?:'Model'|'Agent'; toolTrace?: ToolTrace; metadata?: StepMetadata;
    /** How an automatic excerpt was ranked (word overlap, or fused with the Hub reranker). Not saved in the run record. */
    excerptRanking?: ExcerptRanking;
    /** What the step's tools returned (arguments and data or error code), for the model reviewer. Not saved in the run record. */
    toolResults?: ToolResultSummary[];
    /** URLs the provider's built-in search consulted (at most 50). Not saved in the run record. */
    searchSources?: string[] };
export type StepExecutor = (input: StepInput) => Promise<StepOutput>;
export interface WorkflowEvent { stepId: string; status: StepResult['status'] }

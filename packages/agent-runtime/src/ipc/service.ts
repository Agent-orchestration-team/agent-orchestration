import {ArtifactGateway} from './artifact-gateway.js';
import { EVENT_PERSISTENCE, RequestSchema, RequestId, errorResponse, type Message } from './protocol.js';
import { runWorkflow, resumeWorkflow, rerunWorkflow, getResumePlan, getRerunPlan, approveWorkflow, getApprovalPlan, respondWorkflow, getRespondPlan } from '../workflow/runner.js';
import { workflowExecutor, assertWorkflowConfig } from '../workflow/executors.js';
import type { WorkflowStore } from '../workflow/records.js';
import type { WorkflowDependencies } from '../workflow/work-step-executor.js';
import { AgentError } from '../types.js';
import type { WorkflowEvent } from '../workflow/schema.js';

export function createService(store: WorkflowStore, deliver: (message: Message) => void, deps: WorkflowDependencies = {}) {
  // Every event says whether the host should store it; stored events carry a per-request sequence number.
  const sequence = new Map<string, number>();
  const send = (message: Message) => {
    if (message.type !== 'event') return deliver(message);
    const persistence = EVENT_PERSISTENCE[message.event];
    if (persistence === 'transient') return deliver({ ...message, persistence } as Message);
    const seq = (sequence.get(message.requestId) ?? 0) + 1;
    sequence.set(message.requestId, seq);
    deliver({ ...message, persistence, seq } as Message);
  };
  const gateway=new ArtifactGateway(send);
  const seen = new Set<string>();
  let active: { requestId: string; controller: AbortController } | undefined;
  return async (line: string) => {
    let value: unknown;
    try { value = JSON.parse(line); }
    catch { send(errorResponse(null, 'INVALID_JSON', '올바른 JSON 요청이 아닙니다.')); return; }
    const candidate = value && typeof value === 'object' ? (value as Record<string, unknown>).requestId : undefined;
    const id = RequestId.safeParse(candidate).success ? candidate as string : null;
    const parsed = RequestSchema.safeParse(value);
    if (!parsed.success) { send(errorResponse(id, 'INVALID_REQUEST', '프로토콜 버전·메서드·필수 필드·값을 확인하세요.')); return; }
    const request = parsed.data;
    if (seen.has(request.requestId)) { send(errorResponse(id, 'DUPLICATE_REQUEST', '같은 프로세스에서 사용한 requestId입니다.')); return; }
    if (seen.size >= 1000) { send(errorResponse(id, 'SESSION_LIMIT', '처리한 요청이 1,000개입니다. 프로세스를 새로 시작하세요.')); return; }
    seen.add(request.requestId);
    const executes = ['run.start', 'run.resume', 'run.rerun', 'run.approve', 'run.respond'].includes(request.method);
    if (executes && active) { send(errorResponse(id, 'BUSY', '이미 실행 중입니다. 종료 응답을 받은 뒤 새 실행을 요청하세요.')); return; }
    const controller = new AbortController();
    if (executes) active = { requestId: request.requestId, controller };
    const signal = controller.signal;
    const connected:WorkflowDependencies={...deps,
      onDelta:event=>{
        if (signal.aborted) return;
        // Each JSONL frame stays below the host's 64 KiB limit, including JSON escaping.
        let offset=0;
        while (offset<event.delta.length && !signal.aborted) {
          let end=Math.min(offset+4096,event.delta.length);
          const last=event.delta.charCodeAt(end-1);
          if (end<event.delta.length && last>=0xd800 && last<=0xdbff) end--;
          send({protocolVersion:1,type:'event',requestId:request.requestId,event:'step.delta',...event,delta:event.delta.slice(offset,end)});
          offset=end;
        }
        deps.onDelta?.(event);
      },
      readArtifact:deps.readArtifact ?? ((context,s)=>gateway.read(request.requestId,context,s)),
      webSearch:deps.webSearch ?? ((context,query,s)=>gateway.search(request.requestId,context,query,s)),
    };
    try {
      let data: unknown;
      const onEvent = (event: WorkflowEvent) => send({ protocolVersion: 1, type: 'event', requestId: request.requestId, event: 'step.status', ...event });
      if (request.method==='tool.respond') {
        const {callId,runId,stepId,reply}=request.params;
        if (!gateway.respond(callId,runId,stepId,reply)) {send(errorResponse(id,'UNKNOWN_TOOL_CALL','대기 중인 도구 요청과 일치하지 않습니다.'));return;}
        data={accepted:true};
      } else if (request.method === 'run.cancel') {
        if (!active || active.requestId !== request.params.targetRequestId) {
          send(errorResponse(id, 'NOT_RUNNING', '해당 요청은 이 프로세스에서 실행 중이 아닙니다.')); return;
        }
        active.controller.abort();
        data = { targetRequestId: active.requestId, accepted: true };
      } else if (request.method === 'run.list') data = { runs: store.list() };
      else if (request.method === 'run.get') {
        const run = store.get(request.params.runId);
        if (!run) { send(errorResponse(id, 'RUN_NOT_FOUND', '실행 ID를 찾을 수 없습니다.')); return; }
        data = { run };
      } else if (request.method === 'run.resume' || request.method === 'run.rerun' || request.method === 'run.approve' || request.method === 'run.respond') {
        const { runId, mode } = request.params;
        if (!store.get(runId)) { send(errorResponse(id, 'RUN_NOT_FOUND', '실행 ID를 찾을 수 없습니다.')); return; }
        const execute = workflowExecutor(mode,connected);
        if (request.method === 'run.respond') {
          const { source, index } = getRespondPlan(runId, request.params.stepId, store, mode);
          if (mode === 'live') assertWorkflowConfig({ ...source.snapshot, steps: source.snapshot.steps.slice(index) }, deps.env ?? process.env);
          data = { run: await respondWorkflow(runId, request.params.stepId, request.params.answer, execute, onEvent, { store, mode, signal }) };
        } else if (request.method === 'run.approve') {
          const { source, index } = getApprovalPlan(runId, request.params.stepId, store, mode);
          if (mode === 'live') assertWorkflowConfig({ ...source.snapshot, steps: source.snapshot.steps.slice(index) }, deps.env ?? process.env);
          data = { run: await approveWorkflow(runId, request.params.stepId, execute, onEvent, { store, mode, signal }) };
        } else if (request.method === 'run.resume') {
          const { source, remaining } = getResumePlan(runId, store, mode, request.params.recoverInterrupted);
          if (mode === 'live' && remaining.length) assertWorkflowConfig({ ...source.snapshot, steps: remaining }, deps.env ?? process.env);
          data = { run: await resumeWorkflow(runId, execute, onEvent, { store, mode, signal, recoverInterrupted: request.params.recoverInterrupted }) };
        } else {
          const { source, index } = getRerunPlan(runId, request.params.stepId, store, mode);
          if (mode === 'live') assertWorkflowConfig({ ...source.snapshot, steps: source.snapshot.steps.slice(index) }, deps.env ?? process.env);
          data = { run: await rerunWorkflow(runId, request.params.stepId, execute, onEvent, { store, mode, signal }) };
        }
      } else {
        const { mode, workflow, goal } = request.params;
        if (mode === 'live') assertWorkflowConfig(workflow, deps.env ?? process.env);
        const run = await runWorkflow(workflow, goal, workflowExecutor(mode,connected),
          onEvent,
          { store, mode, signal });
        data = { run };
      }
      send({ protocolVersion: 1, type: 'response', requestId: request.requestId, ok: true, data });
    } catch (e) {
      send(errorResponse(id, e instanceof AgentError ? 'OPERATION_FAILED' : 'INTERNAL_ERROR',
        e instanceof AgentError ? e.message : '요청 처리 중 내부 오류가 발생했습니다.'));
    } finally { if (active?.controller === controller) active = undefined; sequence.delete(request.requestId); }
  };
}

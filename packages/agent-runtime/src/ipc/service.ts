import { z } from 'zod';
import { RequestSchema, RequestId, errorResponse, type Message } from './protocol.js';
import { runWorkflow, resumeWorkflow, rerunWorkflow, getResumePlan, getRerunPlan, approveWorkflow, getApprovalPlan } from '../workflow/runner.js';
import { demoExecutor, liveExecutor, assertWorkflowConfig } from '../workflow/executors.js';
import type { WorkflowStore } from '../workflow/records.js';
import type { RunDependencies } from '../agent-runner.js';
import { AgentError } from '../types.js';
import type { WorkflowEvent } from '../workflow/schema.js';
import { desktopTask, desktopResumePlan, RunNotFoundError, ResumeStateError, ApprovalDecidedError } from '../task/desktop.js';
import { ResumeError, ResumeFromError, ResumeExcludeError, ApprovalError } from '../execution/resume.js';
import { ExecutionSaveError } from '../execution/store.js';
import { PlanUnreadableError } from '../task/saved-plan.js';

// task.run-only error codes (KAN-28). Other failures keep the existing codes.
class TaskRunError extends Error { constructor(readonly code: 'TASK_NOT_FOUND' | 'RUN_NOT_FOUND' | 'SAVE_ERROR' | 'PLAN_UNREADABLE', message: string) { super(message); } }
// task.run and task.resume failures: a missing plan, a failed save, or a plan or input that cannot run (OPERATION_FAILED).
function taskFailure(e: unknown): unknown {
  if (e instanceof AgentError) return e;
  if (e instanceof RunNotFoundError) return new TaskRunError('RUN_NOT_FOUND', e.message);
  // A run that cannot be resumed (KAN-46): its state, or a record that does not read back.
  if (e instanceof ResumeStateError || e instanceof ResumeError || e instanceof ResumeFromError || e instanceof ResumeExcludeError
    || e instanceof ApprovalError || e instanceof ApprovalDecidedError) return new AgentError(e.message);
  if (e instanceof ExecutionSaveError) return new TaskRunError('SAVE_ERROR', e.message);
  if (e instanceof PlanUnreadableError) return new TaskRunError('PLAN_UNREADABLE', e.message);
  if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return new TaskRunError('TASK_NOT_FOUND', '계획 ID를 찾을 수 없습니다.');
  if (e instanceof z.ZodError || (e instanceof Error && ['TASK_RECORD_REQUIRED', 'REQUEST_INPUT_OVERRIDE', 'RECORD_LIMIT'].includes(e.message)))
    return new AgentError('저장된 계획 또는 입력을 실행할 수 없습니다. 계획 기록과 입력 이름을 확인하세요.');
  return e;
}
export function createService(store: WorkflowStore, send: (message: Message) => void, deps: RunDependencies = {}, tasks: { root?: string } = {}) {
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
    const executes = ['run.start', 'run.resume', 'run.rerun', 'run.approve', 'task.run', 'task.resume', 'task.approve'].includes(request.method);
    if (executes && active) { send(errorResponse(id, 'BUSY', '이미 실행 중입니다. 종료 응답을 받은 뒤 새 실행을 요청하세요.')); return; }
    const controller = new AbortController();
    if (executes) active = { requestId: request.requestId, controller };
    const signal = controller.signal;
    try {
      let data: unknown;
      const onEvent = (event: WorkflowEvent) => send({ protocolVersion: 1, type: 'event', requestId: request.requestId, event: 'step.status', ...event });
      if (request.method === 'run.cancel') {
        if (!active || active.requestId !== request.params.targetRequestId) {
          send(errorResponse(id, 'NOT_RUNNING', '해당 요청은 이 프로세스에서 실행 중이 아닙니다.')); return;
        }
        active.controller.abort();
        data = { targetRequestId: active.requestId, accepted: true };
      } else if (request.method === 'task.run') {
        // Same engine, storage (desktop-tasks) and response fields as the desktop agent_task run.
        try {
          data = await desktopTask({ action: 'run', ...request.params }, { ...(tasks.root ? { root: tasks.root } : {}),
            env: deps.env ?? process.env, signal, onStep: onEvent });
        } catch (e) { throw taskFailure(e); }
      } else if (request.method === 'task.resume') {
        // The same function as the one-shot agent_task path (desktopTask action resume); new record, same response fields.
        try {
          data = await desktopTask({ action: 'resume', ...request.params }, { ...(tasks.root ? { root: tasks.root } : {}),
            env: deps.env ?? process.env, signal, onStep: onEvent });
        } catch (e) { throw taskFailure(e); }
      } else if (request.method === 'task.approve') {
        // The same function as the one-shot agent_task path (desktopTask action approve).
        try {
          data = await desktopTask({ action: 'approve', ...request.params }, { ...(tasks.root ? { root: tasks.root } : {}),
            env: deps.env ?? process.env, signal, onStep: onEvent });
        } catch (e) { throw taskFailure(e); }
      } else if (request.method === 'task.resumePlan') {
        try { data = await desktopResumePlan(request.params, tasks.root ? { root: tasks.root } : {}); }
        catch (e) { throw taskFailure(e); }
      } else if (request.method === 'run.list') data = { runs: store.list() };
      else if (request.method === 'run.get') {
        const run = store.get(request.params.runId);
        if (!run) { send(errorResponse(id, 'RUN_NOT_FOUND', '실행 ID를 찾을 수 없습니다.')); return; }
        data = { run };
      } else if (request.method === 'run.resume' || request.method === 'run.rerun' || request.method === 'run.approve') {
        const { runId, mode } = request.params;
        if (!store.get(runId)) { send(errorResponse(id, 'RUN_NOT_FOUND', '실행 ID를 찾을 수 없습니다.')); return; }
        const execute = mode === 'demo' ? demoExecutor : liveExecutor(deps);
        if (request.method === 'run.approve') {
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
        const run = await runWorkflow(workflow, goal, mode === 'demo' ? demoExecutor : liveExecutor(deps),
          onEvent,
          { store, mode, signal });
        data = { run };
      }
      send({ protocolVersion: 1, type: 'response', requestId: request.requestId, ok: true, data });
    } catch (e) {
      if (e instanceof TaskRunError) { send(errorResponse(id, e.code, e.message)); return; }
      send(errorResponse(id, e instanceof AgentError ? 'OPERATION_FAILED' : 'INTERNAL_ERROR',
        e instanceof AgentError ? e.message : '요청 처리 중 내부 오류가 발생했습니다.'));
    } finally { if (active?.controller === controller) active = undefined; }
  };
}

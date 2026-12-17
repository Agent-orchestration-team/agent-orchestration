import { assessReadiness, type ReadinessReport } from './readiness.js';
import { ExecutionSaveError } from './store.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GeneratorRequestSchema } from '../generator/schema.js';
import { validateDraft } from '../generator/validate.js';
import { runStep, failureOf, STEP_CONTEXT_CHARS, type StepCall, type StepRevision } from './step.js';
import { ReadyQueue, runSlots, saveQueue } from './scheduler.js';
import { writerIds, type Attempt, type NodeRun } from './node-runs.js';

export { STEP_CONTEXT_CHARS, type StepCall } from './step.js';
export { nodeRunsOf, type NodeRun, type Attempt } from './node-runs.js';
/** Work-step lifecycle, using the sidecar `step.status` values. Input and output nodes have no events.
 * Attention means only "a person has to look": the run ended as needs_review at this review step. */
export type StepStatus = 'Running' | 'Completed' | 'Attention' | 'Failed' | 'Cancelled' | 'Skipped';
export type StepObserver = (event: { stepId: string; status: StepStatus; runId: string }) => void;
// Reserve the remaining space for original inputs, task instructions and JSON framing.
const INTERMEDIATE_OUTPUT_CHARS = STEP_CONTEXT_CHARS * 0.6;

export const ExecutionInput = z.record(z.string(), z.string().min(1).max(20000));
export const RevisionOptions = z.object({ maxRevisions: z.number().int().min(0).max(3).default(2) }).strict();
export interface ExecutionRecord {
  id: string; status: 'checked' | 'running' | 'completed' | 'needs_review' | 'failed' | 'cancelled';
  readiness?: ReadinessReport;
  revised_from?: string;
  user_feedback?: string;
  resumed_from?: string;
  reused_steps?: number;
  snapshot?: { version: 1; generation: unknown; inputs: Record<string, string>; max_revisions: number };
  revisions: number;
  current_node: string | null;
  updated_at: string;
  steps: { attempt: number; node_id: string; outputs: Record<string, string>; verdict: string | null; issues: string[] }[];
  output: Record<string, string>; error: string | null;
  diagnostic?: { node_id: string | null; phase: string; message: string; fields: string[] };
  // Run · NodeRun · Attempt (KAN-29). Present on records that reached the running state; older records lack them.
  record_version?: 2;
  started_at?: string;
  completed_at?: string | null;
  /** Work steps run at once in this run. KAN-29 fixes it at 1. */
  concurrency?: number;
  node_runs?: NodeRun[];
}
/** Work steps run at once. Fixed at 1 until KAN-40 opens parallel runs. */
const CONCURRENCY = 1;
// Only text ports and LLM steps are supported; reject unsupported graphs before any call.
export async function executeDraft(saved: unknown, rawInputs: unknown, call: StepCall, signal: AbortSignal, options: { maxRevisions?: number } = {}, hooks: { checkpoint?: (record: ExecutionRecord) => Promise<void>; checkOnly?: boolean; onStep?: StepObserver } = {}): Promise<ExecutionRecord> {
  const record: ExecutionRecord = { id: randomUUID(), status: 'failed', current_node: null, updated_at: new Date().toISOString(), revisions: 0, steps: [], output: {}, error: null };
  // Checkpoints are written one after another, in call order, each with the record as it was at the call.
  const save = saveQueue(async (copy: ExecutionRecord) => { await hooks.checkpoint?.(copy); });
  const persist = async () => {
    record.updated_at = new Date().toISOString();
    try { await save(structuredClone(record)); } catch (cause) { throw new ExecutionSaveError(cause); }
  };
  let phase = 'input_validation';
  let activeNode: string | null = null;
  // Events are sent after the matching checkpoint is saved; an observer never affects execution.
  const emit = (stepId: string, status: StepStatus) => { try { hooks.onStep?.({ stepId, status, runId: record.id }); } catch { /* ignore */ } };
  let order: string[] = [];
  const done = new Set<string>();
  let running: string | null = null, routing: string | null = null;
  // The attempt in progress, closed when it completes or when the run stops.
  let open: { run: NodeRun; attempt: Attempt } | null = null;
  const now = () => new Date().toISOString();
  try {
    const { maxRevisions } = RevisionOptions.parse(options);
    const envelope = z.object({ outcome: z.literal('draft'), request: GeneratorRequestSchema, response: z.unknown() }).parse(saved);
    const checked = validateDraft(envelope.response, envelope.request);
    if (!checked.validation.passed || !checked.response?.workflow) throw new Error('INVALID_WORKFLOW');
    const workflow = checked.response.workflow;
    const inputNode = workflow.nodes.find(n => n.type === 'input')!;
    const values = ExecutionInput.parse(rawInputs);
    if (Object.keys(values).some(k => !inputNode.output_ports.some(p => p.name === k))) throw new Error('UNKNOWN_INPUT');
    record.readiness = assessReadiness(workflow, values);
    if (record.readiness.status === 'blocked') {
      record.error = record.readiness.issues[0]!.code;
      record.diagnostic = { node_id: record.readiness.issues[0]!.node_id, phase: 'readiness',
        message: '실행 준비가 필요합니다. readiness.issues의 자료·도구·담당자 지원 항목을 확인하세요.', fields: [] };
      await persist(); return record;
    }
    if (hooks.checkOnly) { record.status = 'checked'; await persist(); return record; }
    record.snapshot = structuredClone({ version: 1 as const, generation: envelope, inputs: values, max_revisions: maxRevisions });
    record.status = 'running';
    Object.assign(record, { record_version: 2 as const, started_at: record.updated_at, completed_at: null, concurrency: CONCURRENCY,
      node_runs: workflow.nodes.filter(n => n.type === 'work_step').map((n): NodeRun => ({ node_id: n.id, status: 'pending', started_at: null, completed_at: null, attempts: [] })) });
    await persist();
    order = workOrder(workflow);
    const nodeRun = (id: string) => record.node_runs!.find(r => r.node_id === id);
    const byId = new Map(workflow.nodes.map(n => [n.id, n]));
    const results = new Map<string, Record<string, string>>([[inputNode.id, values]]);
    const deps = new Map(workflow.nodes.map(n => [n.id, workflow.edges.filter(e => e.target_node === n.id).map(e => e.source_node)]));
    const queue = new ReadyQueue(deps, workflow.nodes.filter(n => n.type !== 'input').map(n => n.id), [inputNode.id]);
    const writers = writerIds(workflow);
    // Writers re-run for the current automatic revision, by node ID.
    let revisions = new Map<string, StepRevision>();
    await runSlots(queue, CONCURRENCY, signal, async id => {
      const n = byId.get(id)!;
      activeNode = n.id; record.current_node = n.id; phase = 'input_routing';
      routing = n.type === 'work_step' ? n.id : null;
      const tracked = n.type === 'work_step' ? nodeRun(n.id) : undefined;
      if (tracked) {
        const attempt: Attempt = { sequence: tracked.attempts.length + 1, cause: tracked.attempts.length ? 'revision' : 'initial', status: 'running', started_at: now(), completed_at: null };
        tracked.attempts.push(attempt); tracked.status = 'running'; tracked.started_at ??= attempt.started_at; tracked.completed_at = null;
        open = { run: tracked, attempt };
      }
      const inputs: Record<string, string> = {};
      for (const e of workflow.edges.filter(e => e.target_node === n.id)) {
        const v = results.get(e.source_node)![e.source_port];
        if (v !== undefined) inputs[e.target_port] = v;
      }
      for (const p of n.input_ports) if (p.required && !inputs[p.name]?.trim()) throw new Error('MISSING_STEP_INPUT');
      if (n.type === 'output') { record.output = inputs; return true; }
      const isReview = n.task!.kind === 'final_review';
      // A work product may feed several consumers. Budget for the tightest downstream
      // fan-in; leave room for JSON, task instructions and the original request.
      const outputLengthTargets: Record<string, number> = {};
      for (const port of n.output_ports) {
        const consumers = workflow.edges.filter(edge => edge.source_node === n.id && edge.source_port === port.name
          && workflow.nodes.some(target => target.id === edge.target_node && target.type === 'work_step'));
        if (consumers.length) {
          const fanIn = Math.max(...consumers.map(edge => workflow.edges.filter(input => input.target_node === edge.target_node).length));
          outputLengthTargets[port.name] = Math.floor(INTERMEDIATE_OUTPUT_CHARS / fanIn);
        }
      }
      const result = await runStep({
        node: n, intent: checked.response!.intent, inputs, revision: revisions.get(n.id) ?? null, reviewRound: record.revisions,
        limits: { contextChars: STEP_CONTEXT_CHARS, outputChars: outputLengthTargets }, signal,
        beforeCall: async () => {
          await persist();
          running = n.id; done.delete(n.id); emit(n.id, 'Running');
        },
      }, call);
      if (!result.ok) { phase = result.phase; throw new StepFailed(result.cause, result); }
      phase = 'output_validation';
      const outputs = result.outputs;
      record.steps.push({ attempt: record.steps.filter(s => s.node_id === n.id).length + 1, node_id: n.id, outputs, verdict: result.verdict, issues: result.issues });
      results.set(n.id, outputs);
      if (open) {
        const at = now();
        Object.assign(open.attempt, { status: 'completed', completed_at: at, step_index: record.steps.length - 1 });
        Object.assign(open.run, { status: 'completed', completed_at: at });
        open = null;
      }
      await persist();
      const revisionRequested = isReview && (result.verdict !== 'pass' || result.issues.length > 0);
      running = null; routing = null; done.add(n.id);
      if (revisionRequested) {
        // Only a run that stops for a person (needs_review) shows the review as Attention.
        const handOver = async () => { record.status = 'needs_review'; nodeRun(n.id)!.status = 'attention'; record.completed_at = now(); await persist(); emit(n.id, 'Attention'); throw new HandOver(); };
        if (record.revisions >= maxRevisions) return handOver();
        // Every writer of the review re-runs (design D5); a sequential plan has exactly one.
        const previous = writers.map(w => ({ node: byId.get(w)!, step: [...record.steps].reverse().find(step => step.node_id === w) }));
        if (!previous.length || previous.some(p => !p.step)) return handOver();
        // An automatic revision follows: the review step itself finished, then the writers and the review run again.
        emit(n.id, 'Completed');
        const issues = result.issues.length ? result.issues : ['최종 검토가 수정 필요로 판정했습니다. 원본과 사용자 요구사항을 다시 대조하여 전체 산출물을 수정하세요.'];
        revisions = new Map(previous.map(p => [p.node.id, { node_id: p.node.id, previous_outputs: p.step!.outputs, issues, original_inputs: values }]));
        record.revisions++;
        for (const p of previous) { results.delete(p.node.id); done.delete(p.node.id); nodeRun(p.node.id)!.status = 'pending'; }
        results.delete(n.id); done.delete(n.id); nodeRun(n.id)!.status = 'pending';
        queue.requeue([...previous.map(p => p.node.id), n.id]);
        return false;
      }
      emit(n.id, 'Completed');
      return true;
    });
    record.status = 'completed'; record.current_node = null;
  } catch (e) {
    if (e instanceof ExecutionSaveError) throw e;
    // needs_review was saved and reported where it happened, as before.
    if (e instanceof HandOver) return record;
    {
      const cause = e instanceof StepFailed ? e.cause : e;
      record.status = signal.aborted ? 'cancelled' : 'failed';
      // Never persist arbitrary provider error messages or raw malformed responses.
      const failure = e instanceof StepFailed ? e.result : failureOf(cause, phase);
      record.error = signal.aborted ? 'CANCELLED_OR_TIMEOUT' : failure.code;
      const message = signal.aborted ? '취소 또는 전체 실행 제한 시간 초과로 중단했습니다.' : failure.message;
      record.diagnostic = { node_id: activeNode, phase, message, fields: failure.fields };
      closeNodeRuns(record, open, record.status, signal.aborted ? null : { code: failure.code, phase }, now());
    }
  }
  if (record.node_runs) record.completed_at ??= now();
  await persist();
  if (record.status === 'failed' || record.status === 'cancelled') {
    // Same shape as the sidecar workflow path: the stopped step, then Skipped for the steps that did not run.
    const target = running ?? routing ?? (record.status === 'cancelled' ? order.find(id => !done.has(id)) ?? null : null);
    if (target) {
      emit(target, record.status === 'cancelled' ? 'Cancelled' : 'Failed');
      for (const id of order.slice(order.indexOf(target) + 1)) if (!done.has(id)) emit(id, 'Skipped');
    }
  }
  return record;
}
/** A step attempt failed; carries the step's stored error. */
class StepFailed extends Error { constructor(override readonly cause: unknown, readonly result: { code: string; message: string; fields: string[] }) { super(result.code); } }
/** The run stopped for a person (needs_review); already saved and reported. */
class HandOver extends Error {}
/** When a run stops: the open attempt fails or is cancelled, and work steps that never started are skipped. */
function closeNodeRuns(record: ExecutionRecord, open: { run: NodeRun; attempt: Attempt } | null, status: 'failed' | 'cancelled', error: { code: string; phase: string } | null, at: string) {
  if (!record.node_runs) return;
  if (open) {
    Object.assign(open.attempt, { status, completed_at: at, ...(error ? { error } : {}) });
    Object.assign(open.run, { status, completed_at: at });
  }
  for (const r of record.node_runs) if (r.status === 'pending' || r.status === 'queued') r.status = 'skipped';
}
/** The unique execution order of work steps; validation only admits sequential graphs. */
function workOrder(workflow: { nodes: { id: string; type: string }[]; edges: { source_node: string; target_node: string }[] }): string[] {
  const seen = new Set(workflow.nodes.filter(n => n.type === 'input').map(n => n.id));
  const left = workflow.nodes.filter(n => n.type !== 'input'), result: string[] = [];
  while (left.length) {
    const i = left.findIndex(n => workflow.edges.filter(e => e.target_node === n.id).every(e => seen.has(e.source_node)));
    if (i < 0) break;
    const [n] = left.splice(i, 1);
    seen.add(n!.id); if (n!.type === 'work_step') result.push(n!.id);
  }
  return result;
}

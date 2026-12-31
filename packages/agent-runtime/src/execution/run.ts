import { assessReadiness, type ReadinessReport } from './readiness.js';
import { ExecutionSaveError } from './store.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { GeneratorRequestSchema, hitlPolicy, type DraftResponse, type GeneratorRequest } from '../generator/schema.js';
import { validateDraft } from '../generator/validate.js';
import type { InputRef } from './node-runs.js';
import { runStep, stepPrompt, failureOf, STEP_CONTEXT_CHARS, type StepCall, type StepRevision } from './step.js';
import { stopFailure } from './errors.js';
import { ReadyQueue, runSlots, saveQueue } from './scheduler.js';
import { writerIds, type Attempt, type NodeRun } from './node-runs.js';
import { exclusionPlan, rejectImpact } from './partial.js';
import { outputLengthTargets } from './context.js';
import { finalOutput, type OutputFrom } from './final-output.js';
import { IntentChangesSchema, type IntentChanges } from './request-updates.js';

export { STEP_CONTEXT_CHARS, type StepCall } from './step.js';
export { nodeRunsOf, type NodeRun, type Attempt } from './node-runs.js';
/** Work-step lifecycle, using the sidecar `step.status` values. Input and output nodes have no events.
 * Attention means only "a person has to look": the run ended as needs_review at this review step, or (reason approval,
 * KAN-64) the step waits for the person's approval before it runs. */
export type StepStatus = 'Running' | 'Completed' | 'Attention' | 'Failed' | 'Cancelled' | 'Skipped';
/** sequence counts events of one run from 1 (KAN-40); reason explains a Skipped step. */
/** reused (KAN-46): a resumed run took this step's result from the original record without a model call. */
export type StepObserver = (event: { stepId: string; status: StepStatus; runId: string; sequence: number; reason?: EventReason; reused?: true }) => void;

export const ExecutionInput = z.record(z.string(), z.string().min(1).max(20000));
export const RevisionOptions = z.object({ maxRevisions: z.number().int().min(0).max(3).default(2) }).strict();
export interface ExecutionRecord {
  /** waiting_approval (KAN-64): the run stopped before approval points and ended; approving makes a new run. */
  id: string; status: 'checked' | 'running' | 'completed' | 'needs_review' | 'failed' | 'cancelled' | 'waiting_approval';
  readiness?: ReadinessReport;
  revised_from?: string;
  user_feedback?: string;
  resumed_from?: string;
  /** How a resumed run was made: a plain resume (KAN-46) or from_step with the chosen nodes (KAN-47); recovered_interrupted when the original was left running. */
  /** approval (KAN-64): made by task.approve; approved and rejected (KAN-72) list the steps that decision named, each only when it named some. */
  resume?: { kind: 'resume' | 'from_step' | 'partial' | 'approval'; from?: string[]; excluded?: string[]; approved?: string[]; rejected?: string[]; recovered_interrupted?: true };
  /** Approval decisions of this run chain (KAN-64): those carried from earlier runs and the one that made this run. */
  approvals?: Approval[];
  /**
   * A run that continued with what was obtained: the failed steps the person left out (KAN-49) and the steps the person
   * rejected (KAN-72, present only when there are some). Its results may be partial. A run the rejection ended
   * (APPROVAL_REJECTED) makes no result, so its rejected steps are not listed here.
   */
  partial?: { excluded: string[]; rejected?: string[] };
  reused_steps?: number;
  snapshot?: { version: 1; generation: unknown; inputs: Record<string, string>; max_revisions: number };
  revisions: number;
  current_node: string | null;
  updated_at: string;
  steps: { attempt: number; node_id: string; outputs: Record<string, string>; verdict: string | null; issues: string[] }[];
  output: Record<string, string>; error: string | null;
  /** Only when the result is not the final review's answer as is (KAN-105, final-output.ts). */
  output_from?: OutputFrom;
  diagnostic?: { node_id: string | null; phase: string; message: string; fields: string[] };
  // Run · NodeRun · Attempt (KAN-29). Present on records that reached the running state; older records lack them.
  record_version?: 2;
  started_at?: string;
  completed_at?: string | null;
  /** Work steps run at once in this run (KAN-29: 1; KAN-40: default 4, 1–8). */
  concurrency?: number;
  node_runs?: NodeRun[];
}
/** Default work steps run at once (GitBook: 4 per run). Options and AGENT_RUN_CONCURRENCY choose 1–8. */
export const DEFAULT_CONCURRENCY = 4;
export const ConcurrencyOption = z.number().int().min(1).max(8);
/** The concurrency from the environment, or the default when unset or not an integer 1–8. */
export function envConcurrency(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.AGENT_RUN_CONCURRENCY?.trim();
  const parsed = raw && /^\d+$/.test(raw) ? ConcurrencyOption.safeParse(Number(raw)) : null;
  return parsed?.success ? parsed.data : DEFAULT_CONCURRENCY;
}
/** Retryable API failures (KAN-32, KAN-54): rate limit and server errors, retried up to twice after the first attempt. Output contract failures are not. */
const RETRIES = 2;
/** The longest wait before a retry; also the upper bound of the retryDelayMs option. */
const MAX_RETRY_WAIT_MS = 60_000;
/**
 * The wait before the next attempt (KAN-54): the server's Retry-After, or else exponential backoff (1x, 2x the base delay).
 * Null means do not retry: the server asked for longer than the limit. Calling earlier would ignore the server, and waiting
 * would hold a run slot until the whole-run time limit and hide the API error behind RUN_TIMEOUT.
 */
function retryWait(serverMs: number | null, baseMs: number, retry: number): number | null {
  if (serverMs !== null) return serverMs <= MAX_RETRY_WAIT_MS ? serverMs : null;
  return Math.min(MAX_RETRY_WAIT_MS, baseMs * 2 ** retry);
}
/** exclude (KAN-49): work steps left out of the run (they do not run); see partial.ts for what can still run. */
/** approved (KAN-64): approval points (`hitl_policy: before_run`) that run without asking; any other one waits. */
/** rejected (KAN-72): approval points the person rejected; left out like exclude. When the final review cannot run because of
 * them, only the steps in saved (those a resumed run replays without a model call) run and the run ends as APPROVAL_REJECTED. */
export interface ExecuteOptions { maxRevisions?: number; concurrency?: number; retryDelayMs?: number; exclude?: string[]; approved?: string[]; rejected?: string[]; saved?: string[] }
/** The run's error when a rejection leaves no way to the final review (KAN-72, design 3.3). Its status is cancelled. */
export const APPROVAL_REJECTED = 'APPROVAL_REJECTED';
/** One approval decision (KAN-64, design 4.2). asked_in: the run that waited at the step. No approver is recorded. */
export interface Approval { node_id: string; decision: 'approved' | 'rejected'; decided_at: string; asked_in: string }
// Only text ports and LLM steps are supported; reject unsupported graphs before any call.
export function executeDraft(saved: unknown, rawInputs: unknown, call: StepCall, signal: AbortSignal, options: ExecuteOptions = {}, hooks: ExecuteHooks = {}): Promise<ExecutionRecord> {
  return execute(saved, rawInputs, call, signal, options, hooks, validateDraft);
}
/** id: the run ID to use (KAN-64: task.approve names the new run in its decision mark before the run starts). */
type ExecuteHooks = { checkpoint?: (record: ExecutionRecord) => Promise<void>; checkOnly?: boolean; onStep?: StepObserver; id?: string };
async function execute(saved: unknown, rawInputs: unknown, call: StepCall, signal: AbortSignal, options: ExecuteOptions, hooks: ExecuteHooks,
  check: (value: unknown, request: GeneratorRequest) => { response: DraftResponse | null; validation: { passed: boolean } }): Promise<ExecutionRecord> {
  const record: ExecutionRecord = { id: hooks.id ?? randomUUID(), status: 'failed', current_node: null, updated_at: new Date().toISOString(), revisions: 0, steps: [], output: {}, error: null };
  // Checkpoints are written one after another, in call order, each with the record as it was at the call.
  const save = saveQueue(async (copy: ExecutionRecord) => { await hooks.checkpoint?.(copy); });
  const persist = async () => {
    record.updated_at = new Date().toISOString();
    try { await save(structuredClone(record)); } catch (cause) { throw new ExecutionSaveError(cause); }
  };
  let phase = 'input_validation';
  let activeNode: string | null = null;
  // Events are sent after the matching checkpoint is saved; an observer never affects execution.
  let sequence = 0;
  const emit = (stepId: string, status: StepStatus, reason?: EventReason) => {
    const event = { stepId, status, runId: record.id, sequence: ++sequence, ...(reason ? { reason } : {}) };
    try { hooks.onStep?.(event); } catch { /* ignore */ }
  };
  let order: string[] = [];
  // Work steps finished for good (done), running now, and stopped by cancellation, in the order they were seen.
  const done = new Set<string>(), running = new Set<string>(), stopped: string[] = [];
  // The attempt in progress per work step.
  const open = new Map<string, { run: NodeRun; attempt: Attempt }>();
  // The first failure decides the run's error; independent branches still run to the end.
  // Events of the failure that ends the run go out after the final save, as before KAN-40.
  const deferred: Array<[string, StepStatus, SkipReason?]> = [];
  let firstFailure: { node: string | null; phase: string; code: string; message: string; fields: string[] } | null = null;
  const now = () => new Date().toISOString();
  try {
    const { maxRevisions } = RevisionOptions.parse({ ...(options.maxRevisions !== undefined ? { maxRevisions: options.maxRevisions } : {}) });
    const concurrency = options.concurrency === undefined ? envConcurrency() : ConcurrencyOption.parse(options.concurrency);
    const retryDelay = z.number().int().min(0).max(MAX_RETRY_WAIT_MS).parse(options.retryDelayMs ?? 1000);
    const envelope = z.object({ outcome: z.literal('draft'), request: GeneratorRequestSchema, response: z.unknown() }).parse(saved);
    const checked = check(envelope.response, envelope.request);
    if (!checked.validation.passed || !checked.response?.workflow) throw new Error('INVALID_WORKFLOW');
    const workflow = checked.response.workflow;
    // An edited plan's changes since the first one (KAN-103): kept in the snapshot, so resuming and approving send the same.
    const edited = z.object({ request_updates: IntentChangesSchema.optional() }).parse(saved);
    const exclude = z.array(z.string()).max(200).parse(options.exclude ?? []);
    if (exclude.some(id => !workflow.nodes.some(n => n.id === id && n.type === 'work_step'))) throw new Error('INVALID_EXCLUDE');
    const approved = new Set(z.array(z.string()).max(200).parse(options.approved ?? []));
    const rejected = z.array(z.string()).max(200).parse(options.rejected ?? []);
    if (rejected.some(id => exclude.includes(id) || !workflow.nodes.some(n => n.id === id && n.type === 'work_step'))) throw new Error('INVALID_REJECT');
    return await runGraph(workflow, checked.response.intent, { ...envelope, ...edited }, maxRevisions, concurrency, retryDelay, [...new Set(exclude)], approved, [...new Set(rejected)], new Set(options.saved ?? []));
  } catch (e) {
    if (e instanceof ExecutionSaveError) throw e;
    // needs_review was saved and reported where it happened.
    if (e instanceof HandOver) return record;
    record.status = signal.aborted ? 'cancelled' : 'failed';
    const failure = failureOf(e, phase);
    // A stopped run says why: the person cancelled (CANCELLED) or the whole-run time limit passed (RUN_TIMEOUT).
    const stop = signal.aborted ? stopFailure(signal) : null;
    record.error = stop ? stop.code : failure.code;
    const message = stop ? stop.message : failure.message;
    record.diagnostic = { node_id: activeNode, phase, message, fields: failure.fields };
    return finish();
  }

  // Ends a run that reached the running state or failed before it: final save, then the stop events.
  async function finish(): Promise<ExecutionRecord> {
    if (record.node_runs) {
      record.completed_at ??= now();
      if (record.status === 'cancelled') for (const id of stopped) closeAttempt(id, 'cancelled', null);
      // A run waiting for approval (KAN-64) keeps the steps after the waiting ones pending: approving runs them.
      if (record.status !== 'waiting_approval') for (const r of record.node_runs) if (r.status === 'pending' || r.status === 'queued') r.status = 'skipped';
    }
    await persist();
    for (const [id, status, reason] of deferred.splice(0)) emit(id, status, reason);
    if (record.status === 'cancelled') {
      // As before: each step the cancellation stopped (or, between steps, the next one) is Cancelled; the rest that never ran are Skipped.
      // A step left out (KAN-49) or rejected (KAN-72) already had its Skipped (excluded, rejected) and is never reported again.
      // A step waiting for approval (KAN-64) already had its Attention and never ran: it gets no further event.
      const ended = (id: string) => done.has(id) || blockedIds().has(id) || failedIds().has(id) || excludedIds().has(id) || waitingIds().has(id);
      // A rejection ended the run (KAN-72): nothing was stopped, so there is no Cancelled; what did not run is Skipped.
      const targets = record.error === APPROVAL_REJECTED ? [] : stopped.length ? order.filter(id => stopped.includes(id)) : order.filter(id => !ended(id)).slice(0, 1);
      for (const id of targets) emit(id, 'Cancelled');
      for (const id of order) if (!ended(id) && !targets.includes(id)) emit(id, 'Skipped', 'cancelled');
    }
    return record;
  }
  function blockedIds() { return new Set(record.node_runs?.filter(r => r.status === 'blocked').map(r => r.node_id)); }
  function excludedIds() { return new Set(record.node_runs?.filter(r => r.skip_reason !== undefined).map(r => r.node_id)); }
  function waitingIds() { return new Set(record.node_runs?.filter(r => r.status === 'waiting_approval').map(r => r.node_id)); }
  function failedIds() { return new Set(record.node_runs?.filter(r => r.status === 'failed').map(r => r.node_id)); }
  function closeAttempt(id: string, status: 'failed' | 'cancelled', error: { code: string; phase: string } | null) {
    const item = open.get(id);
    if (!item) return;
    const at = now();
    Object.assign(item.attempt, { status, completed_at: at, ...(error ? { error } : {}) });
    Object.assign(item.run, { status, completed_at: at });
    open.delete(id);
  }

  async function runGraph(workflow: Workflow, intent: unknown, envelope: { request_updates?: IntentChanges | undefined }, maxRevisions: number, concurrency: number, retryDelay: number, exclude: string[], approved: Set<string>, rejected: string[], saved: Set<string>): Promise<ExecutionRecord> {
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
    Object.assign(record, { record_version: 2 as const, started_at: record.updated_at, completed_at: null, concurrency,
      node_runs: workflow.nodes.filter(n => n.type === 'work_step').map((n): NodeRun => ({ node_id: n.id, status: 'pending', started_at: null, completed_at: null, attempts: [] })) });
    order = workOrder(workflow);
    const nodeRun = (id: string) => record.node_runs!.find(r => r.node_id === id);
    const byId = new Map(workflow.nodes.map(n => [n.id, n]));
    const results = new Map<string, Record<string, string>>([[inputNode.id, values]]);
    const deps = new Map(workflow.nodes.map(n => [n.id, workflow.edges.filter(e => e.target_node === n.id).map(e => e.source_node)]));
    const queue = new ReadyQueue(deps, workflow.nodes.filter(n => n.type !== 'input').map(n => n.id), [inputNode.id]);
    // Left-out steps (KAN-49), rejected steps (KAN-72) and the steps that cannot run without them. None runs or has an
    // output; a step that accepts partial input runs with their ports empty.
    const gone = [...exclude, ...rejected];
    const left = exclusionPlan(workflow, gone);
    const missingOutput = new Set([...gone, ...left.blocked.keys()]);
    // A rejection that leaves no way to the final review ends the run without a model call (design 3.3).
    const rejectedEnd = rejected.length > 0 && left.reviewBlocked;
    if (gone.length) {
      const inPlan = (ids: string[]) => workflow.nodes.filter(n => ids.includes(n.id)).map(n => n.id);
      if (exclude.length || !rejectedEnd) record.partial = { excluded: inPlan(exclude), ...(rejected.length && !rejectedEnd ? { rejected: inPlan(rejected) } : {}) };
      for (const r of record.node_runs!) {
        if (exclude.includes(r.node_id)) Object.assign(r, { status: 'skipped', skip_reason: 'excluded' });
        else if (rejected.includes(r.node_id)) Object.assign(r, { status: 'skipped', skip_reason: 'rejected' });
        else if (left.blocked.has(r.node_id)) Object.assign(r, { status: 'blocked', blocked_by: left.blocked.get(r.node_id) });
      }
      queue.drop(missingOutput);
      for (const id of missingOutput) queue.complete(id);
      // Only saved results are taken into the record (they stay visible); every other step stays unstarted.
      if (rejectedEnd) queue.drop(workflow.nodes.map(n => n.id).filter(id => !saved.has(id)));
    }
    // The review's writers, without the left-out or blocked ones: a revision never runs them.
    const writers = writerIds(workflow).filter(id => !missingOutput.has(id));
    const descendants = (id: string) => {
      const seen = new Set<string>(), stack = [id];
      for (let at = stack.pop(); at !== undefined; at = stack.pop())
        for (const e of workflow.edges) if (e.source_node === at && !seen.has(e.target_node)) { seen.add(e.target_node); stack.push(e.target_node); }
      return seen;
    };
    // Ready work steps waiting for a slot are queued. `finishing` is a node about to be marked done:
    // the scheduler marks it only after its Completed event, so no successor starts before that event.
    const markQueued = (finishing?: string) => {
      for (const r of record.node_runs!) if (r.status === 'pending' && queue.isPending(r.node_id) && deps.get(r.node_id)!.every(d => d === finishing || queue.isDone(d))) r.status = 'queued';
    };
    // The running record: ready work steps are queued from the start.
    markQueued();
    await persist();
    // Left-out steps are Skipped (excluded), rejected ones Skipped (rejected), and the steps they block are Skipped (upstream_failed, as for a failed step),
    // in plan order (the nodes array), before any other event.
    for (const { id } of workflow.nodes) {
      if (exclude.includes(id)) emit(id, 'Skipped', 'excluded');
      else if (rejected.includes(id)) emit(id, 'Skipped', 'rejected');
      else if (left.blocked.has(id)) emit(id, 'Skipped', 'upstream_failed');
    }
    // Writers re-run for the current automatic revision, by node ID.
    let revisions = new Map<string, StepRevision>();
    // A failed node: its descendants that have not run are blocked by it and never start (design 2.2).
    const isolate = async (id: string, nodePhase: string, failure: { code: string; message: string; fields: string[] }) => {
      firstFailure ??= { node: id, phase: nodePhase, ...failure };
      const work = byId.get(id)!.type === 'work_step';
      if (work) closeAttempt(id, 'failed', { code: failure.code, phase: nodePhase });
      const blocked: string[] = [];
      const below = descendants(id);
      queue.drop([...below]);
      for (const d of below) {
        const r = nodeRun(d);
        if (!r) continue;
        if (r.status === 'blocked') { if (!r.blocked_by!.includes(id)) r.blocked_by!.push(id); continue; }
        if (r.status === 'pending' || r.status === 'queued') { r.status = 'blocked'; r.blocked_by = [id]; blocked.push(d); }
      }
      const events: Array<[string, StepStatus, SkipReason?]> = [...(work ? [[id, 'Failed'] as [string, StepStatus]] : []), ...order.filter(d => blocked.includes(d)).map(d => [d, 'Skipped', 'upstream_failed'] as [string, StepStatus, SkipReason])];
      // Nothing else runs or can start: the final save records this failure, then its events go out.
      // `slots` counts this step too; another started step may still be waiting for its start save (not yet in `running`).
      if (slots === 1 && queue.size === 0) { deferred.push(...events); return; }
      await persist();
      for (const [d, status, reason] of events) emit(d, status, reason);
    };
    // The ports a node reads, from the results so far. A left-out or blocked source has no result (KAN-49): its ports stay empty.
    const route = (n: Workflow['nodes'][number]) => {
      const inputs: Record<string, string> = {}, sources: Record<string, string> = {};
      for (const e of workflow.edges.filter(e => e.target_node === n.id)) {
        const v = results.get(e.source_node)?.[e.source_port];
        if (v !== undefined) { inputs[e.target_port] = v; sources[e.target_port] = `${e.source_node}.${e.source_port}`; }
      }
      const missing = (left.partial.get(n.id) ?? []).map(m => rejected.includes(m.source_node) ? { ...m, reason: 'rejected' as const } : m);
      // A source blocked behind a rejected step is missing because of the rejection too: the prompt says so.
      const rejection = missing.some(m => m.reason === 'rejected' || left.blocked.get(m.source_node)?.some(id => rejected.includes(id)));
      return { inputs, sources, missing, cut: missing.length ? { missing, rejection } : {} };
    };
    // Approval points (KAN-64, design 3.1): a ready step marked before_run and not approved in this run chain does not run.
    // It waits without an attempt and without a slot; the steps after it stay pending and leave the queue. Other branches
    // run to the end. The record is saved before the Attention (reason approval); there is no Running.
    // The request points at each value the step would read instead of copying it: an Input node port (its value is in
    // snapshot.inputs) or a step output (steps[step_index]). The record already holds both, and copies made a waiting record
    // outgrow the readers' 2 MB limit (PR #128 review 1, 3rd round): marking a step now adds only these references.
    const waitFor = async (n: Workflow['nodes'][number], missing: ReturnType<typeof route>['missing']) => {
      const r = nodeRun(n.id)!;
      const refs: Record<string, InputRef> = {};
      for (const e of workflow.edges.filter(e => e.target_node === n.id)) {
        if (results.get(e.source_node)?.[e.source_port] === undefined) continue;
        if (e.source_node === inputNode.id) { refs[e.target_port] = { node_id: e.source_node, port: e.source_port }; continue; }
        let at = record.steps.length - 1;
        while (at >= 0 && record.steps[at]!.node_id !== e.source_node) at--;
        refs[e.target_port] = { node_id: e.source_node, port: e.source_port, step_index: at };
      }
      Object.assign(r, { status: 'waiting_approval', approval_request: { requested_at: now(), reason: n.task!.hitl_reason ?? null,
        input_refs: refs, ...(missing.length ? { missing } : {}), reject_impact: rejectImpact(workflow, gone, n.id) } });
      const below = descendants(n.id);
      queue.drop(below);
      // One behind a left-out or rejected step may be queued already: out of the queue, it is pending again (contract 3.10).
      for (const d of record.node_runs!) if (d.status === 'queued' && below.has(d.node_id)) d.status = 'pending';
      await persist();
      emit(n.id, 'Attention', 'approval');
      return false;
    };
    // Steps inside a slot callback, from entry to exit (including those still saving their start).
    let slots = 0;
    await runSlots(queue, concurrency, signal, async id => {
      slots++;
      try { return await runNode(id); } finally { slots--; }
    });
    async function runNode(id: string): Promise<boolean> {
      const n = byId.get(id)!;
      activeNode = n.id; record.current_node = n.id;
      let nodePhase = 'input_routing'; phase = nodePhase;
      const tracked = n.type === 'work_step' ? nodeRun(n.id) : undefined;
      if (tracked && hitlPolicy(n.task) === 'before_run' && !approved.has(n.id)) {
        const { inputs, missing, cut } = route(n);
        // A step that could not run anyway fails as before instead of asking: a required port empty, or a prompt that does not
        // fit the context limit (built here without a model call, as the step would build it; PR #128 review).
        const fits = () => {
          try {
            stepPrompt({ node: n, intent, inputs, revision: revisions.get(n.id) ?? null, reviewRound: record.revisions, requestUpdates: envelope.request_updates, ...cut,
              limits: { contextChars: STEP_CONTEXT_CHARS, outputChars: outputLengthTargets(workflow, n) } });
            return true;
          } catch { return false; }
        };
        if (n.input_ports.every(p => !p.required || inputs[p.name]?.trim() || missing.some(m => m.port === p.name)) && fits()) return waitFor(n, missing);
      }
      const begin = (cause: Attempt['cause']) => {
        if (!tracked) return;
        const attempt: Attempt = { sequence: tracked.attempts.length + 1, cause, status: 'running', started_at: now(), completed_at: null };
        tracked.attempts.push(attempt); tracked.status = 'running'; tracked.started_at ??= attempt.started_at; tracked.completed_at = null;
        open.set(n.id, { run: tracked, attempt });
      };
      begin(tracked?.attempts.length ? 'revision' : 'initial');
      try {
        const { inputs, sources, missing, cut } = route(n);
        // Only a step that accepts partial input may leave out the ports of a missing source; any other empty port fails.
        for (const p of n.input_ports) if (p.required && !inputs[p.name]?.trim() && !missing.some(m => m.port === p.name)) throw new Error('MISSING_STEP_INPUT');
        if (n.type === 'output') { Object.assign(record, finalOutput(workflow, inputs, results, missingOutput)); return true; }
        const isReview = n.task!.kind === 'final_review';
        // A work product may feed several consumers: the Context Builder budgets for the tightest downstream fan-in.
        const outputChars = outputLengthTargets(workflow, n);
        let result: Awaited<ReturnType<typeof runStep>>;
        for (let retry = 0; ; retry++) {
          result = await runStep({
            node: n, intent, inputs, revision: revisions.get(n.id) ?? null, reviewRound: record.revisions, requestUpdates: envelope.request_updates, ...cut,
            limits: { contextChars: STEP_CONTEXT_CHARS, outputChars }, sources: { inputs: sources, inputNode: inputNode.id }, signal,
            onUsage: usage => { open.get(n.id)!.attempt.usage = usage; },
            beforeCall: async () => {
              await persist();
              // A retry keeps the step Running; only the first call of an attempt chain reports it.
              if (retry === 0) { running.add(n.id); done.delete(n.id); emit(n.id, 'Running'); }
            },
          }, call);
          if (result.ok || !result.retryable || retry >= RETRIES || signal.aborted) break;
          const wait = retryWait(result.retryAfterMs, retryDelay, retry);
          if (wait === null) break;
          // Retryable API failure: this attempt failed, a new one starts after the wait.
          closeAttempt(n.id, 'failed', { code: result.code, phase: result.phase });
          begin('retry');
          await persist();
          await delay(wait, signal);
          // Cancelled while saving or waiting: no further call.
          if (signal.aborted) break;
        }
        nodePhase = result.ok ? 'output_validation' : result.phase; phase = nodePhase;
        if (!result.ok) throw new StepFailed(result.cause, result);
        const outputs = result.outputs;
        record.steps.push({ attempt: record.steps.filter(s => s.node_id === n.id).length + 1, node_id: n.id, outputs, verdict: result.verdict, issues: result.issues });
        results.set(n.id, outputs);
        const item = open.get(n.id);
        if (item) {
          const at = now();
          Object.assign(item.attempt, { status: 'completed', completed_at: at, step_index: record.steps.length - 1 });
          Object.assign(item.run, { status: 'completed', completed_at: at });
          open.delete(n.id);
        }
        const revisionRequested = isReview && (result.verdict !== 'pass' || result.issues.length > 0);
        // This step is done for good unless a revision re-queues it; successors that become ready are queued.
        if (!revisionRequested) markQueued(n.id);
        await persist();
        running.delete(n.id); done.add(n.id);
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
          markQueued();
          return false;
        }
        emit(n.id, 'Completed');
        return true;
      } catch (e) {
        if (e instanceof ExecutionSaveError || e instanceof HandOver) throw e;
        running.delete(n.id);
        // A cancelled run stops every step it reaches; the run ends after running steps settle.
        if (signal.aborted) { if (tracked) stopped.push(n.id); throw e; }
        const failure = e instanceof StepFailed ? e.result : failureOf(e, nodePhase);
        await isolate(n.id, nodePhase, failure);
        return false;
      }
    }
    if (firstFailure) {
      const f = firstFailure as NonNullable<typeof firstFailure>;
      record.status = 'failed'; record.error = f.code; phase = f.phase; activeNode = f.node;
      record.diagnostic = { node_id: f.node, phase: f.phase, message: f.message, fields: f.fields };
      return finish();
    }
    if (rejectedEnd) {
      record.status = 'cancelled'; record.error = APPROVAL_REJECTED; record.current_node = null;
      record.diagnostic = { node_id: workflow.nodes.find(n => rejected.includes(n.id))!.id, phase: 'approval',
        message: '거절한 단계 없이는 최종 검토를 할 수 없어 실행을 끝냈습니다.', fields: [] };
      return finish();
    }
    // Nothing failed and some steps wait for approval (KAN-64): the run ends waiting, with completed_at.
    if (waitingIds().size) { record.status = 'waiting_approval'; record.current_node = null; return finish(); }
    record.status = 'completed'; record.current_node = null;
    return finish();
  }
}
type Workflow = NonNullable<DraftResponse['workflow']>;
export type SkipReason = 'upstream_failed' | 'cancelled' | 'excluded' | 'rejected';
/** Event reasons: why a step is Skipped, or approval on the Attention of a step waiting for approval (KAN-64). */
export type EventReason = SkipReason | 'approval';
const delay = (ms: number, signal: AbortSignal) => ms <= 0 || signal.aborted ? Promise.resolve() : new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
  signal.addEventListener('abort', done, { once: true });
});
/** A step attempt failed; carries the step's stored error. */
class StepFailed extends Error { constructor(override readonly cause: unknown, readonly result: { code: string; message: string; fields: string[] }) { super(result.code); } }
/** The run stopped for a person (needs_review); already saved and reported. */
class HandOver extends Error {}
/** Work steps in start order when every step finishes at once: the first ready step in plan order, repeatedly. */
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

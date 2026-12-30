import { z } from 'zod';
import { APPROVAL_REJECTED, executeDraft, ExecutionInput, type Approval, type ExecuteOptions, type ExecutionRecord, type StepCall, type StepObserver } from './run.js';
import { nodeRunsOf } from './node-runs.js';
import { exclusionPlan, type PartialGraph } from './partial.js';
const stepSchema = z.object({ attempt: z.number().int().positive(), node_id: z.string(), outputs: z.record(z.string(), z.string()), verdict: z.string().nullable(), issues: z.array(z.string()) }).strict();
const checkpointSchema = z.object({
  id: z.string().uuid(), status: z.enum(['running', 'failed', 'cancelled', 'completed', 'needs_review', 'waiting_approval']),
  snapshot: z.object({ version: z.literal(1), generation: z.unknown(), inputs: ExecutionInput, max_revisions: z.number().int().min(0).max(3) }).strict(),
  steps: z.array(stepSchema).max(200),
  // Only what resuming reads: attempt numbers and where completed attempts sit in steps (KAN-45). Other fields are not checked here.
  node_runs: z.array(z.object({ node_id: z.string(), status: z.string().optional(), attempts: z.array(z.object({ sequence: z.number().int().positive(), step_index: z.number().int().min(0).optional() })) })).optional(),
  // Steps a partial run left out (KAN-49): resuming it keeps them out. An older record without node_runs names its
  // stopped step only in diagnostic.node_id.
  partial: z.object({ excluded: z.array(z.string()).max(200) }).optional(),
  diagnostic: z.object({ node_id: z.string().nullable() }).optional().catch(undefined),
  // Approval decisions of the run chain (KAN-64; rejected, KAN-72): carried into the new run, except for the steps that run again.
  approvals: z.array(z.object({ node_id: z.string(), decision: z.enum(['approved', 'rejected']), decided_at: z.string(), asked_in: z.string() })).max(200).optional(),
});
/** `from` names a node that is not a work step of the run's plan (KAN-47). */
export class ResumeFromError extends Error {
  constructor() { super('다시 돌릴 단계는 그 실행 계획의 작업 단계여야 합니다.'); }
}
/**
 * `exclude` cannot be used (KAN-49): the original run did not fail, a node is not a failed work step of it, `from` is
 * given too, or the final review could not run without the excluded steps (then nothing reaches a result).
 */
export class ResumeExcludeError extends Error {
  constructor(readonly reason: 'not_failed_run' | 'not_failed_step' | 'with_from' | 'final_review_blocked') {
    super({
      not_failed_run: '확보된 결과로 계속하기는 실패로 끝난 실행에서만 할 수 있습니다.',
      not_failed_step: '뺄 수 있는 단계는 원래 실행에서 실패한 작업 단계뿐입니다.',
      with_from: '이 단계부터 다시(from)와 확보된 결과로 계속(exclude)은 함께 쓸 수 없습니다.',
      final_review_blocked: '이 단계를 빼면 최종 검토가 실행될 수 없습니다. 빠진 입력을 허용하는(일부 입력 허용) 단계가 없습니다.',
    }[reason]);
  }
}
/**
 * What to run again: none is a plain resume; from (KAN-47) reruns the named work steps and everything after them;
 * exclude (KAN-49) leaves out failed work steps and continues with what was obtained;
 * decide (KAN-64·72) approves or rejects steps of a run that waits for approval.
 */
export type ResumeOptions = Pick<ExecuteOptions, 'concurrency'> & { from?: string[]; exclude?: string[]; decide?: { approve?: string[]; reject?: string[]; decidedAt: string } };
/** task.approve (KAN-64) named a step that does not wait for approval in that run, or the run does not wait. */
export class ApprovalError extends Error {
  constructor(readonly reason: 'not_waiting_run' | 'not_waiting_step') {
    super({ not_waiting_run: '승인을 기다리는 실행이 아닙니다.', not_waiting_step: '승인하거나 거절할 수 있는 단계는 그 실행에서 승인을 기다리는 단계뿐입니다.' }[reason]);
  }
}
export interface CanExclude { node: string; ok: boolean; reason?: 'final_review_blocked' }
export class ResumeError extends Error {
  constructor() { super('재개할 수 없는 기록입니다. v0.21.0 이후의 running/failed/cancelled 기록과 원본 스냅샷이 필요합니다. 기록의 단계 순서·출력 형식도 확인하세요.'); }
}
type SavedStep = z.infer<typeof stepSchema>;
/** Work-step predecessors per node, from the snapshot plan; null when the plan cannot be read (the probe run rejects it then). */
function workDeps(generation: unknown): Map<string, string[]> | null {
  const workflow = (generation as { response?: { workflow?: { nodes?: unknown; edges?: unknown } } } | undefined)?.response?.workflow;
  if (!workflow || !Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges)) return null;
  const nodes = workflow.nodes as { id: string; type: string }[], edges = workflow.edges as { source_node: string; target_node: string }[];
  const work = new Set(nodes.filter(n => n.type === 'work_step').map(n => n.id));
  return new Map([...work].map(id => [id, edges.filter(e => e.target_node === id && work.has(e.source_node)).map(e => e.source_node)]));
}
/**
 * Saved steps must read as a completion order: each node's completed attempts are numbered 1, 2, … in order, and a step
 * comes after at least one completed step of every work step it reads. Any other order was edited or is damaged.
 */
function consistent(steps: SavedStep[], deps: Map<string, string[]> | null, missing: ReadonlySet<string> = new Set()): boolean {
  const count = new Map<string, number>();
  for (const s of steps) {
    const n = (count.get(s.node_id) ?? 0) + 1;
    if (s.attempt !== n) return false;
    // A step a partial run left out, or one it blocked, never completes: a step reading it ran without it (KAN-49).
    if (missing.has(s.node_id)) return false;
    if (deps && (!deps.has(s.node_id) || deps.get(s.node_id)!.some(d => !count.has(d) && !missing.has(d)))) return false;
    count.set(s.node_id, n);
  }
  return true;
}
/** Work steps that read, directly or not, from any of the given nodes (the nodes themselves included). */
function descendants(from: string[], deps: Map<string, string[]>): Set<string> {
  const out = new Set(from);
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, preds] of deps) if (!out.has(id) && preds.some(p => out.has(p))) { out.add(id); grew = true; }
  }
  return out;
}
/** Parses and checks a record for resuming, then runs the probe (saved results only, no model call). */
async function prepare(value: unknown, signal: AbortSignal, options: ResumeOptions) {
  const parsed = checkpointSchema.safeParse(value);
  if (!parsed.success) throw new ResumeError();
  const old = structuredClone(parsed.data), snapshot = old.snapshot;
  // A damaged plan (an item of nodes or edges that is not an object) is refused here, before anything reads it (KAN-55).
  if (malformedPlan(snapshot.generation)) throw new ResumeError();
  const deps = workDeps(snapshot.generation), graph = graphOf(snapshot.generation);
  // A partial record (KAN-49) keeps its left-out steps out when it is resumed, revised or rerun from a step.
  const inherited = old.partial?.excluded ?? [];
  // So do the steps the person rejected earlier in the chain (KAN-72); approvals[] is where they are read from.
  const priorRejected = (old.approvals ?? []).filter(a => a.decision === 'rejected').map(a => a.node_id);
  const priorGone = [...inherited, ...priorRejected];
  if (priorGone.length && (!deps || !graph || priorGone.some(id => !deps.has(id)))) throw new ResumeError();
  const missing = priorGone.length ? new Set([...priorGone, ...exclusionPlan(graph!, priorGone).blocked.keys()]) : new Set<string>();
  if (!consistent(old.steps, deps, missing)) throw new ResumeError();
  // A finished run has nothing to resume: only "from this step" (KAN-47) runs it again.
  const from = options.from ? [...new Set(options.from)] : undefined;
  // A run waiting for approval (KAN-64) is not resumed as is: that would run past the approval. Approve it, or use from.
  if (!from && !options.exclude && !options.decide && (old.status === 'completed' || old.status === 'needs_review' || old.status === 'waiting_approval')) throw new ResumeError();
  if (from && (!deps || !from.length || from.some(id => !deps.has(id)))) throw new ResumeFromError();
  // Continue with what was obtained (KAN-49): only failed work steps of a failed run, never with from.
  const exclude = options.exclude ? [...new Set(options.exclude)] : undefined;
  // The original attempts per node (an older record without node_runs: rebuilt from steps and diagnostic).
  const priorRuns = old.node_runs ?? nodeRunsOf({ status: old.status, steps: old.steps, snapshot: old.snapshot, diagnostic: old.diagnostic });
  const failedSteps = priorRuns.filter(r => r.status === 'failed').map(r => r.node_id);
  // from on a partial record: a left-out step that is run again (named, or after a named step) is back in the run.
  const rerun = from && deps ? descendants(from, deps) : new Set<string>();
  const carried = inherited.filter(id => !rerun.has(id));
  if (exclude) {
    if (from) throw new ResumeExcludeError('with_from');
    if (old.status !== 'failed') throw new ResumeExcludeError('not_failed_run');
    if (!deps || !exclude.length || exclude.some(id => !failedSteps.includes(id))) throw new ResumeExcludeError('not_failed_step');
  }
  // Deciding (KAN-64, reject KAN-72): only steps that wait in a run that waits; every named step is checked before anything applies.
  const approve = [...new Set(options.decide?.approve ?? [])], reject = [...new Set(options.decide?.reject ?? [])];
  if (options.decide) {
    const named = [...approve, ...reject];
    if (from || options.exclude || old.status !== 'waiting_approval') throw new ApprovalError('not_waiting_run');
    if (!named.length || new Set(named).size !== named.length || named.some(id => priorRuns.find(r => r.node_id === id)?.status !== 'waiting_approval')) throw new ApprovalError('not_waiting_step');
  }
  // Every step left out in the new run, in plan order: those carried from a partial record and those named now.
  const excludedAll = graph ? graph.nodes.map(n => n.id).filter(id => carried.includes(id) || exclude?.includes(id)) : [];
  const excludedNow = excludedAll.filter(id => exclude?.includes(id));
  // Nodes not reused: from's nodes and every work step after them, and everything after a step left out now (KAN-49):
  // a result made while it was there (a review before a failed revision) is made again without it. A node kept
  // reuses its last result (decision 2026-12-17): if a review had it revised, the user saw the revised text, and that
  // text is what stays. Its first call gets it; a further call (the new review asks again) is a real model call.
  const fresh = new Set([...rerun, ...(excludedNow.length && deps ? descendants(excludedNow, deps) : [])]);
  const lastOnly = !!from || excludedNow.length > 0;
  const lastIndex = new Map(old.steps.map((step, index) => [step.node_id, index] as const));
  const kept = old.steps.map((step, index) => ({ step, index })).filter(({ step, index }) => !fresh.has(step.node_id) && (!lastOnly || lastIndex.get(step.node_id) === index));
  // The sequence of the attempt behind each saved step, and the highest sequence used.
  const seqAt = new Map<number, number>(), lastSeq = new Map<string, number>();
  for (const r of priorRuns) {
    lastSeq.set(r.node_id, Math.max(0, ...r.attempts.map(a => a.sequence)));
    for (const a of r.attempts) if (a.step_index !== undefined) seqAt.set(a.step_index, a.sequence);
  }
  // Saved results to reuse per node, in completion order, with their position in the original steps.
  const queues = () => {
    const byNode = new Map<string, { step: SavedStep; index: number }[]>();
    for (const item of kept) byNode.set(item.step.node_id, [...(byNode.get(item.step.node_id) ?? []), item]);
    return byNode;
  };
  // Decisions carried in the chain (design 3.2, 3.3): a step that runs again (from, or after a step left out now) is asked again.
  const carriedApprovals: Approval[] = (old.approvals ?? []).filter(a => !fresh.has(a.node_id));
  const decisions = (nodes: string[], decision: Approval['decision']): Approval[] => nodes.map(node_id => ({ node_id, decision, decided_at: options.decide!.decidedAt, asked_in: old.id }));
  const approvals = [...carriedApprovals, ...decisions(approve, 'approved'), ...decisions(reject, 'rejected')];
  const rejected = approvals.filter(a => a.decision === 'rejected').map(a => a.node_id);
  // A waiting record whose plan cannot be read has nothing to leave a step out of (contract 3.12: refused, as for approve).
  if (rejected.length && !graph) throw new ResumeError();
  if (exclude && exclusionPlan(graph!, [...excludedAll, ...rejected]).reviewBlocked) throw new ResumeExcludeError('final_review_blocked');
  // Rejections leave no way to the final review (KAN-72): the new run replays saved results only and ends.
  const rejectedEnd = rejected.length > 0 && exclusionPlan(graph!, [...excludedAll, ...rejected]).reviewBlocked;
  // Steps whose saved result is reused ran before (they were approved then), so they never ask again.
  const approved = [...new Set([...approvals.filter(a => a.decision === 'approved').map(a => a.node_id), ...kept.map(k => k.step.node_id)])];
  const run = { maxRevisions: snapshot.max_revisions, ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}), ...(excludedAll.length ? { exclude: excludedAll } : {}),
    ...(approved.length ? { approved } : {}), ...(rejected.length ? { rejected, saved: [...new Set(kept.map(k => k.step.node_id))] } : {}) };
  function replay(live: StepCall | null) {
    const byNode = queues();
    let used = 0, exhausted = false;
    const invoke: StepCall = async (prompt, sig, schema) => {
      const id = JSON.parse(prompt).node.id as string;
      const next = byNode.get(id)?.shift();
      if (next) {
        used++;
        return JSON.stringify({ outputs: next.step.outputs, verdict: next.step.verdict, issues: next.step.issues });
      }
      exhausted = true;
      if (!live) throw new Error('REPLAY_COMPLETE');
      return live(prompt, sig, schema);
    };
    /** Whether the node's next call takes a saved result. */
    const replays = (id: string) => (byNode.get(id)?.length ?? 0) > 0;
    return { invoke, replays, exhausted: () => exhausted, used: () => used };
  }
  // Marks reused attempts and continues attempt numbers from the original record (on each checkpoint copy and the result).
  const annotate = (record: ExecutionRecord) => {
    record.resumed_from = old.id;
    record.resume = { ...(from ? { kind: 'from_step' as const, from } : excludedNow.length ? { kind: 'partial' as const, excluded: excludedNow }
      : options.decide ? { kind: 'approval' as const, ...(approve.length ? { approved: approve } : {}), ...(reject.length ? { rejected: reject } : {}) } : { kind: 'resume' as const }), ...(old.status === 'running' ? { recovered_interrupted: true as const } : {}) };
    if (approvals.length) record.approvals = structuredClone(approvals);
    let reused = 0;
    const byNode = queues();
    for (const r of record.node_runs ?? []) {
      const saved = byNode.get(r.node_id) ?? [];
      let k = 0, next = lastSeq.get(r.node_id) ?? 0;
      for (const attempt of r.attempts) {
        // A replayed call always succeeds, so a node's first attempts take its saved results in order; one still running
        // at this checkpoint is already the reused attempt (it completes with the saved result), and one the cancellation
        // closed while it replayed stays that reused attempt (KAN-55): no model call, the original number. reused_from
        // names a result the run took, so only a completed reused attempt sets it (checkpoints and the record alike).
        const source = (attempt.status === 'completed' || attempt.status === 'running' || attempt.status === 'cancelled') && k < saved.length ? saved[k++]! : null;
        if (source) {
          attempt.cause = 'reused';
          attempt.sequence = seqAt.get(source.index) ?? source.step.attempt;
          if (attempt.status === 'completed') { r.reused_from = { run_id: old.id, step_index: source.index }; reused++; }
        } else attempt.sequence = ++next;
      }
    }
    record.reused_steps = record.node_runs ? reused : Math.min(kept.length, record.steps.length);
  };
  // Reconstruct and validate all saved outputs with the same runner before any new model request.
  const probe = replay(null);
  const checked = await executeDraft(snapshot.generation, snapshot.inputs, probe.invoke, signal, run);
  // The probe calls no model, so its attempts have no usage: a run cancelled before it starts saves this record (KAN-106).
  for (const r of checked.node_runs ?? []) for (const a of r.attempts) delete a.usage;
  if (!signal.aborted
    // Every saved result kept for reuse must be asked for and accepted (a rejected one is missing from the probe's steps).
    && (probe.used() !== kept.length || checked.steps.length !== kept.length
      || (!probe.exhausted() && checked.status !== 'completed' && checked.status !== 'needs_review' && checked.status !== 'waiting_approval' && checked.error !== APPROVAL_REJECTED))) throw new ResumeError();
  return { snapshot, run, replay, annotate, checked, failedSteps, status: old.status, excludedAll: [...excludedAll, ...rejected], rejectedEnd };
}
/** Whether the snapshot's plan has nodes or edges with an item that is not an object (the plan check would refuse it). */
function malformedPlan(generation: unknown): boolean {
  const workflow = (generation as { response?: { workflow?: { nodes?: unknown; edges?: unknown } } } | null | undefined)?.response?.workflow;
  if (!workflow || typeof workflow !== 'object') return false;
  const bad = (list: unknown) => Array.isArray(list) && list.some(item => !item || typeof item !== 'object' || Array.isArray(item));
  return bad(workflow.nodes) || bad(workflow.edges);
}
/** The plan graph of a snapshot, or null when it cannot be read. */
function graphOf(generation: unknown): PartialGraph | null {
  const workflow = (generation as { response?: { workflow?: PartialGraph } } | undefined)?.response?.workflow;
  return workflow && Array.isArray(workflow.nodes) && Array.isArray(workflow.edges) ? workflow : null;
}

/** What resuming would do, without a model call (KAN-46 `task.resumePlan`). Throws ResumeError when the record cannot resume. */
export async function resumePlan(value: unknown, options: Pick<ResumeOptions, 'from' | 'exclude'> = {}, signal: AbortSignal = new AbortController().signal): Promise<{ reuse: string[]; rerun: string[]; blocked: string[]; canExclude: CanExclude[] }> {
  const { checked, snapshot, failedSteps, status, excludedAll, rejectedEnd } = await prepare(value, signal, options);
  // The probe replays every saved result: a node it completed is reused as is. Excluded (KAN-49) and rejected (KAN-72) steps do not run, and
  // the steps they block stay blocked; every other work step (not started, failed, or stopped mid-revision) makes a model call.
  const runs = checked.node_runs ?? [];
  const done = (s: string) => s === 'completed' || s === 'attention';
  const graph = graphOf(snapshot.generation), exclude = options.exclude ?? [];
  const left = graph ? exclusionPlan(graph, excludedAll) : { blocked: new Map<string, string[]>() };
  const out = (id: string) => excludedAll.includes(id) || left.blocked.has(id);
  // Which failed steps the person could leave out (each on top of any already excluded): only for a failed run, not with from.
  const canExclude: CanExclude[] = status !== 'failed' || options.from ? [] : failedSteps.filter(id => !exclude.includes(id)).map(id =>
    exclusionPlan(graph!, [...excludedAll, id]).reviewBlocked ? { node: id, ok: false, reason: 'final_review_blocked' as const } : { node: id, ok: true });
  return { reuse: runs.filter(r => done(r.status)).map(r => r.node_id), rerun: rejectedEnd ? [] : runs.filter(r => !done(r.status) && !out(r.node_id)).map(r => r.node_id),
    blocked: runs.filter(r => left.blocked.has(r.node_id)).map(r => r.node_id), canExclude };
}

/**
 * Resumes a stopped run as a new run (KAN-45, design Q1·Q2). Saved steps are reused by node ID: the n-th call of a node
 * gets that node's n-th completed result, whatever order the run finished in, so parallel records resume too.
 * A probe run without model calls first checks that every saved result is used and accepted; otherwise ResumeError,
 * before any new model request. The new record points at the original (`resumed_from`, `node_runs[].reused_from`,
 * `resume`), reused attempts have cause `reused`, and attempts run again are numbered after the original record's attempts.
 * exclude (KAN-49): the named failed steps of a failed run are left out (skipped, skip_reason excluded); steps that
 * accept partial input run without their outputs, others stay blocked; the record carries partial and resume kind partial.
 * decide (KAN-64·72): approved steps run; rejected ones are left out the same way (skip_reason rejected), and when the final
 * review cannot run without them the new run takes the saved results and ends as cancelled + APPROVAL_REJECTED, with no model
 * call. Resuming that record carries the rejection.
 * from (KAN-47): the named work steps and their descendants run again even when they had finished; other finished
 * steps are reused (their last result, revised or not). Finished originals (completed, needs_review) are accepted only with from.
 * Events (KAN-46): a reused step sends one `Completed` with `reused: true` instead of Running/Completed; sequence counts
 * the events sent, from 1.
 */
export async function resumeExecution(value: unknown, call: StepCall, signal: AbortSignal,
  hooks: { checkpoint?: (record: ExecutionRecord) => Promise<void>; onStep?: StepObserver; id?: string; beforeRun?: () => Promise<void> } = {},
  options: ResumeOptions = {}): Promise<ExecutionRecord> {
  const { snapshot, run, replay, annotate, checked } = await prepare(value, signal, options);
  // After every check and before the new run's first save (KAN-64: task.approve claims the decision here).
  await hooks.beforeRun?.();
  if (hooks.id) checked.id = hooks.id;
  if (signal.aborted) {
    annotate(checked);
    await hooks.checkpoint?.(structuredClone(checked)); return checked;
  }
  if (checked.status === 'cancelled' && checked.error !== APPROVAL_REJECTED) return checked;
  const real = replay(call);
  let sequence = 0;
  const pending = new Set<string>();
  const onStep: StepObserver | undefined = hooks.onStep && (event => {
    const send = (extra: { reused?: true } = {}) => hooks.onStep!({ ...event, sequence: ++sequence, ...extra });
    if (event.status === 'Running' && real.replays(event.stepId)) { pending.add(event.stepId); return; }
    if (pending.delete(event.stepId)) {
      if (event.status === 'Completed') { send({ reused: true }); return; }
      // Any other end of a held step (a run handed over or cancelled there) keeps the usual Running before it.
      hooks.onStep!({ ...event, status: 'Running', sequence: ++sequence });
    }
    send();
  });
  const result = await executeDraft(snapshot.generation, snapshot.inputs, real.invoke, signal, run, {
    ...(hooks.id ? { id: hooks.id } : {}),
    checkpoint: async state => { annotate(state); await hooks.checkpoint?.(state); },
    ...(onStep ? { onStep } : {}),
  });
  annotate(result);
  return result;
}

import { z } from 'zod';
import { executeDraft, ExecutionInput, type ExecuteOptions, type ExecutionRecord, type StepCall, type StepObserver } from './run.js';
import { nodeRunsOf } from './node-runs.js';
const stepSchema = z.object({ attempt: z.number().int().positive(), node_id: z.string(), outputs: z.record(z.string(), z.string()), verdict: z.string().nullable(), issues: z.array(z.string()) }).strict();
const checkpointSchema = z.object({
  id: z.string().uuid(), status: z.enum(['running', 'failed', 'cancelled', 'completed', 'needs_review']),
  snapshot: z.object({ version: z.literal(1), generation: z.unknown(), inputs: ExecutionInput, max_revisions: z.number().int().min(0).max(3) }).strict(),
  steps: z.array(stepSchema).max(200),
  // Only what resuming reads: attempt numbers and where completed attempts sit in steps (KAN-45). Other fields are not checked here.
  node_runs: z.array(z.object({ node_id: z.string(), attempts: z.array(z.object({ sequence: z.number().int().positive(), step_index: z.number().int().min(0).optional() })) })).optional(),
});
/** `from` names a node that is not a work step of the run's plan (KAN-47). */
export class ResumeFromError extends Error {
  constructor() { super('다시 돌릴 단계는 그 실행 계획의 작업 단계여야 합니다.'); }
}
/** What to run again (KAN-47): none is a plain resume; from reruns the named work steps and everything after them. */
export type ResumeOptions = Pick<ExecuteOptions, 'concurrency'> & { from?: string[] };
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
function consistent(steps: SavedStep[], deps: Map<string, string[]> | null): boolean {
  const count = new Map<string, number>();
  for (const s of steps) {
    const n = (count.get(s.node_id) ?? 0) + 1;
    if (s.attempt !== n) return false;
    if (deps && (!deps.has(s.node_id) || deps.get(s.node_id)!.some(d => !count.has(d)))) return false;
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
  const deps = workDeps(snapshot.generation);
  if (!consistent(old.steps, deps)) throw new ResumeError();
  // A finished run has nothing to resume: only "from this step" (KAN-47) runs it again.
  const from = options.from ? [...new Set(options.from)] : undefined;
  if (!from && (old.status === 'completed' || old.status === 'needs_review')) throw new ResumeError();
  if (from && (!deps || !from.length || from.some(id => !deps.has(id)))) throw new ResumeFromError();
  // Nodes to run again: the chosen ones and every work step after them. Their saved results are not used. A node kept
  // reuses its last result (decision 2026-12-17): if a review had it revised, the user saw the revised text, and that
  // text is what stays. Its first call gets it; a further call (the new review asks again) is a real model call.
  const rerun = from && deps ? descendants(from, deps) : new Set<string>();
  const lastIndex = new Map(old.steps.map((step, index) => [step.node_id, index] as const));
  const kept = old.steps.map((step, index) => ({ step, index })).filter(({ step, index }) => !rerun.has(step.node_id) && (!from || lastIndex.get(step.node_id) === index));
  // The original attempts per node: the sequence of the attempt behind each saved step, and the highest sequence used.
  const priorRuns = old.node_runs ?? nodeRunsOf({ status: old.status, steps: old.steps, snapshot: old.snapshot });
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
  const run = { maxRevisions: snapshot.max_revisions, ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}) };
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
    record.resume = { ...(from ? { kind: 'from_step' as const, from } : { kind: 'resume' as const }), ...(old.status === 'running' ? { recovered_interrupted: true as const } : {}) };
    let reused = 0;
    const byNode = queues();
    for (const r of record.node_runs ?? []) {
      const saved = byNode.get(r.node_id) ?? [];
      let k = 0, next = lastSeq.get(r.node_id) ?? 0;
      for (const attempt of r.attempts) {
        // A replayed call always succeeds, so a node's first attempts take its saved results in order; one still running
        // at this checkpoint is already the reused attempt (it completes with the saved result).
        const source = (attempt.status === 'completed' || attempt.status === 'running') && k < saved.length ? saved[k++]! : null;
        if (source) {
          attempt.cause = 'reused';
          attempt.sequence = seqAt.get(source.index) ?? source.step.attempt;
          r.reused_from = { run_id: old.id, step_index: source.index };
          if (attempt.status === 'completed') reused++;
        } else attempt.sequence = ++next;
      }
    }
    record.reused_steps = record.node_runs ? reused : Math.min(kept.length, record.steps.length);
  };
  // Reconstruct and validate all saved outputs with the same runner before any new model request.
  const probe = replay(null);
  const checked = await executeDraft(snapshot.generation, snapshot.inputs, probe.invoke, signal, run);
  if (!signal.aborted
    // Every saved result kept for reuse must be asked for and accepted (a rejected one is missing from the probe's steps).
    && (probe.used() !== kept.length || checked.steps.length !== kept.length || (!probe.exhausted() && checked.status !== 'completed' && checked.status !== 'needs_review'))) throw new ResumeError();
  return { snapshot, run, replay, annotate, checked };
}

/** What resuming would do, without a model call (KAN-46 `task.resumePlan`). Throws ResumeError when the record cannot resume. */
export async function resumePlan(value: unknown, options: Pick<ResumeOptions, 'from'> = {}, signal: AbortSignal = new AbortController().signal): Promise<{ reuse: string[]; rerun: string[]; blocked: string[] }> {
  const { checked } = await prepare(value, signal, options);
  // The probe replays every saved result: a node it completed is reused as is; every other work step (not started,
  // failed, or stopped mid-revision) makes a model call. Nothing stays blocked in a plain resume (a node left out of
  // the run, KAN-49, will be the only reason).
  const runs = checked.node_runs ?? [];
  const done = (status: string) => status === 'completed' || status === 'attention';
  return { reuse: runs.filter(r => done(r.status)).map(r => r.node_id), rerun: runs.filter(r => !done(r.status)).map(r => r.node_id), blocked: [] };
}

/**
 * Resumes a stopped run as a new run (KAN-45, design Q1·Q2). Saved steps are reused by node ID: the n-th call of a node
 * gets that node's n-th completed result, whatever order the run finished in, so parallel records resume too.
 * A probe run without model calls first checks that every saved result is used and accepted; otherwise ResumeError,
 * before any new model request. The new record points at the original (`resumed_from`, `node_runs[].reused_from`,
 * `resume`), reused attempts have cause `reused`, and attempts run again are numbered after the original record's attempts.
 * from (KAN-47): the named work steps and their descendants run again even when they had finished; other finished
 * steps are reused (their last result, revised or not). Finished originals (completed, needs_review) are accepted only with from.
 * Events (KAN-46): a reused step sends one `Completed` with `reused: true` instead of Running/Completed; sequence counts
 * the events sent, from 1.
 */
export async function resumeExecution(value: unknown, call: StepCall, signal: AbortSignal,
  hooks: { checkpoint?: (record: ExecutionRecord) => Promise<void>; onStep?: StepObserver } = {}, options: ResumeOptions = {}): Promise<ExecutionRecord> {
  const { snapshot, run, replay, annotate, checked } = await prepare(value, signal, options);
  if (signal.aborted) {
    annotate(checked);
    await hooks.checkpoint?.(structuredClone(checked)); return checked;
  }
  if (checked.status === 'cancelled') return checked;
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
    checkpoint: async state => { annotate(state); await hooks.checkpoint?.(state); },
    ...(onStep ? { onStep } : {}),
  });
  annotate(result);
  return result;
}

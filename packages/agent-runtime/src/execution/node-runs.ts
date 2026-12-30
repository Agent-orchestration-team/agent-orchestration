import type { RejectImpact } from './partial.js';
import type { Usage } from '../types.js';
/**
 * Run · NodeRun · Attempt fields added to execution.json (KAN-29, design D7). The existing fields keep their meaning:
 * `steps` still lists completed attempts only, in completion order, and stays the source of step outputs.
 */
/** waiting_approval (KAN-64): an approval point that was ready and did not run; it has no attempt. */
export type NodeRunStatus = 'pending' | 'queued' | 'running' | 'completed' | 'attention' | 'failed' | 'blocked' | 'cancelled' | 'skipped' | 'waiting_approval';
export interface Attempt {
  /**
   * 1-based, counting every attempt of the node including failed ones. `step_index` links completed attempts to `steps`.
   * In a resumed run (KAN-45) the count continues from the original record: a reused attempt keeps its original number
   * and attempts run again are numbered after the original record's last attempt of the node.
   */
  sequence: number;
  /**
   * initial: first run; revision: re-run by an automatic revision; retry: again after a retryable API failure;
   * reused: a resumed run took this completed result from the original record without a model call (KAN-45).
   */
  cause: 'initial' | 'revision' | 'retry' | 'reused';
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  started_at: string;
  completed_at: string | null;
  /** Stored error code and phase only; never provider messages or raw responses. */
  error?: { code: string; phase: string };
  /** Index in `steps` when completed. Outputs are kept there only. */
  step_index?: number;
  /**
   * Tokens of this attempt's model call (KAN-106), also when it failed; null when the provider did not say. Absent when no
   * model was called (a reused result, a failure before the call, the Demo) and on records made before KAN-106.
   */
  usage?: Usage | null;
}
/**
 * Where a waiting step's input value is in the same record (KAN-64): the Input node's port (snapshot.inputs[port]), or a work
 * step's output port in steps[step_index]. Values are not copied (PR #128 review).
 */
export type InputRef = { node_id: string; port: string; step_index?: number };
export interface NodeRun {
  node_id: string;
  status: NodeRunStatus;
  /** For blocked nodes: the failed ancestors that blocked them, in the order they failed (or the excluded or rejected steps behind them, KAN-49·72). */
  blocked_by?: string[];
  /**
   * Only with status skipped. excluded (KAN-49): the person left this failed step out to continue with what was obtained;
   * rejected (KAN-72): the person rejected this step at its approval point.
   */
  skip_reason?: 'excluded' | 'rejected';
  /** In a resumed run: where the node's latest reused result came from (the original run and its `steps` position, KAN-45). */
  reused_from?: { run_id: string; step_index: number };
  /**
   * Only on a step waiting for approval (KAN-64, design 4.2): when it was asked, the plan's hitl_reason (or null), where each
   * input port's value is (input_refs), and the empty ports of a step that runs with partial input (as in KAN-49).
   * reject_impact (KAN-72): what rejecting this step alone would do. Absent on records made before KAN-72.
   */
  approval_request?: { requested_at: string; reason: string | null; input_refs: Record<string, InputRef>;
    missing?: { port: string; source_node: string; reason: 'excluded' | 'blocked' | 'rejected' }[]; reject_impact?: RejectImpact };
  started_at: string | null;
  completed_at: string | null;
  attempts: Attempt[];
}
/** Work-step node runs of a record. Older records (without node_runs) are derived from steps; nothing is rewritten. */
export function nodeRunsOf(record: {
  status: string; node_runs?: NodeRun[]; steps: { node_id: string; attempt: number }[];
  diagnostic?: { node_id: string | null } | undefined;
  snapshot?: { generation?: unknown } | undefined;
}): NodeRun[] {
  if (record.node_runs) return record.node_runs;
  const ids = workStepIds(record.snapshot?.generation) ?? [...new Set(record.steps.map(s => s.node_id))];
  return ids.map(id => {
    const attempts: Attempt[] = record.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.node_id === id).map(({ s, i }, k) => ({
      sequence: s.attempt, cause: k === 0 ? 'initial' : 'revision', status: 'completed', started_at: '', completed_at: null, step_index: i }));
    let status: NodeRunStatus = attempts.length ? 'completed' : 'pending';
    const last = record.steps.at(-1);
    if (record.status === 'needs_review' && last?.node_id === id) status = 'attention';
    // The stopped node. A stop between steps leaves diagnostic.node_id on the step that had just completed
    // (the last entry of steps): that step stays completed.
    if ((record.status === 'failed' || record.status === 'cancelled') && record.diagnostic?.node_id === id && last?.node_id !== id) status = record.status;
    return { node_id: id, status, started_at: null, completed_at: null, attempts };
  });
}
function workStepIds(generation: unknown): string[] | null {
  const nodes = (generation as { response?: { workflow?: { nodes?: { id: string; type: string }[] } } } | undefined)?.response?.workflow?.nodes;
  // A damaged plan may hold items that are not objects (KAN-55): they are not work steps.
  return Array.isArray(nodes) ? nodes.filter(n => !!n && typeof n === 'object' && n.type === 'work_step').map(n => n.id) : null;
}

type Graph = { nodes: { id: string; type: string; task?: { kind: string } | null }[]; edges: { source_node: string; target_node: string }[] };
/**
 * The writers of the final review: work steps that feed the review and no other work step.
 * In a sequential plan this is the one work step just before the review (design 2.3).
 */
export function writerIds(workflow: Graph): string[] {
  const review = workflow.nodes.find(n => n.type === 'work_step' && n.task?.kind === 'final_review');
  if (!review) return [];
  const work = new Set(workflow.nodes.filter(n => n.type === 'work_step' && n.id !== review.id).map(n => n.id));
  return [...work].filter(id => workflow.edges.some(e => e.source_node === id && e.target_node === review.id)
    && !workflow.edges.some(e => e.source_node === id && work.has(e.target_node)));
}
/** Writers from a saved record's snapshot, or null when the snapshot has no readable plan. */
export function snapshotWriters(snapshot: { generation?: unknown } | undefined): string[] | null {
  const workflow = (snapshot?.generation as { response?: { workflow?: Graph } } | undefined)?.response?.workflow;
  return workflow && Array.isArray(workflow.nodes) && Array.isArray(workflow.edges) ? writerIds(workflow) : null;
}
/** The last completed step of each writer, or null when the rule does not apply (then callers keep the older rule). */
export function writerSteps<S extends { node_id: string }>(steps: S[], writers: string[] | null): S[] | null {
  if (!writers?.length) return null;
  const found = writers.map(id => [...steps].reverse().find(s => s.node_id === id)).filter((s): s is S => !!s);
  return found.length ? found : null;
}

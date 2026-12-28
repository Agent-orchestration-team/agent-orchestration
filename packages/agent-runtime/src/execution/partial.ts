/**
 * "Continue with what was obtained" (KAN-49, design 3.2): which work steps can still run when some are left out.
 * A left-out (excluded) step does not run and has no output. A work step reading from a step with no output runs with
 * those input ports empty only when its task allows partial input (`partial_input: true`) and at least one of its
 * work-step inputs still has an output; otherwise it is blocked and has no output either. Blocking stops at a step that
 * accepts partial input (design: "허용하지 않은 단계와 그 후손은 계속 blocked"; a descendant that accepts it runs).
 */
export type PartialGraph = {
  nodes: { id: string; type: string; task?: { kind?: string; partial_input?: boolean } | null }[];
  edges: { source_node: string; source_port: string; target_node: string; target_port: string }[];
};
/** rejected (KAN-72): exclusionPlan itself says excluded for every left-out step; the run names a rejected one so. */
export interface MissingInput { port: string; source_node: string; reason: 'excluded' | 'blocked' | 'rejected' }
export interface ExclusionPlan {
  /** Blocked work steps → the excluded steps behind them. Both in plan order (the nodes array), whatever the request order. */
  blocked: Map<string, string[]>;
  /** Work steps that run with some inputs missing → those inputs. */
  partial: Map<string, MissingInput[]>;
  /** The final review cannot run, so the run cannot reach its result. */
  reviewBlocked: boolean;
}
export function exclusionPlan(workflow: PartialGraph, exclude: readonly string[]): ExclusionPlan {
  const excluded = new Set(exclude), blocked = new Map<string, string[]>(), partial = new Map<string, MissingInput[]>();
  const work = workflow.nodes.filter(n => n.type === 'work_step');
  const workIds = new Set(work.map(n => n.id));
  const preds = (id: string) => workflow.edges.filter(e => e.target_node === id && workIds.has(e.source_node));
  // Plan order may not be topological: settle nodes once all their work-step inputs are settled.
  const settled = new Set<string>(excluded);
  for (let left = work.filter(n => !excluded.has(n.id)); left.length;) {
    const i = left.findIndex(n => preds(n.id).every(e => settled.has(e.source_node)));
    if (i < 0) break;
    const n = left.splice(i, 1)[0]!;
    settled.add(n.id);
    const inputs = preds(n.id);
    const missing = inputs.filter(e => excluded.has(e.source_node) || blocked.has(e.source_node));
    if (!missing.length) continue;
    if (n.task?.partial_input === true && inputs.some(e => !missing.includes(e))) {
      partial.set(n.id, missing.map(e => ({ port: e.target_port, source_node: e.source_node, reason: excluded.has(e.source_node) ? 'excluded' : 'blocked' })));
      continue;
    }
    const by = new Set<string>();
    for (const e of missing) for (const x of excluded.has(e.source_node) ? [e.source_node] : blocked.get(e.source_node)!) by.add(x);
    blocked.set(n.id, work.filter(x => by.has(x.id)).map(x => x.id));
  }
  const review = work.find(n => n.task?.kind === 'final_review');
  return { blocked, partial, reviewBlocked: !review || excluded.has(review.id) || blocked.has(review.id) };
}
/**
 * What rejecting one waiting step would do (KAN-72, FR-HITL-01), on top of the steps already left out or rejected: both
 * sides come from exclusionPlan, so the preview and the run cannot disagree. Node lists are in plan order.
 */
export interface RejectImpact {
  /** Work steps that would no longer run because of this rejection (the final review included). */
  blocked: string[];
  /** Work steps that would still run, with an input missing because of this rejection. */
  partial: string[];
  /** The final review could not run (or is the rejected step): the run would end with no result (APPROVAL_REJECTED). */
  final_review_blocked: boolean;
}
export function rejectImpact(workflow: PartialGraph, gone: readonly string[], id: string): RejectImpact {
  const before = exclusionPlan(workflow, gone), after = exclusionPlan(workflow, [...gone, id]);
  const inPlan = (keep: (node: string) => boolean) => workflow.nodes.map(n => n.id).filter(keep);
  return {
    blocked: inPlan(n => after.blocked.has(n) && !before.blocked.has(n)),
    // A step that already ran with inputs missing counts only when this rejection takes another one.
    partial: inPlan(n => (after.partial.get(n)?.length ?? 0) > (before.partial.get(n)?.length ?? 0)),
    final_review_blocked: after.reviewBlocked,
  };
}

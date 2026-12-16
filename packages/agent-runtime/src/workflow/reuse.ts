import type { WorkflowRun } from './records.js';
import type { StepOutput } from './schema.js';

/**
 * Lookup for WorkflowDependencies.reuse when rerunning a saved run. The step the rerun starts from always runs again;
 * a later step is copied only when its input key equals the key saved with its completed result.
 */
export function unchangedResults(source: WorkflowRun, startStepId: string): (context: { stepId: string; inputKey: string }) => StepOutput | undefined {
  const saved = new Map(source.steps.filter(s => s.status === 'Completed' && s.metadata?.inputKey && s.id !== startStepId).map(s => [s.id, s]));
  return ({ stepId, inputKey }) => {
    const s = saved.get(stepId);
    if (!s || s.metadata!.inputKey !== inputKey || s.output === undefined) return undefined;
    return { ok: true, text: s.output, ...(s.outputs && { outputs: structuredClone(s.outputs) }), ...(s.citations && { citations: structuredClone(s.citations) }),
      ...(s.resolvedExecution && { resolvedExecution: s.resolvedExecution }),
      metadata: { ...structuredClone(s.metadata!), reusedFrom: s.metadata!.reusedFrom ?? { runId: source.runId, stepId: s.id } } };
  };
}

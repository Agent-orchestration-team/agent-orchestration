import type { Step } from '../workflow/schema.js';

/** Steps a step reads. A Work Step reads the steps it binds; a legacy role step reads every earlier step. */
export function dependenciesOf(steps: readonly Step[]): string[][] {
  return steps.map((step, index) => step.workStep
    ? [...new Set(step.workStep.bindings.flatMap(b => b.from === 'step' ? [b.stepId] : []))]
    : steps.slice(0, index).map(s => s.id));
}
/** Steps that can run together: level 0 reads only the goal, level n reads steps from earlier levels. Shown in previews. */
export function levelsOf(steps: readonly Step[]): string[][] {
  const deps = dependenciesOf(steps), level = new Map<string, number>();
  steps.forEach((s, i) => level.set(s.id, deps[i]!.length ? 1 + Math.max(...deps[i]!.map(d => level.get(d)!)) : 0));
  const out: string[][] = [];
  for (const s of steps) (out[level.get(s.id)!] ??= []).push(s.id);
  return out;
}


import type { Workflow } from '../workflow/schema.js';

/**
 * Checks of a workflow design that the schema does not make: how much of it can run side by side, whether the goal reaches
 * any step, whether the work is spread over models, and whether it matches what was asked (`expectParallel`). The schema
 * already guarantees unique IDs, backward-only references and existing output ports, so those are not repeated here.
 * Pure and rule-based: it judges the shape of the design, not whether the prompts are good.
 */
export interface DesignFinding { level: 'error' | 'warning' | 'info'; code: string; message: string }
export interface DesignReport {
  /** Steps that can start together once the levels before them are done. */
  levels: string[][]; width: number; providers: Record<string, number>; findings: DesignFinding[]; ok: boolean;
}
export interface DesignOptions {
  /** The request wanted steps that do not depend on each other to run side by side (the --parallel flag). */
  expectParallel?: boolean;
}

export function checkDesign(workflow: Workflow, options: DesignOptions = {}): DesignReport {
  const deps = new Map<string, Set<string>>(), readsGoal: string[] = [];
  for (const step of workflow.steps) {
    const d = new Set<string>();
    for (const b of step.workStep?.bindings ?? []) { if (b.from === 'step') d.add(b.stepId); else readsGoal.push(step.id); }
    deps.set(step.id, d);
  }
  const level = new Map<string, number>();
  for (const step of workflow.steps) level.set(step.id, Math.max(-1, ...[...deps.get(step.id)!].map(d => level.get(d) ?? -1)) + 1);
  const levels: string[][] = [];
  for (const step of workflow.steps) (levels[level.get(step.id)!] ??= []).push(step.id);
  const width = Math.max(...levels.map(l => l.length));
  const providers: Record<string, number> = {};
  for (const s of workflow.steps) providers[s.provider] = (providers[s.provider] ?? 0) + 1;

  const findings: DesignFinding[] = [];
  const add = (level: DesignFinding['level'], code: string, message: string) => findings.push({ level, code, message });
  const leaves = workflow.steps.filter(s => ![...deps.values()].some(d => d.has(s.id)));
  if (!workflow.steps.some(s => s.workStep)) add('info', 'LEGACY_STEPS', '모든 단계가 기존 형식(Work Step 아님)이라 의존 관계를 확인하지 못했습니다.');
  else if (!readsGoal.length) add('error', 'GOAL_UNUSED', '어느 단계도 목표(goal)를 입력으로 받지 않아 사용자의 요청이 작업에 닿지 않습니다.');
  if (options.expectParallel && workflow.steps.length >= 3 && width === 1) add('warning', 'NOT_PARALLEL', '병렬을 요청했지만 모든 단계가 앞 단계를 읽는 한 줄 구조입니다. 서로 결과를 쓰지 않는 단계가 있는지 확인하세요.');
  if (width > 4) add('warning', 'WIDER_THAN_LIMIT', `한 번에 ${width}개 단계가 나란히 놓였지만 에이전트의 동시 실행 상한은 4입니다. 나머지는 차례를 기다립니다.`);
  if (leaves.length > 1) add('info', 'MULTIPLE_FINALS', `최종 결과가 ${leaves.length}개 단계(${leaves.map(l => l.id).join(', ')})에서 나옵니다. 하나로 합치는 단계가 필요한지 확인하세요.`);
  if (workflow.steps.length >= 2 && Object.keys(providers).length === 1) add('info', 'SINGLE_PROVIDER', `모든 단계가 ${Object.keys(providers)[0]} 한 곳입니다. --select-models를 쓰지 않았거나, 고른 모델이 한 공급자로 모였습니다(예: FactChat에서 검색 단계는 Gemini만 가능).`);
  return { levels, width, providers, findings, ok: !findings.some(f => f.level === 'error') };
}

export function formatDesign(r: DesignReport): string {
  const out = [`설계 점검: 단계 ${r.levels.flat().length}개, 나란히 실행 가능 최대 ${r.width}개 → ${r.ok ? '문제 없음' : '오류 있음'}`,
    ...r.levels.map((l, i) => `  ${i + 1}층: ${l.join(', ')}`)];
  for (const f of r.findings) out.push(`  [${f.level === 'error' ? '오류' : f.level === 'warning' ? '주의' : '참고'}] ${f.message}`);
  return out.join('\n');
}

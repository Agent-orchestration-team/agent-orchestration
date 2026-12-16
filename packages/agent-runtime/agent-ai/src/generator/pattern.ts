import { z } from 'zod';
import type { WorkflowNode } from './schema.js';

export const decisionPattern = {
  id: 'decision-tradeoffs',
  version: '1',
  kind: 'internal',
  source: 'Capdi_Agent_Chat.pdf 제3절 개발 기록을 바탕으로 재구성한 팀 검토 전 절차. Reference 근거가 있는 판은 guidance/decision-tradeoffs.json(버전 2)',
  stages: [
    { location: 'scope', kind: 'work', content: '비교 대상과 사용자 기준을 확정하고 자료 범위와 누락을 표시한다.' },
    { location: 'compare', kind: 'work', content: '동일한 사용자 기준으로 대안별 장단점을 비교하고 각 판단에 자료 근거를 연결한다.' },
    { location: 'recommend', kind: 'work', content: '비교 결과로 추천 이유와 한계를 설명한다. 근거가 부족하면 판단을 유보한다.' },
    { location: 'review', kind: 'final_review', content: '추천을 원자료와 대조하고 기준 누락, 근거 없는 판단, 불확실성을 재검토한다.' },
  ],
} as const;

export const patternSelection = { id: decisionPattern.id, version: decisionPattern.version };
export const patternReference = decisionPattern.id + '@' + decisionPattern.version;

/**
 * Guidance Registry. A pattern is structured Reference data: ID, version, source and ordered stages.
 * Generation, Work Step execution and validation look patterns up here, so adding one needs no schema change.
 * Built-in patterns are read-only. A host can register more at start-up, for example after team review.
 */
const text = z.string().trim().min(1);
export const GuidancePatternSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), version: z.string().regex(/^[0-9A-Za-z.-]{1,16}$/),
  source: text.max(500),
  /** Conditions under which the pattern fits, shown to the generator. Optional for built-in patterns. */
  appliesTo: z.array(text.max(300)).max(10).optional(),
  /**
   * provided: a Provided Guidance built from a named, trusted Reference (GitBook 13), which users may pick.
   * internal (default): a generic procedure the generator may use; it cites no Reference and is not offered as Guidance.
   */
  kind: z.enum(['provided', 'internal']).optional(),
  reference: z.object({ title: text.max(200), url: z.url({ protocol: /^https$/ }).max(500) }).strict().optional(),
  stages: z.array(z.object({
    location: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), kind: z.enum(['work', 'final_review']), content: text.max(2000),
  }).strict()).min(1).max(12).refine(xs => new Set(xs.map(x => x.location)).size === xs.length, '단계 위치가 중복되었습니다.')
    .refine(xs => {
      const reviews = xs.flatMap((x, i) => x.kind === 'final_review' ? [i] : []);
      return reviews.length === 0 || (reviews.length === 1 && reviews[0] === xs.length - 1);
    }, '최종 검토 단계는 최대 하나이며 마지막에 와야 합니다.'),
}).strict().refine(p => p.kind !== 'provided' || !!p.reference, 'Provided Guidance에는 근거 Reference(title, url)가 필요합니다.');
export type GuidancePattern = z.infer<typeof GuidancePatternSchema>;
export interface GuidanceSelection { id: string; version: string }

export const referenceOf = (s: GuidanceSelection) => s.id + '@' + s.version;
const registry = new Map<string, GuidancePattern>([[patternReference, decisionPattern as unknown as GuidancePattern]]);
const builtIn = new Set(registry.keys());

export function registerGuidance(pattern: unknown): GuidancePattern {
  const parsed = GuidancePatternSchema.parse(pattern);
  const key = referenceOf(parsed);
  if (registry.has(key)) throw new Error(`이미 등록된 Guidance입니다: ${key}`);
  registry.set(key, Object.freeze(structuredClone(parsed)));
  return parsed;
}
/** For tests and host reloads. Built-in patterns cannot be removed. */
export function unregisterGuidance(selection: GuidanceSelection) {
  const key = referenceOf(selection);
  return !builtIn.has(key) && registry.delete(key);
}
export function findGuidance(selection: GuidanceSelection | undefined): GuidancePattern | undefined {
  return selection ? registry.get(referenceOf(selection)) : undefined;
}
/** Highest registered version of an ID, compared as dotted numbers. */
export function latestGuidance(id: string): GuidancePattern | undefined {
  const versions = [...registry.values()].filter(p => p.id === id);
  const parts = (v: string) => v.split('.').map(x => Number.parseInt(x, 10) || 0);
  return versions.sort((a, b) => {
    const x = parts(a.version), y = parts(b.version);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
    return 0;
  })[0];
}
export function listGuidance(): GuidancePattern[] { return [...registry.values()]; }
/** Patterns users may pick as Provided Guidance. Internal patterns stay available to the generator by ID. */
export const isProvided = (p: GuidancePattern) => p.kind === 'provided';

/** The stage a node claims through its rationale, if that pattern is registered. */
export function stageFor(node: WorkflowNode, selection?: GuidanceSelection) {
  const rationale = node.task?.rationale;
  if (!rationale?.reference_id || (selection && rationale.reference_id !== referenceOf(selection))) return undefined;
  const pattern = registry.get(rationale.reference_id);
  return pattern?.stages.find(stage => stage.location === rationale.location);
}

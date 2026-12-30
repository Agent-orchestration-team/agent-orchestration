import { z } from 'zod';
import type { DraftResponse } from '../generator/schema.js';

type Intent = DraftResponse['intent'];
const text = z.object({ before: z.string(), after: z.string() }).strict();
const list = z.object({ added: z.array(z.string()), removed: z.array(z.string()) }).strict();
/** What changed in a plan's intent; only the changed parts are present (contract 3.13). */
export const IntentChangesSchema = z.object({ goal: text.optional(), deliverable: text.optional(), requirements: list.optional(), assumptions: list.optional() }).strict();
export type IntentChanges = z.infer<typeof IntentChangesSchema>;

function listChange(before: string[], after: string[]) {
  const added = [...new Set(after)].filter(x => !before.includes(x)), removed = [...new Set(before)].filter(x => !after.includes(x));
  return added.length || removed.length ? { added, removed } : undefined;
}
/** The changed parts of the intent, {} when nothing changed. The order of requirements and assumptions is not a change. */
export function intentChanges(before: Intent, after: Intent): IntentChanges {
  const requirements = listChange(before.requirements, after.requirements), assumptions = listChange(before.assumptions, after.assumptions);
  return {
    ...(before.goal !== after.goal ? { goal: { before: before.goal, after: after.goal } } : {}),
    ...(before.deliverable !== after.deliverable ? { deliverable: { before: before.deliverable, after: after.deliverable } } : {}),
    ...(requirements ? { requirements } : {}), ...(assumptions ? { assumptions } : {}),
  };
}
/**
 * What the steps are told about an edited plan: its intent against the first plan's, with every dropped requirement in
 * requirements.removed (one added by an edit and dropped later is not in the first intent). Undefined when nothing changed.
 */
export function requestUpdates(first: Intent, now: Intent, dropped: string[]): IntentChanges | undefined {
  const changes = intentChanges({ ...first, requirements: [...first.requirements, ...dropped] }, now);
  return Object.keys(changes).length ? changes : undefined;
}
/** Sent with request_updates to every work step and the final review. */
export const REQUEST_UPDATES_RULES = '사용자가 처음 요청한 뒤 계획을 고쳤다. request_updates는 처음 계획과 달라진 내용이다. 처음 요청 글과 intent·task가 다르면 intent와 task를 따른다. 더한 조건과 바뀐 가정도 같다. requirements.removed는 사용자가 뺀 조건이므로 처음 요청 글에 적혀 있어도 채우지 않고, 최종 검토에서 빠졌다고 지적하지 않는다. 지금 intent.requirements에 있는 내용은 뺀 조건과 겹쳐 보여도 지킨다.';

import { lstat, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { requestUpdates } from '../execution/request-updates.js';
import { DraftResponseSchema, GeneratorRequestSchema } from '../generator/schema.js';
import { validateDraft } from '../generator/validate.js';

const PLAN_LIMIT = 2_000_000;
/** plan.json exists but does not read back as a complete plan (plan-management.md 3.2). Nothing runs in its place. */
export class PlanUnreadableError extends Error {
  constructor(readonly taskId: string, options?: ErrorOptions) { super('고친 계획을 읽을 수 없습니다. 실행하려면 처음 계획으로 되돌리세요.', options); }
}
const PlanFile = z.object({ version: z.literal(1), revision: z.string().uuid(), saved_at: z.string(), response: z.unknown(),
  dropped_requirements: z.array(z.string()), markdown: z.string() });
const FirstPlan = z.object({ request: GeneratorRequestSchema, response: z.object({ intent: DraftResponseSchema.shape.intent }) });

export interface SavedPlan {
  /** What a run executes and keeps in snapshot.generation: record.json, with the edited response and request_updates when there are any. */
  generation: unknown;
  /** The saved edit's revision; null for the first plan. */
  revision: string | null;
  droppedRequirements: string[];
}
/** The plan in use: plan.json (the edited plan) when it exists, else record.json. record.json is read either way and never replaced. */
export async function readSavedPlan(dir: string, taskId: string): Promise<SavedPlan> {
  const recordPath = resolve(dir, 'record.json');
  if ((await stat(recordPath)).size > PLAN_LIMIT) throw Error('RECORD_LIMIT');
  const record: unknown = JSON.parse(await readFile(recordPath, 'utf8'));
  const planPath = resolve(dir, 'plan.json');
  // lstat: a link to nothing is a plan.json that cannot be read, not a missing one.
  try { await lstat(planPath); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { generation: record, revision: null, droppedRequirements: [] };
    throw new PlanUnreadableError(taskId, { cause: e });
  }
  const first = FirstPlan.parse(record);
  try {
    if ((await stat(planPath)).size > PLAN_LIMIT) throw Error('RECORD_LIMIT');
    const plan = PlanFile.parse(JSON.parse(await readFile(planPath, 'utf8')));
    // Only a plan that passed validateDraft is ever saved, so one that does not pass is a damaged file.
    const { response, validation } = validateDraft(plan.response, first.request);
    if (!validation.passed || !response?.workflow) throw Error('INVALID_WORKFLOW');
    const updates = requestUpdates(first.response.intent, response.intent, plan.dropped_requirements);
    return { generation: { ...(record as object), response, ...(updates ? { request_updates: updates } : {}) },
      revision: plan.revision, droppedRequirements: plan.dropped_requirements };
  } catch (e) { throw new PlanUnreadableError(taskId, { cause: e }); }
}

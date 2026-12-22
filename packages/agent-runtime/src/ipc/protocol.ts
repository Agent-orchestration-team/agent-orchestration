import { z } from 'zod';
import { WorkflowSchema } from '../workflow/schema.js';
import { ApproveFields, someDecision, noBothSides } from '../task/desktop.js';
export const RequestId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const Base = { protocolVersion: z.literal(1), requestId: RequestId };
export const METHODS = ['run.start', 'run.get', 'run.list', 'run.resume', 'run.rerun', 'run.approve', 'run.cancel', 'task.run', 'task.resume', 'task.resumePlan', 'task.approve'];
const TaskResumeParams = { taskId: z.uuid(), runId: z.uuid(), recoverInterrupted: z.boolean().default(false),
  // KAN-47: plan node IDs to run again with everything after them.
  from: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)).min(1).max(200).optional(),
  // KAN-49: failed work steps to leave out, continuing with what was obtained. Not together with from.
  exclude: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)).min(1).max(200).optional() };
const taskResumeParams = z.object(TaskResumeParams).strict().refine(p => !(p.from && p.exclude), { message: 'from과 exclude는 함께 쓸 수 없습니다.' });
export const RequestSchema = z.discriminatedUnion('method', [
  z.object({ ...Base, method: z.literal('run.cancel'), params: z.object({ targetRequestId: RequestId }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.approve'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), stepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.start'), params: z.object({
    mode: z.enum(['demo', 'live']), goal: z.string().min(1).max(5000).refine(s => !!s.trim()),
    workflow: WorkflowSchema,
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.get'), params: z.object({ runId: z.uuid() }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.list'), params: z.object({}).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.resume'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), recoverInterrupted: z.boolean().default(false),
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.rerun'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), stepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  }).strict() }).strict(),
  // App plan run (KAN-28): the same params as the desktop `agent_task` run request; mode comes from the saved plan.
  z.object({ ...Base, method: z.literal('task.run'), params: z.object({
    taskId: z.uuid(), inputs: z.record(z.string().max(100), z.string().max(20000)),
  }).strict() }).strict(),
  // Resume a stopped app run as a new run (KAN-46), run it again from chosen steps (from, KAN-47), or continue without
  // failed steps (exclude, KAN-49), and preview it without a model call. Unknown params are INVALID_REQUEST.
  z.object({ ...Base, method: z.literal('task.resume'), params: taskResumeParams }).strict(),
  z.object({ ...Base, method: z.literal('task.resumePlan'), params: taskResumeParams }).strict(),
  // Decide on an app run waiting for approval (KAN-64): a new run runs the approved steps and leaves the rejected ones out
  // (reject, KAN-72). Empty lists, unknown params and a node in both lists are INVALID_REQUEST.
  z.object({ ...Base, method: z.literal('task.approve'), params: z.object(ApproveFields).strict().refine(someDecision).refine(noBothSides) }).strict(),
]);
export type Request = z.infer<typeof RequestSchema>;
export type Message =
  | { protocolVersion: 1; type: 'ready'; methods: string[] }
  // runId: task.run events (KAN-28) and run.start-family events (KAN-29). sequence and reason: task.run events (KAN-40).
  // reused: task.resume, a step whose saved result was reused without a model call (KAN-46).
  // reason approval: the Attention of a step waiting for approval (KAN-64). rejected: a step the person rejected (KAN-72).
  | { protocolVersion: 1; type: 'event'; requestId: string; event: 'step.status'; stepId: string; status: string; runId?: string; sequence?: number; reason?: 'upstream_failed' | 'cancelled' | 'excluded' | 'rejected' | 'approval'; reused?: true }
  | { protocolVersion: 1; type: 'response'; requestId: string | null; ok: true; data: unknown }
  | { protocolVersion: 1; type: 'response'; requestId: string | null; ok: false; error: { code: string; message: string } };
export const errorResponse = (requestId: string | null, code: string, message: string): Message =>
  ({ protocolVersion: 1, type: 'response', requestId, ok: false, error: { code, message } });

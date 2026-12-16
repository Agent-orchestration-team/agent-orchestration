import {artifactReply,webSearchReply} from 'agent-ai-execution';
import { z } from 'zod';
import { WorkflowSchema } from '../workflow/schema.js';
export const RequestId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const Base = { protocolVersion: z.literal(1), requestId: RequestId };
export const METHODS = ['run.start', 'run.get', 'run.list', 'run.resume', 'run.rerun', 'run.approve', 'run.respond', 'run.cancel','tool.respond'];
export const RequestSchema = z.discriminatedUnion('method', [
  z.object({...Base,method:z.literal('tool.respond'),params:z.object({
    // The gateway checks the reply against the tool of the pending call.
    callId:z.uuid(),runId:z.uuid(),stepId:z.string().min(1).max(64),reply:z.union([artifactReply,webSearchReply]),
  }).strict()}).strict(),
  z.object({ ...Base, method: z.literal('run.cancel'), params: z.object({ targetRequestId: RequestId }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.approve'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), stepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.start'), params: z.object({
    mode: z.enum(['demo', 'live']), goal: z.string().min(1).max(5000).refine(s => !!s.trim()),
    workflow: WorkflowSchema,
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.respond'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), stepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
    answer: z.string().trim().min(1).max(4000),
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.get'), params: z.object({ runId: z.uuid() }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.list'), params: z.object({}).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.resume'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), recoverInterrupted: z.boolean().default(false),
  }).strict() }).strict(),
  z.object({ ...Base, method: z.literal('run.rerun'), params: z.object({
    runId: z.uuid(), mode: z.enum(['demo', 'live']), stepId: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  }).strict() }).strict(),
]);
export type Request = z.infer<typeof RequestSchema>;
/**
 * Event classes (GitBook 18.5). Persistent events belong to the run history: the host stores them, ordered by `seq`
 * (1, 2, … per execution request). Transient events only feed the UI channel and are not stored by default.
 */
export const EVENT_PERSISTENCE = { 'step.status': 'persistent', 'tool.request': 'persistent', 'step.delta': 'transient' } as const;
type Persistent = { persistence?: 'persistent'; seq?: number };
type Transient = { persistence?: 'transient'; seq?: never };
export type Message =
  | { protocolVersion: 1; type: 'ready'; methods: string[] }
  | ({ protocolVersion: 1; type: 'event'; requestId: string; event: 'step.status'; stepId: string; status: string } & Persistent)
  | ({ protocolVersion:1;type:'event';requestId:string;event:'step.delta';runId:string;stepId:string;delta:string;status?:never } & Transient)
  | ({ protocolVersion:1;type:'event';requestId:string;event:'tool.request';runId:string;stepId:string;callId:string;idempotencyKey:string;artifactId:string;tool:'read_artifact';status?:never } & Persistent)
  | ({ protocolVersion:1;type:'event';requestId:string;event:'tool.request';runId:string;stepId:string;callId:string;idempotencyKey:string;query:string;tool:'web_search';status?:never } & Persistent)
  | { protocolVersion: 1; type: 'response'; requestId: string | null; ok: true; data: unknown }
  | { protocolVersion: 1; type: 'response'; requestId: string | null; ok: false; error: { code: string; message: string } };
export const errorResponse = (requestId: string | null, code: string, message: string): Message =>
  ({ protocolVersion: 1, type: 'response', requestId, ok: false, error: { code, message } });

import {maxSourceLength} from './passages.js';
import { z } from 'zod';
import { TOOL_NAMES } from '../tools/registry.js';
import { findGuidance } from '../generator/pattern.js';

const portName = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).refine(s => !Object.hasOwn(Object.prototype,s));
const scalar = z.enum(['text','number','boolean']);
const source = z.object({node:portName, port:portName}).strict();
const base = {port:portName, source};
const webUrl = z.url({protocol:/^https?$/}).max(2048);
// Bound structured data before traversing it with Zod or serializing the prompt.
// Inputs may come from a TypeScript host as well as a JSON file.
function boundedJson(value:unknown): value is z.core.util.JSONType {
  let visited = 0;
  function check(entry:unknown, depth:number):boolean {
    if (++visited > 10000 || depth > 32) return false;
    if (entry === null || typeof entry === 'boolean') return true;
    if (typeof entry === 'string') return entry.length <= 10000;
    if (typeof entry === 'number') return Number.isFinite(entry);
    if (typeof entry !== 'object') return false;
    if (Array.isArray(entry)) return entry.length <= 10000 && entry.every(item => check(item,depth+1));
    if (Object.getPrototypeOf(entry) !== Object.prototype && Object.getPrototypeOf(entry) !== null) return false;
    return Object.values(entry).every(item => check(item,depth+1));
  }
  return check(value,0);
}
const inputSchema = (maxLength:number) => z.discriminatedUnion('type', [
  z.object({...base,type:z.literal('text'),value:z.string().max(maxLength)}).strict(),
  z.object({...base,type:z.literal('url'),value:webUrl}).strict(),
  z.object({...base,type:z.literal('structured'),value:z.custom<z.core.util.JSONType>(boundedJson)}).strict(),
  z.object({...base,type:z.literal('file'),value:z.object({
    artifactId:z.string().min(1).max(160), excerpt:z.string().max(maxLength).optional(),
  }).strict()}).strict(),
]);
const field = z.object({name:portName,type:scalar}).strict();
const unique = (values:string[]) => new Set(values).size === values.length;
const output = z.discriminatedUnion('type', [
  z.object({name:portName,type:z.literal('text')}).strict(),
  z.object({name:portName,type:z.literal('url')}).strict(),
  z.object({name:portName,type:z.literal('structured'),fields:z.array(field).min(1).max(24)
    .refine(xs => unique(xs.map(x => x.name)))}).strict(),
]);
const stepSchema = (maxLength:number) => z.object({
  stepId:portName, prompt:z.string().trim().min(1).max(6000),
  execution:z.enum(['Auto','Model','Agent']).default('Auto'),
  provider:z.enum(['openai','gemini','claude']).optional(), model:z.string().trim().min(1).max(160).optional(),
  agent:z.enum(['planner','writer','reviewer']).optional(),
  tools:z.union([z.literal('Auto'),z.array(z.enum(TOOL_NAMES)).max(TOOL_NAMES.length).refine(xs=>new Set(xs).size===xs.length)]).default('Auto'),
  /** Let the model stop and ask the user up to three questions instead of guessing. */
  allowClarification:z.boolean().optional(),
  inputs:z.array(inputSchema(maxLength)).max(30).refine(xs => unique(xs.map(x => x.port))),
  outputs:z.array(output).min(1).max(24).refine(xs => unique(xs.map(x => x.name))),
  guidance:z.object({id:z.string().min(1).max(64),version:z.string().min(1).max(16),stage:z.string().min(1).max(64)}).strict()
    .refine(g=>!!findGuidance(g)?.stages.some(s=>s.location===g.stage),'등록된 Guidance의 단계가 아닙니다.').optional(),
}).strict().superRefine((s,ctx) => {
  if (s.execution === 'Model' && (s.agent || (s.tools !== 'Auto' && s.tools.length))) {
    ctx.addIssue({code:'custom',path:['execution'],message:'역할이나 도구를 지정하려면 Auto 또는 Agent를 사용하세요.'});
  }
});
export const WorkStepSchema = stepSchema(10000);
export const LongSourceStepSchema = stepSchema(maxSourceLength);
export type WorkStepRequest = z.input<typeof WorkStepSchema>;
export type WorkStep = z.output<typeof WorkStepSchema>;

export type OutputValue = string | Record<string,string|number|boolean>;
export function outputContract(ports: WorkStep['outputs']) {
  const text = z.string().min(1).max(20000);
  const types = {text,number:z.number(),boolean:z.boolean()};
  const portType = (port: WorkStep['outputs'][number]) => {
    if (port.type === 'text') return text;
    if (port.type === 'url') return webUrl;
    return z.object(Object.fromEntries(port.fields.map(f => [f.name,types[f.type]]))).strict();
  };
  return z.object(Object.fromEntries(ports.map(port => [port.name,portType(port)]))).strict();
}

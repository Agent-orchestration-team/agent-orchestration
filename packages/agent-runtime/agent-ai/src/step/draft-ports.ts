import {maxSourceLength} from './passages.js';
import {z} from 'zod';
import type {WorkflowNode} from '../generator/schema.js';

export type Port = WorkflowNode['output_ports'][number];
type Scalar = string | number | boolean;
type Row = Record<string,Scalar | null | undefined>;
type FileInput = {artifactId:string;excerpt?:string | undefined};
export type PortValue = string | Row | Row[] | FileInput;
type Shape = Record<string,z.ZodType<PortValue | null | undefined>>;
const fieldTypes = {text:z.string().max(20000),number:z.number(),boolean:z.boolean()};
const fileInput = (limit:number) => z.object({artifactId:z.string().trim().min(1).max(160),excerpt:z.string().max(limit).optional()}).strict();

export function safeNames(port:Port) {
  return [port.name,...port.fields.map(f => f.name)].every(name => !Object.hasOwn(Object.prototype,name));
}

// A structured source may expose more fields than the receiving port declares.
export function portContract(port:Port,mode:'source'|'target'|'wire',longSource=false):z.ZodType<PortValue> {
  if (port.type === 'text') return z.string().max(longSource ? maxSourceLength : 20000).regex(/\S/u);
  if (port.type === 'file_ref') return fileInput(longSource ? maxSourceLength : 10000);
  if (port.type === 'url') return z.url({protocol:/^https?$/}).max(2048);
  const fields:Record<string,z.ZodType<Scalar|null|undefined>> = {};
  for (const field of port.fields) {
    const scalar = fieldTypes[field.type];
    fields[field.name] = field.required ? scalar : mode === 'wire' ? scalar.nullable() : scalar.nullish();
  }
  const object = z.object(fields);
  const row = mode === 'target' ? object.strip() : object.strict();
  // Input optional fields can be absent; the wire schema uses explicit null.
  return port.type === 'table' ? z.array(row).max(1000) : row;
}

export function draftOutputsContract(ports:Port[],stored=false) {
  const shape:Shape = {};
  for (const port of ports) {
    const schema = portContract(port,'wire');
    shape[port.name] = port.required ? schema : stored ? schema.optional() : schema.nullable();
  }
  return z.object(shape).strict();
}

export function draftReplyContract(ports:Port[],review:boolean) {
  return z.object({
    outputs:draftOutputsContract(ports),
    verdict:review ? z.enum(['pass','needs_revision']) : z.null(),
    issues:z.array(z.string().trim().min(1).max(2000)).max(30),
  }).strict();
}

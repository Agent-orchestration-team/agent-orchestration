import type { z } from 'zod';
import { AgentError } from '../types.js';

/**
 * Structured Output: one definition carries both sides of a structured model call.
 *   name + schema  →  the provider's request format, chosen per connection (structuredSupport)
 *   validator      →  local validation of the model's answer
 * The wire schema may be looser than the validator (optional ports sent as required keys that may be empty,
 * keywords a provider rejects); the validator always decides. A connection that cannot request the format
 * fails before the call; it never falls back to plain text.
 */
export interface StructuredWire { name: string; schema: Record<string, unknown> }
export interface StructuredOutput<T> extends StructuredWire { validator: z.ZodType<T> }

/**
 * How a connection asks for the schema.
 *   strict   the schema as defined, enforced by the provider
 *   relaxed  enforced by the provider without the keywords it rejects (relaxedSchema); the validator still checks them
 *   prompt   not enforced by the provider: the schema goes into the system instruction and the answer is checked locally
 */
export type StructuredMode = 'strict' | 'relaxed' | 'prompt';
/** The request field that carries the schema: `response_format` (Chat Completions) or `text.format` (OpenAI Responses). */
export type StructuredRoute = 'chat_completions' | 'openai_responses';
export interface StructuredRequest extends StructuredWire { mode: StructuredMode }
/** A request the provider enforces: what runModel and the provider adapters carry. */
export interface EnforcedRequest extends StructuredWire { mode: 'strict' | 'relaxed' }

/**
 * What this code does for one connection. `step` is every structured call through runModel (work steps and final
 * reviews); `generator` is plan generation. Null: not supported, the call fails before any request.
 * Evidence for each row is in docs/structured-output.md.
 */
export interface StructuredSupport { route: StructuredRoute | null; step: 'strict' | 'relaxed' | null; generator: StructuredMode | null }

export function structuredSupport(settings: { backend: 'factchat' | 'direct'; provider: string }): StructuredSupport {
  if (settings.backend === 'factchat') return settings.provider === 'claude'
    // Claude rejects length/range/size keywords, and its grammar limit rejected the plan schema even without them.
    ? { route: 'chat_completions', step: 'relaxed', generator: 'prompt' }
    : { route: 'chat_completions', step: 'strict', generator: 'strict' };
  if (settings.provider === 'openai') return { route: 'openai_responses', step: 'strict', generator: 'strict' };
  // Direct Gemini: responseJsonSchema has not been checked against the real API. Direct Claude is not a connection.
  return { route: null, step: null, generator: null };
}

export class StructuredOutputUnsupportedError extends AgentError {
  readonly code = 'STRUCTURED_OUTPUT_UNSUPPORTED';
  // errors.ts also maps this sentence ("구조화 실행"), as before this class existed.
  constructor() { super('구조화 실행은 Gemini 본사 API를 아직 지원하지 않습니다. 학교 Gateway 설정을 사용하세요.'); }
}

export function defineStructuredOutput<T>(name: string, validator: z.ZodType<T>, schema: Record<string, unknown>): StructuredOutput<T> {
  // OpenAI and the school Gateway accept names of letters, digits, _ and - up to 64 characters.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error(`Structured Output 이름이 올바르지 않습니다: ${name}`);
  return { name, schema, validator };
}

/** The wire part only, as a StepCall or runModel passes it on. */
export const wireOf = ({ name, schema }: StructuredWire): StructuredWire => ({ name, schema });

/** The request for one structured runModel call on this connection. Throws before any call where unsupported. */
export function stepRequest(settings: { backend: 'factchat' | 'direct'; provider: string }, wire: StructuredWire): EnforcedRequest {
  const mode = structuredSupport(settings).step;
  if (!mode) throw new StructuredOutputUnsupportedError();
  return { ...wireOf(wire), mode };
}

// Rejected by Claude's structured outputs (Anthropic docs, "JSON Schema limitations": string length, numeric bounds,
// array constraints beyond minItems 0 or 1). `pattern` is accepted only for simple regexes, so it is removed as well.
const RELAXED_DROP = new Set(['minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'maxItems', 'uniqueItems']);
// Keys of these objects are property or definition names, not keywords: a port may be called "pattern".
const NAME_MAPS = new Set(['properties', '$defs', 'definitions']);

/** The schema without the keywords Claude rejects; `minItems` above 1 becomes 1. Shape, enums and nullability stay. */
export function relaxedSchema<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(relaxedSchema) as T;
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (RELAXED_DROP.has(key)) continue;
    if (key === 'minItems' && typeof value === 'number' && value > 1) { out[key] = 1; continue; }
    out[key] = NAME_MAPS.has(key) && value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([name, child]) => [name, relaxedSchema(child)]))
      : relaxedSchema(value);
  }
  return out as T;
}

/** Request body fields that ask the provider for this schema. Prompt mode adds none: see structuredInstruction. */
export function structuredRequestFields(route: StructuredRoute, request: StructuredRequest): Record<string, unknown> {
  if (request.mode === 'prompt') return {};
  const schema = request.mode === 'relaxed' ? relaxedSchema(request.schema) : request.schema;
  return route === 'chat_completions'
    ? { response_format: { type: 'json_schema', json_schema: { name: request.name, strict: true, schema } } }
    : { text: { format: { type: 'json_schema', name: request.name, strict: true, schema } } };
}

const PROMPT_FORMAT = '\n\n# 출력 형식\n아래 JSON Schema를 만족하는 JSON 객체 하나만 출력하라. 코드 블록, 설명 문장, 주석을 붙이지 마라. required 필드는 모두 포함하고 값이 없으면 null 또는 빈 배열을 쓴다. 글자 수·개수 제한도 지킨다.\n';

/** Text appended to the system instruction. Prompt mode only: the full schema, limits included, as guidance. */
export function structuredInstruction(request: StructuredRequest): string {
  return request.mode === 'prompt' ? PROMPT_FORMAT + JSON.stringify(request.schema) : '';
}

/** Accepts plain JSON or exactly one wrapping JSON fence; never extracts braces from prose. */
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
}

/** End index (exclusive) of the balanced JSON object starting at `start`, skipping braces in strings; -1 if it never closes. */
function objectEnd(body: string, start: number): number {
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * Prompt mode only. Without provider enforcement the model may wrap the JSON in a fence, add a sentence, or repeat keys
 * after the object has closed. Keeps the first complete object; anything else is returned as text for local validation
 * (and the plan generator's repair loop) to reject.
 */
export function parseLooseModelJson(answer: string): unknown {
  try { return JSON.parse(answer); } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer)?.[1];
  // A fence closes early when a string in the JSON holds ``` (a code sample in a task): then the whole answer is searched.
  for (const body of fenced === undefined ? [answer] : [fenced, answer]) {
    const start = body.indexOf('{'), end = body.lastIndexOf('}');
    if (start >= 0 && end > start) { try { return JSON.parse(body.slice(start, end + 1)); } catch { /* fall through */ } }
    const close = start >= 0 ? objectEnd(body, start) : -1;
    if (close > 0) { try { return JSON.parse(body.slice(start, close)); } catch { /* fall through */ } }
  }
  return answer;
}

export type StructuredResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'MODEL_INVALID_JSON' | 'MODEL_OUTPUT_SCHEMA_INVALID'; fields: string[] };

/**
 * Validates a model answer against the same definition that was requested.
 * Fields name the path and the kind of violation only, never the model's text.
 */
export function decodeStructured<T>(raw: string, output: StructuredOutput<T>): StructuredResult<T> {
  let value: unknown;
  try { value = parseModelJson(raw); } catch { return { ok: false, code: 'MODEL_INVALID_JSON', fields: [] }; }
  const checked = output.validator.safeParse(value);
  if (checked.success) return { ok: true, value: checked.data };
  return { ok: false, code: 'MODEL_OUTPUT_SCHEMA_INVALID', fields: checked.error.issues.map(i => `${i.path.join('.')}: ${i.code}`).slice(0, 10) };
}

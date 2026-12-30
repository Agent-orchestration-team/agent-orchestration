import type { z } from 'zod';
import { ProviderError, type OutputFormat } from '../types.js';
import { text } from './http.js';

/**
 * Structured Output: one definition carries both sides of a structured model call.
 *   name + schema  →  the provider's request format, chosen per connection (structuredSupport)
 *   validator      →  local validation of the model's answer
 * The wire schema may be looser than the validator (optional ports sent as required keys that may be empty,
 * keywords a provider rejects); the validator always decides. A connection that cannot request the format
 * fails before the call; it never falls back to plain text.
 */
export interface StructuredOutput<T> extends OutputFormat { validator: z.ZodType<T> }

/**
 * How a connection asks for the schema.
 *   strict   the schema as defined, enforced by the provider
 *   relaxed  enforced by the provider, with the limits it does not take moved to descriptions (relaxedSchema for Claude, geminiSchema for direct Gemini); the validator still checks them
 *   prompt   not enforced by the provider: the schema goes into the system instruction and the answer is checked locally
 */
export type StructuredMode = 'strict' | 'relaxed' | 'prompt';
/** The request field that carries the schema: `response_format` (Chat Completions), `text.format` (OpenAI Responses), `output_config` (Anthropic Messages) or `generationConfig.responseFormat` (Gemini generateContent). */
export type StructuredRoute = 'chat_completions' | 'openai_responses' | 'anthropic_messages' | 'gemini_generate_content';
export interface StructuredRequest extends OutputFormat { mode: StructuredMode }
export interface Connection { backend: 'factchat' | 'direct'; provider: string }

/**
 * What this code does for one connection. `step` is every request that carries `output` (work steps and final reviews,
 * and plan generation unless it is `prompt`); `generator` is plan generation. Null: not supported, the call fails before any request.
 * Evidence for each row is in docs/structured-output.md.
 */
export interface StructuredSupport { route: StructuredRoute | null; step: 'strict' | 'relaxed' | null; generator: StructuredMode | null }

export function structuredSupport(settings: Connection): StructuredSupport {
  if (settings.backend === 'factchat') return settings.provider === 'claude'
    // Claude rejects length/range/size keywords, and its grammar limit rejected the plan schema even without them.
    ? { route: 'chat_completions', step: 'relaxed', generator: 'prompt' }
    : { route: 'chat_completions', step: 'strict', generator: 'strict' };
  if (settings.provider === 'openai') return { route: 'openai_responses', step: 'strict', generator: 'strict' };
  // Direct Claude and Gemini plan with the same request as a step (KAN-100). Prompt mode is approved for the Gateway's Claude only (D5).
  if (settings.provider === 'claude') return { route: 'anthropic_messages', step: 'relaxed', generator: 'relaxed' };
  return { route: 'gemini_generate_content', step: 'relaxed', generator: 'relaxed' };
}

// Models known not to take a structured generation request on a direct connection. A denylist, so new models are not blocked;
// any other model the provider rejects ends as its HTTP error, never as a plain text retry.
//   claude  generations before structured outputs: https://platform.claude.com/docs/en/build-with-claude/structured-outputs (supported models)
//   gemini  Live models have no generateContent (https://aistudio.google.com/docs/models); embedding models return no text;
//           TTS, image and native audio models: "Structured outputs: Not supported" on their model pages (same site)
const UNSUPPORTED_MODELS: Record<string, RegExp> = {
  claude: /^claude-(?:instant|[123](?:[.-]|$)|(?:opus|sonnet)-4-(?:0$|\d{8}$))/,
  gemini: /embedding|-(?:live|tts|image|native-audio)(?:-|$)/,
};
export const structuredModelBlocked = ({ backend, provider }: Connection, model: string): boolean =>
  backend === 'direct' && (UNSUPPORTED_MODELS[provider]?.test(model) ?? false);

export function defineStructuredOutput<T>(name: string, validator: z.ZodType<T>, schema: Record<string, unknown>): StructuredOutput<T> {
  // OpenAI and the school Gateway accept names of letters, digits, _ and - up to 64 characters.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error(`Structured Output 이름이 올바르지 않습니다: ${name}`);
  return { name, schema, validator };
}

/** The wire part only, as a StepCall or runModel passes it on. */
export const wireOf = ({ name, schema }: OutputFormat): OutputFormat => ({ name, schema });

// Claude's structured output accepts a subset of JSON Schema; anything else is HTTP 400.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
const KEPT = new Set(['type', 'enum', 'const', 'title', 'default', 'required', 'pattern']);
const FORMATS = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid']);
const CONSTRAINTS = new Set(['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'maxItems', 'uniqueItems']);
const unsupported = (): never => {
  throw new ProviderError('unsupported_output', '구조화 실행에 필요한 출력 스키마를 Claude가 받는 형식으로 옮길 수 없습니다.');
};
const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
/**
 * Our JSON Schema in the form Claude accepts, for the Anthropic API and the school Gateway alike. Length, range and
 * count limits move into the description, as the official SDKs do; our own validation still enforces them. A schema that cannot be carried over fails before the request (D5).
 */
export function relaxedSchema(schema: unknown): Record<string, unknown> {
  if (!isObject(schema)) return unsupported();
  const out: Record<string, unknown> = {}, notes: Record<string, unknown> = {};
  const each = (x: unknown) => isObject(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, relaxedSchema(v)])) : unsupported();
  if (schema.anyOf !== undefined && (schema.type !== undefined || schema.properties !== undefined)) unsupported();
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'description') continue;
    else if (key === 'enum') out.enum = Array.isArray(value) && value.every(x => x === null || typeof x !== 'object') ? value : unsupported();
    else if (KEPT.has(key)) out[key] = value;
    else if (key === 'properties' || key === '$defs' || key === 'definitions') out[key] = each(value);
    else if (key === 'items') out.items = relaxedSchema(value);
    else if (key === 'anyOf' || key === 'allOf') out[key] = Array.isArray(value) ? value.map(relaxedSchema) : unsupported();
    else if (key === '$ref') out.$ref = typeof value === 'string' && value.startsWith('#') ? value : unsupported();
    else if (key === 'additionalProperties') { if (value !== false) unsupported(); }
    else if (key === 'format') { if (FORMATS.has(String(value))) out.format = value; else notes.format = value; }
    else if (key === 'minItems') { if (value === 0 || value === 1) out.minItems = value; else notes.minItems = value; }
    else if (CONSTRAINTS.has(key)) notes[key] = value;
    else unsupported();
  }
  if (schema.type === 'object' || schema.properties !== undefined) out.additionalProperties = false;
  const limits = Object.entries(notes).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
  const description = [typeof schema.description === 'string' ? schema.description : '', limits && `{${limits}}`].filter(Boolean).join('\n');
  return description ? { ...out, description } : out;
}

// Gemini's responseFormat takes another subset: https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta (GenerationConfig.responseFormat)
const GEMINI_TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];
const GEMINI_KEPT = new Set(['title', 'required', 'minItems', 'maxItems', 'minimum', 'maximum']);
const GEMINI_FORMATS = new Set(['date-time', 'date', 'time']);
const GEMINI_CONSTRAINTS = new Set(['minLength', 'maxLength', 'pattern', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'uniqueItems']);
const geminiUnsupported = (): never => {
  throw new ProviderError('unsupported_output', '구조화 실행에 필요한 출력 스키마를 Gemini 본사 API 형식으로 옮길 수 없습니다. 학교 Gateway 설정을 사용하세요.');
};
/**
 * Our JSON Schema in the form Gemini accepts. Limits that Gemini does not enforce move into the description; the caller's
 * own validation still enforces them. A schema that cannot be carried over fails before the request (D5).
 */
export function geminiSchema(schema: unknown): Record<string, unknown> {
  if (!isObject(schema)) return geminiUnsupported();
  const out: Record<string, unknown> = {}, notes: Record<string, unknown> = {};
  // Gemini ignores anyOf next to a type, and a schema with neither would constrain nothing.
  if ((schema.type === undefined) === (schema.anyOf === undefined)) geminiUnsupported();
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$schema' || key === 'description') continue;
    else if (key === 'type') {
      const types = Array.isArray(value) ? value : [value];
      out.type = types.length && types.every(x => GEMINI_TYPES.includes(text(x))) ? value : geminiUnsupported();
    }
    else if (key === 'enum') out.enum = Array.isArray(value) && value.every(x => typeof x === 'string' || typeof x === 'number') ? value : geminiUnsupported();
    // Gemini has no const; a one-value enum means the same. The plan schema's schema_version needs it.
    else if (key === 'const') out.enum = schema.enum === undefined && (typeof value === 'string' || typeof value === 'number') ? [value] : geminiUnsupported();
    else if (GEMINI_KEPT.has(key)) out[key] = value;
    else if (key === 'properties') out.properties = isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)])) : geminiUnsupported();
    else if (key === 'items') out.items = geminiSchema(value);
    else if (key === 'anyOf') out.anyOf = Array.isArray(value) && value.length ? value.map(geminiSchema) : geminiUnsupported();
    else if (key === 'additionalProperties') out[key] = typeof value === 'boolean' ? value : geminiSchema(value);
    else if (key === 'format') { if (GEMINI_FORMATS.has(text(value))) out.format = value; else notes.format = value; }
    else if (GEMINI_CONSTRAINTS.has(key)) notes[key] = value;
    else geminiUnsupported();
  }
  const limits = Object.entries(notes).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ');
  const description = [text(schema.description), limits && `{${limits}}`].filter(Boolean).join('\n');
  return description ? { ...out, description } : out;
}

/** Request body fields that ask the provider for this schema. Prompt mode adds none: see structuredInstruction. */
export function structuredRequestFields(route: StructuredRoute, request: StructuredRequest): Record<string, unknown> {
  if (request.mode === 'prompt') return {};
  // Gemini's format has no name or strict field. The adapter puts it inside generationConfig.
  if (route === 'gemini_generate_content') return { responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: geminiSchema(request.schema) } } };
  const schema = request.mode === 'relaxed' ? relaxedSchema(request.schema) : request.schema;
  if (route === 'chat_completions') return { response_format: { type: 'json_schema', json_schema: { name: request.name, strict: true, schema } } };
  // Anthropic's format has no name or strict field.
  if (route === 'anthropic_messages') return { output_config: { format: { type: 'json_schema', schema } } };
  return { text: { format: { type: 'json_schema', name: request.name, strict: true, schema } } };
}

/** What an adapter adds to its request body for `output`. Throws before any call where the connection does not support it. */
export function outputFields(connection: Connection, output: OutputFormat): Record<string, unknown> {
  const { route, step: mode } = structuredSupport(connection);
  if (!route || !mode) throw new ProviderError('unsupported_output', '이 연결은 구조화 실행을 아직 지원하지 않습니다. 학교 Gateway 설정을 사용하세요.');
  return structuredRequestFields(route, { ...wireOf(output), mode });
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

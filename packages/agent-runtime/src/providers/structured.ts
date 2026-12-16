import type { z } from 'zod';
import { AgentError } from '../types.js';

/**
 * Structured Output: one definition carries both sides of a structured model call.
 *   name + schema  →  the provider's request format (JSON Schema, strict)
 *   validator      →  local validation of the model's answer
 * The wire schema may be looser than the validator (for example optional ports sent as required keys
 * that may be empty); the validator always decides. A provider that cannot request the format fails
 * before the call; it never falls back to plain text.
 */
export interface StructuredWire { name: string; schema: Record<string, unknown> }
export interface StructuredOutput<T> extends StructuredWire { validator: z.ZodType<T> }

/** How a provider connection requests JSON Schema output. */
export type StructuredRoute = 'chat_completions' | 'openai_responses' | 'gemini_direct';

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

export function structuredRoute(settings: { backend: 'factchat' | 'direct'; provider: string }): StructuredRoute {
  if (settings.backend === 'factchat') return 'chat_completions';
  return settings.provider === 'openai' ? 'openai_responses' : 'gemini_direct';
}

/** Request body fields that ask the provider for this schema. Throws before any call where unsupported. */
export function structuredRequestFields(route: StructuredRoute, wire: StructuredWire): Record<string, unknown> {
  const format = { type: 'json_schema', name: wire.name, strict: true, schema: wire.schema };
  switch (route) {
    case 'chat_completions': return { response_format: { type: 'json_schema', json_schema: { name: wire.name, strict: true, schema: wire.schema } } };
    case 'openai_responses': return { text: { format } };
    case 'gemini_direct': throw new StructuredOutputUnsupportedError();
  }
}

/** Accepts plain JSON or exactly one wrapping JSON fence; never extracts braces from prose. */
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return JSON.parse(fenced ? fenced[1]! : trimmed);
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

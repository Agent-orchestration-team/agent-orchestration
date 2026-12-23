import { ProviderError, type FinishReason, type ModelRequest, type Provider, type Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
// Messages API: https://platform.claude.com/docs/en/api/messages/create
const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";

// Structured output accepts a subset of JSON Schema; anything else is HTTP 400.
// https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules
const KEPT = new Set(["type", "enum", "const", "title", "default", "required", "pattern"]);
const FORMATS = new Set(["date-time", "time", "date", "duration", "email", "hostname", "uri", "ipv4", "ipv6", "uuid"]);
const CONSTRAINTS = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "uniqueItems"]);
const unsupported = (): never => {
  throw new ProviderError("unsupported_output", "구조화 실행에 필요한 출력 스키마를 Claude 본사 API 형식으로 옮길 수 없습니다. 학교 Gateway 설정을 사용하세요.");
};
const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
/**
 * Our JSON Schema in the form Anthropic accepts. Length, range and count limits move into the description, as the official
 * SDKs do; our own validation still enforces them. A schema that cannot be carried over fails before the request (D5).
 */
export function anthropicSchema(schema: unknown): Record<string, unknown> {
  if (!isObject(schema)) return unsupported();
  const out: Record<string, unknown> = {}, notes: Record<string, unknown> = {};
  const each = (x: unknown) => isObject(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, anthropicSchema(v)])) : unsupported();
  if (schema.anyOf !== undefined && (schema.type !== undefined || schema.properties !== undefined)) unsupported();
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "description") continue;
    else if (key === "enum") out.enum = Array.isArray(value) && value.every(x => x === null || typeof x !== "object") ? value : unsupported();
    else if (KEPT.has(key)) out[key] = value;
    else if (key === "properties" || key === "$defs" || key === "definitions") out[key] = each(value);
    else if (key === "items") out.items = anthropicSchema(value);
    else if (key === "anyOf" || key === "allOf") out[key] = Array.isArray(value) ? value.map(anthropicSchema) : unsupported();
    else if (key === "$ref") out.$ref = typeof value === "string" && value.startsWith("#") ? value : unsupported();
    else if (key === "additionalProperties") { if (value !== false) unsupported(); }
    else if (key === "format") { if (FORMATS.has(String(value))) out.format = value; else notes.format = value; }
    else if (key === "minItems") { if (value === 0 || value === 1) out.minItems = value; else notes.minItems = value; }
    else if (CONSTRAINTS.has(key)) notes[key] = value;
    else unsupported();
  }
  if (schema.type === "object" || schema.properties !== undefined) out.additionalProperties = false;
  const limits = Object.entries(notes).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
  const description = [text(schema.description), limits && `{${limits}}`].filter(Boolean).join("\n");
  return description ? { ...out, description } : out;
}

/** https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons */
function finishOf(data: Record<string, unknown>): FinishReason {
  if (data.stop_reason === "end_turn") return "completed";
  // The model and its safety classifiers both report `refusal`, so there is no separate `blocked`.
  if (data.stop_reason === "refusal") return "refused";
  // max_tokens, model_context_window_exceeded, schema_enforcement_failed, and tool or pause stops we never ask for.
  return "incomplete";
}
function usageFrom(data: Record<string, unknown>) {
  const usage = object(data.usage);
  // input_tokens leaves out cached input, which is reported separately (null or absent without caching).
  const input = Number(usage.input_tokens) + Number(usage.cache_creation_input_tokens ?? 0) + Number(usage.cache_read_input_tokens ?? 0);
  return usage.input_tokens === undefined ? null : usageOf(input, usage.output_tokens, input + Number(usage.output_tokens));
}
export function anthropic(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const data = await post(ENDPOINT, { "x-api-key": settings.key, "anthropic-version": API_VERSION }, {
      model: settings.model, max_tokens: r.maxOutputTokens, system: r.system, messages: [{ role: "user", content: r.prompt }],
      // Anthropic's format has no name or strict field.
      ...(r.output ? { output_config: { format: { type: "json_schema", schema: anthropicSchema(r.output.schema) } } } : {}),
    }, transport, r.signal);
    const finish = finishOf(data), usage = usageFrom(data);
    requireFinish(finish, "Claude 응답이", usage);
    const answer = array(data.content).filter(x => object(x).type === "text").map(x => text(object(x).text)).join("");
    return { provider: "claude", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.id) || null };
  }};
}

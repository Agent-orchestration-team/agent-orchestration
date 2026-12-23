import { ProviderError, type FinishReason, type ModelRequest, type Provider, type Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
// Field names, schema keywords and stop reasons: https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta
// (GenerationConfig.responseFormat, Candidate.finishReason, PromptFeedback.blockReason)
const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
const KEPT = new Set(["title", "required", "minItems", "maxItems", "minimum", "maximum"]);
const FORMATS = new Set(["date-time", "date", "time"]);
const CONSTRAINTS = new Set(["minLength", "maxLength", "pattern", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "uniqueItems"]);
const unsupported = (): never => {
  throw new ProviderError("unsupported_output", "구조화 실행에 필요한 출력 스키마를 Gemini 본사 API 형식으로 옮길 수 없습니다. 학교 Gateway 설정을 사용하세요.");
};
const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
/**
 * Our JSON Schema in the form Gemini accepts. Limits that Gemini does not enforce move into the description; the caller's
 * own validation still enforces them. A schema that cannot be carried over fails before the request (D5).
 */
export function geminiSchema(schema: unknown): Record<string, unknown> {
  if (!isObject(schema)) return unsupported();
  const out: Record<string, unknown> = {}, notes: Record<string, unknown> = {};
  // Gemini ignores anyOf next to a type, and a schema with neither would constrain nothing.
  if ((schema.type === undefined) === (schema.anyOf === undefined)) unsupported();
  for (const [key, value] of Object.entries(schema)) {
    if (key === "$schema" || key === "description") continue;
    else if (key === "type") {
      const types = Array.isArray(value) ? value : [value];
      out.type = types.length && types.every(x => TYPES.includes(text(x))) ? value : unsupported();
    }
    else if (key === "enum") out.enum = Array.isArray(value) && value.every(x => typeof x === "string" || typeof x === "number") ? value : unsupported();
    else if (KEPT.has(key)) out[key] = value;
    else if (key === "properties") out.properties = isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)])) : unsupported();
    else if (key === "items") out.items = geminiSchema(value);
    else if (key === "anyOf") out.anyOf = Array.isArray(value) && value.length ? value.map(geminiSchema) : unsupported();
    else if (key === "additionalProperties") out[key] = typeof value === "boolean" ? value : geminiSchema(value);
    else if (key === "format") { if (FORMATS.has(text(value))) out.format = value; else notes.format = value; }
    else if (CONSTRAINTS.has(key)) notes[key] = value;
    else unsupported();
  }
  const limits = Object.entries(notes).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
  const description = [text(schema.description), limits && `{${limits}}`].filter(Boolean).join("\n");
  return description ? { ...out, description } : out;
}

// Stops made by a content filter. Every other abnormal stop (MAX_TOKENS, OTHER, ...) is incomplete.
const BLOCKED_FINISH = ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "ESCALATION"];
const BLOCKED_PROMPT = ["SAFETY", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY"];
/** Finish reason, plus which filter blocked it. Only documented names are passed on, never the raw response value. */
function geminiFinish(data: Record<string, unknown>): { finish: FinishReason; blockKind: string | null } {
  // A blocked prompt comes back without candidates.
  const prompt = object(data.promptFeedback).blockReason;
  if (prompt && prompt !== "BLOCK_REASON_UNSPECIFIED")
    return { finish: "blocked", blockKind: `PROMPT_${BLOCKED_PROMPT.includes(text(prompt)) ? text(prompt) : "UNKNOWN"}` };
  const reason = text(object(array(data.candidates)[0]).finishReason);
  if (BLOCKED_FINISH.includes(reason)) return { finish: "blocked", blockKind: reason };
  return { finish: reason === "STOP" ? "completed" : "incomplete", blockKind: null };
}
/** Shared by the plain call and the tool loop, so both classify a stop the same way (D6). */
export function requireGeminiFinish(data: Record<string, unknown>, subject: string): FinishReason {
  const { finish, blockKind } = geminiFinish(data);
  requireFinish(finish, subject, geminiUsage(data), false, blockKind);
  return finish;
}
export function geminiUsage(data: Record<string, unknown>) {
  const usage = object(data.usageMetadata), { promptTokenCount: input, totalTokenCount: total } = usage;
  // Thinking tokens are output too, but candidatesTokenCount leaves them out.
  return usageOf(input, typeof total === "number" && typeof input === "number" ? total - input : null, total);
}
export function gemini(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const data = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`,
      { "x-goog-api-key": settings.key }, {
        systemInstruction: { parts: [{ text: r.system }] },
        contents: [{ role: "user", parts: [{ text: r.prompt }] }],
        generationConfig: { maxOutputTokens: r.maxOutputTokens,
          // Gemini's format has no name or strict field.
          ...(r.output ? { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: geminiSchema(r.output.schema) } } } : {}) },
      }, transport, r.signal);
    const finish = requireGeminiFinish(data, "Gemini 응답이"), usage = geminiUsage(data);
    const answer = array(object(object(array(data.candidates)[0]).content).parts).filter(x => object(x).thought !== true)
      .map(x => text(object(x).text))
      // A structured answer is one JSON value; a newline between parts could land inside a string.
      .join(r.output ? "" : "\n");
    return { provider: "gemini", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.responseId) || null };
  }};
}

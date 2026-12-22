import { z } from "zod";
import type { ModelRequest, Provider, Settings } from "../types.js";
import { AgentError } from "../types.js";
import { parseModelJson } from "../execution/errors.js";
import { array, object, post, requireText, text, type Transport } from "./http.js";

type Schema = Record<string, unknown>;
const TYPES = ["string", "number", "integer", "boolean", "object", "array", "null"];
// Gemini responseFormat이 강제하는 JSON Schema 키워드 중 이 실행기가 옮기는 것.
const WIRE_KEYS = new Set(["type", "title", "description", "enum", "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "minimum", "maximum"]);
// Gemini 서버가 무시한다고 문서화한 제약. 요청에서는 빼고 응답을 받은 뒤 원본 스키마로 검증합니다.
const LOCAL_KEYS = new Set(["minLength", "maxLength"]);

// execution/errors.ts는 "구조화 실행" 문구로 STRUCTURED_OUTPUT_UNSUPPORTED를 분류합니다.
const unsupported = () => new AgentError("구조화 실행 스키마를 Gemini 본사 API 형식으로 옮길 수 없습니다. 출력 형식 정의를 확인하세요.");

function wireSchema(value: unknown): Schema {
  const source = object(value), wire: Schema = {};
  const types = Array.isArray(source.type) ? source.type : [source.type];
  if (!types.length || types.some(t => !TYPES.includes(text(t)))) throw unsupported();
  for (const [key, item] of Object.entries(source)) {
    if (LOCAL_KEYS.has(key)) continue;
    if (!WIRE_KEYS.has(key) || (key === "additionalProperties" && typeof item !== "boolean")) throw unsupported();
    wire[key] = key === "properties" ? Object.fromEntries(Object.entries(object(item)).map(([name, child]) => [name, wireSchema(child)]))
      : key === "items" ? wireSchema(item) : item;
  }
  return wire;
}

function structuredOutput(schema: Schema): { wire: Schema; validator: z.ZodType } {
  const wire = wireSchema(schema);
  try { return { wire, validator: z.fromJSONSchema(schema) }; }
  catch { throw unsupported(); } // 로컬에서 검증할 수 없는 스키마도 요청하지 않습니다.
}

// execution/errors.ts는 "JSON 형식이 아닙니다"·"요청한 스키마" 문구로 분류합니다. 응답 원문은 오류에 넣지 않습니다.
function checkStructured(answer: string, validator: z.ZodType): void {
  let value: unknown;
  try { value = parseModelJson(answer); } catch { throw new AgentError("Gemini 응답이 JSON 형식이 아닙니다."); }
  if (!validator.safeParse(value).success) throw new AgentError("Gemini 응답이 요청한 스키마와 다릅니다.");
}

// 콘텐츠 필터로 멈춘 finishReason. 나머지 비정상 종료(MAX_TOKENS·OTHER 등)는 미완료입니다.
const BLOCKED_FINISH = ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY", "ESCALATION"];
const BLOCKED_PROMPT = ["SAFETY", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "IMAGE_SAFETY"];

/** 일반 호출과 도구 루프가 함께 쓰는 완료 판정.
 * execution/errors.ts는 "거절"·"정상 완료" 문구로 MODEL_REFUSAL·MODEL_INCOMPLETE를, "(차단: …)"로 진단 문구를 만듭니다. */
export function geminiCandidate(data: Record<string, unknown>): Record<string, unknown> {
  const blockReason = text(object(data.promptFeedback).blockReason);
  // 응답 값은 신뢰하지 않으므로 알려진 종류만 문구에 넣습니다.
  if (blockReason && blockReason !== "BLOCK_REASON_UNSPECIFIED")
    throw new AgentError(`Gemini가 프롬프트를 차단해 요청을 거절했습니다. (차단: PROMPT_${BLOCKED_PROMPT.includes(blockReason) ? blockReason : "UNKNOWN"})`);
  const candidate = object(array(data.candidates)[0]), reason = text(candidate.finishReason);
  if (BLOCKED_FINISH.includes(reason)) throw new AgentError(`Gemini 필터가 응답을 차단해 요청을 거절했습니다. (차단: ${reason})`);
  if (reason === "MAX_TOKENS") throw new AgentError("Gemini 응답이 출력 한도에 도달해 정상 완료되지 않았습니다.");
  if (reason !== "STOP") throw new AgentError("Gemini 응답이 정상 완료되지 않았습니다. 모델 설정과 지원 범위를 확인하세요.");
  return candidate;
}

export function gemini(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const structured = r.responseSchema ? structuredOutput(r.responseSchema) : null;
    const data = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model)}:generateContent`,
      { "x-goog-api-key": settings.key }, {
        systemInstruction: { parts: [{ text: r.system }] },
        contents: [{ role: "user", parts: [{ text: r.prompt }] }],
        generationConfig: { maxOutputTokens: r.maxTokens,
          ...(structured ? { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: structured.wire } } } : {}) },
      }, transport, r.signal);
    const candidate = geminiCandidate(data);
    const parts = array(object(candidate.content).parts).filter(x => object(x).thought !== true).map(x => text(object(x).text));
    // 구조화 응답은 하나의 JSON이므로 part 경계에 줄바꿈을 넣으면 문자열 값이 깨질 수 있습니다.
    const answer = requireText(parts.join(structured ? "" : "\n"));
    if (structured) checkStructured(answer, structured.validator);
    return { provider: "gemini", model: settings.model, text: answer };
  }};
}

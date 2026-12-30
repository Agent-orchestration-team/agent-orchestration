import type { FinishReason, ModelRequest, Provider, Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
import { outputFields } from "./structured.js";
const SAFETY_FINISH = ["SAFETY", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"];
export function geminiFinish(data: Record<string, unknown>): FinishReason {
  // A blocked prompt comes back without candidates.
  if (object(data.promptFeedback).blockReason) return "blocked";
  const reason = text(object(array(data.candidates)[0]).finishReason);
  return reason === "STOP" ? "completed" : SAFETY_FINISH.includes(reason) ? "blocked" : "incomplete";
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
          ...(r.output ? outputFields({ backend: "direct", provider: "gemini" }, r.output) : {}) },
      }, transport, r.signal);
    const finish = geminiFinish(data), usage = geminiUsage(data);
    requireFinish(finish, "Gemini 응답이", usage);
    const answer = array(object(object(array(data.candidates)[0]).content).parts).filter(x => object(x).thought !== true)
      .map(x => text(object(x).text))
      // A structured answer is one JSON value; a newline between parts could land inside a string.
      .join(r.output ? "" : "\n");
    return { provider: "gemini", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.responseId) || null };
  }};
}

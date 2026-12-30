import type { FinishReason, ModelRequest, Provider, Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
import { outputFields } from "./structured.js";
// Stop reasons: https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta (Candidate.finishReason, PromptFeedback.blockReason)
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
          ...(r.output ? outputFields({ backend: "direct", provider: "gemini" }, r.output) : {}) },
      }, transport, r.signal);
    const finish = requireGeminiFinish(data, "Gemini 응답이"), usage = geminiUsage(data);
    const answer = array(object(object(array(data.candidates)[0]).content).parts).filter(x => object(x).thought !== true)
      .map(x => text(object(x).text))
      // A structured answer is one JSON value; a newline between parts could land inside a string.
      .join(r.output ? "" : "\n");
    return { provider: "gemini", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.responseId) || null };
  }};
}

import type { FinishReason, ModelRequest, Provider, Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
import { outputFields } from "./structured.js";
// Messages API: https://platform.claude.com/docs/en/api/messages/create
const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2026-10-21";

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
      ...(r.output ? outputFields({ backend: "direct", provider: "claude" }, r.output) : {}),
    }, transport, r.signal);
    const finish = finishOf(data), usage = usageFrom(data);
    requireFinish(finish, "Claude 응답이", usage);
    const answer = array(data.content).filter(x => object(x).type === "text").map(x => text(object(x).text)).join("");
    return { provider: "claude", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.id) || null };
  }};
}

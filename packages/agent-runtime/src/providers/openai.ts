import type { FinishReason, ModelRequest, Provider, Settings } from "../types.js";
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from "./http.js";
import { outputFields } from "./structured.js";
/** Message content parts of a Responses API reply. */
export const openaiContent = (data: Record<string, unknown>) =>
  array(data.output).filter(x => object(x).type === "message").flatMap(x => array(object(x).content));
export function openaiFinish(data: Record<string, unknown>): FinishReason {
  // 거절은 status: completed로 올 수 있어 먼저 확인합니다.
  if (openaiContent(data).some(x => object(x).type === "refusal")) return "refused";
  if (data.status === "completed") return "completed";
  return object(data.incomplete_details).reason === "content_filter" ? "blocked" : "incomplete";
}
export function openaiUsage(data: Record<string, unknown>) {
  const usage = object(data.usage);
  return usageOf(usage.input_tokens, usage.output_tokens, usage.total_tokens);
}
export function openai(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const data = await post("https://api.openai.com/v1/responses", { Authorization: `Bearer ${settings.key}` }, {
      ...(r.output ? outputFields({ backend: "direct", provider: "openai" }, r.output) : {}),
      model: settings.model, instructions: r.system, input: r.prompt, max_output_tokens: r.maxOutputTokens, store: false,
    }, transport, r.signal);
    const finish = openaiFinish(data), usage = openaiUsage(data);
    requireFinish(finish, "OpenAI 응답이", usage);
    const answer = openaiContent(data).filter(x => object(x).type === "output_text").map(x => text(object(x).text))
      .join(r.output ? "" : "\n"); // a line break between parts would corrupt a JSON answer
    return { provider: "openai", model: settings.model, text: requireText(answer, usage), finish, usage, responseId: text(data.id) || null };
  }};
}

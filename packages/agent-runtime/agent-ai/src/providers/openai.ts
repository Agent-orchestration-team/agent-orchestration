import type { ModelRequest, Provider, Settings } from "../types.js";
import { AgentError } from "../types.js";
import { array, object, post, requireText, text, type Transport } from "./http.js";
import { emptyDetail, openaiUnfinished } from "./finish.js";
export function openai(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const data = await post("https://api.openai.com/v1/responses", { Authorization: `Bearer ${settings.key}` }, {
      ...(r.responseSchema ? { text: { format: { type: 'json_schema', name: 'workflow_step', strict: true, schema: r.responseSchema } } } : {}),
      model: settings.model, instructions: r.system, input: r.prompt, max_output_tokens: r.maxTokens, store: false,
      ...(r.reasoning && { reasoning: { effort: r.reasoning } }),
    }, transport, r.signal, 'responses', r.onUsage);
    // A refusal may come with any status and is not an empty answer, so it is checked first and not sent again.
    // execution/errors.ts reads "거절" and "정상 완료" to tell MODEL_REFUSAL from MODEL_INCOMPLETE.
    const content = array(data.output).filter(x => object(x).type === "message").flatMap(x => array(object(x).content));
    if (content.some(x => object(x).type === "refusal")) throw new AgentError("OpenAI 모델이 요청을 거절했습니다.");
    if (data.status !== "completed") throw new AgentError(`OpenAI 응답이 정상 완료되지 않았습니다(${openaiUnfinished(data)}). 모델 설정과 출력 한도를 확인하세요.`);
    if (array(data.output).some(x => object(x).type === 'function_call')) throw new AgentError('예상하지 않은 도구 호출 응답입니다.');
    const answer = content.filter(x => object(x).type === "output_text").map(x => text(object(x).text)).join("\n");
    const usage = object(data.usage ?? {});
    return { provider: "openai", model: settings.model, text: requireText(answer, emptyDetail(data.status, usage.output_tokens, object(usage.output_tokens_details ?? {}).reasoning_tokens)) };
  }};
}

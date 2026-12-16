import type { ModelRequest, Provider, Settings } from "../types.js";
import { AgentError } from "../types.js";
import { array, object, post, requireText, text, type Transport } from "./http.js";
import { structuredRequestFields } from "./structured.js";
export function openai(settings: Settings, transport: Transport = fetch): Provider {
  return { async generate(r: ModelRequest) {
    const data = await post("https://api.openai.com/v1/responses", { Authorization: `Bearer ${settings.key}` }, {
      ...(r.structured ? structuredRequestFields("openai_responses", r.structured) : {}),
      model: settings.model, instructions: r.system, input: r.prompt, max_output_tokens: r.maxTokens, store: false,
    }, transport, r.signal);
    // 분류(execution/errors.ts)는 "거절"·"정상 완료" 문구로 MODEL_REFUSAL·MODEL_INCOMPLETE를 구분합니다.
    const content = array(data.output).filter(x => object(x).type === "message").flatMap(x => array(object(x).content));
    if (content.some(x => object(x).type === "refusal")) throw new AgentError("OpenAI 모델이 요청을 거절했습니다.");
    if (data.status !== "completed") throw new AgentError("OpenAI 응답이 정상 완료되지 않았습니다. 모델 설정과 출력 한도를 확인하세요.");
    const answer = content.filter(x => object(x).type === "output_text").map(x => text(object(x).text)).join("\n");
    return { provider: "openai", model: settings.model, text: requireText(answer) };
  }};
}

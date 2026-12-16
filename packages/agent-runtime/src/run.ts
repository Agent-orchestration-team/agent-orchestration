import { providerId, resolveSettings } from './providers/config.js';
import { factchat } from './providers/factchat.js';
import { AgentError, type ModelResult } from "./types.js";
import { openai } from "./providers/openai.js";
import { gemini } from "./providers/gemini.js";
import type { Transport } from "./providers/http.js";
import { STEP_CONTEXT_CHARS } from "./execution/run.js";
import { structuredRequestFields, structuredRoute, type StructuredWire } from "./providers/structured.js";

export async function runModel(provider: string, prompt: string, env: NodeJS.ProcessEnv = process.env, transport: Transport = fetch, options: { system?: string; signal?: AbortSignal; structured?: StructuredWire } = {}): Promise<ModelResult> {
  providerId(provider);
  if (!prompt.trim() || prompt.length > STEP_CONTEXT_CHARS) throw new AgentError("요청은 공백을 제외한 내용이 있고 UTF-16 기준 40,000 이하여야 합니다.");
  const settings = resolveSettings(provider, env);
  // An unsupported structured route fails here, before any call.
  if (options.structured) structuredRequestFields(structuredRoute(settings), options.structured);
  const adapter = settings.backend === 'factchat' ? factchat(settings, transport)
    : settings.provider === 'openai' ? openai(settings, transport) : gemini(settings, transport);
  return adapter.generate({
    ...(options.structured ? { structured: options.structured } : {}),
    prompt, system: options.system ?? "사용자의 요청을 정확하게 수행하고 한국어로 답하세요.", maxTokens: settings.backend === 'factchat' ? 16384 : 4096, ...(options.signal ? { signal: options.signal } : {}),
  });
}

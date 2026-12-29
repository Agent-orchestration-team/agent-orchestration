import { DEFAULT_MAX_OUTPUT_TOKENS, providerId, resolveSettings } from './providers/config.js';
import { adapterFor } from './providers/adapter.js';
import { AgentError, type ModelResult, type OutputFormat } from "./types.js";
import type { Transport } from "./providers/http.js";
import { STEP_CONTEXT_CHARS } from "./execution/context.js";

export async function runModel(provider: string, prompt: string, env: NodeJS.ProcessEnv = process.env, transport: Transport = fetch, options: { system?: string; signal?: AbortSignal; output?: OutputFormat; maxOutputTokens?: number } = {}): Promise<ModelResult> {
  providerId(provider);
  if (!prompt.trim() || prompt.length > STEP_CONTEXT_CHARS) throw new AgentError("요청은 공백을 제외한 내용이 있고 UTF-16 기준 40,000 이하여야 합니다.");
  const settings = resolveSettings(provider, env);
  return adapterFor(settings, transport).generate({
    ...(options.output ? { output: options.output } : {}),
    prompt, system: options.system ?? "사용자의 요청을 정확하게 수행하고 한국어로 답하세요.",
    maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS[settings.backend], ...(options.signal ? { signal: options.signal } : {}),
  });
}

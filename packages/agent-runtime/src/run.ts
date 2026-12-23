import { DEFAULT_MAX_OUTPUT_TOKENS, providerId, resolveSettings } from './providers/config.js';
import { anthropic } from './providers/anthropic.js';
import { factchat } from './providers/factchat.js';
import { AgentError, ProviderError, type ModelResult } from "./types.js";
import { openai } from "./providers/openai.js";
import { gemini } from "./providers/gemini.js";
import type { Transport } from "./providers/http.js";
import { STEP_CONTEXT_CHARS } from "./execution/context.js";

export async function runModel(provider: string, prompt: string, env: NodeJS.ProcessEnv = process.env, transport: Transport = fetch, options: { system?: string; signal?: AbortSignal; responseSchema?: Record<string, unknown>; maxOutputTokens?: number } = {}): Promise<ModelResult> {
  providerId(provider);
  if (!prompt.trim() || prompt.length > STEP_CONTEXT_CHARS) throw new AgentError("요청은 공백을 제외한 내용이 있고 UTF-16 기준 40,000 이하여야 합니다.");
  const settings = resolveSettings(provider, env);
  if (options.responseSchema && settings.backend === 'direct' && settings.provider === 'gemini')
    throw new ProviderError('unsupported_output', '구조화 실행은 Gemini 본사 API를 아직 지원하지 않습니다. 학교 Gateway 설정을 사용하세요.');
  const adapter = settings.backend === 'factchat' ? factchat(settings, transport)
    : settings.provider === 'openai' ? openai(settings, transport)
    : settings.provider === 'claude' ? anthropic(settings, transport) : gemini(settings, transport);
  return adapter.generate({
    ...(options.responseSchema ? { output: { name: 'workflow_step', schema: options.responseSchema } } : {}),
    prompt, system: options.system ?? "사용자의 요청을 정확하게 수행하고 한국어로 답하세요.",
    maxOutputTokens: options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS[settings.backend], ...(options.signal ? { signal: options.signal } : {}),
  });
}

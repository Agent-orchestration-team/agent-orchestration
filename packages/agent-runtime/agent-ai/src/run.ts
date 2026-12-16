import type { UsageObserver } from './providers/usage.js';
import { providerId, resolveSettings } from './providers/config.js';
import { factchat } from './providers/factchat.js';
import { AgentError, type ModelResult } from "./types.js";
import { openai } from "./providers/openai.js";
import { gemini } from "./providers/gemini.js";
import { anthropic } from './providers/anthropic.js';
import { EmptyAnswerError, type Transport } from "./providers/http.js";

/**
 * How many times a reply that ended normally with no text is sent again. The Hub gets more: on 2026-12-16 gpt-oss-120b there
 * left 8 of 20 identical requests empty, seemingly from one of the servers behind it picked at random (the empty replies had
 * their own reply shape). At that rate one retry still fails about 16% of the time and three about 3%, if the tries are
 * independent (unchecked: four empties came in a row once). Empty Hub replies came back within 2 s and the Hub is free.
 * 3 is a provisional value.
 */
export const EMPTY_ANSWER_RETRIES: Readonly<Record<'hub' | 'other', number>> = { hub: 3, other: 1 };

/**
 * Longest prompt runModel accepts when the caller sets no limit. The desktop step executor (execution/run.ts,
 * STEP_CONTEXT_CHARS) sends one 20,000-character input with its instructions and the final review's draft.
 */
export const DEFAULT_MAX_PROMPT_CHARS = 40_000;

export async function runModel(provider: string, prompt: string, env: NodeJS.ProcessEnv = process.env, transport: Transport = fetch, options: { onUsage?: UsageObserver; system?: string; signal?: AbortSignal; responseSchema?: Record<string, unknown>; /** UTF-16 length of the prompt. Default 10,000. */ maxPromptLength?: number; reasoning?: 'low'; /** Output token limit. Default: FactChat and Hub 16,384, direct 4,096. */ maxTokens?: number } = {}): Promise<ModelResult> {
  providerId(provider);
  const max = options.maxPromptLength ?? DEFAULT_MAX_PROMPT_CHARS;
  if (!prompt.trim() || prompt.length > max) throw new AgentError(`요청은 공백을 제외한 내용이 있고 UTF-16 기준 ${max.toLocaleString('en-US')} 이하여야 합니다.`);
  const settings = resolveSettings(provider, env);
  const adapter = settings.backend !== 'direct' ? factchat(settings, transport)
    : settings.provider === 'openai' ? openai(settings, transport) : settings.provider === 'claude' ? anthropic(settings, transport) : gemini(settings, transport);
  const send = () => adapter.generate({
    ...(options.onUsage && {onUsage:options.onUsage}),
    ...(options.responseSchema ? { responseSchema: options.responseSchema } : {}),
    ...(options.reasoning && { reasoning: options.reasoning }),
    prompt, system: options.system ?? "사용자의 요청을 정확하게 수행하고 한국어로 답하세요.", maxTokens: options.maxTokens ?? (settings.backend !== 'direct' ? 16384 : 4096), ...(options.signal ? { signal: options.signal } : {}),
  });
  // A reply that ended normally with no text is sent again (v0.58.44). Every request is billed and reported to onUsage,
  // so a step records each one as a model call.
  const retries = settings.backend === 'hub' ? EMPTY_ANSWER_RETRIES.hub : EMPTY_ANSWER_RETRIES.other;
  for (let attempt = 0; ; attempt++) {
    try { return await send(); }
    catch (error) {
      if (!(error instanceof EmptyAnswerError) || options.signal?.aborted) throw error;
      if (attempt >= retries) throw new EmptyAnswerError(`${error.message} 같은 요청을 ${attempt + 1}번 보냈고 모두 비었습니다.`);
    }
  }
}

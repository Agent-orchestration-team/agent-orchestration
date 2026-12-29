import type { Provider } from '../types.js';
import { anthropic } from './anthropic.js';
import type { resolveSettings } from './config.js';
import { factchat } from './factchat.js';
import { gemini } from './gemini.js';
import type { Transport } from './http.js';
import { openai } from './openai.js';

export type ConnectionSettings = ReturnType<typeof resolveSettings>;
/** The adapter of one connection. Step execution and plan generation both choose it here. */
export function adapterFor(settings: ConnectionSettings, transport: Transport = fetch): Provider {
  if (settings.backend === 'factchat') return factchat(settings, transport);
  return settings.provider === 'openai' ? openai(settings, transport)
    : settings.provider === 'claude' ? anthropic(settings, transport) : gemini(settings, transport);
}

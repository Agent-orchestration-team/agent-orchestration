import { claudeCompatibleSchema } from './schema-compat.js';
import Anthropic from '@anthropic-ai/sdk';
import type { BetaContentBlock, BetaMessage, BetaMessageParam, BetaToolResultBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ModelRequest, Provider } from '../types.js';
import { AgentError } from '../types.js';
import { requestTimeoutMs, ProviderError, providerErrorForStatus, requireText, type Transport } from './http.js';
import { emptyDetail } from './finish.js';
import type { UsageObserver, TokenUsage } from './usage.js';
import type { ToolSession } from '../tool-loop.js';
import { toolDefinitions, type ToolCall } from '../tools/registry.js';

/**
 * Claude through the Anthropic API directly (AI_BACKEND=direct). The school gateway path stays in factchat.ts.
 * - The SDK's own retries are off: retryingTransport below the SDK already retries 408/429/5xx and network errors,
 *   so one policy and one record cover every provider.
 * - `fetch` is the host transport, so tests and the Mock Adapter work without a network.
 * - On models with server-side fallback, a safety refusal is re-run on a fallback model inside the same call.
 */
export interface AnthropicSettings { key: string; model: string }
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);
const MAX_TOKENS = 16_000;

function client(settings: AnthropicSettings, transport: Transport) {
  return new Anthropic({ apiKey: settings.key, fetch: transport, maxRetries: 0, timeout: requestTimeoutMs() });
}
function fallback(model: string) {
  return FALLBACK_MODELS.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {};
}

/** Map SDK errors to the same normalized codes as the other providers. Messages never include the response body. */
export function anthropicError(error: unknown, signal?: AbortSignal): AgentError {
  if (error instanceof AgentError) return error;
  if (error instanceof Anthropic.APIUserAbortError || signal?.aborted) return new ProviderError('PROVIDER_CANCELLED', '사용자가 실행을 취소했습니다.', false);
  if (error instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError('PROVIDER_TIMEOUT', `API 요청 제한 시간(${Math.round(requestTimeoutMs() / 1000)}초)을 초과했습니다.`, false);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderError('PROVIDER_NETWORK', '네트워크 연결 또는 API 응답 형식을 확인하세요.', true);
  // The SDK's parsed body is read only to tell credit exhaustion apart; it is never copied into the message.
  if (error instanceof Anthropic.APIError && typeof error.status === 'number') return providerErrorForStatus(error.status, `${JSON.stringify(error.error ?? null)} ${error.message}`);
  return new ProviderError('PROVIDER_RESPONSE', '네트워크 연결 또는 API 응답 형식을 확인하세요.', false);
}

function usageOf(message: BetaMessage): TokenUsage | null {
  const u = message.usage;
  if (!u || typeof u.input_tokens !== 'number' || typeof u.output_tokens !== 'number') return null;
  const input = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  return { input_tokens: input, output_tokens: u.output_tokens, total_tokens: input + u.output_tokens };
}
function checkStop(message: BetaMessage, toolsAllowed: boolean) {
  if (message.stop_reason === 'refusal') throw new AgentError('Claude가 요청을 거절했습니다.');
  if (message.stop_reason === 'max_tokens') throw new AgentError(`Claude 응답이 출력 한도에서 끊겼습니다(종료 사유 max_tokens, 출력 토큰 ${message.usage?.output_tokens ?? '모름'}).`);
  if (message.stop_reason === 'tool_use' && !toolsAllowed) throw new AgentError('예상하지 않은 도구 호출 응답입니다.');
  if (!['end_turn', 'stop_sequence', 'tool_use'].includes(message.stop_reason ?? ''))
    throw new AgentError(`Claude 응답이 정상 완료되지 않았습니다(종료 사유 ${String(message.stop_reason ?? '없음').slice(0, 40)}).`);
}
const textOf = (content: BetaContentBlock[]) => content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n');

async function send(c: Anthropic, params: Parameters<Anthropic['beta']['messages']['create']>[0], signal: AbortSignal | undefined, onUsage?: UsageObserver) {
  let usage: TokenUsage | null = null, sent = false;
  try {
    signal?.throwIfAborted();
    sent = true;
    const message = await c.beta.messages.create({ ...params, stream: false }, signal ? { signal } : {}) as BetaMessage;
    usage = usageOf(message);
    return message;
  } catch (error) { throw anthropicError(error, signal); }
  finally { if (sent) onUsage?.(usage); }
}

export function anthropic(settings: AnthropicSettings, transport: Transport = fetch): Provider {
  const c = client(settings, transport);
  return { async generate(r: ModelRequest) {
    const message = await send(c, {
      model: settings.model, max_tokens: MAX_TOKENS, system: r.system, ...fallback(settings.model),
      messages: [{ role: 'user', content: r.prompt }],
      ...((r.responseSchema || r.reasoning) && { output_config: {
        ...(r.responseSchema && { format: { type: 'json_schema' as const, schema: claudeCompatibleSchema(r.responseSchema) } }),
        ...(r.reasoning && { effort: r.reasoning }),
      } }),
    }, r.signal, r.onUsage);
    checkStop(message, false);
    const answer = requireText(textOf(message.content), emptyDetail(message.stop_reason, message.usage?.output_tokens, undefined));
    return { provider: 'claude', model: settings.model, text: answer };
  } };
}

/** Manual tool loop turn by turn. The whole assistant content is kept in history so thinking blocks are replayed unchanged. */
/** Claude's server-side web search. $10 per 1,000 searches plus tokens (Anthropic docs, 2026-12). */
export const CLAUDE_WEB_SEARCH_TOOL = 'web_search_20250305';
/** A long search can pause the turn; the paused message is sent back unchanged to continue. */
const MAX_PAUSE_CONTINUES = 3;

export function anthropicToolSession(settings: AnthropicSettings, prompt: string, system: string, transport: Transport,
  signal?: AbortSignal, onUsage?: UsageObserver, allowedTools: readonly string[] = ['text_stats'],
  options: { nativeSearch?: boolean; maxSearches?: number } = {}): ToolSession {
  const c = client(settings, transport);
  const native = !!options.nativeSearch;
  const tools = [
    ...toolDefinitions.filter(t => allowedTools.includes(t.name) && !(native && t.name === 'web_search')).map(t => ({
      name: t.name, description: t.description, strict: true, input_schema: t.parameters as { type: 'object' } })),
    ...(native ? [{ type: CLAUDE_WEB_SEARCH_TOOL, name: 'web_search', max_uses: options.maxSearches ?? 5 }] : []),
  ] as NonNullable<Parameters<Anthropic['beta']['messages']['create']>[0]['tools']>;
  const history: BetaMessageParam[] = [{ role: 'user', content: prompt }];
  let pending: ToolCall[] = [];
  return { async next(results) {
    if (results.length !== pending.length || results.some((r, i) => r.id !== pending[i]?.id || r.name !== pending[i]?.name))
      throw new AgentError('도구 호출과 결과의 연결이 일치하지 않습니다.');
    // All results of one turn go back in a single user message.
    if (results.length) history.push({ role: 'user', content: results.map((r): BetaToolResultBlockParam => ({
      type: 'tool_result', tool_use_id: r.id, content: JSON.stringify(r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code }),
      ...(!r.ok && { is_error: true }) })) });
    let message = await send(c, { model: settings.model, max_tokens: MAX_TOKENS, system, tools, messages: history, ...fallback(settings.model) }, signal, onUsage);
    const blocks: BetaContentBlock[] = [];
    for (let pauses = 0; ; pauses++) {
      history.push({ role: 'assistant', content: message.content } as BetaMessageParam);
      blocks.push(...message.content);
      if (message.stop_reason !== 'pause_turn') break;
      if (pauses >= MAX_PAUSE_CONTINUES) throw new AgentError('Claude 검색이 계속 일시 중지되어 중단했습니다.');
      // Continue the paused turn: the assistant message just pushed is sent back as it is.
      message = await send(c, { model: settings.model, max_tokens: MAX_TOKENS, system, tools, messages: history, ...fallback(settings.model) }, signal, onUsage);
    }
    checkStop(message, true);
    pending = message.content.flatMap(b => b.type === 'tool_use' ? [{ id: b.id, name: b.name, args: b.input }] : []);
    if (message.stop_reason === 'tool_use' && !pending.length) throw new AgentError('도구 호출 내용이 없습니다.');
    const raw = blocks as unknown as { type: string; content?: unknown; citations?: { url?: unknown }[] }[];
    const searches = raw.filter(b => b.type === 'server_tool_use').length;
    const sources = [...new Set([
      ...raw.filter(b => b.type === 'web_search_tool_result' && Array.isArray(b.content)).flatMap(b => (b.content as { url?: unknown }[]).map(r => r.url)),
      ...raw.filter(b => b.type === 'text').flatMap(b => (b.citations ?? []).map(ci => ci.url)),
    ].filter((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u)))].slice(0, 50);
    // With searches, the answer is the text after the last search result. Claude splits cited text into several blocks,
    // so they are joined as they are (a newline could land inside a JSON string). Without searches nothing changes.
    const lastResult = raw.map(b => b.type).lastIndexOf('web_search_tool_result');
    const answer = native && searches ? blocks.slice(lastResult + 1).flatMap(b => b.type === 'text' ? [b.text] : []).join('') : textOf(message.content);
    return { text: answer, calls: pending,
      ...(searches && { hostedSearches: searches }), ...(sources.length && { sources }) };
  } };
}

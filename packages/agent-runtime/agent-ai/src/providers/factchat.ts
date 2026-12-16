import type { UsageObserver } from './usage.js';
import { AgentError, type Provider, type ProviderId } from '../types.js';
import { array, object, post, requireText, text, type Transport } from './http.js';
import { emptyDetail } from './finish.js';
import { factchatCredentials, factchatEndpoint, hubEndpoint } from './config.js';
import { schemaFor } from './schema-compat.js';
import { toolDefinitions, type ToolCall } from '../tools/registry.js';
import type { ToolSession } from '../tool-loop.js';
export interface FactchatSettings { key: string; model: string; baseUrl: string; provider: ProviderId; /** 'hub': Open AI Service Hub, same request format. */ backend?: 'factchat' | 'hub' }
/**
 * The Hub (v0.58.44) takes the same Chat Completions requests. There the provider name is only a label: the models are
 * open-weight ones, so no Gemini usage quirk, no Claude schema rewrite and no Gemini search (none of them are Gemini or Claude).
 */
const onHub = (s: FactchatSettings) => s.backend === 'hub';
const chatUrl = (s: FactchatSettings) => onHub(s) ? hubEndpoint(s.baseUrl, 'chat/completions') : factchatEndpoint(s.baseUrl, 'chat/completions');
const usageFormatOf = (s: FactchatSettings) => !onHub(s) && s.provider === 'gemini' ? 'chat-gemini' as const : 'chat' as const;
const schemaProviderOf = (s: FactchatSettings) => onHub(s) ? 'openai' : s.provider;
/**
 * Why a reply did not end normally: the finish reason and, when reported, the reasoning tokens. FactChat's Gemini reports
 * reasoning only in usage.completion_tokens_details (not in completion_tokens or total_tokens), so a reply cut at the output
 * limit can look short in the recorded usage.
 */
function unfinished(choice: Record<string, unknown>, data: Record<string, unknown>): string {
  const reason = typeof choice.finish_reason === 'string' && choice.finish_reason ? choice.finish_reason.slice(0, 40) : '없음';
  const usage = object(data.usage ?? {}), reasoning = object(usage.completion_tokens_details ?? {}).reasoning_tokens;
  const thought = typeof reasoning === 'number' && Number.isSafeInteger(reasoning) && reasoning > 0 ? `, 추론 토큰 ${reasoning}` : '';
  return `학교 AI 응답이 정상 완료되지 않았습니다(종료 사유 ${reason}${thought}). 출력 한도·모델 지원 여부를 확인하세요.`;
}
export function chatChoice(data: Record<string, unknown>, toolsAllowed = false) {
  const choice = object(array(data.choices)[0]), message = object(choice.message);
  if (message.refusal) throw new AgentError('학교 AI 모델이 요청을 거절했습니다.');
  if (choice.finish_reason !== 'stop' && !(toolsAllowed && choice.finish_reason === 'tool_calls'))
    throw new AgentError(unfinished(choice, data));
  if (array(message.tool_calls).length && (!toolsAllowed || choice.finish_reason !== 'tool_calls'))
    throw new AgentError('예상하지 않은 도구 호출 응답입니다.');
  return { choice, message };
}
export function factchat(settings: FactchatSettings, transport: Transport = fetch): Provider {
  return { async generate(r) {
    const data = await post(chatUrl(settings), { Authorization: `Bearer ${settings.key}` }, {
      model: settings.model, messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.prompt }],
      stream: false, max_tokens: r.maxTokens,
      // OpenAI-style field; Gemini's OpenAI-compatible API maps it to its thinking level. FactChat passing it on is unchecked.
      ...(r.reasoning && { reasoning_effort: r.reasoning }),
      ...(r.responseSchema ? { response_format: { type: 'json_schema', json_schema: { name: 'workflow_step', strict: true, schema: schemaFor(schemaProviderOf(settings), r.responseSchema) } } } : {}),
    }, transport, r.signal, usageFormatOf(settings), r.onUsage);
    const { choice, message } = chatChoice(data);
    const usage = object(data.usage ?? {});
    return { provider: settings.provider, model: settings.model, text: requireText(text(message.content),
      emptyDetail(choice.finish_reason, usage.completion_tokens, object(usage.completion_tokens_details ?? {}).reasoning_tokens, message.reasoning ?? message.reasoning_content)) };
  } };
}
/**
 * Gemini search through FactChat (probe 2026-12-12): `tools:[{google_search:{}}]` in Chat Completions searches, and the
 * record comes back in `choices[0].message.extra_content.google.grounding_metadata` (webSearchQueries, groundingChunks[].web.uri
 * as Google redirect links). `{type:'google_search'}` is rejected; OpenAI and Claude search do not pass through.
 */
export interface FactchatToolOptions { nativeSearch?: boolean; /** Default 16,384 (see toolOutputTokens). */ maxOutputTokens?: number }
function groundingOf(message: Record<string, unknown>) {
  return object(object(object(message.extra_content ?? {}).google ?? {}).grounding_metadata ?? {});
}
/** The message as sent back next turn: provider fields stay (thought signatures), the search widget HTML and record do not. */
function withoutGrounding(message: Record<string, unknown>): Record<string, unknown> {
  const extra = object(message.extra_content ?? {}), google = object(extra.google ?? {});
  if (!('grounding_metadata' in google)) return message;
  const { grounding_metadata: _, ...restGoogle } = google;
  const { google: __, ...restExtra } = extra;
  const nextExtra = Object.keys(restGoogle).length ? { ...restExtra, google: restGoogle } : restExtra;
  const { extra_content: ___, ...rest } = message;
  return Object.keys(nextExtra).length ? { ...rest, extra_content: nextExtra } : rest;
}
export function factchatToolSession(settings: FactchatSettings, prompt: string, system: string, transport: Transport, signal?: AbortSignal, onUsage?: UsageObserver, allowedTools: readonly string[] = ['text_stats'], options: FactchatToolOptions = {}): ToolSession {
  const native = !!options.nativeSearch && settings.provider === 'gemini' && !onHub(settings) && allowedTools.includes('web_search');
  // Gemini searches itself; web_search is not also offered as a function.
  const definitions = toolDefinitions.filter(t => allowedTools.includes(t.name) && !(native && t.name === 'web_search'));
  const history: unknown[] = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
  let pending: ToolCall[] = [];
  return { async next(results) {
    if (results.length !== pending.length || results.some((r, i) => r.id !== pending[i]?.id || r.name !== pending[i]?.name))
      throw new AgentError('도구 호출과 결과의 연결이 일치하지 않습니다.');
    history.push(...results.map(r => ({ role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code }) })));
    const data = await post(chatUrl(settings), { Authorization: `Bearer ${settings.key}` }, {
      model: settings.model, messages: history, max_tokens: options.maxOutputTokens ?? 16384, stream: false,
      tools: [...definitions.map(t => ({ type: 'function', function: { ...t, strict: true } })), ...(native ? [{ google_search: {} }] : [])],
    }, transport, signal, usageFormatOf(settings), onUsage);
    const { choice, message } = chatChoice(data, true);
    const calls = array(message.tool_calls).map(raw => {
      const call = object(raw), fn = object(call.function);
      if (call.type !== 'function') throw new AgentError('지원하지 않는 도구 호출 형식입니다.');
      let args: unknown;
      try { args = JSON.parse(text(fn.arguments)); } catch { throw new AgentError('도구 인수가 올바른 JSON이 아닙니다.'); }
      return { id: text(call.id), name: text(fn.name), args };
    });
    if (choice.finish_reason === 'tool_calls' && !calls.length) throw new AgentError('도구 호출 내용이 없습니다.');
    // Preserve provider-specific reasoning/signature fields for the next turn.
    history.push(native ? withoutGrounding(message) : message); pending = calls;
    const grounding = native ? groundingOf(message) : {};
    const queries = array(grounding.webSearchQueries ?? []).length;
    const sources: string[] = [];
    for (const c of array(grounding.groundingChunks ?? [])) {
      const uri = object(object(c).web ?? {}).uri;
      if (typeof uri === 'string' && /^https?:\/\//.test(uri) && uri.length <= 2048 && !sources.includes(uri)) sources.push(uri);
    }
    return { text: text(message.content), calls, ...(queries && { hostedSearches: queries }), ...(sources.length && { sources }) };
  } };
}
export async function listFactchatModels(env: NodeJS.ProcessEnv, transport: Transport = fetch) {
  const { key, baseUrl } = factchatCredentials(env);
  try {
    const response = await transport(factchatEndpoint(baseUrl, 'models') + '?type=llm', {
      method: 'GET', headers: { Authorization: `Bearer ${key}` }, redirect: 'error', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) { await response.body?.cancel(); throw new AgentError(`모델 조회 HTTP ${response.status}. 학교 키와 접근 권한을 확인하세요.`); }
    const data = object(await response.json());
    if (!Array.isArray(data.data)) throw new AgentError('모델 목록 응답 형식을 확인하세요.');
    return array(data.data).map(x => object(x)).filter(x => typeof x.id === 'string').map(x => ({ id: text(x.id), provider: text(x.owned_by), type: text(x.type) }));
  } catch (e) {
    if (e instanceof AgentError) throw e;
    throw new AgentError('학교 모델 목록을 조회하지 못했습니다. 연결 상태를 확인하세요.');
  }
}

import { AgentError, ProviderError, type FinishReason, type Provider, type ProviderId } from '../types.js';
import { array, object, post, requireFinish, requireText, text, usageOf, type Transport } from './http.js';
import { factchatCredentials, factchatEndpoint } from './config.js';
import { outputFields } from './structured.js';
import { toolDefinitions, type ToolCall } from '../tools/registry.js';
import type { ToolSession } from '../tool-loop.js';
export interface FactchatSettings { key: string; model: string; baseUrl: string; provider: ProviderId }
function chatFinish(choice: Record<string, unknown>, message: Record<string, unknown>): FinishReason {
  if (message.refusal) return 'refused';
  if (choice.finish_reason === 'stop') return 'completed';
  if (choice.finish_reason === 'content_filter') return 'blocked';
  return choice.finish_reason === 'tool_calls' ? 'tool_calls' : 'incomplete';
}
export function chatChoice(data: Record<string, unknown>, toolsAllowed = false) {
  const choice = object(array(data.choices)[0]), message = object(choice.message), raw = object(data.usage);
  const finish = chatFinish(choice, message), usage = usageOf(raw.prompt_tokens, raw.completion_tokens, raw.total_tokens);
  requireFinish(finish, '학교 AI 응답이', usage, toolsAllowed);
  if (array(message.tool_calls).length && finish !== 'tool_calls')
    throw new ProviderError('invalid_response', '예상하지 않은 도구 호출 응답입니다.', { usage });
  return { message, finish, usage };
}
export function factchat(settings: FactchatSettings, transport: Transport = fetch): Provider {
  return { async generate(r) {
    const data = await post(factchatEndpoint(settings.baseUrl, 'chat/completions'), { Authorization: `Bearer ${settings.key}` }, {
      model: settings.model, messages: [{ role: 'system', content: r.system }, { role: 'user', content: r.prompt }],
      stream: false, max_tokens: r.maxOutputTokens,
      ...(r.output ? outputFields({ backend: 'factchat', provider: settings.provider }, r.output) : {}),
    }, transport, r.signal);
    const { message, finish, usage } = chatChoice(data);
    return { provider: settings.provider, model: settings.model, text: requireText(text(message.content), usage), finish, usage, responseId: text(data.id) || null };
  } };
}
export function factchatToolSession(settings: FactchatSettings, prompt: string, system: string, transport: Transport, signal?: AbortSignal): ToolSession {
  const history: unknown[] = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
  let pending: ToolCall[] = [];
  return { async next(results) {
    if (results.length !== pending.length || results.some((r, i) => r.id !== pending[i]?.id || r.name !== pending[i]?.name))
      throw new AgentError('도구 호출과 결과의 연결이 일치하지 않습니다.');
    history.push(...results.map(r => ({ role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code }) })));
    const data = await post(factchatEndpoint(settings.baseUrl, 'chat/completions'), { Authorization: `Bearer ${settings.key}` }, {
      model: settings.model, messages: history, max_tokens: 16384, stream: false,
      tools: toolDefinitions.map(t => ({ type: 'function', function: { ...t, strict: true } })),
    }, transport, signal);
    const { message, finish } = chatChoice(data, true);
    const calls = array(message.tool_calls).map(raw => {
      const call = object(raw), fn = object(call.function);
      if (call.type !== 'function') throw new AgentError('지원하지 않는 도구 호출 형식입니다.');
      let args: unknown;
      try { args = JSON.parse(text(fn.arguments)); } catch { throw new AgentError('도구 인수가 올바른 JSON이 아닙니다.'); }
      return { id: text(call.id), name: text(fn.name), args };
    });
    if (finish === 'tool_calls' && !calls.length) throw new AgentError('도구 호출 내용이 없습니다.');
    // Preserve provider-specific reasoning/signature fields for the next turn.
    history.push(message); pending = calls;
    return { text: text(message.content), calls };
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

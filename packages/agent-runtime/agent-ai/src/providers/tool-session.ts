import type { UsageObserver } from './usage.js';
import { providerId, resolveSettings } from './config.js';
import { factchatToolSession } from './factchat.js';
import { anthropicToolSession } from './anthropic.js';
import { AgentError } from '../types.js';
import type { ToolSession } from '../tool-loop.js';
import { toolDefinitions, type ToolCall } from '../tools/registry.js';
import { array, object, post, text, toolOutputTokens, type Transport } from './http.js';
import { geminiUnfinished, openaiUnfinished } from './finish.js';

/**
 * nativeSearch: when the step may use web_search, let the provider search the web itself (OpenAI `web_search` tool,
 * Gemini Google Search grounding, Claude web search tool) instead of offering web_search as a function the host answers.
 * Direct keys: all three providers. Through FactChat only Gemini searches (see nativeSearchProviders); for the others the
 * option has no effect. maxSearches caps Claude's searches per request.
 */
export interface ToolSessionOptions { nativeSearch?: boolean; maxSearches?: number; /** UTF-16 length of the user message. Default 10,000. */ maxPromptLength?: number }

/** URLs a provider reported for its own searches: sources consulted and citations in the answer, without duplicates. */
function urlsOf(values: unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) if (typeof v === 'string' && /^https?:\/\//.test(v) && v.length <= 2048 && !out.includes(v)) out.push(v);
  return out;
}

// 원본 공급자 응답은 실행별 세션 내부에만 보존합니다. Gemini 서명과 OpenAI reasoning 항목도 재전달합니다.
export function createToolSession(provider: string, prompt: string, system: string, env: NodeJS.ProcessEnv = process.env, transport: Transport = fetch, signal?: AbortSignal, onUsage?: UsageObserver, allowedTools: readonly string[] = ['text_stats'], options: ToolSessionOptions = {}): ToolSession {
  providerId(provider);
  const max = options.maxPromptLength ?? 10_000;
  if (!prompt.trim() || prompt.length > max) throw new AgentError(`요청은 비어 있지 않은 UTF-16 ${max.toLocaleString('en-US')} 이하 문자열이어야 합니다.`);
  const settings = resolveSettings(provider, env);
  const native = !!options.nativeSearch && allowedTools.includes('web_search');
  if (settings.backend !== 'direct') return factchatToolSession(settings, prompt, system, transport, signal, onUsage, allowedTools,
    { ...(native && { nativeSearch: true }), maxOutputTokens: toolOutputTokens(env, 'factchat') });
  if (settings.provider === 'claude') return anthropicToolSession(settings, prompt, system, transport, signal, onUsage, allowedTools,
    native ? { nativeSearch: true, maxSearches: options.maxSearches ?? 5 } : {});
  // The provider's own search replaces the web_search function.
  const definitions = toolDefinitions.filter(t => allowedTools.includes(t.name) && !(native && t.name === 'web_search'));
  const { key, model } = settings;
  const maxOutput = toolOutputTokens(env);
  let pending: ToolCall[] = [];
  let round = 0;
  const history: unknown[] = provider === 'openai' ? [{ role: 'user', content: prompt }] : [{ role: 'user', parts: [{ text: prompt }] }];
  let providerIds = new Map<string, string>();
  return { async next(results) {
    if (results.length !== pending.length || results.some((r, i) => r.id !== pending[i]?.id || r.name !== pending[i]?.name))
      throw new AgentError('도구 호출과 결과의 연결이 일치하지 않습니다.');
    if (results.length) {
      if (provider === 'openai') history.push(...results.map(r => ({ type: 'function_call_output', call_id: r.id, output: JSON.stringify(r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code }) })));
      else history.push({ role: 'user', parts: results.map(r => ({ functionResponse: {
        name: r.name, ...(providerIds.has(r.id) ? { id: providerIds.get(r.id) } : {}),
        response: r.ok ? { result: r.data } : { error: r.code },
      } })) });
    }
    round++;
    if (provider === 'openai') {
      const data = await post('https://api.openai.com/v1/responses', { Authorization: `Bearer ${key}` }, {
        model, instructions: system, input: history, store: false,
        include: ['reasoning.encrypted_content', ...(native ? ['web_search_call.action.sources'] : [])],
        max_output_tokens: maxOutput, parallel_tool_calls: false,
        tools: [...definitions.map(t => ({ type: 'function', ...t, strict: true })), ...(native ? [{ type: 'web_search' }] : [])],
      }, transport, signal, 'responses', onUsage);
      const output = array(data.output);
      // 거절은 status: completed로 올 수 있어 먼저 확인합니다. execution/errors.ts는 "거절" 문구로 MODEL_REFUSAL을 분류합니다.
      if (output.filter(x => object(x).type === 'message').flatMap(x => array(object(x).content)).some(x => object(x).type === 'refusal'))
        throw new AgentError('OpenAI 모델이 도구 요청을 거절했습니다.');
      if (data.status !== 'completed') throw new AgentError(`OpenAI 도구 요청이 정상 완료되지 않았습니다(${openaiUnfinished(data)}). 출력 한도(AGENT_TOOL_MAX_OUTPUT_TOKENS)를 확인하세요.`);
      const calls = output.filter(x => object(x).type === 'function_call').map(x => {
        const call = object(x); let args: unknown;
        try { args = JSON.parse(text(call.arguments)); } catch { throw new AgentError('도구 인수가 올바른 JSON이 아닙니다.'); }
        return { id: text(call.call_id), name: text(call.name), args };
      });
      const answer = output.filter(x => object(x).type === 'message').flatMap(x => array(object(x).content))
        .filter(x => object(x).type === 'output_text').map(x => text(object(x).text)).join('\n');
      history.push(...output); pending = calls;
      const searchCalls = output.filter(x => object(x).type === 'web_search_call');
      const sources = urlsOf([
        ...searchCalls.flatMap(x => array(object(object(x).action ?? {}).sources).map(s => object(s).url)),
        ...output.filter(x => object(x).type === 'message').flatMap(x => array(object(x).content))
          .flatMap(c => array(object(c).annotations)).filter(a => object(a).type === 'url_citation').map(a => object(a).url),
      ]);
      return { text: answer, calls, ...(searchCalls.length && { hostedSearches: searchCalls.length }), ...(sources.length && { sources }) };
    }
    const data = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': key }, {
      systemInstruction: { parts: [{ text: system }] }, contents: history,
      generationConfig: { maxOutputTokens: maxOutput },
      // Gemini 3 models may combine Google Search with function declarations; a search-only step sends just google_search.
      tools: [...(definitions.length ? [{ functionDeclarations: definitions.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }] : []),
        ...(native ? [{ google_search: {} }] : [])],
    }, transport, signal, 'gemini', onUsage);
    const candidate = object(array(data.candidates)[0]);
    if (candidate.finishReason !== 'STOP') throw new AgentError(`Gemini 도구 요청이 정상 완료되지 않았습니다(${geminiUnfinished(candidate, data)}). 필터링·출력 한도(AGENT_TOOL_MAX_OUTPUT_TOKENS)를 확인하세요.`);
    const content = object(candidate.content), parts = array(content.parts);
    providerIds = new Map();
    const calls = parts.filter(p => object(p).functionCall !== undefined).map((p, i) => {
      const call = object(object(p).functionCall), originalId = text(call.id);
      const id = originalId || `gemini-${round}-${i}`;
      if (originalId) providerIds.set(id, originalId);
      return { id, name: text(call.name), args: call.args };
    });
    // thoughtSignature가 들어 있는 part를 재작성하거나 제거하지 않습니다.
    history.push(content); pending = calls;
    const grounding = object(candidate.groundingMetadata ?? {});
    const queries = array(grounding.webSearchQueries ?? []).length;
    const sources = urlsOf(array(grounding.groundingChunks ?? []).map(c => object(object(c).web ?? {}).uri));
    return { calls, text: parts.filter(p => object(p).thought !== true).map(p => text(object(p).text)).join('\n'),
      ...(queries && { hostedSearches: queries }), ...(sources.length && { sources }) };
  }};
}

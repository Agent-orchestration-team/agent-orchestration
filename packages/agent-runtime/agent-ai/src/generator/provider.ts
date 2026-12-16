import { resolveSettings, factchatEndpoint, hubEndpoint } from '../providers/config.js';
import { AgentError } from '../types.js';
import { array, object, text, type Transport } from '../providers/http.js';
import { responseJsonSchema } from './schema.js';
import { schemaFor } from '../providers/schema-compat.js';
import { readUsage, type TokenUsage } from '../providers/usage.js';
import { EMPTY_ANSWER_RETRIES, runModel } from '../run.js';
import { emptyDetail } from '../providers/finish.js';
import { ProviderError, CREDIT_STATUS, creditExhausted } from '../providers/http.js';
export interface Usage { input_tokens: number; output_tokens: number; total_tokens: number }
export interface ProviderReply { value: unknown; usage: Usage | null; response_id: string | null }
export interface GenerationProvider {
  readonly model: string;
  readonly mode: 'live' | 'demo' | 'test';
  /** strict: API-enforced JSON Schema. prompt: schema in the system prompt, enforced by local validation and repairs. */
  readonly outputMode?: SchemaMode;
  /** `timeoutMs` bounds one API request (default 60 s); the caller's signal bounds the whole generation. */
  generate(input: { system: string; context: string; maxOutputTokens: number; signal: AbortSignal; timeoutMs?: number }): Promise<ProviderReply>;
  /**
   * How many times generateWorkflow sends a request again when its reply finished normally with no text (EMPTY_RESPONSE),
   * as runModel does for steps (EMPTY_ANSWER_RETRIES). Unset: never. Providers built on runModel already resend inside it.
   */
  readonly emptyRetries?: number;
}
export type SchemaMode = 'strict' | 'prompt';
export const SCHEMA_MODES: readonly SchemaMode[] = ['strict', 'prompt'];
/** Claude rejects the workflow schema as too large a grammar, so the gateway defaults to prompt mode for Claude only. */
export function schemaModeOf(env: NodeJS.ProcessEnv, provider: string): SchemaMode {
  const raw = env.WORKFLOW_SCHEMA_MODE?.trim();
  if (!raw) return provider === 'claude' ? 'prompt' : 'strict';
  if (!SCHEMA_MODES.includes(raw as SchemaMode)) throw new GenerationError('CONFIG_INVALID', 'WORKFLOW_SCHEMA_MODE는 strict 또는 prompt입니다.');
  return raw as SchemaMode;
}
/** End index (exclusive) of the balanced JSON object starting at `start`, skipping braces inside strings; -1 if it never closes. */
function objectEnd(body: string, start: number): number {
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i];
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i + 1;
  }
  return -1;
}
/** Prompt mode only: the model may wrap JSON in a code fence, add a sentence, or repeat a few keys after the object has closed
 * (seen with 0.1.10: `...}},"questions":[],"workflow":null}`). Keep the first complete object. Anything else goes to the repair loop. */
export function parseLooseJson(answer: string): unknown {
  try { return JSON.parse(answer); } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer)?.[1];
  const body = fenced ?? answer;
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(body.slice(start, end + 1)); } catch { /* fall through */ } }
  const close = start >= 0 ? objectEnd(body, start) : -1;
  if (close > 0) { try { return JSON.parse(body.slice(start, close)); } catch { /* fall through */ } }
  return answer;
}
const PROMPT_FORMAT = '\n\n# 출력 형식\n아래 JSON Schema를 만족하는 JSON 객체 하나만 출력하라. 코드 블록, 설명 문장, 주석을 붙이지 마라. required 필드는 모두 포함하고 값이 없으면 null 또는 빈 배열을 쓴다. 글자 수·개수 제한도 지킨다.\n';
export class GenerationError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false, readonly usage: Usage | null = null) { super(message); }
}
async function readBounded(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new GenerationError('API_RESPONSE_INVALID', 'API 응답 본문이 없습니다.');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 1_000_000) throw new GenerationError('RESPONSE_TOO_LARGE', 'API 응답 크기 한도를 초과했습니다.');
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    await reader.cancel().catch(() => {});
    if (e instanceof GenerationError) throw e;
    throw new GenerationError('API_RESPONSE_INVALID', 'API 응답 형식을 확인하세요.');
  } finally { reader.releaseLock(); }
}
const CREDIT_MESSAGE = (status: number) => `API HTTP ${status}: 공급자 계정의 크레딧(잔액)이 부족합니다. 공급자 콘솔의 결제 페이지에서 충전한 뒤 다시 실행하세요.`;
/**
 * Reads the error body once: to tell credit exhaustion apart (400/402/429, never shown) and, opt-in (AGENT_DEBUG_ERRORS=1),
 * the provider's error message only, at most 300 characters, with the key removed.
 */
async function errorDetail(response: Response, key: string): Promise<{ detail: string; credit: boolean }> {
  const debug = process.env.AGENT_DEBUG_ERRORS === '1';
  // A body that cannot be cancelled must not hide the HTTP status (KAN-3).
  if (!debug && !CREDIT_STATUS.includes(response.status)) { await response.body?.cancel().catch(() => {}); return { detail: '', credit: false }; }
  let raw = '';
  try { raw = (await response.text()).slice(0, 4000); } catch { return { detail: '', credit: response.status === 402 }; }
  const credit = creditExhausted(response.status, raw);
  if (!debug) return { detail: '', credit };
  try {
    let message = raw;
    try { const e = object(object(JSON.parse(raw)).error); if (typeof e.message === 'string') message = e.message; } catch { /* plain text body */ }
    message = message.split(key).join('[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 300);
    return { detail: message ? `\n오류 사유: ${message}` : '', credit };
  } catch { return { detail: '', credit }; }
}
export function createOpenAIProvider(settings: { key: string; model: string; gatewayBaseUrl?: string; provider?: string; schemaMode?: SchemaMode; /** Open AI Service Hub instead of FactChat. */ hub?: boolean }, transport: Transport = fetch): GenerationProvider {
  if (!settings.key.trim() || !settings.model.trim()) throw new GenerationError('CONFIG_MISSING', 'OPENAI_API_KEY와 WORKFLOW_MODEL 또는 OPENAI_MODEL을 .env에 입력하세요.');
  const gateway = settings.gatewayBaseUrl !== undefined;
  const endpoint = gateway ? (settings.hub ? hubEndpoint : factchatEndpoint)(settings.gatewayBaseUrl!, 'chat/completions') : 'https://api.openai.com/v1/responses';
  const outputMode: SchemaMode = gateway ? settings.schemaMode ?? 'strict' : 'strict';
  const promptSchema = outputMode === 'prompt' ? PROMPT_FORMAT + JSON.stringify(responseJsonSchema()) : '';
  return {
    model: settings.model, mode: 'live', outputMode,
    // The Hub's gpt-oss came back empty on a third of requests (2026-12-16), a planning request too, after 3,132 output tokens.
    emptyRetries: settings.hub ? EMPTY_ANSWER_RETRIES.hub : EMPTY_ANSWER_RETRIES.other,
    async generate(input) {
      const limitMs = input.timeoutMs ?? 60_000;
      const timeout = AbortSignal.timeout(limitMs);
      const signal = AbortSignal.any([input.signal, timeout]);
      try {
        signal.throwIfAborted();
        const response = await transport(endpoint, {
          method: 'POST', redirect: 'error', signal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.key}` },
          body: JSON.stringify(gateway ? {
            model: settings.model, stream: false, max_tokens: input.maxOutputTokens,
            messages: [{ role: 'system', content: input.system + promptSchema }, { role: 'user', content: input.context }],
            ...(outputMode === 'strict' && { response_format: { type: 'json_schema', json_schema: { name: 'workflow_draft', strict: true, schema: schemaFor(settings.provider, responseJsonSchema()) } } }),
          } : { model: settings.model, store: false, instructions: input.system, input: input.context,
            max_output_tokens: input.maxOutputTokens,
            text: { format: { type: 'json_schema', name: 'workflow_draft', strict: true, schema: responseJsonSchema() } },
          }),
        });
        if (!response.ok) {
          const { detail, credit } = await errorDetail(response, settings.key);
          if (credit) throw new GenerationError('CREDIT_EXHAUSTED', CREDIT_MESSAGE(response.status) + detail, false);
          const retryable = [408, 429, 500, 502, 503, 504].includes(response.status);
          throw new GenerationError(`HTTP_${response.status}`, `API HTTP ${response.status}. 모델 ID·권한·사용 한도를 확인하세요.${detail}`, retryable);
        }
        const data = object(await readBounded(response, signal));
        // Same reader as step calls: through FactChat, Gemini's reasoning tokens (reported apart) are added to output.
        const usage = readUsage(data, gateway ? (settings.provider === 'gemini' ? 'chat-gemini' : 'chat') : 'responses');
        if (gateway) {
          const choice = object(array(data.choices)[0]), message = object(choice.message);
          if (message.refusal) throw new GenerationError('MODEL_REFUSAL', '학교 AI 모델이 생성을 거절했습니다.', false, usage);
          if (choice.finish_reason !== 'stop') throw new GenerationError('INCOMPLETE_RESPONSE', '학교 AI 출력이 완료되지 않았습니다. 출력 한도와 모델 지원 기능을 확인하세요.', false, usage);
          if (array(message.tool_calls).length) throw new GenerationError('API_RESPONSE_INVALID', '계획 생성 중 예상하지 않은 도구 호출이 반환되었습니다.', false, usage);
          const answer = text(message.content);
          if (!answer.trim()) {
            const raw = object(data.usage ?? {}), details = object(raw.completion_tokens_details ?? {});
            const detail = emptyDetail(choice.finish_reason, raw.completion_tokens, details.reasoning_tokens, message.reasoning ?? message.reasoning_content);
            throw new GenerationError('EMPTY_RESPONSE', `${settings.hub ? 'Hub 모델의' : '학교 AI'} 텍스트 출력이 없습니다(${detail}).`, false, usage);
          }
          let value: unknown;
          if (outputMode === 'prompt') value = parseLooseJson(answer);
          else try { value = JSON.parse(answer); } catch { value = answer; }
          return { value, usage, response_id: typeof data.id === 'string' ? data.id : null };
        }
        const content = array(data.output).filter(x => object(x).type === 'message').flatMap(x => array(object(x).content));
        if (content.some(x => object(x).type === 'refusal')) throw new GenerationError('MODEL_REFUSAL', '모델이 요청에 대한 생성을 거절했습니다.', false, usage);
        if (data.status !== 'completed') throw new GenerationError('INCOMPLETE_RESPONSE', '출력이 완료되지 않았습니다. 모델의 출력 한도와 응답 상태를 확인하세요.', false, usage);
        const answer = content.filter(x => object(x).type === 'output_text').map(x => text(object(x).text)).join('');
        if (!answer.trim()) {
          const raw = object(data.usage ?? {});
          throw new GenerationError('EMPTY_RESPONSE', `모델의 텍스트 출력이 없습니다(${emptyDetail(data.status, raw.output_tokens, object(raw.output_tokens_details ?? {}).reasoning_tokens)}).`, false, usage);
        }
        let value: unknown;
        try { value = JSON.parse(answer); } catch { value = answer; } // Invalid model JSON is handled by the repair loop, not an API retry.
        return { value, usage, response_id: typeof data.id === 'string' ? data.id : null };
      } catch (e) {
        if (input.signal.aborted) throw new GenerationError('CANCELLED', '생성 요청이 중단되었습니다.');
        if (timeout.aborted) throw new GenerationError('API_TIMEOUT', `개별 API 요청의 ${Math.round(limitMs / 1000)}초 제한을 초과했습니다.`, true);
        if (e instanceof GenerationError) throw e;
        throw new GenerationError('NETWORK_ERROR', 'API 연결에 실패했습니다.', true);
      }
    },
  };
}

/** Provider error → generator error: rate limits, outages, network and timeouts are retried like the OpenAI path. */
function generationErrorOf(e: unknown, usage: Usage | null, limitMs: number): GenerationError {
  if (e instanceof ProviderError) {
    if (e.code === 'PROVIDER_TIMEOUT') return new GenerationError('API_TIMEOUT', `개별 API 요청 제한 시간을 초과했습니다(${Math.round(limitMs / 1000)}초).`, true, usage);
    if (e.code === 'PROVIDER_CANCELLED') return new GenerationError('CANCELLED', '생성 요청이 중단되었습니다.', false, usage);
    if (e.code === 'PROVIDER_CREDIT') return new GenerationError('CREDIT_EXHAUSTED', e.message, false, usage);
    return new GenerationError(e.status ? `HTTP_${e.status}` : e.code === 'PROVIDER_NETWORK' ? 'NETWORK_ERROR' : 'API_RESPONSE_INVALID', e.message, e.retryable, usage);
  }
  if (e instanceof AgentError) return new GenerationError('INCOMPLETE_RESPONSE', e.message, false, usage);
  return new GenerationError('NETWORK_ERROR', 'API 연결에 실패했습니다.', true, usage);
}

/**
 * Workflow generation with Gemini or Claude keys of their own (AI_BACKEND=direct), through the same provider adapters as the
 * steps. Gemini gets the workflow schema as responseJsonSchema (strict); Claude defaults to prompt mode, as through FactChat,
 * because its grammar limit rejects the schema. Not yet run against the real APIs.
 */
export function createDirectProvider(settings: { model: string; provider: 'gemini' | 'claude'; schemaMode?: SchemaMode }, env: NodeJS.ProcessEnv, transport: Transport = fetch): GenerationProvider {
  const outputMode: SchemaMode = settings.schemaMode ?? (settings.provider === 'claude' ? 'prompt' : 'strict');
  const promptSchema = outputMode === 'prompt' ? PROMPT_FORMAT + JSON.stringify(responseJsonSchema()) : '';
  return {
    model: settings.model, mode: 'live', outputMode,
    async generate(input) {
      const limitMs = input.timeoutMs ?? 60_000;
      const signal = AbortSignal.any([input.signal, AbortSignal.timeout(limitMs)]);
      let usage: Usage | null = null;
      try {
        signal.throwIfAborted();
        const r = await runModel(settings.provider, input.context, { ...env, AI_BACKEND: 'direct' }, transport, {
          system: input.system + promptSchema, signal, maxTokens: input.maxOutputTokens,
          // The generator bounds its own context (maxContextChars); runModel's 10,000 default is for steps.
          maxPromptLength: Math.max(10_000, input.context.length),
          onUsage: (u: TokenUsage | null) => { usage = u; },
          ...(outputMode === 'strict' && { responseSchema: schemaFor(settings.provider, responseJsonSchema()) }),
        });
        let value: unknown;
        if (outputMode === 'prompt') value = parseLooseJson(r.text);
        else try { value = JSON.parse(r.text); } catch { value = r.text; }
        return { value, usage, response_id: null };
      } catch (e) {
        if (input.signal.aborted) throw new GenerationError('CANCELLED', '생성 요청이 중단되었습니다.', false, usage);
        throw generationErrorOf(e, usage, limitMs);
      }
    },
  };
}

// Workflow model selection is independent of the execution-role model settings.
export function createGenerationProvider(env: NodeJS.ProcessEnv, transport: Transport = fetch): GenerationProvider {
  try {
    const settings = resolveSettings(env.WORKFLOW_PROVIDER?.trim() || 'openai', env, env.WORKFLOW_MODEL);
    // The Hub's models are open-weight ones: no Gemini or Claude handling, and strict json_schema worked there (check 2026-12-16).
    if (settings.backend === 'hub') return createOpenAIProvider({ key: settings.key, model: settings.model, gatewayBaseUrl: settings.baseUrl, hub: true, schemaMode: schemaModeOf(env, 'openai') }, transport);
    if (settings.backend === 'factchat') return createOpenAIProvider({ key: settings.key, model: settings.model, gatewayBaseUrl: settings.baseUrl, provider: settings.provider, schemaMode: schemaModeOf(env, settings.provider) }, transport);
    if (settings.provider !== 'openai') return createDirectProvider({ model: settings.model, provider: settings.provider, schemaMode: schemaModeOf(env, settings.provider) }, env, transport);
    return createOpenAIProvider(settings, transport);
  } catch (e) {
    if (e instanceof GenerationError) throw e;
    throw new GenerationError('CONFIG_INVALID', e instanceof AgentError ? e.message : '모델 연결 설정을 확인하세요.');
  }
}

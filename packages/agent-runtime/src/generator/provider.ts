import { resolveSettings } from '../providers/config.js';
import { adapterFor, type ConnectionSettings } from '../providers/adapter.js';
import { AgentError, ProviderError, type ProviderErrorCode, type Usage } from '../types.js';
import type { Transport } from '../providers/http.js';
import { workflowDraftOutput } from './schema.js';
import { outputFields, parseLooseModelJson, structuredInstruction, structuredModelBlocked, structuredSupport, wireOf, type StructuredMode } from '../providers/structured.js';
export type { Usage };
export interface ProviderReply { value: unknown; usage: Usage | null; response_id: string | null }
export interface GenerationProvider {
  readonly model: string;
  readonly mode: 'live' | 'demo' | 'test';
  /** How the plan schema is requested (providers/structured.ts). Live providers only. */
  readonly structuredMode?: StructuredMode;
  generate(input: { system: string; context: string; maxOutputTokens: number; signal: AbortSignal }): Promise<ProviderReply>;
}
export class GenerationError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false, readonly usage: Usage | null = null) { super(message); }
}
/** Common provider code → the plan code the screen already knows (agent-internals 4.2). `http` also carries the status. */
const PLAN_CODES: Record<Exclude<ProviderErrorCode, 'http'>, string> = {
  config: 'CONFIG_INVALID', timeout: 'API_TIMEOUT', too_large: 'RESPONSE_TOO_LARGE', refused: 'MODEL_REFUSAL', blocked: 'MODEL_REFUSAL',
  incomplete: 'INCOMPLETE_RESPONSE', empty: 'EMPTY_RESPONSE', unsupported_output: 'CONFIG_UNSUPPORTED',
  invalid_response: 'API_RESPONSE_INVALID', network: 'NETWORK_ERROR', cancelled: 'CANCELLED',
};
const planError = (e: ProviderError) =>
  new GenerationError(e.code === 'http' ? `HTTP_${e.status}` : PLAN_CODES[e.code], e.message, e.retryable, e.usage);

/** Plan generation over the common Provider contract (types.ts, D1): the adapters own the request, HTTP and finish rules. */
function planProvider(settings: ConnectionSettings, transport: Transport): GenerationProvider {
  const mode = structuredSupport(settings).generator;
  if (!mode || structuredModelBlocked(settings, settings.model))
    throw new GenerationError('CONFIG_UNSUPPORTED', '선택한 모델은 계획 생성에 필요한 구조화 출력을 지원하지 않습니다. WORKFLOW_MODEL을 지원 모델로 바꾸거나 AI_BACKEND=factchat을 사용하세요.');
  const adapter = adapterFor(settings, transport), output = wireOf(workflowDraftOutput());
  // A plan schema the connection cannot carry stops here, before any call.
  if (mode !== 'prompt') try { outputFields(settings, output); } catch (e) { throw e instanceof ProviderError ? planError(e) : e; }
  // Invalid model JSON is handled by the repair loop, not an API retry. Prompt mode also keeps the first complete object.
  const decode = (answer: string): unknown => {
    if (mode === 'prompt') return parseLooseModelJson(answer);
    try { return JSON.parse(answer); } catch { return answer; }
  };
  return {
    model: settings.model, mode: 'live', structuredMode: mode,
    async generate(input) {
      try {
        const result = await adapter.generate({
          system: input.system + structuredInstruction({ ...output, mode }), prompt: input.context,
          maxOutputTokens: input.maxOutputTokens, signal: input.signal, ...(mode === 'prompt' ? {} : { output }),
        });
        return { value: decode(result.text), usage: result.usage, response_id: result.responseId };
      } catch (e) {
        throw e instanceof ProviderError ? planError(e) : e;
      }
    },
  };
}
export function createOpenAIProvider(settings: { key: string; model: string }, transport: Transport = fetch): GenerationProvider {
  if (!settings.key.trim() || !settings.model.trim()) throw new GenerationError('CONFIG_MISSING', 'OPENAI_API_KEY와 WORKFLOW_MODEL 또는 OPENAI_MODEL을 .env에 입력하세요.');
  return planProvider({ ...settings, provider: 'openai', backend: 'direct', baseUrl: null }, transport);
}

// Workflow model selection is independent of the execution-role model settings.
export function createGenerationProvider(env: NodeJS.ProcessEnv, transport: Transport = fetch): GenerationProvider {
  try {
    return planProvider(resolveSettings(env.WORKFLOW_PROVIDER?.trim() || 'openai', env, env.WORKFLOW_MODEL), transport);
  } catch (e) {
    if (e instanceof GenerationError) throw e;
    throw new GenerationError('CONFIG_INVALID', e instanceof AgentError ? e.message : '모델 연결 설정을 확인하세요.');
  }
}

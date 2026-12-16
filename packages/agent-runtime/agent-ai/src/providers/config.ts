import { AgentError, type ProviderId } from '../types.js';
export const PROVIDERS = ['openai', 'gemini', 'claude'] as const;
export const PREFIXES = { openai: 'OPENAI', gemini: 'GEMINI', claude: 'CLAUDE' } as const;
export const DEFAULT_FACTCHAT_URL = 'https://factchat-cloud.mindlogic.ai/v1/gateway';
/** Open AI Service Hub (GITC, open.hasa.re.kr): open-weight models on public GPUs, OpenAI-compatible Chat Completions (docs 2026-12-16). */
export const DEFAULT_HUB_URL = 'https://open.hasa.re.kr/v1';
export type Backend = 'factchat' | 'direct' | 'hub';
export function providerId(value: string): ProviderId {
  if (!PROVIDERS.includes(value as ProviderId)) throw new AgentError('공급자는 openai, gemini, claude 중 하나를 입력하세요.');
  return value as ProviderId;
}
/** A provider key of its own in the env (OPENAI_API_KEY, GEMINI_API_KEY, CLAUDE_API_KEY or ANTHROPIC_API_KEY). */
export const hasDirectKey = (env: NodeJS.ProcessEnv) =>
  ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY', 'ANTHROPIC_API_KEY'].some(k => !!env[k]?.trim());
/**
 * AI_BACKEND: factchat, direct or hub, or auto (also when empty). Auto uses the providers' own keys as soon as one is in the
 * env, so entering the keys is enough; with none it uses FactChat when its key or URL is set, then the Hub when HUB_API_KEY is.
 * hub (v0.58.44): Open AI Service Hub. Like FactChat it is one gateway for every step: the provider name of a step (openai,
 * gemini, claude) is only a label there, and the model ID (HUB_MODEL or the step's model) picks the model.
 */
export function backend(env: NodeJS.ProcessEnv): Backend {
  const raw = env.AI_BACKEND?.trim().toLowerCase();
  if (!raw || raw === 'auto') return hasDirectKey(env) ? 'direct' : env.FACTCHAT_API_KEY?.trim() || env.FACTCHAT_BASE_URL?.trim() ? 'factchat' : env.HUB_API_KEY?.trim() ? 'hub' : 'direct';
  if (raw !== 'factchat' && raw !== 'direct' && raw !== 'hub') throw new AgentError('AI_BACKEND는 auto, factchat, direct, hub 중 하나여야 합니다.');
  return raw;
}
/** A gateway (FactChat or the Hub) serves every step through one OpenAI-compatible Chat Completions endpoint. */
export const viaGateway = (env: NodeJS.ProcessEnv) => backend(env) !== 'direct';
/**
 * Providers whose built-in web search this connection passes through. Direct keys: all three.
 * FactChat (probe 2026-12-12): only Gemini `tools:[{google_search:{}}]`; OpenAI search options are rejected (400) and Claude's
 * search tool is silently ignored.
 */
export function nativeSearchProviders(env: NodeJS.ProcessEnv): ProviderId[] {
  const mode = backend(env);
  // The Hub searches only in its own agent endpoint (/v1/agent/chat), not in Chat Completions: no step searches there.
  return mode === 'direct' ? [...PROVIDERS] : mode === 'hub' ? [] : ['gemini'];
}
export function hubEndpoint(baseUrl: string, route: 'chat/completions' | 'models' | 'rerank'): string {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
    const path = url.pathname.replace(/\/+$/, '');
    if (path !== '/v1') throw new Error();
    return `${url.origin}${path}/${route}`;
  } catch { throw new AgentError('HUB_BASE_URL은 https://…/v1 형식의 API 기본 주소여야 합니다.'); }
}
export function hubCredentials(env: NodeJS.ProcessEnv) {
  const key = env.HUB_API_KEY?.trim();
  if (!key) throw new AgentError('.env에 HUB_API_KEY를 입력하세요(Open AI Service Hub 개발키).');
  const baseUrl = env.HUB_BASE_URL?.trim() || DEFAULT_HUB_URL;
  hubEndpoint(baseUrl, 'chat/completions');
  return { key, baseUrl };
}
export function factchatEndpoint(baseUrl: string, route: 'chat/completions' | 'models'): string {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error();
    const path = url.pathname.replace(/\/+$/, '');
    // Accept only the documented gateway base path, never a dashboard/chat page.
    if (path !== '/v1/gateway') throw new Error();
    return `${url.origin}${path}/${route}/`;
  } catch { throw new AgentError('FACTCHAT_BASE_URL은 HTTPS Gateway 기본 주소여야 합니다. 채팅 화면 URL을 넣지 마세요.'); }
}
export function factchatCredentials(env: NodeJS.ProcessEnv) {
  const key = env.FACTCHAT_API_KEY?.trim();
  if (!key) throw new AgentError('.env에 FACTCHAT_API_KEY를 입력하세요.');
  const baseUrl = env.FACTCHAT_BASE_URL?.trim() || DEFAULT_FACTCHAT_URL;
  factchatEndpoint(baseUrl, 'chat/completions');
  return { key, baseUrl };
}
export function resolveSettings(provider: string, env: NodeJS.ProcessEnv, modelOverride?: string) {
  const id = providerId(provider), prefix = PREFIXES[id], mode = backend(env);
  if (mode === 'hub') {
    // The commercial model IDs of <P>_MODEL do not exist on the Hub, so only HUB_MODEL or an explicit model applies.
    const model = modelOverride?.trim() || env.HUB_MODEL?.trim();
    if (!model) throw new AgentError('.env에 HUB_MODEL을 입력하세요(예: gpt-oss-120b). 목록은 https://open.hasa.re.kr/v1/models');
    return { ...hubCredentials(env), model, provider: id, backend: mode };
  }
  const model = modelOverride?.trim() || env[`${prefix}_MODEL`]?.trim();
  if (!model) throw new AgentError(`.env에 ${prefix}_MODEL을 입력하세요. 생성기에는 WORKFLOW_MODEL도 사용할 수 있습니다.`);
  if (mode === 'factchat') return { ...factchatCredentials(env), model, provider: id, backend: mode };
  // Claude direct reads CLAUDE_API_KEY or ANTHROPIC_API_KEY from the env the host passed, never a school key.
  if (id === 'claude') {
    const key = env.CLAUDE_API_KEY?.trim() || env.ANTHROPIC_API_KEY?.trim();
    if (!key) throw new AgentError('.env에 CLAUDE_API_KEY 또는 ANTHROPIC_API_KEY를 입력하세요. 학교 키는 direct 모드에서 쓰지 않습니다.');
    return { key, model, provider: id, backend: mode, baseUrl: null };
  }
  const key = env[`${prefix}_API_KEY`]?.trim();
  if (!key) throw new AgentError(`.env에 ${prefix}_API_KEY를 입력하세요.`);
  return { key, model, provider: id, backend: mode, baseUrl: null };
}

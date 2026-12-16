import { backend as backendOf, factchatEndpoint, resolveSettings } from './config.js';
import { claudeCompatibleSchema } from './schema-compat.js';
import type { ProviderId } from '../types.js';

/**
 * What this package does for each provider and connection, and a live probe that checks one model.
 * The table is what the code does today, not a promise about every model: the probe is the check for a specific model ID.
 */
export type StructuredMode = 'strict' | 'relaxed' | 'prompt' | 'none';
export interface Capabilities {
  /** Work Step output: strict JSON schema, schema with unsupported keywords removed, or schema in the prompt. */
  stepOutput: StructuredMode;
  /** Workflow generator output. Claude through the gateway rejects the large generator grammar, so it uses the prompt. */
  generatorOutput: StructuredMode;
  tools: boolean; streaming: boolean; notes: string[];
}

export function capabilitiesOf(provider: ProviderId, connection: 'factchat' | 'direct' | 'hub'): Capabilities {
  // The Hub serves open-weight models whatever the provider label: tool calls and strict json_schema seen with gpt-oss-120b (2026-12-16).
  if (connection === 'hub') return { stepOutput: 'strict', generatorOutput: 'strict', tools: true, streaming: true,
    notes: ['Open AI Service Hub: 공급자 이름은 표시일 뿐, 모델은 HUB_MODEL 또는 단계 모델 ID', '도구 호출·JSON 스키마는 gpt-oss-120b로만 확인(다른 모델·스트리밍 미확인)', '웹 검색 없음'] };
  if (provider === 'claude') return connection === 'factchat'
    ? { stepOutput: 'relaxed', generatorOutput: 'prompt', tools: true, streaming: true,
        notes: ['길이·패턴·숫자 범위 제약은 스키마에서 빼고 로컬 검증으로 확인', '생성기는 스키마가 커서 프롬프트 지정 + 로컬 검증'] }
    : { stepOutput: 'relaxed', generatorOutput: 'none', tools: true, streaming: true,
        notes: ['Messages API SSE를 받아 텍스트 델타만 표시(사고 내용은 표시 안 함)', '생성기는 프롬프트 지정 형식(실제 API로 미확인)'] };
  if (provider === 'gemini') return connection === 'factchat'
    ? { stepOutput: 'strict', generatorOutput: 'strict', tools: true, streaming: true, notes: [] }
    : { stepOutput: 'strict', generatorOutput: 'none', tools: true, streaming: true, notes: ['responseJsonSchema 사용', '생성기도 responseJsonSchema(실제 API로 미확인)'] };
  return { stepOutput: 'strict', generatorOutput: 'strict', tools: true, streaming: true, notes: [] };
}

export interface ProbeResult {
  provider: ProviderId; model: string;
  strictSchema: 'ok' | 'rejected' | 'error'; relaxedSchema: 'ok' | 'rejected' | 'error' | 'skipped';
  tools: 'ok' | 'no_call' | 'rejected' | 'error'; streaming: 'ok' | 'rejected' | 'error';
  /** HTTP status per check, for the cases that failed. */
  failures: { check: string; status: number | null }[];
  usage: number;
}

const probeSchema = { type: 'object', properties: { answer: { type: 'string', minLength: 1, maxLength: 20 }, count: { type: 'integer', minimum: 0, maximum: 9 } },
  required: ['answer', 'count'], additionalProperties: false };

/**
 * Sends four tiny requests through the FactChat gateway (well under 1,000 tokens in total): strict JSON schema with length and
 * range limits, the same schema without them, one forced tool call, and a short stream. Only for AI_BACKEND=factchat.
 */
export async function probeModel(env: NodeJS.ProcessEnv, provider: ProviderId, model: string | undefined, transport: typeof fetch = fetch, signal?: AbortSignal): Promise<ProbeResult> {
  if (backendOf(env) !== 'factchat') throw new Error('모델 점검은 AI_BACKEND=factchat에서만 합니다.');
  const settings = resolveSettings(provider, env, model);
  const url = factchatEndpoint(settings.baseUrl!, 'chat/completions');
  const failures: ProbeResult['failures'] = [];
  let usage = 0;
  const send = async (check: string, body: Record<string, unknown>) => {
    try {
      const response = await transport(url, { method: 'POST', signal: signal ?? null,
        headers: { Authorization: `Bearer ${settings.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: settings.model, max_tokens: 100, ...body }) });
      if (!response.ok) { failures.push({ check, status: response.status }); await response.body?.cancel(); return { status: response.status as number, data: null }; }
      if (body.stream) return { status: 200, data: await response.text() };
      const data = await response.json() as Record<string, any>;
      usage += Number(data?.usage?.total_tokens ?? 0);
      return { status: 200, data };
    } catch { failures.push({ check, status: null }); return { status: null, data: null }; }
  };
  const rejected = (status: number | null) => status === 400 || status === 422;
  const json = (schema: unknown) => ({ messages: [{ role: 'user', content: 'Reply with answer "ok" and count 1.' }],
    response_format: { type: 'json_schema', json_schema: { name: 'probe', strict: true, schema } } });
  const parsedOk = (data: any) => { try { return typeof JSON.parse(data.choices[0].message.content).answer === 'string'; } catch { return false; } };

  const strict = await send('strict_schema', json(probeSchema));
  const strictSchema = strict.data && parsedOk(strict.data) ? 'ok' : rejected(strict.status) ? 'rejected' : 'error';
  let relaxedSchema: ProbeResult['relaxedSchema'] = 'skipped';
  if (strictSchema !== 'ok') {
    const relaxed = await send('relaxed_schema', json(claudeCompatibleSchema(probeSchema)));
    relaxedSchema = relaxed.data && parsedOk(relaxed.data) ? 'ok' : rejected(relaxed.status) ? 'rejected' : 'error';
  }
  const tool = await send('tools', { messages: [{ role: 'user', content: 'Call the echo tool with text "hi".' }], tool_choice: 'required',
    tools: [{ type: 'function', function: { name: 'echo', description: 'Echo text.', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } } }] });
  const tools = tool.data ? ((tool.data as any).choices?.[0]?.message?.tool_calls?.length ? 'ok' : 'no_call') : rejected(tool.status) ? 'rejected' : 'error';
  const stream = await send('streaming', { messages: [{ role: 'user', content: 'Say hi.' }], stream: true, max_tokens: 10 });
  const streaming = typeof stream.data === 'string' && /^data: /m.test(stream.data) ? 'ok' : rejected(stream.status) ? 'rejected' : 'error';
  return { provider, model: settings.model, strictSchema, relaxedSchema, tools, streaming, failures, usage };
}

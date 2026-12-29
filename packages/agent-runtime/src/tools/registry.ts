import { randomUUID } from 'node:crypto';
import registryJson from '../../registry/tools.json' with { type: 'json' };
import type { GeneratorRequest } from '../generator/schema.js';
import { AgentError } from '../types.js';
import { calculators } from './calculators/index.js';
import { ToolRegistrySchema, ToolRequestSchema, ToolResultSchema, type GatewayLink, type RegisteredAction, type RegisteredTool, type ToolRequest, type ToolResult } from './contract.js';

export const toolRegistry: readonly RegisteredTool[] = ToolRegistrySchema.parse(registryJson);
type Entry = RegisteredAction & Pick<RegisteredTool, 'tool_id' | 'effect'>;
const entries = new Map<string, Entry>(toolRegistry.flatMap(({ tool_id, effect, actions }) => actions.map(a => [a.action, { ...a, tool_id, effect }] as const)));

/** 도구 ID와 동작 ID가 등록 항목에서 짝일 때만 돌려줍니다. */
export function findAction(toolId: string, action: string): Entry | undefined {
  const entry = entries.get(action);
  return entry?.tool_id === toolId ? entry : undefined;
}
/** 단계가 쓸 수 있는 동작: `required_tools`의 동작 가운데 계획 요청이 그 도구에 준 capabilities에 맞는 것(설계 3.3). */
export function allowedActions(requiredTools: readonly string[], planTools: GeneratorRequest['tools']): string[] {
  return toolRegistry.filter(t => requiredTools.includes(t.tool_id)).flatMap(t => {
    const granted = planTools.find(p => p.id === t.tool_id)?.capabilities ?? [];
    return t.actions.filter(a => granted.includes(a.capability)).map(a => a.action);
  });
}

/** 모델에 보여 주는 도구 정의. Runtime이 직접 실행하는 도구만 보여 주고, 등록만 된 로컬 도구는 넣지 않습니다. */
export const toolDefinitions = [...entries.values()].filter(e => e.effect === 'none')
  .map(e => ({ name: e.action, description: e.description, parameters: e.parameters }));

export interface ToolCall { id: string; name: string; args: unknown }
/** 모델에 돌려주는 결과. `data`의 모양은 동작마다 다르고, 실행 기록에 남기기 전에 `ToolTraceSchema`가 검사합니다. */
export type ToolReply = { id: string; name: string } & (
  { ok: true; data: any } | { ok: false; code: 'TOOL_NOT_ALLOWED' | 'INVALID_TOOL_INPUT' });

const calculatorFor = (name: string) => entries.get(name)?.effect === 'none' ? calculators.get(name) : undefined;

/** `effect: "none"`으로 등록된 동작을 Runtime에서 계산합니다. 그 밖의 동작은 실행하지 않고 undefined입니다. */
export function calculate(request: Pick<ToolRequest, 'tool_id' | 'action'> & { arguments: unknown }): ToolResult | undefined {
  const entry = findAction(request.tool_id, request.action), run = calculatorFor(request.action);
  if (!entry || !run) return undefined;
  const started = performance.now(), output = run(request.arguments);
  const common = { artifacts: [], metadata: { decision: null, risk: entry.base_risk, reason_code: null, duration_ms: performance.now() - started } };
  return output ? { success: true, output, error: null, ...common }
    : { success: false, output: null, error: { code: 'INVALID_TOOL_INPUT', message: '도구 인수가 올바르지 않습니다.' }, ...common };
}
/** Gateway 없이 호출 하나를 처리합니다. Runtime이 계산할 수 없는 호출은 실행하지 않고 막습니다. */
export function executeTool(call: ToolCall): ToolReply {
  const base = { id: call.id, name: call.name };
  const result = calculate({ tool_id: entries.get(call.name)?.tool_id ?? call.name, action: call.name, arguments: call.args });
  if (!result) return { ...base, ok: false, code: 'TOOL_NOT_ALLOWED' };
  return result.success ? { ...base, ok: true, data: result.output } : { ...base, ok: false, code: 'INVALID_TOOL_INPUT' };
}
// 등록되지 않은 이름은 도구 ID와 동작 ID에 그 이름을 그대로 넣습니다. 등록된 동작이 아니므로 짝이 될 수 없어 Gateway의 미등록 거부 대상이 됩니다.
function toRequest(call: ToolCall, permission: GatewayLink['permission']): ToolRequest {
  return ToolRequestSchema.parse({ request_id: randomUUID(), tool_id: entries.get(call.name)?.tool_id ?? call.name, action: call.name,
    arguments: call.args ?? null, permission_context: permission, execution_context: { call_id: call.id } });
}
/**
 * 모델이 한 차례에 낸 호출을 처리해 원래 순서로 돌려줍니다. Runtime이 계산하지 않는 호출은 한 묶음으로 Gateway에 넘기고, 계산은 그 뒤에 합니다(설계 4.3).
 * Gateway의 결과가 하나라도 실패면 모델에 돌려주지 않고 멈춥니다. 다시 판정·승인 대기는 S5·S6에서 더합니다.
 */
export async function executeTools(calls: ToolCall[], link?: GatewayLink, signal?: AbortSignal): Promise<ToolReply[]> {
  const outside = calls.filter(c => !calculatorFor(c.name));
  if (!link || !outside.length) return calls.map(executeTool);
  const results = ToolResultSchema.array().length(outside.length).parse(await link.gateway.submit(outside.map(c => toRequest(c, link.permission)), signal));
  if (results.some(r => !r.success)) throw new AgentError('도구 요청이 허용되지 않았거나 실패해 실행을 멈췄습니다.');
  return calls.map(c => {
    const at = outside.indexOf(c);
    return at < 0 ? executeTool(c) : { id: c.id, name: c.name, ok: true, data: results[at]!.output };
  });
}

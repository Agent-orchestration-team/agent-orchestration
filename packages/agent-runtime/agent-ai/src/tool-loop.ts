import { AgentError } from './types.js';
import { ProviderError } from './providers/http.js';
import { canonical, DEFAULT_MAX_TOOL_CALLS, executeTool, type ToolCall, type ToolResult } from './tools/registry.js';
/** hostedSearches/sources: searches the provider ran itself in this turn (built-in web search) and the URLs it reported. */
export interface ToolTurn { text: string; calls: ToolCall[]; hostedSearches?: number; sources?: string[] }
export interface ToolSession { next(results: ToolResult[]): Promise<ToolTurn> }
export interface LoopEvent { kind: 'ModelTurn' | 'ToolCompleted'; step: number; ok?: boolean }
/** Thrown by a dispatcher when policy says ASK and the host has not approved this tool for the step. */
export class ApprovalRequired extends Error {
  constructor(readonly call: ToolCall) { super('도구 실행에 사용자 승인이 필요합니다.'); }
}
export type LoopResult = { modelTurns: number; tools: ToolResult[]; events: LoopEvent[]; hostedSearches: number; sources: string[] } & (
  { status: 'Completed'; text: string } | { status: 'NeedsApproval'; call: ToolCall } | { status: 'Failed'; error: string; limit?:'model'; providerError?: ProviderError });
export const defaultToolLimits = Object.freeze({maxModelCalls:4,maxToolCalls:DEFAULT_MAX_TOOL_CALLS});
export async function runToolLoop(session: ToolSession, limits:{maxModelCalls:number;maxToolCalls:number} = defaultToolLimits, signal?: AbortSignal, allowedTools?: readonly string[], dispatch:(call:ToolCall)=>ToolResult|Promise<ToolResult>=executeTool): Promise<LoopResult> {
  let modelTurns = 0;
  // The same tool with the same arguments again is a loop: after a success it returns the same answer, after repeated failures it will not change.
  const made = new Map<string, { count: number; succeeded: boolean }>();
  const tools: ToolResult[] = [], events: LoopEvent[] = [], sources: string[] = [];
  let hostedSearches = 0;
  const base = () => ({ modelTurns, tools, events, hostedSearches, sources });
  try {
    if (!Number.isInteger(limits.maxModelCalls) || limits.maxModelCalls < 1 || limits.maxModelCalls > 10 ||
        !Number.isInteger(limits.maxToolCalls) || limits.maxToolCalls < 0 || limits.maxToolCalls > 20)
      throw new AgentError('실행 한도 설정이 잘못되었습니다.');
    let results: ToolResult[] = [];
    while (modelTurns < limits.maxModelCalls) {
      if (signal?.aborted) throw new AgentError("사용자가 실행을 취소했습니다.");
      modelTurns++;
      events.push({ kind: 'ModelTurn', step: modelTurns });
      const turn = await session.next(results);
      if (signal?.aborted) throw new AgentError("사용자가 실행을 취소했습니다.");
      hostedSearches += turn.hostedSearches ?? 0;
      for (const url of turn.sources ?? []) if (!sources.includes(url) && sources.length < 50) sources.push(url);
      if (!turn.calls.length) {
        if (!turn.text.trim()) throw new AgentError('최종 답변이 비어 있습니다.');
        return { ...base(), status: 'Completed', text: turn.text };
      }
      // 마지막 호출에서 도구를 실행하면 그 결과를 모델에 돌려줄 수 없으므로 실행 전에 중단합니다.
      if (modelTurns >= limits.maxModelCalls) return {...base(),status:'Failed',limit:'model',error:'모델 호출 한도에 도달했습니다.'};
      if (turn.calls.some(c => !c.id || !c.name) || new Set(turn.calls.map(c => c.id)).size !== turn.calls.length)
        throw new AgentError('도구 호출 식별자가 잘못되었습니다.');
      // A batch larger than what is left runs up to the budget; the rest come back LIMIT_REACHED so the model answers with
      // what it has (live finding: one turn asked for a search per item and the whole step failed). Asking again once the
      // budget is gone ends the step as before.
      const room = limits.maxToolCalls - tools.length;
      if (room <= 0) throw new AgentError('도구 호출 한도에 도달했습니다.');
      const run = turn.calls.slice(0, room), over = turn.calls.slice(room);
      for (const call of run) {
        const seen = made.get(`${call.name}:${canonical(call.args)}`);
        if (seen && (seen.succeeded || seen.count >= 2)) throw new AgentError(`같은 도구 호출(${call.name})이 같은 인자로 반복되어 중단했습니다.`);
      }
      const ran: ToolResult[] = [];
      for (const call of run) {
        signal?.throwIfAborted();
        ran.push(allowedTools && !allowedTools.includes(call.name)
          ? {id:call.id,name:call.name,ok:false,code:'TOOL_NOT_ALLOWED'} : await dispatch(call));
      }
      for (const [i, call] of run.entries()) {
        const key = `${call.name}:${canonical(call.args)}`, prev = made.get(key);
        made.set(key, { count: (prev?.count ?? 0) + 1, succeeded: (prev?.succeeded ?? false) || ran[i]!.ok });
      }
      tools.push(...ran);
      for (const r of ran) events.push({ kind: 'ToolCompleted', step: modelTurns, ok: r.ok });
      results = [...ran, ...over.map(c => ({ id: c.id, name: c.name, ok: false as const, code: 'LIMIT_REACHED' as const }))];
    }
    throw new AgentError('모델 호출 한도에 도달했습니다.');
  } catch (e) {
    if (e instanceof ApprovalRequired) return { ...base(), status: 'NeedsApproval', call: e.call };
    return { ...base(), status: 'Failed', error: e instanceof AgentError ? e.message : '도구 실행 과정에서 내부 오류가 발생했습니다.',
      ...(e instanceof ProviderError && { providerError: e }) };
  }
}

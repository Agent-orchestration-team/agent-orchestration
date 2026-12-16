import type { AgentStepRecord, LimitKind } from './agent.js';

/**
 * A change the agent suggests for the workflow. The agent never edits the workflow itself (scope document §11):
 * a proposal goes back to the Runtime, which validates it and asks the user before anything changes.
 */
export interface WorkflowChangeProposal {
  kind: 'allow_partial_input' | 'add_tool' | 'simplify_step' | 'split_step' | 'raise_limit' | 'change_input';
  stepId?: string;
  /** Why the agent suggests it, in plain words. */
  reason: string;
  /** What to change, in plain words. */
  suggestion: string;
  /** Always true: nothing is applied until the user approves and the change passes validation. */
  requiresApproval: true;
}

const P = (p: Omit<WorkflowChangeProposal, 'requiresApproval'>): WorkflowChangeProposal => ({ ...p, requiresApproval: true });

/** Deterministic suggestions from how the run ended. Nothing here calls a model. */
export function proposeChanges(records: readonly AgentStepRecord[], limit?: { kind: LimitKind }, partialAllowed: ReadonlySet<string> = new Set()): WorkflowChangeProposal[] {
  const out: WorkflowChangeProposal[] = [];
  const byId = new Map(records.map(r => [r.id, r] as const));
  for (const r of records) {
    const codes = new Set([r.errorCode, ...(r.issues ?? []).map(i => i.code), ...r.attemptLog.map(a => a.errorCode)].filter(Boolean) as string[]);
    if (r.status === 'Failed' || r.status === 'Attention') {
      if (r.warnings?.some(w => w.includes('반복'))) out.push(P({ kind: 'simplify_step', stepId: r.id,
        reason: '같은 문제가 보완 뒤에도 반복됐습니다.', suggestion: '이 단계의 지시나 출력 정의를 단순하게 바꾸거나 자료를 보강하세요.' }));
      if (codes.has('INVALID_OUTPUT') || codes.has('INVALID_CITATION')) out.push(P({ kind: 'simplify_step', stepId: r.id,
        reason: '출력 형식이나 인용이 반복해서 맞지 않았습니다.', suggestion: '출력 포트 수를 줄이거나 인용 요구를 완화하세요.' }));
      if (codes.has('CONTEXT_LIMIT') || codes.has('CONTEXT_BUDGET')) out.push(P({ kind: 'split_step', stepId: r.id,
        reason: '자료가 모델 입력 한도에 들어가지 않았습니다.', suggestion: '이 단계를 자료 묶음별 단계로 나누고 마지막에 합치세요.' }));
      if (codes.has('NO_EVIDENCE_REPORT')) {
        // Without a tool this means either the material lacked the facts or there was no way to look them up. The agent cannot tell which.
        out.push(P({ kind: 'change_input', stepId: r.id,
          reason: '근거를 확인하지 못한 채 끝났습니다. 입력 자료에 필요한 정보(예: 가격)가 없었을 수 있습니다.', suggestion: '필요한 정보가 든 자료를 입력으로 주세요.' }));
        out.push(P({ kind: 'add_tool', stepId: r.id,
          reason: '조회할 수단이 없었을 수도 있습니다.', suggestion: '외부 조회가 허용된 환경이면 호스트가 허용한 검색 도구를 이 단계에 연결하세요.' }));
      } else if (codes.has('TOOL_UNAVAILABLE')) out.push(P({ kind: 'add_tool', stepId: r.id,
        reason: '조사에 필요한 도구를 쓸 수 없었습니다.', suggestion: '호스트가 허용한 검색 도구를 이 단계에 연결하거나, 조사할 자료를 입력으로 제공하세요.' }));
      if (codes.has('MISSING_INPUT') || codes.has('INVALID_INPUT')) out.push(P({ kind: 'change_input', stepId: r.id,
        reason: '앞 단계 출력과 이 단계 입력 연결이 맞지 않습니다.', suggestion: '입력 연결을 앞 단계의 선언된 출력 포트로 고치세요.' }));
    }
    if (r.status === 'Failed') {
      const readers = records.filter(x => x.dependsOn.includes(r.id) && x.skippedBecause === r.id && !partialAllowed.has(x.id));
      for (const x of readers) if (x.dependsOn.some(d => byId.get(d)?.status === 'Completed')) out.push(P({ kind: 'allow_partial_input', stepId: x.id,
        reason: `${r.id} 실패로 건너뛰었지만 다른 앞 단계 결과는 확보했습니다.`, suggestion: `${x.id}에 부분 입력을 허용하면 확보한 결과로 계속할 수 있습니다(--partial-input ${x.id}). 없는 자료는 추정하지 않습니다.` }));
    }
  }
  if (limit) out.push(P({ kind: 'raise_limit', reason: `한도에 도달했습니다(${limit.kind}).`, suggestion: '한도를 올리거나 단계를 줄인 뒤 이어서 실행하세요.' }));
  const seen = new Set<string>();
  return out.filter(p => { const k = `${p.kind}:${p.stepId ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

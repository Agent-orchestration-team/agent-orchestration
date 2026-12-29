import { DraftResponseSchema, GeneratedDraftSchema, hitlPolicy, type DraftResponse, type GeneratorRequest, type WorkflowNode } from './schema.js';
export interface Issue { code: string; node_id: string | null; path: string; message: string }
export interface Validation { passed: boolean; scope: 'structural_and_explicit_policies'; errors: Issue[]; warnings: Issue[] }
export const MAX_APPROVAL_POINTS = 3;
/** `schema` is the plan schema; generation passes GeneratedDraftSchema so a model reply carrying the approval mark is rejected. */
export function validateDraft(value: unknown, request: GeneratorRequest, schema: typeof DraftResponseSchema | typeof GeneratedDraftSchema = DraftResponseSchema): { response: DraftResponse | null; validation: Validation } {
  const errors: Issue[] = [], warnings: Issue[] = [];
  const issue = (code: string, message: string, node_id: string | null = null, path = '') => errors.push({ code, message, node_id, path });
  const warn = (code: string, message: string, node_id: string | null = null) => warnings.push({ code, message, node_id, path: '' });
  // A generated draft is a plan without the optional mark, so it reads as DraftResponse.
  const result = (schema as typeof DraftResponseSchema).safeParse(value);
  const done = (response: DraftResponse | null) => ({ response, validation: { passed: errors.length === 0, scope: 'structural_and_explicit_policies' as const, errors, warnings } });
  if (!result.success) {
    for (const e of result.error.issues) issue('SCHEMA_INVALID', e.message, null, e.path.join('.'));
    return done(null);
  }
  const r = result.data;
  for (const req of request.confirmed_requirements) if (!r.intent.requirements.includes(req)) issue('REQUIREMENT_DROPPED', `확정 조건을 그대로 보존해야 합니다: ${req}`);
  if (r.status === 'needs_clarification') {
    if (r.workflow !== null || !r.questions.length) issue('STATUS_INCONSISTENT', '질문 응답은 workflow=null, 질문 1~3개여야 합니다.');
    return done(r);
  }
  if (!r.workflow || r.questions.length || !r.intent.goal.trim() || !r.intent.deliverable.trim()) {
    issue('STATUS_INCONSISTENT', 'draft는 목적·산출물·Workflow가 필요하고 questions는 빈 배열이어야 합니다.'); return done(r);
  }
  const { nodes, edges } = r.workflow;
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (byId.size !== nodes.length) issue('DUPLICATE_NODE', 'Node ID가 중복되었습니다.');
  const inputs = nodes.filter(n => n.type === 'input'), outputs = nodes.filter(n => n.type === 'output');
  if (inputs.length !== 1 || outputs.length !== 1) issue('BOUNDARY_COUNT', `input ${inputs.length}개, output ${outputs.length}개입니다. 각각 1개의 독립 노드를 선언하고 검토 작업의 출력을 output에 연결하세요.`, null, 'workflow.nodes');
  if (request.execution_input_mode === 'request' && !inputs[0]?.output_ports.some(p => p.name === 'user_request' && p.type === 'text' && p.required)) issue('REQUEST_INPUT_MISSING', '자연어 실행 모드는 필수 text 입력 user_request가 필요합니다.');
  const graph = new Map(nodes.map(n => [n.id, new Set<string>()]));
  const incoming = new Map<string, number>();
  const connected = new Map<string, number>();
  const edgeKeys = new Set<string>();
  for (const [index, n] of nodes.entries()) {
    const nodePath = `workflow.nodes.${index}`;
    incoming.set(n.id, 0);
    if (n.type === 'work_step' && !n.task) issue('MISSING_TASK', '작업 Node에 task가 필요합니다.', n.id);
    if (n.type !== 'work_step' && n.task !== null) issue('UNEXPECTED_TASK', 'Input/Output의 task는 null이어야 합니다. 최종 검토는 별도 work_step에 두고 그 뒤에 task=null인 output을 연결하세요.', n.id, nodePath + '.task');
    if (n.type === 'input' && (n.input_ports.length || !n.output_ports.length)) issue('INPUT_PORTS', 'Input은 입력 포트 없이 출력 포트를 가져야 합니다.', n.id);
    if (n.type === 'output' && (n.output_ports.length || !n.input_ports.some(p => p.required))) issue('OUTPUT_PORTS', 'Output은 필수 입력 포트가 필요하며 출력 포트는 없습니다.', n.id);
    if (n.type === 'work_step' && (!n.input_ports.some(p => p.required) || !n.output_ports.length)) issue('WORK_PORTS', '작업은 필수 입력과 출력 포트가 필요합니다.', n.id);
    for (const ports of [n.input_ports, n.output_ports]) {
      if (new Set(ports.map(p => p.name)).size !== ports.length) issue('DUPLICATE_PORT', '같은 방향의 Port 이름이 중복되었습니다.', n.id);
      for (const p of ports) {
        if (new Set(p.fields.map(f => f.name)).size !== p.fields.length) issue('DUPLICATE_FIELD', 'Port 내부 필드가 중복되었습니다.', n.id);
        if ((p.type === 'object' || p.type === 'table') !== (p.fields.length > 0)) issue('PORT_FIELDS', 'object/table은 내부 필드가 필요하고 text/file_ref는 fields=[]여야 합니다.', n.id);
      }
    }
    const task = n.task;
    if (!task) continue;
    for (const [i, pre] of task.prerequisites.entries()) {
      const path = `${nodePath}.task.prerequisites.${i}.input_port`;
      if (pre.kind === 'input') {
        const allowed = inputs[0]?.output_ports.filter(port => port.required).map(port => port.name) ?? [];
        if (pre.input_port && allowed.includes(pre.input_port)) continue;
        const upstream = edges.find(edge => edge.target_node === n.id && edge.target_port === pre.input_port
          && byId.get(edge.source_node)?.type === 'work_step');
        const hint = upstream
          ? `${upstream.source_node}.${upstream.source_port}에서 오는 중간 결과입니다. 해당 edge와 입력 포트를 유지하고 중복 prerequisite 항목을 제거하세요.`
          : '실제 외부 자료는 최상위 Input의 필수 출력 포트로 선언하고 연결하세요.';
        issue('INVALID_PREREQUISITE', `허용되는 Input 포트: ${allowed.join(', ') || '(없음)'}. ${hint}`, n.id, path);
      } else if (pre.input_port !== null) issue('INVALID_PREREQUISITE', 'human/tool 선행 조건의 input_port는 null이어야 합니다.', n.id, path);
    }
    for (const ref of task.requirement_refs) if (!r.intent.requirements.includes(ref)) issue('UNKNOWN_REQUIREMENT', 'requirement_refs는 intent.requirements의 원문을 참조해야 합니다.', n.id);
    for (const tool of task.required_tools) {
      const registered = request.tools.find(t => t.id === tool);
      if (!registered) issue('UNKNOWN_TOOL', `등록되지 않은 도구: ${tool}`, n.id);
      else if (!request.policies.allow_external_search && registered.capabilities.includes('web_search')) issue('EXTERNAL_SEARCH_FORBIDDEN', '외부 검색 금지 정책을 위반합니다.', n.id);
    }
    if (task.missing_capabilities.length) warn('MISSING_CAPABILITY', '실행 전에 필요한 능력이나 자료 확보 방법을 확인해야 합니다.', n.id);
    const why = task.rationale;
    if (why.kind === 'model_proposal') {
      if (why.reference_id !== null || why.location !== null) issue('FABRICATED_REFERENCE', '모델 제안은 Reference ID와 위치를 null로 설정합니다.', n.id);
    } else if (!request.guidance.some(g => g.id === why.reference_id && g.location === why.location)) issue('UNKNOWN_REFERENCE', request.guidance.length ? '제공된 Reference의 ID와 위치만 참조할 수 있습니다.' : 'guidance가 비어 있습니다. rationale.kind=model_proposal, reference_id=null, location=null로 설계 근거를 설명하세요.', n.id, nodePath + '.task.rationale');
  }
  for (const [i, e] of edges.entries()) {
    const source = byId.get(e.source_node), target = byId.get(e.target_node);
    const a = source?.output_ports.find(p => p.name === e.source_port), b = target?.input_ports.find(p => p.name === e.target_port);
    const key = JSON.stringify(e);
    if (edgeKeys.has(key)) issue('DUPLICATE_EDGE', '중복 연결입니다.', null, `workflow.edges.${i}`);
    edgeKeys.add(key);
    if (!source || !target || !a || !b) { issue('INVALID_REFERENCE', `연결 ${e.source_node}.${e.source_port} → ${e.target_node}.${e.target_port}의 양 끝을 nodes와 대조하세요. 누락된 Node 또는 Port가 있습니다.`, null, `workflow.edges.${i}`); continue; }
    const inputKey = `${target.id}.${b.name}`;
    connected.set(inputKey, (connected.get(inputKey) ?? 0) + 1);
    if (!graph.get(source.id)!.has(target.id)) { graph.get(source.id)!.add(target.id); incoming.set(target.id, incoming.get(target.id)! + 1); }
    if (a.type !== b.type) issue('PORT_TYPE_MISMATCH', 'Port 타입이 호환되지 않습니다.', target.id);
    if (b.required && !a.required) issue('OPTIONAL_SOURCE', '필수 입력에는 항상 제공되는 출력이 필요합니다.', target.id);
    for (const field of b.fields) {
      const provided = a.fields.find(f => f.name === field.name);
      if (field.required && (!provided || !provided.required)) issue('MISSING_REQUIRED_FIELD', `필수 내부 필드가 없습니다: ${field.name}`, target.id);
      if (provided && provided.type !== field.type) issue('FIELD_TYPE_MISMATCH', `내부 필드 타입 불일치: ${field.name}`, target.id);
    }
  }
  for (const n of nodes) for (const p of n.input_ports) {
    const count = connected.get(`${n.id}.${p.name}`) ?? 0;
    if (p.required && count === 0) issue('UNCONNECTED_INPUT', `필수 입력이 연결되지 않았습니다: ${p.name}`, n.id);
    if (count > 1) issue('MULTIPLE_INPUT_SOURCES', '입력 Port에는 하나의 출처만 연결할 수 있습니다.', n.id);
  }
  // Kahn topological order; only used to detect cycles. Parallel branches (several ready nodes) are allowed.
  const ready = nodes.filter(n => incoming.get(n.id) === 0).map(n => n.id), order: string[] = [];
  while (ready.length) {
    const current = ready.shift()!; order.push(current);
    for (const next of graph.get(current) ?? []) {
      incoming.set(next, incoming.get(next)! - 1);
      if (incoming.get(next) === 0) ready.push(next);
    }
  }
  if (order.length !== nodes.length) issue('CYCLE', '순환 연결은 v0.1에서 지원하지 않습니다.');
  const reverse = new Map(nodes.map(n => [n.id, new Set<string>()]));
  for (const [from, targets] of graph) for (const to of targets) reverse.get(to)?.add(from);
  const reach = (start: string | undefined, links: Map<string, Set<string>>) => {
    const seen = new Set<string>(), stack = start && links.has(start) ? [start] : [];
    while (stack.length) { const id = stack.pop()!; if (seen.has(id)) continue; seen.add(id); stack.push(...(links.get(id) ?? [])); }
    return seen;
  };
  const fromInput = reach(inputs[0]?.id, graph);
  const workSteps = nodes.filter(n => n.type === 'work_step');
  if (outputs[0] && !fromInput.has(outputs[0].id)) issue('BOUNDARY_ORDER', '그래프는 Input에서 시작하여 Output으로 끝나야 합니다. Input에서 Output까지 연결이 이어지는지 확인하세요.');
  for (const n of workSteps) if (!fromInput.has(n.id)) issue('UNREACHABLE_NODE', 'Input에서 닿지 않는 작업입니다. 필요한 입력을 Input 또는 앞 작업의 출력에 연결하거나 작업을 제거하세요.', n.id);
  const reviews = workSteps.filter(n => n.task?.kind === 'final_review');
  if (reviews.length !== 1) issue('MISSING_FINAL_REVIEW', '최종 검토 작업이 정확히 1개 필요합니다.');
  else {
    const review = reviews[0]!;
    // Preserve every original input, without guessing material semantics from Korean text or IDs.
    for (const input of inputs) for (const source of input.output_ports) {
      const direct = edges.some(e => e.source_node === input.id && e.source_port === source.name
        && e.target_node === review.id && review.input_ports.some(p => p.name === e.target_port
          && p.type === source.type && (!source.required || p.required)
          && JSON.stringify(p.fields) === JSON.stringify(source.fields)));
      if (!direct) issue('REVIEW_ORIGINAL_INPUT_MISSING',
        `최종 검토에 원본 ${input.id}.${source.name}을 별도 입력 포트로 직접 연결하세요. 타입·내부 필드와 필수 여부를 유지하고, 요약으로 대체하지 마세요.`, review.id);
    }
    // The review is the single last work step: every other work step feeds it, and it feeds only the Output.
    const reviewed = reach(review.id, reverse);
    for (const n of workSteps) if (n.id !== review.id && !reviewed.has(n.id))
      issue('NOT_REVIEWED', '결과가 최종 검토에 닿지 않는 작업입니다. 모든 작업 갈래는 최종 검토로 이어져야 합니다. 끝 작업의 결과를 최종 검토의 필수 입력으로 연결하거나 작업을 제거하세요.', n.id);
    const afterReview = [...(graph.get(review.id) ?? [])];
    if (!afterReview.length || afterReview.some(id => id !== outputs[0]?.id)) issue('REVIEW_NOT_LAST', '최종 검토가 마지막 작업이어야 합니다. 검토 출력은 Output에만 연결하세요.', review.id);
    // End work steps: no work step other than the review consumes them. The review must take each one directly.
    for (const n of workSteps) {
      if (n.id === review.id || ![...(graph.get(n.id) ?? [])].every(id => id === review.id)) continue;
      if (!(graph.get(n.id)?.size)) continue; // reported as NOT_REVIEWED
      if (!edges.some(e => e.source_node === n.id && e.target_node === review.id && review.input_ports.some(p => p.name === e.target_port && p.required)))
        issue('REVIEW_RESULT_MISSING', `최종 검토는 끝 작업(검토 말고 다른 작업이 받지 않는 작업)의 결과를 모두 별도 필수 입력으로 받아야 합니다. 빠진 끝 작업: ${n.id}`, review.id);
    }
    if (edges.some(e => e.target_node === outputs[0]?.id && e.source_node !== review.id)) issue('REVIEW_BYPASS', '최종 산출물은 검토 단계의 출력만 전달해야 합니다.');
    for (const req of r.intent.requirements) if (!review.task!.requirement_refs.includes(req)) issue('REVIEW_REQUIREMENT_GAP', `최종 검토 조건 누락: ${req}`, review.id);
  }
  // Partial input only means something where several work-step branches meet. The final review follows the same rule:
  // in a sequential plan it has one work-step predecessor and cannot take the mark.
  const kinds = new Map(nodes.map(n => [n.id, n.type]));
  for (const n of workSteps) if (n.task?.partial_input) {
    const branches = new Set(edges.filter(e => e.target_node === n.id && kinds.get(e.source_node) === 'work_step').map(e => e.source_node));
    if (branches.size < 2) issue('PARTIAL_INPUT_NOT_FAN_IN', `일부 입력 허용(partial_input)은 앞 작업 단계가 둘 이상인 단계에만 둘 수 있습니다. 이 단계의 앞 작업 단계: ${branches.size}개. partial_input을 false로 두세요.`, n.id);
  }
  // Approval points (KAN-63): a mark on work steps only (Input/Output tasks are null, see UNEXPECTED_TASK), at most three.
  // A reason belongs to a step that asks; on a step that does not ask it is rejected rather than kept unused.
  const asking = workSteps.filter(n => hitlPolicy(n.task) === 'before_run');
  if (asking.length > MAX_APPROVAL_POINTS) issue('APPROVAL_POINT_LIMIT', `실행 전 확인(hitl_policy: before_run)은 한 계획에 ${MAX_APPROVAL_POINTS}개까지 둘 수 있습니다. 지금 ${asking.length}개입니다.`, null, 'workflow.nodes');
  for (const [index, n] of nodes.entries()) if (n.task?.hitl_reason !== undefined && hitlPolicy(n.task) !== 'before_run')
    issue('APPROVAL_REASON_WITHOUT_POINT', '확인 이유(hitl_reason)는 hitl_policy가 before_run인 단계에만 둘 수 있습니다.', n.id, `workflow.nodes.${index}.task.hitl_reason`);
  for (const req of r.intent.requirements) if (!nodes.some(n => n.task?.kind === 'work' && n.task.requirement_refs.includes(req))) issue('REQUIREMENT_NOT_MAPPED', `작업에 연결되지 않은 조건: ${req}`);
  warn('SEMANTIC_REVIEW_REQUIRED', '구조·명시 정책 검사만 통과한 초안입니다. 자연어 조건의 추출 완전성, 실제 절차 적절성, 출처 적용의 타당성은 사용자 검토가 필요합니다.');
  return done(r);
}

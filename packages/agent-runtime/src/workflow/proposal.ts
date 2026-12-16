import { findGuidance, TOOL_NAMES, type ToolName } from 'agent-ai-execution';
import { DraftResponseSchema, type DraftResponse } from '../generator/schema.js';
import { AgentError } from '../types.js';
import { WorkflowSchema, type Workflow } from './schema.js';

type Draft = NonNullable<DraftResponse['workflow']>;
type Node = Draft['nodes'][number];
type Port = Node['output_ports'][number];

export interface ConversionOptions {
  /** Workflow ID for the Runtime definition. Default: 'proposal'. */
  id?: string;
  provider: 'openai' | 'gemini' | 'claude';
  model?: string;
  /** Input-node port that receives the run goal. Default: the first port of the first input node. */
  goalPort?: string;
  /** Values for the other input-node ports, sent as fixed text inputs to the steps that read them. */
  values?: Record<string, string>;
}
export interface ConversionResult {
  workflow: Workflow;
  /** Topological levels. Steps in one level do not depend on each other and could run in parallel. */
  levels: string[][];
  /** Input port that receives the run goal at execution time, or null when every input port has a fixed value. */
  goalPort: string | null;
  /** Where each output-node port is read from in the converted run. */
  outputs: { node: string; port: string; stepId: string; outputPort: string }[];
}

/** Read a generator record ({outcome:'draft', request, response}) or a bare response. */
export function draftOf(saved: unknown): DraftResponse {
  const record = saved !== null && typeof saved === 'object' && 'outcome' in saved && 'response' in saved;
  const parsed = DraftResponseSchema.safeParse(record ? (saved as { response: unknown }).response : saved);
  if (!parsed.success) throw new AgentError('Workflow 초안 형식이 아닙니다. 생성기 기록 또는 응답 JSON을 지정하세요.');
  if (parsed.data.status !== 'draft' || !parsed.data.workflow) throw new AgentError('질문 상태의 초안은 변환할 수 없습니다. 질문에 답한 뒤 다시 생성하세요.');
  return parsed.data;
}

/** Kahn's algorithm over work steps. Ties keep the order in which the generator listed the nodes. */
function levelsOf(nodes: Node[], edges: Draft['edges']): string[][] {
  const steps = nodes.filter(n => n.type === 'work_step').map(n => n.id);
  const deps = new Map(steps.map(id => [id, new Set<string>()]));
  for (const e of edges) if (deps.has(e.target_node) && deps.has(e.source_node)) deps.get(e.target_node)!.add(e.source_node);
  const levels: string[][] = [], done = new Set<string>();
  while (done.size < steps.length) {
    const ready = steps.filter(id => !done.has(id) && [...deps.get(id)!].every(d => done.has(d)));
    if (!ready.length) throw new AgentError('Workflow에 순환 의존성이 있어 실행 순서를 정할 수 없습니다.');
    levels.push(ready); ready.forEach(id => done.add(id));
  }
  return levels;
}

function outputPort(node: Node, port: Port): NonNullable<Workflow['steps'][number]['workStep']>['outputs'][number] {
  if (port.type === 'file_ref') throw new AgentError(`${node.id}.${port.name}: 파일 출력은 아직 Runtime에서 지원하지 않습니다.`);
  // A table is written as Markdown text. An object becomes structured data when its fields are declared.
  if (port.type === 'url') return { name: port.name, type: 'url' };
  if (port.type === 'object' && port.fields.length) return { name: port.name, type: 'structured', fields: port.fields.map(f => ({ name: f.name, type: f.type })) };
  return { name: port.name, type: 'text' };
}

const TYPE_NAMES: Record<string, string> = { text: '텍스트', number: '숫자', boolean: '참/거짓' };
function columnsOf(port: Port): string {
  return port.fields.map(f => `${f.name}(${TYPE_NAMES[f.type] ?? f.type}${f.required ? '' : ', 선택'})`).join(', ');
}

/**
 * A plan is written before the run, so its assumptions can say the source material "has not been attached yet" or "is given at
 * run time". Once the run has the material, that sentence is false and a step may act on it (for example by warning that the
 * original text was not checked). Only the offending sentence goes; the rest of the assumption stays.
 */
const MATERIAL_NOT_YET = /(아직|현재)\s*(첨부|제공|입력|준비)되지\s*않|실행\s*(시|할\s*때)\s*(제공|첨부|입력)|실행\s*시점에\s*(제공|첨부)/u;
export function currentAssumptions(assumptions: readonly string[], materialGiven: boolean): string[] {
  if (!materialGiven) return [...assumptions];
  return assumptions.flatMap(text => {
    const kept = text.split(/(?<=[.!?。])\s+/u).filter(sentence => !MATERIAL_NOT_YET.test(sentence));
    return kept.length ? [kept.join(' ')] : [];
  });
}

/**
 * Each Runtime step sees only its own prompt and inputs. The proposal-wide goal and assumptions are repeated here
 * so a later step does not lose a convention decided earlier (e.g. which way a score runs).
 */
function promptOf(node: Node, intent: DraftResponse['intent']): string {
  const task = node.task!;
  const refs = new Set(task.requirement_refs);
  const others = intent.requirements.filter(r => !refs.has(r));
  const lines = [
    `목적: ${task.purpose}`, `지시: ${task.instructions}`,
    `완료 기준:\n${task.completion_criteria.map(c => '- ' + c).join('\n')}`,
    ...(task.requirement_refs.length ? [`반영할 사용자 조건:\n${task.requirement_refs.map(r => '- ' + r).join('\n')}`] : []),
    `작업 전체 목표: ${intent.goal}`,
    ...(intent.assumptions.length ? [`작업 전체에 적용되는 가정 (앞 단계도 이 가정으로 작성됐습니다. 따르고, 결과와 맞지 않으면 그 사실을 적으세요):\n${intent.assumptions.map(a => '- ' + a).join('\n')}`] : []),
    ...(others.length ? [`이 단계가 직접 다루지 않는 다른 사용자 조건 (어기지 마세요):\n${others.map(r => '- ' + r).join('\n')}`] : []),
    ...node.input_ports.filter(p => p.type === 'table' && p.fields.length).map(p => `입력 ${p.name}는 열이 ${columnsOf(p)}인 Markdown 표입니다.`),
    ...node.output_ports.filter(p => p.type === 'table').map(p => p.fields.length
      ? `${p.name}는 Markdown 표로 작성하세요. 열은 이 순서와 이름 그대로 쓰세요: ${columnsOf(p)}. 한 행은 한 대상(항목)을 나타냅니다. 같은 대상을 여러 행으로 나누지 말고, 서로 다른 대상을 한 행으로 합치지도 마세요(첫 열 ${p.fields[0]!.name} 값이 이름·ID처럼 대상마다 다르면 값 하나당 한 행입니다). 한 대상의 값이 여러 개면 한 칸에 쉼표로 나열하세요. 숫자 열은 숫자로 쓰되, 근거가 없어 정할 수 없는 칸만 빈칸 대신 '자료 부족'으로 쓰고 표 아래에 이유를 적으세요.`
      : `${p.name}는 Markdown 표로 작성하세요.`),
  ];
  const text = lines.join('\n\n');
  if (text.length > 6000) throw new AgentError(`${node.id}: 작업 지시가 6,000자를 넘습니다.`);
  return text;
}

function guidanceOf(node: Node) {
  const why = node.task!.rationale;
  if (why.kind === 'model_proposal' || !why.reference_id || !why.location) return undefined;
  const at = why.reference_id.lastIndexOf('@');
  if (at < 1) return undefined;
  const selection = { id: why.reference_id.slice(0, at), version: why.reference_id.slice(at + 1) };
  // A user-supplied reference is passed as an input by the generator. Only registered patterns become step guidance.
  return findGuidance(selection)?.stages.some(s => s.location === why.location) ? { ...selection, stage: why.location } : undefined;
}

/**
 * WorkflowProposal (generator nodes/edges) → Runtime Workflow (steps with port bindings).
 * Steps are placed in topological order, so every binding points to an earlier step, and the Runtime's sequential
 * compiler runs a valid DAG, including fan-out and fan-in. `levels` tells a parallel scheduler what can run together.
 */
export function proposalToWorkflow(saved: unknown, options: ConversionOptions): ConversionResult {
  const draft = draftOf(saved), wf = draft.workflow!;
  const byId = new Map(wf.nodes.map(n => [n.id, n]));
  const inputNodes = wf.nodes.filter(n => n.type === 'input');
  // A port given in `values` always uses that value. The goal goes to the first remaining input port, or nowhere when every port has a value.
  const given = (name: string) => options.values?.[name] !== undefined;
  if (options.goalPort !== undefined && given(options.goalPort))
    throw new AgentError(`${options.goalPort}에 목표와 값을 동시에 지정했습니다. goalPort나 values 중 하나만 쓰세요.`);
  const goalPort = options.goalPort ?? inputNodes.flatMap(n => n.output_ports).find(p => !given(p.name))?.name;
  if (options.goalPort !== undefined && !inputNodes.some(n => n.output_ports.some(p => p.name === options.goalPort)))
    throw new AgentError('목표를 받을 입력 포트를 찾을 수 없습니다. goalPort를 확인하세요.');
  const runIntent = { ...draft.intent, assumptions: currentAssumptions(draft.intent.assumptions, Object.keys(options.values ?? {}).length > 0) };
  const levels = levelsOf(wf.nodes, wf.edges);
  const order = levels.flat();
  if (order.length > 10) throw new AgentError(`작업 단계가 ${order.length}개입니다. Runtime은 최대 10개까지 실행합니다.`);
  const missing = new Set<string>();

  const steps = order.map(id => {
    const node = byId.get(id)!, task = node.task!;
    const tools = task.required_tools.map(t => {
      if (!(TOOL_NAMES as readonly string[]).includes(t)) throw new AgentError(`${id}: 등록되지 않은 도구 ${t}는 실행할 수 없습니다.`);
      return t as ToolName;
    });
    const bindings: { port: string; from: 'goal' }[] | { port: string; from: 'step'; stepId: string; outputPort: string }[] = [];
    const fixed: { port: string; type: 'text'; source: { node: string; port: string }; value: string }[] = [];
    for (const port of node.input_ports) {
      const edge = wf.edges.find(e => e.target_node === id && e.target_port === port.name);
      if (!edge) { if (port.required) throw new AgentError(`${id}.${port.name}: 연결되지 않은 필수 입력입니다.`); continue; }
      const from = byId.get(edge.source_node);
      if (!from) throw new AgentError(`${id}.${port.name}: 연결된 노드 ${edge.source_node}가 없습니다.`);
      if (from.type === 'input') {
        if (given(edge.source_port))
          fixed.push({ port: port.name, type: 'text', source: { node: from.id, port: edge.source_port }, value: options.values![edge.source_port]! });
        else if (edge.source_port === options.goalPort) (bindings as { port: string; from: 'goal' }[]).push({ port: port.name, from: 'goal' });
        // Optional context the user left out: the step runs without it, and the goal sentence is not put in its place.
        else if (!port.required && from.output_ports.find(p => p.name === edge.source_port)?.required === false) continue;
        else if (edge.source_port === goalPort) (bindings as { port: string; from: 'goal' }[]).push({ port: port.name, from: 'goal' });
        else missing.add(edge.source_port);
      } else if (from.type === 'work_step') {
        (bindings as { port: string; from: 'step'; stepId: string; outputPort: string }[])
          .push({ port: port.name, from: 'step', stepId: from.id, outputPort: edge.source_port });
      } else throw new AgentError(`${id}.${port.name}: 출력 노드를 입력으로 쓸 수 없습니다.`);
    }
    const guidance = guidanceOf(node);
    return {
      id, provider: options.provider, ...(task.kind === 'final_review' && { agent: 'reviewer' as const }),
      workStep: {
        prompt: promptOf(node, runIntent), ...(options.model && { model: options.model }), ...(guidance && { guidance }),
        ...(tools.length && { execution: 'Agent' as const }), tools, inputs: fixed, bindings,
        outputs: node.output_ports.map(p => outputPort(node, p)),
      },
    };
  });
  if (missing.size) throw new AgentError(`입력 값이 필요합니다: ${[...missing].join(', ')}. values에 지정하세요.`);

  const outputs = wf.nodes.filter(n => n.type === 'output').flatMap(n => n.input_ports.flatMap(p => {
    const edge = wf.edges.find(e => e.target_node === n.id && e.target_port === p.name);
    return edge && byId.get(edge.source_node)?.type === 'work_step' ? [{ node: n.id, port: p.name, stepId: edge.source_node, outputPort: edge.source_port }] : [];
  }));
  const parsed = WorkflowSchema.safeParse({ schemaVersion: 1, id: options.id ?? 'proposal', name: wf.name.slice(0, 100), steps });
  if (!parsed.success) throw new AgentError('변환한 Workflow가 Runtime 계약을 통과하지 못했습니다: ' +
    parsed.error.issues.slice(0, 3).map(i => i.path.join('.') + ' ' + i.message).join('; '));
  return { workflow: parsed.data, levels, outputs, goalPort: goalPort ?? null };
}

/** What the generator is told about the materials the user supplies for this run: a file or a typed value. The content itself is not sent. */
export function materialDeclarations(items: readonly { port: string; name: string; length: number; kind: 'file' | 'value' }[]) {
  // The generator's material id must be a lowercase ASCII identifier. The user's input name (Korean, say) stays in the description.
  const valid = /^[a-z][a-z0-9_-]{0,63}$/, used = new Set<string>();
  return items.map((f, i) => {
    let id = valid.test(f.port) ? f.port : `material_${i + 1}`;
    while (used.has(id)) id = `${id}_x`;
    used.add(id);
    return { id, name: f.name, availability: 'provided' as const,
      description: `사용자가 ${f.kind === 'value' ? '실행 때 직접 입력하는 텍스트 값' : '실행 때 제공하는 텍스트 자료'} (${f.length.toLocaleString('en-US')}자). 입력 이름 ${id}${id === f.port ? '' : ` (사용자가 부른 이름: ${f.port})`}.` };
  });
}

import { resumeExecution } from '../src/execution/resume.js';
import type { ExecutionRecord, StepCall } from '../src/execution/run.js';
import { GeneratorRequestSchema, type DraftResponse } from '../src/generator/schema.js';
import { runTask } from '../src/task/session.js';

// Shared by saved-plan.test.ts, plan-fill.test.ts and the prompt baseline (fixtures/step-prompts.json). No model call.
export const REQUEST = '기획안을 비교해 비교표를 포함한 보고서를 써 줘';
export const TABLE = '비교표를 포함한 보고서', SOURCES = '근거의 위치를 적는다';
const port = (name: string, required = true) => ({ name, type: 'text' as const, description: `${name} 자료`, required, fields: [] });
const task = (kind: 'work' | 'final_review', id: string, refs: string[]) => ({ kind, purpose: `${id} 목적`, instructions: `${id} 지시`,
  completion_criteria: [`${id} 완료 기준`], rationale: { kind: 'model_proposal' as const, reference_id: null, location: null, reason: `${id} 이유` },
  prerequisites: [], required_tools: [], missing_capabilities: [], requirement_refs: refs, partial_input: false });
const edge = (source_node: string, source_port: string, target_node: string, target_port: string) => ({ source_node, source_port, target_node, target_port });

/**
 * A plan as record.json keeps it: input → facts, table → merge → review → output. merge accepts partial input and asks before
 * it runs. Only `table` carries the TABLE requirement; facts and merge both carry SOURCES.
 */
export function savedPlan() {
  const response: DraftResponse = {
    schema_version: '0.1', status: 'draft', questions: [],
    intent: { goal: '기획안을 비교한다', deliverable: '비교 보고서', requirements: [TABLE, SOURCES], assumptions: ['기준은 셋이다'] },
    workflow: { name: '기획안 비교', nodes: [
      { id: 'input', type: 'input', name: '요청', input_ports: [], output_ports: [port('user_request')], task: null },
      { id: 'facts', type: 'work_step', name: '근거 정리', input_ports: [port('source')], output_ports: [port('result')], task: task('work', 'facts', [SOURCES]) },
      { id: 'table', type: 'work_step', name: '비교표', input_ports: [port('source')], output_ports: [port('result')], task: task('work', 'table', [TABLE]) },
      { id: 'merge', type: 'work_step', name: '보고서 작성', input_ports: [port('facts'), port('table')], output_ports: [port('draft')],
        task: { ...task('work', 'merge', [SOURCES]), partial_input: true, hitl_policy: 'before_run', hitl_reason: '쓰기 전에 확인' } },
      { id: 'review', type: 'work_step', name: '최종 검토', input_ports: [port('draft'), port('original')], output_ports: [port('report')], task: task('final_review', 'review', [TABLE, SOURCES]) },
      { id: 'output', type: 'output', name: '결과', input_ports: [port('report')], output_ports: [], task: null },
    ], edges: [
      edge('input', 'user_request', 'facts', 'source'), edge('input', 'user_request', 'table', 'source'),
      edge('facts', 'result', 'merge', 'facts'), edge('table', 'result', 'merge', 'table'),
      edge('merge', 'draft', 'review', 'draft'), edge('input', 'user_request', 'review', 'original'),
      edge('review', 'report', 'output', 'report'),
    ] },
  };
  return { outcome: 'draft' as const, request: GeneratorRequestSchema.parse({ request: REQUEST, execution_input_mode: 'request' }), response };
}

const signal = () => new AbortController().signal;
/** Answers every step, keeping the prompts as sent. verdicts: the final review's answers in turn (then pass). fail: steps that fail. */
export function recorder(verdicts: string[] = [], fail: string[] = []) {
  const prompts: string[] = [];
  let round = 0;
  const call: StepCall = async prompt => {
    prompts.push(prompt);
    const p = JSON.parse(prompt), review = p.task.kind === 'final_review';
    if (fail.includes(p.node.id)) return 'not json';
    const verdict = review ? verdicts[round++] ?? 'pass' : null;
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: { name: string }) => [x.name, `${p.node.id} 결과${p.revision ? ' 수정' : ''}`])),
      verdict, issues: verdict === 'needs_revision' ? ['고칠 점'] : [] });
  };
  return { prompts, call };
}
export const run = (generation: unknown, r: ReturnType<typeof recorder>) => runTask(generation, {}, r.call, signal(), {}, { concurrency: 1 });
export const resume = (old: ExecutionRecord, r: ReturnType<typeof recorder>, options: Parameters<typeof resumeExecution>[4] = {}) =>
  resumeExecution(JSON.parse(JSON.stringify(old)), r.call, signal(), {}, { concurrency: 1, ...options });
export const approveMerge = { decide: { approve: ['merge'], decidedAt: '2026-12-30T00:00:00.000Z' } };

/**
 * Every prompt of two run chains: approved: run → approval → the review asks for a revision → pass; partial: facts fails, the run goes on without
 * it, approval → pass.
 */
export async function promptsOf(generation: unknown): Promise<Record<string, string[]>> {
  const approved = recorder(['needs_revision', 'pass']);
  await resume(await run(generation, approved), approved, approveMerge);
  const failing = recorder([], ['facts']), rest = recorder();
  const stopped = await run(generation, failing);
  await resume(await resume(stopped, rest, { exclude: ['facts'] }), rest, approveMerge);
  return { approved: approved.prompts, partial: [...failing.prompts, ...rest.prompts] };
}

import { draftOf, proposalToWorkflow, type ConversionResult } from './proposal.js';
import type { GeneratorRequest } from '../generator/schema.js';
import { AgentError } from '../types.js';

/** Port the generator uses for the user's own sentence when execution_input_mode is 'request'. */
export const REQUEST_PORT = 'user_request';

export interface InputNeed { port: string; description: string }
export type Prepared =
  | { kind: 'ready'; conversion: ConversionResult; values: Record<string, string>; remapped: { from: string; to: string } | null }
  | { kind: 'needs_input'; needs: InputNeed[] };

/** The goal text sent to the run: the request, plus any answers the user gave to clarification questions. */
export function goalOf(request: GeneratorRequest): string {
  const answers = request.clarifications.map(c => `- ${c.questions.join(' / ')} → ${c.answer}`);
  return answers.length ? `${request.request}\n\n확인 질문 답변:\n${answers.join('\n')}` : request.request;
}

/**
 * Decide how a generated plan gets its inputs, then convert it to a Runtime workflow.
 * The user's sentence goes to `user_request` when the plan has it. Every other required input port needs a value: a plan
 * without `user_request` never receives the sentence as if it were source material (workflow:from-plan still allows that). When exactly one required port is missing and
 * exactly one given value names no port in the plan, that value is used for that port and reported in `remapped`.
 */
export function prepareRun(record: unknown, options: { provider: 'openai' | 'gemini' | 'claude'; model?: string; values: Record<string, string> }): Prepared {
  const draft = draftOf(record);
  const ports = draft.workflow!.nodes.filter(n => n.type === 'input').flatMap(n => n.output_ports);
  const names = new Set(ports.map(p => p.name));
  const values = { ...options.values };
  if (names.has(REQUEST_PORT) && values[REQUEST_PORT] !== undefined)
    throw new AgentError(`${REQUEST_PORT}에는 요청 문장이 자동으로 들어갑니다. 따로 값을 지정하지 마세요.`);
  const goalPort = names.has(REQUEST_PORT) ? REQUEST_PORT : undefined;
  let missing = ports.filter(p => p.required && p.name !== goalPort && values[p.name] === undefined);
  const unknown = Object.keys(values).filter(k => !names.has(k));
  let remapped: { from: string; to: string } | null = null;
  if (unknown.length === 1 && missing.length === 1) {
    remapped = { from: unknown[0]!, to: missing[0]!.name };
    values[remapped.to] = values[remapped.from]!; delete values[remapped.from];
    missing = []; unknown.length = 0;
  }
  if (unknown.length)
    throw new AgentError(`계획에 없는 입력 이름입니다: ${unknown.join(', ')}. 이 계획의 입력: ${[...names].join(', ') || '없음'}`);
  if (missing.length) return { kind: 'needs_input', needs: missing.map(p => ({ port: p.name, description: p.description })) };
  const conversion = proposalToWorkflow(record, {
    provider: options.provider, ...(options.model && { model: options.model }), id: 'request',
    ...(names.has(REQUEST_PORT) && { goalPort: REQUEST_PORT }), values,
  });
  return { kind: 'ready', conversion, values, remapped };
}

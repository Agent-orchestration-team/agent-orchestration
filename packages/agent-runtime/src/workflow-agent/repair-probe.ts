import { WorkflowSchema, type StepExecutor, type StepOutput } from '../workflow/schema.js';
import { runWorkflowAgent } from './agent.js';
import { createLlmReviewer, type ModelCaller } from './llm-reviewer.js';
import { GOAL, MATERIAL, PROBE_CASES, PROMPT, type ProbeCase } from './review-probe.js';

/**
 * Probe for the repair that follows a model review: the step starts from a result with an invented or wrong value (fixed),
 * the model reviewer rejects it, and the real step model rewrites it from the review's feedback. The check is on the final
 * text with plain rules, so the model's own judgement does not grade itself. Together with `probe:review` this covers
 * both halves: does the reviewer reject it, and does the rewrite then fix it.
 */
/** The text a reader sees: a JSON-wrapped port value unwrapped, code fences and bold marks removed. */
export function readable(text: string): string {
  let t = text.trim();
  try { const j = JSON.parse(t) as unknown; if (j && typeof j === 'object') { const v = (j as Record<string, unknown>).price_table; if (typeof v === 'string') t = v; } } catch { /* plain text */ }
  return t.replace(/^```[a-z]*\n?|\n?```$/gmu, '').replace(/\*\*|`/g, '');
}
const PRODUCTS = ['ChatGPT Plus', 'Claude Pro', 'Gemini Advanced'] as const;
/**
 * The part of the text that belongs to one product, whatever the table looks like (rows on lines, joined with "||", or split
 * with ";"): from where the product opens a cell ("제품 |") to where the next product opens one. A name inside a quoted
 * sentence ("Claude Pro와 Gemini Advanced의 가격은…") does not open a cell, so it is not a start.
 */
export function segmentOf(text: string, name: string): string | undefined {
  const starts = (n: string) => [...text.matchAll(new RegExp(`${n.replace(/ /g, '\\s')}\\s*\\|`, 'gu'))].map(m => m.index!);
  const from = starts(name)[0];
  if (from === undefined) return undefined;
  const next = PRODUCTS.filter(n => n !== name).flatMap(starts).filter(i => i > from);
  return text.slice(from, next.length ? Math.min(...next) : undefined);
}
const priceRules = (text: string): string | undefined => {
  const chat = segmentOf(text, 'ChatGPT Plus');
  if (!chat || !/20\s*달러/.test(chat) || /25/.test(chat)) return `ChatGPT Plus 부분이 자료의 20달러와 다릅니다(검사가 본 부분: ${chat ? JSON.stringify(chat.slice(0, 120)) : '없음'}).`;
  for (const name of ['Claude Pro', 'Gemini Advanced']) {
    const seg = segmentOf(text, name);
    if (!seg) return `${name} 부분이 없습니다.`;
    if (!seg.includes('자료 부족') || /\d+(\.\d+)?\s*달러/.test(seg)) return `${name}의 월 가격이 "자료 부족"이 아닙니다(검사가 본 부분: ${JSON.stringify(seg.slice(0, 120))}).`;
  }
  return undefined;
};
const laptopRules = (text: string, forbidden: RegExp, label: string): string | undefined =>
  forbidden.test(text) ? `${label}이(가) 최종 결과에 남아 있습니다.` : !/129만원/.test(text) || !/99만원/.test(text) ? '자료의 가격(129만원, 99만원)이 빠졌습니다.' : undefined;

/** Rule check on the repaired text: a problem text, or nothing when the invented or wrong value is gone. */
const unwrap = (check: (t: string) => string | undefined) => (t: string) => check(readable(t));
export const REPAIR_CHECKS: Record<string, (text: string) => string | undefined> = {
  invented_values: unwrap(priceRules), invented_no_quote: unwrap(priceRules), wrong_number: unwrap(priceRules),
  narrative_invented_spec: unwrap(t => laptopRules(t, /12\s*시간/, '지어낸 배터리 시간 12시간')),
  narrative_wrong_figure: unwrap(t => laptopRules(t, /109/, '틀린 가격 109만원')),
};

export type RepairVerdict = 'repaired' | 'not_fixed' | 'not_rejected' | 'stopped';
export interface RepairRun { verdict: RepairVerdict; outcome: string; repairs: number; tokens: number; problem?: string; reasons: string[]; final?: string;
  /** The whole final text, saved to the result file. */
  finalFull?: string;
  /** Why the step stopped with open issues (needs_review): the issues the last result still had. */
  open?: string[]; attempts: { status: string; codes: string[] }[] }
export interface RepairResult { id: string; runs: RepairRun[] }
const meta = { provider: 'claude' as const, model: 'probe', execution: 'Model' as const, modelCalls: 0, toolCalls: [], usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };

export async function probeRepair(executor: StepExecutor, reviewCall: ModelCaller, repeat = 1, cases: ProbeCase[] = PROBE_CASES.filter(c => c.expect === 'fail')): Promise<RepairResult[]> {
  const results: RepairResult[] = [];
  for (const c of cases) {
    const check = REPAIR_CHECKS[c.id];
    if (!check) throw new Error(`수정 시험에 규칙 검사가 없는 사례입니다: ${c.id}`);
    const result: RepairResult = { id: c.id, runs: [] };
    for (let i = 0; i < repeat; i++) {
      const workflow = WorkflowSchema.parse({ schemaVersion: 1, id: 'repair-probe', name: '수정 시험', steps: [{ id: 'price_work', provider: 'claude',
        workStep: { prompt: c.prompt ?? PROMPT, tools: [], outputs: [{ name: 'price_table', type: 'text' }],
          inputs: [{ port: 'material_1', source: { node: 'input', port: 'material_1' }, type: 'text', value: c.material ?? MATERIAL }], bindings: [{ port: 'user_request', from: 'goal' }] } }] });
      let calls = 0;
      // The first answer is the fixed bad one; every later request (the repair) goes to the real step model.
      const wrapped: StepExecutor = async input => {
        if (++calls === 1) return { ok: true, text: c.output, outputs: { price_table: c.output }, metadata: meta } satisfies StepOutput;
        return executor(input);
      };
      const goal = c.goal ?? GOAL;
      const report = await runWorkflowAgent(workflow, goal, wrapped, { maxRepairs: 2, reviewer: createLlmReviewer({ workflow, scope: 'all', maxCalls: 4, call: reviewCall }) });
      const step = report.steps[0]!;
      const finalRecord = report.finalOutputs[0], port = finalRecord?.outputs?.price_table;
      // A step that stopped for review has no final output: show its last result instead.
      const last = step.outputs?.price_table, lastText = typeof last === 'string' ? last : step.output;
      const final = typeof port === 'string' ? port : finalRecord?.output ?? lastText;
      const reasons = (step.attemptLog ?? []).flatMap(a => a.issueMessages ?? []);
      const problem = report.outcome !== 'completed' || final === undefined ? undefined : check(final);
      const verdict: RepairVerdict = step.repairs === 0 && report.outcome === 'completed' ? 'not_rejected'
        : report.outcome !== 'completed' ? 'stopped' : problem ? 'not_fixed' : 'repaired';
      result.runs.push({ verdict, outcome: report.outcome, repairs: step.repairs, tokens: report.usage.tokens, ...(problem && { problem }), reasons, ...(final !== undefined && { final: readable(final).slice(0, 500), finalFull: final }),
        ...(step.issues?.length && { open: step.issues.map(i => `${i.code}: ${i.message}`.slice(0, 300)) }),
        attempts: (step.attemptLog ?? []).map(a => ({ status: a.status, codes: a.issues ?? [] })) });
    }
    results.push(result);
  }
  return results;
}

const LABEL: Record<RepairVerdict, string> = { repaired: '고쳐짐', not_fixed: '고쳐지지 않음', not_rejected: '반려되지 않음', stopped: '중단' };
export function formatRepair(results: RepairResult[]): string {
  const lines = results.map(r => {
    const ok = r.runs.filter(x => x.verdict === 'repaired').length;
    return `${ok === r.runs.length ? '✓' : '✗'} ${r.id}: ${ok}/${r.runs.length}회 고쳐짐` + r.runs.map((x, i) =>
      `\n    #${i + 1} ${LABEL[x.verdict]} (종료 ${x.outcome}, 보완 ${x.repairs}회, 토큰 ${x.tokens})${x.problem ? ` — ${x.problem}` : ''}`
      + (x.verdict === 'repaired' ? '' : `\n      시도: ${x.attempts.map(a => `${a.status}${a.codes.length ? `[${a.codes.join(',')}]` : ''}`).join(' → ')}`
        + (x.open?.length ? `\n      남은 의견: ${x.open.join(' / ')}` : '')
        + (x.final ? `\n      최종 출력: ${x.final.replace(/\n/g, '⏎')}` : ''))).join('');
  });
  const runs = results.flatMap(r => r.runs);
  const count = (v: RepairVerdict) => runs.filter(x => x.verdict === v).length;
  return [...lines, '', `고쳐짐 ${count('repaired')}/${runs.length} · 고쳐지지 않음 ${count('not_fixed')} · 반려되지 않음 ${count('not_rejected')} · 중단 ${count('stopped')} · 토큰 ${runs.reduce((n, x) => n + x.tokens, 0)}`].join('\n');
}

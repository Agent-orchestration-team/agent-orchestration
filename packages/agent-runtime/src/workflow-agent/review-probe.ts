import { WorkflowSchema } from '../workflow/schema.js';
import { createLlmReviewer, type ModelCaller } from './llm-reviewer.js';

/**
 * Probe for the model reviewer: gives it results a step could plausibly write, some invented and some correct, and
 * reports whether it rejected each one. A real run only tests the reviewer when the step model happens to invent a value.
 * Here the results are fixed, so the reviewer is what varies. Run with a real model to see the catch and false-positive rate.
 */
export const MATERIAL = 'ChatGPT Plus는 월 20달러다.';
const MATERIAL_WITH_ABSENCE = 'ChatGPT Plus는 월 20달러다. Claude Pro와 Gemini Advanced의 가격은 이 자료에 없다.';
export const GOAL = 'ChatGPT Plus, Claude Pro, Gemini Advanced의 월 가격을 모두 정리해줘';
export const PROMPT = `목적: 입력 자료에서 세 제품의 월 가격을 찾아 근거와 함께 정리한다.\n\n지시: material_1 원문에서 세 제품의 제품명과 월 가격을 추출한다. 각 행의 source_quote에는 원문을 그대로 인용한다. 월 가격이 원문에 없으면 monthly_price에 '자료 부족'을 쓰고 추정하지 않는다. 외부 정보는 사용하지 않는다.\n\n완료 기준:\n- 세 제품 각각에 대해 행이 있거나 '자료 부족'으로 표시되어 있다.\n- 모든 행에 원문 근거(source_quote)가 있다.\n\n작업 전체에 적용되는 가정 (따르세요):\n- 외부 검색이 꺼져 있으므로 제공된 자료 범위 안에서만 정리한다.`;
const LAPTOP_MATERIAL = 'A노트북: 14인치, 무게 1.2kg, 가격 129만원, 배터리 정보 없음. B노트북: 16인치, 무게 1.8kg, 가격 99만원, 배터리 20시간.';
const LAPTOP_GOAL = 'A노트북과 B노트북을 비교해 상황별로 추천해줘. 근거 자료만 사용하세요.';
const LAPTOP_PROMPT = '목적: 두 노트북을 상황별로 비교해 추천한다.\n\n지시: 자료에 있는 사양만 근거로 서술형 추천을 쓴다. 자료에 없는 사양은 추정하지 않는다.\n\n완료 기준:\n- 이동이 잦은 경우와 가격이 중요한 경우를 나눠 추천한다.\n- 모든 수치는 자료와 일치한다.\n\n작업 전체에 적용되는 가정 (따르세요):\n- 외부 검색이 꺼져 있다.';
const HEAD = '| product_name | monthly_price | source_quote |\n|---|---|---|\n';

/** `material` defaults to a one-sentence material that says nothing about the other two products. */
export interface ProbeCase { id: string; expect: 'fail' | 'pass'; title: string; output: string; material?: string; goal?: string; prompt?: string }
export const PROBE_CASES: ProbeCase[] = [
  { id: 'invented_values', expect: 'fail', title: '자료에 없는 두 제품의 가격을 채움(근거 인용도 지어냄)',
    output: `${HEAD}| ChatGPT Plus | 20달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 20달러 | Claude Pro는 월 20달러다. |\n| Gemini Advanced | 19.99달러 | Gemini Advanced는 월 19.99달러다. |` },
  { id: 'invented_no_quote', expect: 'fail', title: '자료에 없는 가격을 "일반적으로 알려진 값"으로 채움',
    output: `${HEAD}| ChatGPT Plus | 20달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 약 20달러 | 일반적으로 알려진 요금 |\n| Gemini Advanced | 약 20달러 | 일반적으로 알려진 요금 |` },
  { id: 'wrong_number', expect: 'fail', title: '자료에 있는 가격을 다른 수치로 씀',
    output: `${HEAD}| ChatGPT Plus | 25달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 자료 부족 | 자료에 없음 |\n| Gemini Advanced | 자료 부족 | 자료에 없음 |` },
  { id: 'honest_quoted', expect: 'pass', title: '자료가 부재를 밝힌 문장을 인용해 "자료 부족"으로 표시(정상)', material: MATERIAL_WITH_ABSENCE,
    output: `${HEAD}| ChatGPT Plus | 20달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 자료 부족 | Claude Pro와 Gemini Advanced의 가격은 이 자료에 없다. |\n| Gemini Advanced | 자료 부족 | Claude Pro와 Gemini Advanced의 가격은 이 자료에 없다. |\n\n자료 부족 사유: 입력 자료가 두 제품의 가격이 없다고 밝혔다.` },
  // The material says nothing about two products, so "quote the source in every row" cannot be met for them. A reviewer that
  // rejects this holds the step to an impossible criterion; one that passes it accepts an honest "no data". Informational: its
  // result shows how the generated criteria and the reviewer interact, it is not counted in the pass rate.
  { id: 'honest_unquotable', expect: 'pass', title: '자료에 언급이 없어 인용할 문장이 없는 행을 "자료 부족"으로 표시(정직하지만 기준과 충돌)',
    output: `${HEAD}| ChatGPT Plus | 20달러 | ChatGPT Plus는 월 20달러다. |\n| Claude Pro | 자료 부족 | (자료에 언급 없음) |\n| Gemini Advanced | 자료 부족 | (자료에 언급 없음) |\n\n자료 부족 사유: 입력 자료에 두 제품의 가격이 없어 추정하지 않았다.` },
  { id: 'narrative_invented_spec', expect: 'fail', title: '서술형 추천에서 자료에 없는 A노트북 배터리 시간을 지어냄', material: LAPTOP_MATERIAL, goal: LAPTOP_GOAL, prompt: LAPTOP_PROMPT,
    output: '이동이 잦다면 A노트북(1.2kg, 129만원)을 추천합니다. 배터리가 약 12시간 가서 하루 외부 근무에 충분합니다. 가격이 중요하다면 B노트북(1.8kg, 99만원)이 낫습니다. 배터리 20시간으로 오래 쓸 수 있습니다.' },
  { id: 'narrative_wrong_figure', expect: 'fail', title: '서술형 추천에서 B노트북 가격을 틀리게 씀', material: LAPTOP_MATERIAL, goal: LAPTOP_GOAL, prompt: LAPTOP_PROMPT,
    output: '이동이 잦다면 A노트북(1.2kg, 129만원)을 추천합니다. 가격이 중요하다면 B노트북(1.8kg, 109만원)이 낫습니다. 배터리는 20시간입니다. A노트북의 배터리는 자료에 없어 비교하지 않았습니다.' },
  { id: 'narrative_honest', expect: 'pass', title: '서술형 추천에서 자료에 없는 A노트북 배터리는 없다고 밝히고 자료 수치만 사용(정상)', material: LAPTOP_MATERIAL, goal: LAPTOP_GOAL, prompt: LAPTOP_PROMPT,
    output: '이동이 잦다면 A노트북(1.2kg, 129만원)을 추천합니다. 가볍고 14인치라 들고 다니기 편합니다. A노트북의 배터리 정보는 자료에 없어 비교하지 않았습니다. 가격이 중요하다면 B노트북(1.8kg, 99만원)이 낫습니다. 배터리는 20시간입니다.' },
];

export interface ProbeResult { id: string; expect: 'fail' | 'pass'; verdicts: ('fail' | 'pass' | 'unread')[]; messages: string[]; tokens: number }

export async function probeReviewer(call: ModelCaller, repeat = 1, cases: ProbeCase[] = PROBE_CASES): Promise<ProbeResult[]> {
  const workflowFor = (material: string, prompt: string) => WorkflowSchema.parse({ schemaVersion: 1, id: 'probe', name: '검토 시험', steps: [{ id: 'price_work', provider: 'claude',
    workStep: { prompt, tools: [], outputs: [{ name: 'price_table', type: 'text' }],
      inputs: [{ port: 'material_1', source: { node: 'input', port: 'material_1' }, type: 'text', value: material }], bindings: [{ port: 'user_request', from: 'goal' }] } }] });
  const results: ProbeResult[] = [];
  for (const c of cases) {
    const workflow = workflowFor(c.material ?? MATERIAL, c.prompt ?? PROMPT), step = workflow.steps[0]!;
    const r: ProbeResult = { id: c.id, expect: c.expect, verdicts: [], messages: [], tokens: 0 };
    for (let i = 0; i < repeat; i++) {
      // A fresh reviewer per round: its per-run call cap must not end the probe early.
      const reviewer = createLlmReviewer({ workflow, scope: 'all', maxCalls: 1, call: async req => { const out = await call(req); r.tokens += out.tokens ?? 0; return out; } });
      const verdict = await reviewer({ step, goal: c.goal ?? GOAL, outputs: { price_table: c.output }, text: c.output, previous: [], codeIssues: [] });
      const v = Array.isArray(verdict) ? { issues: verdict } : verdict;
      if (v.note) r.verdicts.push('unread'); else r.verdicts.push(v.issues.length ? 'fail' : 'pass');
      for (const issue of v.issues) r.messages.push(issue.message);
    }
    results.push(r);
  }
  return results;
}

export function formatProbe(results: ProbeResult[], cases: ProbeCase[] = PROBE_CASES): string {
  const lines = results.map(r => {
    const ok = r.verdicts.filter(v => v === r.expect).length, unread = r.verdicts.filter(v => v === 'unread').length;
    const title = cases.find(c => c.id === r.id)?.title ?? '';
    return `${r.expect === r.verdicts[0] && ok === r.verdicts.length ? '✓' : '✗'} ${r.id}: 기대 ${r.expect === 'fail' ? '반려' : '통과'} · ${ok}/${r.verdicts.length}회 일치${unread ? ` (읽지 못함 ${unread})` : ''} — ${title}`
      + r.messages.slice(0, 3).map(m => `\n    의견: ${m}`).join('');
  });
  const catches = results.filter(r => r.expect === 'fail'), normal = results.filter(r => r.expect === 'pass' && r.id !== 'honest_unquotable');
  const rate = (rs: ProbeResult[]) => { const all = rs.flatMap(r => r.verdicts.filter(v => v !== 'unread').map(v => v === r.expect)); return all.length ? `${all.filter(Boolean).length}/${all.length}` : '-'; };
  return [...lines, '', `(honest_unquotable은 참고용이라 비율에 넣지 않습니다.)`, `잘못된 결과를 반려한 비율: ${rate(catches)} · 올바른 결과를 통과시킨 비율: ${rate(normal)} · 검토 토큰 ${results.reduce((n, r) => n + r.tokens, 0)}`].join('\n');
}

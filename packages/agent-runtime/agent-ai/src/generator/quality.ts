// Content-quality checks on a structurally valid draft. They catch, by rule and without a model call, problems that
// human review of live drafts kept finding. Results are warnings: they never block a draft or start a repair, because
// each rule can be wrong on an unusual request. Every rule was checked against the pinned live responses.
import type { DraftResponse, GeneratorRequest, WorkflowNode } from './schema.js';
import type { Issue } from './validate.js';

const QUOTE = /원문\s?인용|인용문|source_quote|근거\s?인용|그대로 옮긴/;
const QUOTE_FIELD = /quote|citation|evidence|excerpt|source|인용|원문|근거/i;
// evidence_refs, source_ref, fact_ids: pointers to quotes in an earlier step, not the quoted text (dd_app_feedback, 0.1.8~0.1.10).
const REF_FIELD = /(^|_)(refs?|ids?|nos?|numbers?|links?|urls?|index)$|참조|번호/i;
// "기준 시점"(as-of date) is not an evaluation criterion, and an assumed data layout that mentions a score scale
// ("문항, 점수, 응답 의견으로 구성된 표") is not one either: an unlabelled assumption needs the word 기준 itself.
const CRITERIA = /(비교|평가|채점|해결안|선정|판단)\s?기준/;
// Prompt 0.1.9+ asks the model to label criteria it chose this way.
const LABELLED = /가정한\s?(평가|비교|채점)\s?기준/;
const STOP = new Set(['가정한', '평가', '기준', '비교', '채점', '점수', '판단', '각각', '정수', '사용자', '높을수록', '낮을수록', '좋다', '어렵다']);
const ASSUMED = /가정|임시|정하지 않|지정하지 않|명시하지 않|주지 않/;
const ASKED = /기준|비교|채점|점수|평가/;
// A criterion where a higher score is worse (cost, difficulty, risk) must be inverted before it is added up.
const COST_HIGH = /높을수록\s*(더\s*)?(어렵|부담|비용|위험|나쁨|불리|오래)/;
const INVERTED = /\d+\s*[-−]\s*[\p{L}(]|반대로|역으로|뒤집|역산|환산|낮을수록 (좋|유리)/u;
const TOTAL_FIELD = /total|sum|overall|합계|총점/i;
const IDENT = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

/** Codes this module reports, to tell them from structural warnings. */
export const QUALITY_CODES: readonly string[] = ['UNUSED_OUTPUT', 'QUOTE_WITHOUT_SOURCE', 'INSTRUCTION_REFERS_UNSEEN', 'ASSUMED_CRITERIA', 'SCORE_DIRECTION', 'TOTAL_FIELD_MISSING', 'ASSUMED_USER_CRITERIA'];

/** Words of the first clause of an assumption that also appear in what the user said (particles stripped). */
function userTerms(assumption: string, said: string): string[] {
  const clause = assumption.replace(LABELLED, '').split(/[(（.。]/)[0] ?? '';
  const words = (clause.match(/[가-힣]{2,}/g) ?? []).map(w => w.replace(/(으로|에서|은|는|이|가|을|를|로|와|과|의|도)$/, '')).filter(w => w.length >= 2 && !STOP.has(w));
  return [...new Set(words.filter(w => said.includes(w)))];
}
const text = (n: WorkflowNode) => n.task ? [n.task.purpose, n.task.instructions, ...n.task.completion_criteria].join('\n') : '';

export function qualityWarnings(r: DraftResponse, request: GeneratorRequest): Issue[] {
  const out: Issue[] = [];
  const warn = (code: string, message: string, node_id: string | null = null) => out.push({ code, message, node_id, path: '' });
  if (r.status !== 'draft' || !r.workflow) return out;
  const { nodes, edges } = r.workflow;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const steps = nodes.filter(n => n.type === 'work_step' && n.task);

  // 1. Work whose result nobody receives.
  for (const n of steps) for (const p of n.output_ports)
    if (!edges.some(e => e.source_node === n.id && e.source_port === p.name))
      warn('UNUSED_OUTPUT', `'${n.name}'의 출력 ${p.name}을 받는 단계가 없습니다. 필요 없는 작업이거나 연결이 빠졌습니다.`, n.id);

  // 2. A step told to quote sources that receives neither an original input nor a table/object carrying quotes.
  for (const n of steps) {
    if (!QUOTE.test(text(n))) continue;
    const fromInput = edges.some(e => e.target_node === n.id && byId.get(e.source_node)?.type === 'input');
    const quoted = (name: string) => QUOTE_FIELD.test(name) && !REF_FIELD.test(name);
    const carries = n.input_ports.some(p => quoted(p.name) || p.fields.some(f => quoted(f.name)));
    if (!fromInput && !carries)
      warn('QUOTE_WITHOUT_SOURCE', `'${n.name}'은 원문 인용을 요구하지만 원본 입력도, 인용문이 담긴 입력도 받지 않습니다(참조 번호만으로는 인용할 수 없습니다). 인용을 만들어 낼 위험이 있습니다. 원본 입력을 연결하거나 인용문을 앞 단계 출력에 담으세요.`, n.id);
  }

  // 3. Port or field names in the instructions that the step cannot see. The source port of an incoming edge counts as
  // seen: a step that receives opinion_table under the name opinions may still call it opinion_table.
  for (const n of steps) {
    const incoming = edges.filter(e => e.target_node === n.id).map(e => e.source_port);
    const own = new Set([...incoming, ...[...n.input_ports, ...n.output_ports].flatMap(p => [p.name, ...p.fields.map(f => f.name)])]);
    const elsewhere = new Set(nodes.filter(m => m !== n).flatMap(m => [...m.input_ports, ...m.output_ports].flatMap(p => [p.name, ...p.fields.map(f => f.name)])));
    // A visible name that contains the identifier (evidence_fact_ids for fact_id) counts as seeing it.
    const visible = (id: string) => [...own].some(name => name.includes(id));
    const unseen = [...new Set(n.task!.instructions.match(IDENT) ?? [])].filter(id => !visible(id) && elsewhere.has(id));
    if (unseen.length)
      warn('INSTRUCTION_REFERS_UNSEEN', `'${n.name}'의 작업 지시가 이 단계로 연결되지 않은 ${unseen.join(', ')}을 언급합니다. 연결을 추가하거나 지시를 고치세요.`, n.id);
  }

  // 4. Comparison criteria invented without asking, when the user gave none; or the user's own criteria labelled as an
  // assumption (0.1.9 clear, and bug triage in the 0.1.10 extended run, where the criteria came with 판단 rather than 비교).
  const said = [request.request, ...request.confirmed_requirements, ...request.clarifications.map(c => c.answer)];
  const given = said.some(x => ASKED.test(x));
  const assumed = r.intent.assumptions.find(a => (LABELLED.test(a) || CRITERIA.test(a)) && ASSUMED.test(a));
  // Only where the user listed things: confirmed conditions, answers, and request sentences with an enumeration (A·B·C).
  // Otherwise the task's own nouns (고객, 메일, 유형) would look like the user's criteria.
  const listed = [...request.confirmed_requirements, ...request.clarifications.map(c => c.answer), ...request.request.split(/[.?!\n]/).filter(x => x.includes('·'))];
  const named = assumed ? userTerms(assumed, listed.join('\n')) : [];
  if (assumed && LABELLED.test(assumed) && named.length >= 2)
    warn('ASSUMED_USER_CRITERIA', `사용자가 준 기준(${named.join(', ')})을 "가정한 평가 기준"으로 적었습니다. 기준은 가정이 아니니 requirements에 두고, 척도·합산 방식만 가정으로 적었는지 확인하세요.`);
  else if (!given && assumed)
    warn('ASSUMED_CRITERIA', `사용자가 정하지 않은 평가 기준을 가정했습니다: "${assumed.slice(0, 80)}". 실행 전에 기준을 확인하세요.`);

  // 5. A total over a criterion where higher is worse, with no inversion anywhere in the workflow. The scoring step
  // and the step that adds up are often different, so this is checked over all steps together.
  const all = steps.map(text).join('\n');
  const totals = steps.filter(n => /합계|총점|합산/.test(text(n)) && !/합계[^.。]*(계산하지 않|하지 않는다|내지 않)/.test(text(n)));
  if (totals.length && COST_HIGH.test(all) && !INVERTED.test(all))
    warn('SCORE_DIRECTION', `'${totals[0]!.name}'은 높을수록 나쁜 기준을 그대로 더할 수 있습니다. 합계 전에 방향을 맞추는 계산을 적으세요.`, totals[0]!.id);

  // 6. A step told to compute a total whose table has no column for it (0.1.10 clear: the total and '비교 불가' had nowhere
  // to go, and the report step was told to use totals it never received). Only steps that output a table or object.
  for (const n of totals) {
    if (!/(합계|총점)[^.。]*(계산|구하|매기|적|쓰|표시)/.test(n.task!.instructions)) continue;
    const tables = n.output_ports.filter(p => p.type === 'table' || p.type === 'object');
    if (tables.length && !tables.some(p => p.fields.some(f => TOTAL_FIELD.test(f.name))))
      warn('TOTAL_FIELD_MISSING', `'${n.name}'은 합계를 계산하라고 하지만 출력 ${tables.map(p => p.name).join(', ')}에 합계 열이 없습니다. total 같은 열을 추가하세요.`, n.id);
  }
  return out;
}

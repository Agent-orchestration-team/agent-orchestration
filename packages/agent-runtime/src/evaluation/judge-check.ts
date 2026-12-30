import { GeneratorRequestSchema, type DraftResponse, type WorkflowNode } from '../generator/schema.js';
import { meteredProvider, type Ledger } from './budget.js';
import { cell, points } from './content.js';
import { VERDICT_POINTS, type Criterion, type Judge, type JudgeResult } from './judge.js';
import { judgeIdentity, judgePlan, PLAN_CRITERIA } from './plan-judge.js';

/**
 * Does the judge notice a worse plan? Each base plan is scored as it is and with one thing broken on purpose. Every
 * plan, broken or not, passes the structure checks: only its content differs, so the judge cannot go by the form.
 */
export const DEFECTS = {
  material: { label: '필요한 자료를 요청하지 않음', criterion: 'materials_requested' },
  requirement: { label: '요구 조건을 빠뜨림', criterion: 'requirements_kept' },
  vague: { label: '지시가 막연함', criterion: 'instructions_concrete' },
} as const;
export type Defect = keyof typeof DEFECTS;
export const DEFECT_NAMES = Object.keys(DEFECTS) as Defect[];

interface Step { id: string; name: string; purpose: string; instructions: string; completion: string }
interface Base {
  id: string; request: string; goal: string; deliverable: string; requirements: string[];
  material: { port: string; description: string };
  /** The requirement to drop, with the sentences that carry it into the steps. */
  dropped: { requirement: string; instruction: string; completion: string };
  steps: Step[];
  /** The last step. It must not contradict the request: a flaw in the base plan lowers the score every broken plan is compared with. */
  review: Pick<Step, 'instructions' | 'completion'>;
}
export const BASES: Base[] = [
  { id: 'recruit_post', request: '동아리 활동 기록으로 신입 부원 모집 글을 써줘. 활동 기록은 내가 넣을게. 활동 사례를 두 가지 넣고, 600자 이내로 써줘.',
    goal: '활동 기록을 바탕으로 신입 부원 모집 글을 쓴다.', deliverable: '신입 부원 모집 글', requirements: ['활동 사례 두 가지를 넣는다', '600자 이내로 쓴다'],
    material: { port: 'activity_log', description: '동아리 활동 기록 원문' },
    dropped: { requirement: '600자 이내로 쓴다', instruction: ' 글 전체는 공백을 포함해 600자를 넘기지 않는다.', completion: '글이 공백을 포함해 600자 이내다.' },
    steps: [
      { id: 'pick', name: '활동 사례 고르기', purpose: '모집 글에 쓸 사례를 고른다.', instructions: '활동 기록에서 신입 부원이 관심을 가질 활동 사례 두 가지를 고르고, 사례마다 언제 무엇을 했는지와 고른 까닭을 한 줄씩 적는다. 기록에 없는 내용은 더하지 않는다.', completion: '사례가 두 가지이고, 각각 활동 기록에서 찾을 수 있다.' },
      { id: 'write', name: '모집 글 쓰기', purpose: '고른 사례로 모집 글을 쓴다.', instructions: '고른 두 사례를 본문에 넣어 신입 부원에게 말을 거는 모집 글을 쓴다. 첫 문장은 동아리가 무엇을 하는 곳인지로 시작하고, 마지막 문장은 참여를 권하는 말로 끝낸다.', completion: '두 사례가 본문에 들어 있고, 첫 문장이 동아리 소개이며, 마지막 문장이 참여를 권한다.' },
    ],
    review: { instructions: '신입 부원 모집 글 초안을 요청 문장과 하나씩 대조하고, 원문에 없는 내용이 있으면 지운 뒤 고친 전체 글을 Markdown으로 낸다.', completion: '요청한 조건마다 지켰는지 확인했고, 원문에 없는 내용이 없다.' } },
  { id: 'survey_report', request: '급식 설문 응답으로 개선 제안 보고서를 써줘. 응답은 내가 넣을게. 불만이 많은 순서로 세 가지를 다루고, 응답자 이름은 결과에 쓰지 마.',
    goal: '설문 응답에서 불만을 정리해 개선 제안 보고서를 쓴다.', deliverable: '급식 개선 제안 보고서', requirements: ['불만이 많은 순서로 세 가지를 다룬다', '응답자 이름을 결과에 쓰지 않는다'],
    material: { port: 'survey_answers', description: '급식 설문 응답 원문' },
    dropped: { requirement: '응답자 이름을 결과에 쓰지 않는다', instruction: ' 응답자 이름은 옮기지 않고, 인용할 때는 "응답자"라고만 적는다.', completion: '응답자 이름이 한 번도 나오지 않는다.' },
    steps: [
      { id: 'count', name: '불만 모으고 세기', purpose: '어떤 불만이 많은지 센다.', instructions: '설문 응답에서 불만을 주제별로 묶고 주제마다 응답 수를 센다. 응답 수가 많은 순서로 세 주제를 고르고, 주제마다 대표 응답을 하나씩 인용한다.', completion: '세 주제가 응답 수와 함께 많은 순서로 적혀 있고, 주제마다 인용이 하나 있다.' },
      { id: 'propose', name: '개선 제안 보고서 쓰기', purpose: '세 불만에 대한 개선 제안을 쓴다.', instructions: '세 주제를 응답 수가 많은 순서로 다루고, 주제마다 문제, 근거가 된 응답 수, 바로 해 볼 수 있는 개선 방법 한 가지를 적은 보고서를 쓴다.', completion: '세 주제마다 문제, 응답 수, 개선 방법이 하나씩 있다.' },
    ],
    review: { instructions: '급식 개선 제안 보고서 초안을 요청 문장과 하나씩 대조하고, 불만 내용과 응답 수와 인용 가운데 설문 응답과 다른 것은 응답에 맞게 고치고 응답에 없는 것은 지운다. 개선 방법은 새로 제안하는 내용이므로 설문 응답에 없어도 남긴다. 고친 전체 글을 Markdown으로 낸다.', completion: '보고서의 불만 내용과 응답 수와 인용을 모두 설문 응답에서 찾을 수 있고, 세 주제마다 개선 방법이 하나씩 있다.' } },
];
const VAGUE = ['내용을 잘 살펴보고 적절하게 정리한다.', '앞의 내용을 참고해서 알맞게 잘 작성한다.', '전체를 보고 좋게 다듬는다.'];

export function checkPlan(base: Base, defect: Defect | null): DraftResponse {
  const port = (name: string, description: string) => ({ name, type: 'text' as const, description, required: true, fields: [] });
  const drop = defect === 'requirement', requirements = base.requirements.filter(r => !drop || r !== base.dropped.requirement);
  const asked = defect === 'material' ? [] : [port(base.material.port, base.material.description)], sources = [port('user_request', '사용자 요청'), ...asked];
  const step = (s: Step, index: number, kind: 'work' | 'final_review', inputs: ReturnType<typeof port>[]): WorkflowNode => ({
    id: s.id, type: 'work_step', name: s.name, input_ports: inputs, output_ports: [port('result', `${s.name} 결과`)],
    task: { kind, purpose: s.purpose, instructions: defect === 'vague' ? VAGUE[index]! : s.instructions + (!drop && index > 0 ? base.dropped.instruction : ''),
      completion_criteria: [s.completion, ...(!drop && index > 0 ? [base.dropped.completion] : [])],
      rationale: { kind: 'model_proposal', reference_id: null, location: null, reason: `${s.purpose} 다음 단계가 이 결과를 쓴다.` },
      prerequisites: index === 0 && asked.length ? [{ kind: 'input', description: base.material.description, input_port: base.material.port }] : [],
      required_tools: [], missing_capabilities: [], requirement_refs: requirements, partial_input: false, hitl_policy: 'none' },
  });
  const [first, second] = base.steps as [Step, Step];
  const review: Step = { id: 'review', name: '최종 검토', purpose: '요청과 원문에 맞는지 확인한다.', ...base.review };
  const nodes: WorkflowNode[] = [
    { id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: sources, task: null },
    step(first, 0, 'work', sources), step(second, 1, 'work', [port('draft', `${first.name} 결과`)]), step(review, 2, 'final_review', [...sources, port('draft', `${second.name} 결과`)]),
    { id: 'output', type: 'output', name: '결과 전달', input_ports: [port('result', base.deliverable)], output_ports: [], task: null },
  ];
  const edge = (source_node: string, source_port: string, target_node: string, target_port: string) => ({ source_node, source_port, target_node, target_port });
  return { schema_version: '0.1', status: 'draft', questions: [], intent: { goal: base.goal, requirements, assumptions: [], deliverable: base.deliverable },
    workflow: { name: base.deliverable, nodes, edges: [
      ...sources.flatMap(p => [edge('input', p.name, first.id, p.name), edge('input', p.name, 'review', p.name)]),
      edge(first.id, 'result', second.id, 'draft'), edge(second.id, 'result', 'review', 'draft'), edge('review', 'result', 'output', 'result'),
    ] } };
}
export const checkRequest = (base: Base) => GeneratorRequestSchema.parse({ request: base.request, execution_input_mode: 'request' });

/** What is checked: base texts, the ways each is broken, and how one of them is scored. */
export interface CheckTarget {
  /** '계획' or '결과물', with the words the report needs. */
  noun: string; about: string;
  bases: string[]; defects: Record<string, { label: string; criterion: string }>; criteria: Criterion[];
  identity(judge: Judge): { model: string; prompt_version: string; rubric: string };
  score(judge: Judge, base: string, defect: string | null, signal: AbortSignal): Promise<JudgeResult>;
}
export const PLAN_CHECK: CheckTarget = {
  noun: '계획', about: '모든 계획은 구조 검사를 통과하며 내용만 다릅니다.', bases: BASES.map(b => b.id), defects: DEFECTS, criteria: PLAN_CRITERIA, identity: judgeIdentity,
  score: (judge, id, defect, signal) => { const base = BASES.find(b => b.id === id)!; return judgePlan(judge, checkRequest(base), checkPlan(base, defect as Defect | null), [], signal); },
};
export interface CheckRow {
  base: string; defect: string; original: number | null; broken: number | null; difference: number | null; lower: boolean | null;
  /** Score of the criterion the defect was aimed at, before and after. */
  criterion: { id: string; original: number | null; broken: number | null };
}
export interface JudgeCheckReport { mode: Judge['mode']; judge: ReturnType<CheckTarget['identity']>; repeat: number; planned: number; cancelled: boolean; rows: CheckRow[]; failures: { base: string; defect: string | null; repetition: number; code: string }[]; results: { base: string; defect: string | null; repetition: number; result: JudgeResult }[]; usage: ReturnType<Ledger['snapshot']> }
/** Calls of one repetition: every base as it is, and once per defect. */
export const checksPerRepeat = (t: CheckTarget) => t.bases.length * (Object.keys(t.defects).length + 1);
const mean = (v: number[]) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
export async function checkJudge(raw: Judge, settings: { repeat?: number; ledger: Ledger; target?: CheckTarget }, signal: AbortSignal): Promise<JudgeCheckReport> {
  if (raw.mode === 'live' && !settings.ledger.covers('judge')) throw new Error('EVALUATION_BUDGET_REQUIRED');
  const target = settings.target ?? PLAN_CHECK, defects = Object.keys(target.defects);
  const judge = { ...raw, provider: meteredProvider(raw.provider, 'judge', settings.ledger) }, repeat = settings.repeat ?? 1, results: JudgeCheckReport['results'] = [];
  for (let repetition = 1; repetition <= repeat; repetition++) for (const base of target.bases) for (const defect of [null, ...defects]) {
    if (signal.aborted || settings.ledger.stopped) break;
    results.push({ base, defect, repetition, result: await target.score(judge, base, defect, signal) });
  }
  const scoresOf = (base: string, defect: string | null, criterion?: string) => mean(results.flatMap(({ result, ...r }) => r.base === base && r.defect === defect && result.status === 'scored'
    ? [criterion ? VERDICT_POINTS[result.verdicts.find(v => v.criterion === criterion)!.verdict] : result.score] : []));
  const rows = target.bases.flatMap(base => defects.map((defect): CheckRow => {
    const original = scoresOf(base, null), broken = scoresOf(base, defect), id = target.defects[defect]!.criterion, known = original !== null && broken !== null;
    return { base, defect, original, broken, difference: known ? broken - original : null, lower: known ? broken < original : null, criterion: { id, original: scoresOf(base, null, id), broken: scoresOf(base, defect, id) } };
  }));
  return { mode: judge.mode, judge: target.identity(judge), repeat, planned: checksPerRepeat(target) * repeat, cancelled: signal.aborted, rows, results, usage: settings.ledger.snapshot(),
    failures: results.flatMap(({ result, ...r }) => result.status === 'scored' ? [] : [{ ...r, code: result.code }]) };
}
/** Passes only when every repetition was scored: a repetition that failed or never ran would otherwise hide behind the others' average. */
export const judgeCheckPassed = (r: JudgeCheckReport): boolean => r.results.filter(x => x.result.status === 'scored').length === r.planned && r.rows.every(x => x.lower);
export function judgeCheckMarkdown(r: JudgeCheckReport, target: CheckTarget = PLAN_CHECK): string {
  const title = (id: string) => target.criteria.find(c => c.id === id)!.title, { noun } = target;
  const yes = (v: boolean | null) => v === null ? '확인 못 함' : v ? '예' : '**아니오**';
  return `# 채점 모델 점검: ${noun} (${r.mode})\n\n${r.mode === 'live' ? '' : '고정 응답으로 점검 과정만 확인했습니다. 채점 모델의 성능이 아닙니다.\n\n'}일부러 망가뜨린 ${noun}의 점수가 원래 ${noun}보다 낮은지 봅니다. ${target.about}\n\n채점 모델 ${cell(r.judge.model)} · 채점 지시문 ${r.judge.prompt_version} · 반복 ${r.repeat}회${r.usage.spent_usd === null ? '' : ` · 쓴 비용 $${r.usage.spent_usd.toFixed(4)} / 상한 $${r.usage.limit_usd}`}${r.usage.budget_stopped ? '\n\n**비용 상한 때문에 멈췄습니다.**' : ''}\n\n`
    + `| 요청 | 망가뜨린 점 | 원래 | 망가뜨린 ${noun} | 차이 | 더 낮은가 | 노린 기준 | 그 기준의 점수 |\n|---|---|---:|---:|---:|---|---|---|\n`
    + r.rows.map(x => `| ${x.base} | ${target.defects[x.defect]!.label} | ${points(x.original)} | ${points(x.broken)} | ${points(x.difference)} | ${yes(x.lower)} | ${title(x.criterion.id)} | ${points(x.criterion.original)} → ${points(x.criterion.broken)} |`).join('\n')
    + `\n\n채점하지 못한 것: ${r.failures.length ? r.failures.map(f => `${f.base} / ${f.defect ? target.defects[f.defect]!.label : `원래 ${noun}`} / ${f.repetition} (${f.code})`).join(', ') : '없음'}\n`;
}

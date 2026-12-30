import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APPENDED_NOTICE, finalOutput, judgeAnswer, pieces, MIN_PIECES } from '../src/execution/final-output.js';
import { executeDraft, type ExecutionRecord } from '../src/execution/run.js';
import { resumeExecution } from '../src/execution/resume.js';
import { reportMarkdown } from '../src/execution/report.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { validateDraft } from '../src/generator/validate.js';

// KAN-105: a passed review that answers with its opinion does not become the final result. Fixed responses, made-up texts.
const TALK = `# 동네 도서관 야간 개방 제안
퇴근 뒤에 책을 빌리려는 주민은 많지만 도서관은 저녁 여섯 시에 문을 닫습니다. 지난달 설문에서 주민 212명 가운데 147명이 밤 아홉 시까지 열면 이용하겠다고 답했습니다.
화요일과 목요일 이틀만 먼저 밤 아홉 시까지 열어 봅니다. 자원봉사자 두 명과 사서 한 명이 근무하고, 어린이실은 평소처럼 여섯 시에 닫습니다.
석 달 동안 드는 비용은 인건비와 전기 요금을 합쳐 약 420만 원입니다. 시범 운영이 끝나면 방문자 수와 대출 권수를 보고 계속할지 정합니다.`;
const SLIDES = `# 슬라이드 구성
1. 표지: 불 켜진 창문 사진과 발표자 이름을 크게 둡니다.
2. 왜 지금인가: 원형 그래프 하나로 응답 비율을 보여 주고 글은 두 줄만 씁니다.
3. 운영 시간표: 요일별 표에서 바뀌는 칸만 노란색으로 칠합니다.
4. 예산: 막대그래프로 항목을 나누고 합계는 오른쪽 위에 적습니다.
5. 마무리: 청중에게 부탁할 일 한 가지와 연락처, 질문 받는 순서를 넣습니다.`;
const OPINION = `# 최종 점검
## 충족된 항목
- 요청한 두 산출물이 모두 있고 앞뒤 흐름이 자연스럽습니다.
- 과장하거나 추측한 표현이 보이지 않습니다.
## 보완이 필요한 항목
- 대상과 말투가 정해지지 않아 분량을 맞추기 어렵습니다.
- 사례를 더하면 설득력이 좋아집니다.
전체적으로 조건을 만족하므로 통과로 판정합니다.`;
/** An opinion that names what it checked, as in the recorded failure (0.53 of its pieces came from the drafts). */
const QUOTING = `도서관 야간 개방 제안과 슬라이드 구성을 확인했습니다.
- 설문에서 주민 212명 가운데 147명이 답했습니다: 숫자가 맞습니다.
- 화요일과 목요일 이틀만 운영: 두 글에서 같습니다.
- 비용 약 420만 원: 막대그래프 항목과 맞습니다.
- 표지와 연락처: 빠진 내용 없음. 흐름이 자연스러워 통과입니다.`;
const edit = (text: string) => text.replaceAll('습니다.', '어요.').replace('지난달 설문에서', '지난달에 한 설문에서').replace('크게 둡니다', '크게 넣습니다').replace('먼저', '우선');

const port = (name: string) => ({ name, type: 'text' as const, description: `${name} 자료`, required: true, fields: [] });
type Node = { from?: string[]; name?: string; ports?: string[]; partial?: boolean; ask?: boolean };
/** A hand-written plan: the last node is the final review, which also reads the input. */
function plan(spec: Record<string, Node>) {
  const ids = Object.keys(spec), review = ids.at(-1)!, draft = sampleDraft();
  const portsOf = (id: string) => id === 'input' ? ['source'] : spec[id]!.ports ?? ['result'];
  const nodes: any[] = [{ id: 'input', type: 'input', name: '입력', input_ports: [], output_ports: [port('source')], task: null }], edges: any[] = [];
  const link = (from: string, id: string) => portsOf(from).map(p => { edges.push({ source_node: from, source_port: p, target_node: id, target_port: `${from}_${p}` }); return port(`${from}_${p}`); });
  for (const id of ids) {
    const s = spec[id]!, from = [...(s.from ?? ['input']), ...(id === review ? ['input'] : [])];
    nodes.push({ id, type: 'work_step', name: s.name ?? id, input_ports: from.flatMap(f => link(f, id)), output_ports: portsOf(id).map(port),
      task: { kind: id === review ? 'final_review' : 'work', purpose: '목적', instructions: '지시', completion_criteria: ['완료 기준'],
        rationale: { kind: 'model_proposal', reference_id: null, location: null, reason: '이유' }, prerequisites: [], required_tools: [], missing_capabilities: [],
        requirement_refs: draft.intent.requirements, partial_input: !!s.partial, ...(s.ask ? { hitl_policy: 'before_run', hitl_reason: '확인' } : {}) } });
  }
  nodes.push({ id: 'output', type: 'output', name: '출력', input_ports: link(review, 'output'), output_ports: [], task: null });
  const saved = { outcome: 'draft', request: DEMO_REQUEST, response: { ...draft, workflow: { name: '계획', nodes, edges } } };
  assert.deepEqual(validateDraft(saved.response, DEMO_REQUEST).validation.errors, []);
  return saved;
}
type Answer = string | Record<string, string> | null;
/** answers: each node's answers in turn (the last one repeats). null: broken JSON. verdicts: the review's, in turn (then pass). */
function model(answers: Record<string, Answer[]>, verdicts: string[] = [], extra: object = {}) {
  const calls: string[] = [], turn: Record<string, number> = {};
  let round = 0;
  return { calls, call: async (raw: string) => {
    const p = JSON.parse(raw), id = p.node.id as string, list = answers[id]!; calls.push(id);
    const a = list[Math.min(turn[id] ?? 0, list.length - 1)]!; turn[id] = (turn[id] ?? 0) + 1;
    if (a === null) return 'not json';
    const review = p.task.kind === 'final_review', verdict = review ? verdicts[round++] ?? 'pass' : null;
    return JSON.stringify({ outputs: typeof a === 'string' ? { [p.output_ports[0].name]: a } : a, verdict, issues: verdict === 'needs_revision' ? ['고칠 점'] : [], ...(review ? extra : {}) });
  } };
}
const sig = () => new AbortController().signal, INPUTS = { source: '요청 원문' }, OPTIONS = { concurrency: 1, retryDelayMs: 0 };
const start = (saved: unknown, m: ReturnType<typeof model>) => executeDraft(saved, INPUTS, m.call, sig(), OPTIONS);
const resume = (old: ExecutionRecord, m: ReturnType<typeof model>, options: Parameters<typeof resumeExecution>[4] = {}) => resumeExecution(structuredClone(old), m.call, sig(), {}, options);
const TWO = () => plan({ talk: { name: '발표 글' }, slides: { name: '슬라이드\n구성' }, review: { from: ['talk', 'slides'] } });
const text = (r: ExecutionRecord) => r.output.review_result;

test('통과한 검토가 의견을 내면 최종 결과는 검토한 결과물 전부이고, 모델을 더 부르지 않으며 의견은 검토 단계에만 남는다', async () => {
  const m = model({ talk: [TALK], slides: [SLIDES], review: [OPINION] }), r = await start(TWO(), m);
  assert.equal(r.status, 'completed'); assert.deepEqual(m.calls, ['talk', 'slides', 'review']);
  assert.deepEqual(r.output, { review_result: `## 발표 글\n\n${TALK}\n\n## 슬라이드 구성\n\n${SLIDES}` });
  assert.deepEqual(r.output_from, { kind: 'drafts', nodes: ['talk', 'slides'] });
  assert.equal(r.steps.at(-1)!.outputs.result, OPINION);
  assert.equal(reportMarkdown(r), text(r) + '\n');
});
test('결과물이 하나면 제목을 붙이지 않고 그대로 쓴다', async () => {
  const r = await start(plan({ talk: {}, review: { from: ['talk'] } }), model({ talk: [TALK], review: [OPINION] }));
  assert.deepEqual(r.output, { review_result: TALK }); assert.deepEqual(r.output_from, { kind: 'drafts', nodes: ['talk'] });
});
test('다른 작업도 읽는 중간 작업의 결과도 검토가 읽었으면 의견 대신 함께 나간다', async () => {
  const r = await start(plan({ talk: {}, slides: { from: ['talk'] }, review: { from: ['talk', 'slides'] } }), model({ talk: [TALK], slides: [SLIDES], review: [OPINION] }));
  assert.ok(text(r)!.includes(TALK) && text(r)!.includes(SLIDES)); assert.deepEqual(r.output_from!.nodes, ['talk', 'slides']);
});
test('다듬어 온전히 낸 답은 그대로 최종 결과가 된다', async () => {
  assert.notEqual(edit(TALK), TALK);
  for (const [saved, answer] of [[plan({ talk: {}, review: { from: ['talk'] } }), edit(TALK)], [TWO(), `${edit(TALK)}\n\n---\n\n${edit(SLIDES)}`]] as const) {
    const r = await start(saved, model({ talk: [TALK], slides: [SLIDES], review: [answer] }));
    assert.deepEqual(r.output, { review_result: answer }); assert.equal('output_from' in r, false);
  }
});
test('초안보다 훨씬 길게 보탠 답도 초안이 들어 있으면 그대로 쓴다', async () => {
  const answer = `${edit(TALK)}\n\n${ENGLISH}\n\n${REPORT}`, r = await start(plan({ talk: {}, review: { from: ['talk'] } }), model({ talk: [TALK], review: [answer] }));
  assert.equal(text(r), answer); assert.equal(r.output_from, undefined);
});
test('초안의 낱말을 많이 옮겨 적은 의견도 결과물로 보지 않는다', async () => {
  const said = [...pieces(QUOTING)], drafts = pieces(TALK + '\n' + SLIDES), from = said.filter(p => drafts.has(p)).length / said.length;
  assert.ok(from > 0.5 && from < 0.7, `의견의 조각이 초안에서 온 비율 ${from.toFixed(2)}`);
  const r = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [QUOTING] }));
  assert.equal(r.output_from!.kind, 'drafts'); assert.ok(!text(r)!.includes(QUOTING));
});
test('결과물 하나를 통째로 빼면 검토의 답 뒤에 붙이고, 조금이라도 줄여 넣었으면 붙이지 않는다', async () => {
  const lost = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [edit(TALK)] }));
  assert.equal(text(lost), `${edit(TALK)}\n\n${APPENDED_NOTICE}\n\n## 슬라이드 구성\n\n${SLIDES}`);
  assert.deepEqual(lost.output_from, { kind: 'review_and_drafts', nodes: ['slides'] });
  const short = `${edit(TALK)}\n\n발표 화면에는 원형 그래프 하나로 응답 비율을, 막대그래프로 예산 항목을 보여 줍니다.`;
  const kept = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [short] }));
  assert.equal(text(kept), short); assert.equal(kept.output_from, undefined);
});
/** Share of the pieces of `part` that are in `whole`. */
const kept = (part: string, whole: string) => { const all = pieces(whole), own = [...pieces(part)]; return own.filter(p => all.has(p)).length / own.length; };
const between = (value: number, low: number, high: number) => assert.ok(value > low && value < high, `${low} < ${value.toFixed(3)} < ${high}`);

const CHECKS = `| 문장 | 근거 | 판정 |
| --- | --- | --- |
| 응답자 212명 | 설문지 묶음 1쪽 | 일치 |
| 인건비 단가 | 구청 고시 별표 2 | 일치 |
| 폐관 시각 | 누리집 이용 안내 | 일치 |
| 봉사자 인원 | 신청 명단 | 이름 하나가 겹쳐 재확인 필요 |`;
const OPTION = `# 새벽 무인 대출함 제안
건물 바깥에 대출함 네 칸을 두고, 앱으로 예약한 책을 넣어 둡니다. 이용자는 문자로 받은 번호를 눌러 언제든 꺼냅니다.
설치비는 한 번에 1,900만 원이 들지만 근무자를 늘리지 않아도 됩니다. 겨울에는 기기가 얼 수 있어 덮개와 난방선이 필요합니다.`;
test('결과물이 아닌 끝 작업(점검 목록, 고르지 않은 안)의 글도 붙지만, 검토의 답이 그대로 앞에 오고 덧붙인 것임을 알린다', async () => {
  const checked = plan({ talk: {}, check: { name: '사실 확인', from: ['talk'] }, review: { from: ['talk', 'check'] } });
  const chosen = plan({ talk: { name: '1안' }, option: { name: '2안' }, review: { from: ['talk', 'option'] } });
  for (const [saved, id, name, extra] of [[checked, 'check', '사실 확인', CHECKS], [chosen, 'option', '2안', OPTION]] as const) {
    const r = await start(saved, model({ talk: [TALK], [id]: [extra], review: [edit(TALK)] }));
    assert.equal(text(r), `${edit(TALK)}\n\n> 아래는 최종 검토의 답에 없어서 덧붙인 단계의 결과입니다.\n\n## ${name}\n\n${extra}`);
    assert.deepEqual(r.output_from, { kind: 'review_and_drafts', nodes: [id] });
  }
});
test('놓치는 경우(문서의 한계): 한 문장으로 언급한 결과물과 아주 짧은 결과물은 빠져도 붙이지 않는다', async () => {
  const mention = '슬라이드는 표지부터 예산, 마무리까지 순서가 좋고 표와 막대그래프도 알맞습니다.', short = '불 켜진 도서관에서 저녁에 만나요';
  between(kept(SLIDES, `${edit(TALK)}\n${mention}`), 0.05, 0.5); assert.ok(pieces(short).size < MIN_PIECES);
  for (const [slides, answer] of [[SLIDES, `${edit(TALK)}\n\n${mention}`], [short, edit(TALK)]] as const) {
    const r = await start(TWO(), model({ talk: [TALK], slides: [slides], review: [answer] }));
    assert.equal(text(r), answer); assert.equal(r.output_from, undefined);
  }
});
test('중간 작업의 결과물만 빼면 붙이지 않는다', async () => {
  const r = await start(plan({ talk: {}, slides: { from: ['talk'] }, review: { from: ['talk', 'slides'] } }), model({ talk: [TALK], slides: [SLIDES], review: [edit(SLIDES)] }));
  assert.equal(text(r), edit(SLIDES)); assert.equal(r.output_from, undefined);
});
const [HEAD, SURVEY, DAYS, COST] = TALK.split('\n') as [string, string, string, string];
test('다른 결과물이 온전하지 않으면(절반 남짓만 남음) 빠진 결과물이 있어도 붙이지 않는다', async () => {
  const answer = `${HEAD}\n${SURVEY}\n${DAYS.slice(0, 40)}`;
  between(kept(TALK, answer), 0.5, 0.7); assert.ok(kept(SLIDES, answer) < 0.05 + kept(SLIDES, TALK));
  const r = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [answer] }));
  assert.equal(text(r), answer); assert.equal(r.output_from, undefined);
});
test('많이 고친 답은 결과물의 절반 넘게 남아 있으면 그대로 쓰고, 절반에 못 미치면 결과물로 바꾼다', async () => {
  const saved = plan({ talk: {}, review: { from: ['talk'] } });
  for (const [answer, low, high, used] of [[`${HEAD}\n${SURVEY}\n${DAYS.slice(0, 40)}\n\n${OPINION}`, 0.5, 0.7, true], [`${HEAD}\n${DAYS}\n\n${OPINION}`, 0.35, 0.5, false]] as const) {
    between(kept(TALK, answer), low, high); assert.ok(kept(answer, TALK) < 0.7, '줄인 글은 아니다');
    const r = await start(saved, model({ talk: [TALK], review: [answer] }));
    assert.equal(text(r), used ? answer : TALK); assert.equal(r.output_from?.kind, used ? undefined : 'drafts');
  }
});
test('갈래 둘을 하나로 합쳐 줄인 답은 원본마다 조금만 남아도 그대로 쓴다', async () => {
  const merged = `화요일과 목요일 이틀만 먼저 밤 아홉 시까지 열어 봅니다. 석 달 동안 드는 비용은 약 420만 원입니다.
발표에서는 원형 그래프로 응답 비율을 보여 주고, 요일별 표에서 바뀌는 칸만 노란색으로 칠합니다.`;
  const said = pieces(merged);
  for (const d of [TALK, SLIDES]) { const own = [...pieces(d)]; assert.ok(own.filter(p => said.has(p)).length / own.length < 0.5, '원본 하나와만 견주면 모자라는 답'); }
  const r = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [merged] }));
  assert.equal(text(r), merged); assert.equal(r.output_from, undefined);
});
test('짧은 답과 한 문장 결과물은 검토 의견으로 보지 않는다', async () => {
  const one = plan({ talk: {}, review: { from: ['talk'] } });
  for (const [draft, answer] of [['네', '예, 가능합니다.'], ['서울', '서울입니다.'], ['회의는 3시로 옮기는 편이 좋겠습니다.', '회의를 오후 세 시로 미루세요.'], ['Paris', 'The capital is Paris.'],
    [TALK, '화요일과 목요일 이틀만 먼저 밤 아홉 시까지 열어 봅니다.'], [TALK, '약 420만 원입니다.']] as const) {
    const r = await start(one, model({ talk: [draft], review: [answer] }));
    assert.equal(text(r), answer, draft); assert.equal(r.output_from, undefined);
  }
});

const TABLE = `| 품목 | 수량 | 단가 | 합계 |\n| --- | ---: | ---: | ---: |\n` + Array.from({ length: 14 }, (_, i) => `| 부품 A${i + 1} | ${i + 3} | ${1200 + i * 35} | ${(i + 3) * (1200 + i * 35)} |`).join('\n');
const CODE = '```ts\nexport function median(values: number[]): number {\n  const sorted = [...values].sort((left, right) => left - right);\n  const middle = Math.floor(sorted.length / 2);\n  if (!sorted.length) throw new RangeError("empty list");\n  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;\n}\n```\n빈 목록이면 오류를 던지고, 원래 배열의 순서는 바꾸지 않습니다.';
const ENGLISH = `# Moving the newsletter to Thursdays
Readers open the newsletter most often on Thursday mornings, while the Monday issue competes with a full inbox. Over eight weeks the Thursday test group opened 41 percent of issues, against 29 percent for Monday.
We suggest sending every issue on Thursday at 7 a.m. starting in March. The editor closes the text on Tuesday, the designer finishes the layout on Wednesday, and support staff get the final copy that evening.
If the open rate falls below 35 percent for three issues in a row, the team returns to the old schedule.`;
const ENGLISH_OPINION = `Review summary. The draft meets the request and its structure is clear. All of the required points are covered, and the tone is appropriate for the audience.
No unsupported claims were found. It could be stronger with an example and a short introduction, and the length should be checked against the brief. Overall the result is acceptable and passes.`;
const REPORT = `# 검토 결과
## 충족된 항목
- 계약서 3조의 납품 기한은 6월 말로 분명합니다.
- 8조의 비밀 유지 기간은 계약이 끝난 뒤 2년입니다.
## 보완이 필요한 항목
- 5조의 지체 보상금 비율이 비어 있어 숫자를 적어야 합니다.
- 11조의 관할 법원이 본문과 부칙에서 서로 다릅니다.
전체적으로 두 조항을 고친 뒤 서명하기를 권합니다.`;
for (const [name, draft, same, opinion] of [
  ['표가 많은 결과물', TABLE, TABLE.replace('| 품목 |', '| 부품 이름 |').replace('| 부품 A3 |', '| 부품 A3(대체품) |'), OPINION],
  ['코드가 많은 결과물', CODE, CODE.replaceAll('sorted', 'ordered').replace('던지고', '내고'), OPINION],
  ['영어 결과물', ENGLISH, ENGLISH.replace('We suggest sending', 'We propose to send').replace('most often', 'mostly').replace('in a row', 'running'), ENGLISH_OPINION],
  ['검토 보고서를 써 달라는 요청의 결과물', REPORT, REPORT.replace('분명합니다', '명확합니다').replace('권합니다', '권장합니다'), OPINION],
] as const) test(`${name}: 다듬은 답은 그대로 쓰고, 의견은 결과물로 바꾼다`, async () => {
  const saved = plan({ talk: {}, review: { from: ['talk'] } });
  assert.notEqual(same, draft);
  const kept = await start(saved, model({ talk: [draft], review: [same] }));
  assert.equal(text(kept), same); assert.equal(kept.output_from, undefined);
  const changed = await start(saved, model({ talk: [draft], review: [opinion] }));
  assert.equal(text(changed), draft); assert.equal(changed.output_from!.kind, 'drafts');
});
test('영어 결과물 둘을 합쳐 줄인 답은 그대로 쓴다', () => {
  const other = 'The design team rebuilt the sign-up page. New visitors now fill in two fields instead of six, and the button stays visible on small screens. Registrations rose from 310 to 455 a week. The next step is a shorter welcome message with one link to the archive.';
  const answer = 'Every issue goes out on Thursday at 7 a.m. starting in March. The sign-up page now has two fields instead of six, and registrations rose to 455 a week.';
  const drafts = [ENGLISH, other].map((t, i) => ({ node: `n${i}`, name: `n${i}`, text: t, end: true }));
  assert.equal(judgeAnswer(answer, drafts).kind, 'review'); assert.equal(judgeAnswer(ENGLISH_OPINION, drafts).kind, 'drafts');
});

test('자동 수정 뒤에 의견을 내면 고친 결과물이 나가고, 수정을 요청한 답은 지금처럼 확인 필요로 끝난다', async () => {
  const saved = plan({ talk: {}, review: { from: ['talk'] } }), fixed = TALK.replace('420만', '390만');
  const m = model({ talk: [TALK, fixed], review: [OPINION] }, ['needs_revision']), r = await start(saved, m);
  assert.deepEqual(m.calls, ['talk', 'review', 'talk', 'review']); assert.equal(text(r), fixed);
  const stopped = await start(saved, model({ talk: [TALK], review: [OPINION] }, ['needs_revision', 'needs_revision', 'needs_revision']));
  assert.equal(stopped.status, 'needs_review'); assert.deepEqual(stopped.output, {}); assert.equal(stopped.output_from, undefined);
});
test('확보된 결과로 계속한 실행도 검사하고, 의견 대신 결과물을 쓰면 빠진 단계를 알린다', async () => {
  const saved = plan({ talk: { name: '발표 글' }, slides: { name: '슬라이드\n구성' }, review: { from: ['talk', 'slides'], partial: true } });
  const old = await start(saved, model({ talk: [TALK], slides: [null] }));
  assert.equal(old.status, 'failed');
  const m = model({ review: [OPINION] }), r = await resume(old, m, { exclude: ['slides'] });
  assert.deepEqual(m.calls, ['review']); assert.deepEqual(r.partial, { excluded: ['slides'] });
  assert.equal(text(r), `> 빠진 단계: 슬라이드 구성. 이 결과에는 그 단계의 내용이 들어 있지 않습니다.\n\n${TALK}`);
  const answer = `${edit(TALK)}\n\n슬라이드 구성은 빠졌습니다.`;
  assert.equal(text(await resume(old, model({ review: [answer] }), { exclude: ['slides'] })), answer);
});
test('제외한 단계 때문에 막힌 단계의 이름도 맨 위 안내에 나온다', async () => {
  const saved = plan({ facts: { name: '자료 조사' }, slides: { name: '슬라이드', from: ['facts'] }, talk: { name: '발표 글' }, review: { from: ['slides', 'talk'], partial: true } });
  const old = await start(saved, model({ facts: [null], talk: [TALK] })), r = await resume(old, model({ review: [OPINION] }), { exclude: ['facts'] });
  assert.equal(r.node_runs!.find(n => n.node_id === 'slides')!.status, 'blocked');
  assert.equal(text(r), `> 빠진 단계: 자료 조사, 슬라이드. 이 결과에는 그 단계의 내용이 들어 있지 않습니다.\n\n${TALK}`);
});
test('이어하기와 이 단계부터 다시로 만든 실행의 최종 결과에도 같은 검사가 된다', async () => {
  const old = await start(TWO(), model({ talk: [TALK], slides: [SLIDES], review: [null] }));
  assert.equal(old.status, 'failed');
  const m = model({ review: [OPINION] }), r = await resume(old, m);
  assert.deepEqual(m.calls, ['review']); assert.equal(r.reused_steps, 2);
  assert.deepEqual(r.output_from, { kind: 'drafts', nodes: ['talk', 'slides'] }); assert.ok(text(r)!.includes(TALK) && text(r)!.includes(SLIDES));
  // Again from a finished run: the good answer of the new run is used as is, and the mark does not carry over.
  const again = await resume(r, model({ review: [`${TALK}\n\n${SLIDES}`] }), { from: ['review'] });
  assert.equal(text(again), `${TALK}\n\n${SLIDES}`); assert.equal('output_from' in again, false);
  // Interrupted after the review was saved: the replay reaches the same result without a model call.
  const { output_from: _from, ...cut } = structuredClone(r), none = model({});
  const replayed = await resume({ ...cut, status: 'running', output: {} } as ExecutionRecord, none);
  assert.deepEqual(none.calls, []); assert.deepEqual([replayed.output, replayed.output_from], [r.output, r.output_from]);
});
test('승인으로 이은 실행의 최종 결과에도 같은 검사가 된다', async () => {
  const waiting = await start(plan({ talk: {}, slides: {}, review: { from: ['talk', 'slides'], ask: true } }), model({ talk: [TALK], slides: [SLIDES] }));
  assert.equal(waiting.status, 'waiting_approval'); assert.deepEqual(waiting.output, {});
  const m = model({ review: [OPINION] }), r = await resume(waiting, m, { decide: { approve: ['review'], decidedAt: '2026-12-30T00:00:00.000Z' } });
  assert.deepEqual(m.calls, ['review']); assert.equal(r.status, 'completed');
  assert.deepEqual(r.output_from, { kind: 'drafts', nodes: ['talk', 'slides'] });
});

test('의견 자리(review_notes)는 최종 검토에만 있고, 받은 의견은 저장하지 않으며 잘못된 값이어도 검토를 실패시키지 않는다', async () => {
  const seen: any[] = [];
  for (const notes of [['제목을 바꾸면 좋다'], [], '문자열', undefined]) {
    const m = model({ talk: [TALK], review: [TALK] }, [], notes === undefined ? {} : { review_notes: notes });
    const r = await executeDraft(plan({ talk: {}, review: { from: ['talk'] } }), INPUTS, async (raw, _s, wire) => { seen.push({ p: JSON.parse(raw), schema: wire!.schema }); return m.call(raw); }, sig(), OPTIONS);
    assert.equal(r.status, 'completed'); assert.deepEqual(Object.keys(r.steps.at(-1)!).sort(), ['attempt', 'issues', 'node_id', 'outputs', 'verdict']);
    assert.ok(!JSON.stringify(r).includes('제목을 바꾸면'));
  }
  const [work, review] = seen;
  assert.ok(!JSON.stringify(work).includes('review_notes'));
  assert.deepEqual(Object.keys(review.schema.properties), ['review_notes', 'outputs', 'verdict', 'issues']);
  assert.deepEqual(review.schema.required, ['review_notes', 'outputs', 'verdict', 'issues']);
  // What the reader has to know stays in the result (decision 2026-12-30).
  assert.match(review.p.review_notes_rules, /한계, 미확인 사항, 판단 유보는 review_notes로 옮기지 말고 산출물 안에/);
});
test('출력 포트가 여럿인 단계와 검토: 한 단계의 결과는 한 제목 아래에 모으고, 의견이면 첫 포트에만 결과물을 둔다', () => {
  const saved = plan({ both: { name: '자료', ports: ['talk', 'slides'] }, note: { name: '메모' }, review: { from: ['both', 'note'], ports: ['report', 'memo'] } });
  const results = new Map([['both', { talk: TALK, slides: SLIDES }], ['note', { result: '짧은 메모' }]]);
  const run = (routed: Record<string, string>) => finalOutput(saved.response.workflow as any, routed, results, new Set());
  assert.deepEqual(run({ report: OPINION, memo: '통과' }), { output: { report: `## 자료\n\n${TALK}\n\n${SLIDES}\n\n## 메모\n\n짧은 메모` }, output_from: { kind: 'drafts', nodes: ['both', 'note'] } });
  const good = { report: `${TALK}\n\n${SLIDES}`, memo: OPINION };
  assert.deepEqual(run(good), { output: good });
});
test('비교 조각: 한글은 두 글자, 영어와 숫자는 낱말이고 기호와 띄어쓰기는 세지 않는다', () => {
  assert.deepEqual([...pieces('**가 나다** Open-Rate 41%')], ['가나', '나다', 'open', 'rate', '41']);
  assert.equal(pieces('| --- | ✅ |').size, 0);
  assert.ok(pieces(TABLE).size >= MIN_PIECES);
});

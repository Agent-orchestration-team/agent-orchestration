import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { DraftResponseSchema, GeneratorRequestSchema, hitlPolicy, responseJsonSchema, type DraftResponse, type GeneratorRequest } from '../src/generator/schema.js';
import { validateDraft, MAX_APPROVAL_POINTS } from '../src/generator/validate.js';
import { generateWorkflow } from '../src/generator/generate.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { buildContext, SYSTEM_PROMPT } from '../src/generator/prompt.js';
import { createGenerationProvider, type GenerationProvider } from '../src/generator/provider.js';
import { draftRevisionRequest } from '../src/generator/revise.js';
import { diffDrafts, revisionReport } from '../src/generator/revision-report.js';
import { executeDraft, type StepCall } from '../src/execution/run.js';

// KAN-63 (approval design A1): plans may mark a work step "ask before it runs" (task.hitl_policy, task.hitl_reason).
// KAN-75 (A2): the model writes the mark too, when the user asked to confirm. The replies here are fixed: they show what the
// generation path accepts, keeps and sends, not whether a real model follows the prompt rule (Live evaluation).
const input = () => structuredClone(DEMO_REQUEST);
const node = (d: DraftResponse, id: string) => d.workflow!.nodes.find(n => n.id === id)!;
const task = (d: DraftResponse, id: string) => node(d, id).task as Record<string, unknown>;
const checked = (d: unknown) => validateDraft(d, input());
const codes = (d: unknown) => checked(d).validation.errors.map(e => e.code);
const WORK_STEPS = ['summarize', 'compare', 'recommend', 'write', 'review'];
function marked(ids: string[], reason?: string): DraftResponse {
  const d = sampleDraft();
  for (const id of ids) Object.assign(task(d, id), { hitl_policy: 'before_run' }, reason === undefined ? {} : { hitl_reason: reason });
  return d;
}
/** A model reply in the sent schema: every task has both fields, null for "no reason". */
function reply(marks: Record<string, string | null> = {}, request: GeneratorRequest = DEMO_REQUEST): DraftResponse {
  const d = sampleDraft(request);
  if (request.draft_revision) d.intent = { ...structuredClone(request.draft_revision.previous_draft.intent), requirements: [...request.confirmed_requirements] };
  for (const n of d.workflow!.nodes) if (n.task) Object.assign(n.task, n.id in marks ? { hitl_policy: 'before_run', hitl_reason: marks[n.id] } : { hitl_policy: 'none', hitl_reason: null });
  return d;
}
/** A plan written before the marks existed: neither field on any task. */
function unmarked(): DraftResponse {
  const d = sampleDraft();
  for (const n of d.workflow!.nodes) if (n.task) { delete n.task.hitl_policy; delete n.task.hitl_reason; }
  return d;
}
const marksOf = (d: DraftResponse) => Object.fromEntries(d.workflow!.nodes.filter(n => hitlPolicy(n.task) === 'before_run').map(n => [n.id, n.task!.hitl_reason ?? null]));
function sequence(values: unknown[]): GenerationProvider & { contexts: string[] } {
  let index = 0; const contexts: string[] = [];
  return { model: 'test-only', mode: 'test', contexts, async generate(call) {
    contexts.push(call.context);
    return { value: values[Math.min(index++, values.length - 1)], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, response_id: null };
  } };
}

test('계획 스키마는 작업 단계의 hitl_policy·hitl_reason을 받는다', () => {
  const d = marked(['write'], '보고서를 쓰기 전에 사용자가 비교 결과를 확인하기로 했습니다.');
  const r = checked(d);
  assert.deepEqual(r.validation.errors, []);
  assert.equal(node(r.response!, 'write').task!.hitl_policy, 'before_run');
  assert.equal(node(r.response!, 'write').task!.hitl_reason, '보고서를 쓰기 전에 사용자가 비교 결과를 확인하기로 했습니다.');
  // The final review is a work step too.
  assert.deepEqual(codes(marked(['review'])), []);
  // The reason is optional; "none" may be written out.
  assert.deepEqual(codes(marked(['compare'])), []);
  const none = sampleDraft(); task(none, 'compare').hitl_policy = 'none';
  assert.deepEqual(codes(none), []);
  assert.equal(hitlPolicy(node(checked(none).response!, 'compare').task), 'none');
});

test('표시가 없는 옛 계획은 바뀌지 않고 그대로 읽히며 확인하지 않는 단계("none")다', () => {
  const old = unmarked();
  assert.ok(!JSON.stringify(old).includes('hitl_'));
  const r = checked(old);
  assert.equal(r.validation.passed, true);
  // No default is filled in: the parsed plan is the plan, so stored plans and run snapshots stay byte-for-byte the same.
  assert.deepEqual(r.response, DraftResponseSchema.parse(old));
  assert.ok(!JSON.stringify(r.response).includes('hitl_'));
  for (const n of r.response!.workflow!.nodes) assert.equal(hitlPolicy(n.task), 'none');
  assert.equal(hitlPolicy(null), 'none');
});

test('잘못된 값·길이는 스키마 오류다', () => {
  const wrong = sampleDraft(); task(wrong, 'write').hitl_policy = 'always';
  assert.deepEqual(codes(wrong), ['SCHEMA_INVALID']);
  const flag = sampleDraft(); task(flag, 'write').hitl_policy = true;
  assert.deepEqual(codes(flag), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'], '')), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'], '   ')), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'], '가'.repeat(401))), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'], '가'.repeat(400))), []);
});

test('확인 이유는 한 줄이다: 내부 줄바꿈은 스키마 오류, 앞뒤 공백은 지운다', () => {
  // CR, LF and the other mandatory breaks of UAX #14: VT, FF, NEL, LINE SEPARATOR, PARAGRAPH SEPARATOR.
  for (const reason of ['\n', '\r\n', '\r', ...[0x0b, 0x0c, 0x85, 0x2028, 0x2029].map(c => String.fromCodePoint(c))].map(x => `첫 줄${x}둘째 줄`)) {
    const errors = checked(marked(['write'], reason)).validation.errors;
    assert.deepEqual(errors.map(e => [e.code, e.path]), [['SCHEMA_INVALID', 'workflow.nodes.4.task.hitl_reason']]);
    assert.equal(errors[0]!.message, '확인 이유는 한 줄이어야 합니다.');
  }
  assert.deepEqual(codes(marked(['write'], '')), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'], '\n')), ['SCHEMA_INVALID']);
  // Surrounding whitespace, line breaks included, is trimmed; the reason may still be omitted.
  const trimmed = checked(marked(['write'], '  \n한 줄 이유\n  '));
  assert.deepEqual(trimmed.validation.errors, []);
  assert.equal(node(trimmed.response!, 'write').task!.hitl_reason, '한 줄 이유');
  assert.deepEqual(codes(marked(['write'], '가'.repeat(400))), []);
  assert.deepEqual(codes(marked(['write'], '가'.repeat(401))), ['SCHEMA_INVALID']);
  assert.deepEqual(codes(marked(['write'])), []);
});

test(`실행 전 확인은 한 계획에 ${MAX_APPROVAL_POINTS}개까지이고 넘으면 계획 검사 오류다`, () => {
  assert.equal(MAX_APPROVAL_POINTS, 3);
  assert.deepEqual(codes(marked(WORK_STEPS.slice(0, 3))), []);
  const over = checked(marked(WORK_STEPS.slice(0, 4))).validation;
  assert.equal(over.passed, false);
  assert.deepEqual(over.errors.map(e => [e.code, e.node_id, e.path]), [['APPROVAL_POINT_LIMIT', null, 'workflow.nodes']]);
  assert.match(over.errors[0]!.message, /3개까지.*지금 4개/);
  assert.deepEqual(codes(marked(WORK_STEPS)), ['APPROVAL_POINT_LIMIT']);
  // "none" marks do not count.
  const mixed = marked(WORK_STEPS.slice(0, 3)); task(mixed, 'review').hitl_policy = 'none';
  assert.deepEqual(codes(mixed), []);
});

test('확인 이유는 실행 전 확인 단계에만 둔다(더 좁은 쪽)', () => {
  for (const policy of [undefined, 'none']) {
    const d = unmarked();
    Object.assign(task(d, 'write'), policy ? { hitl_policy: policy } : {}, { hitl_reason: '확인합니다.' });
    const errors = checked(d).validation.errors;
    assert.deepEqual(errors.map(e => [e.code, e.node_id, e.path]), [['APPROVAL_REASON_WITHOUT_POINT', 'write', 'workflow.nodes.4.task.hitl_reason']]);
  }
});

test('Input·Output 노드는 task가 null이라 표시를 둘 자리가 없다(기존 UNEXPECTED_TASK)', () => {
  const d = sampleDraft();
  (node(d, 'input') as { task: unknown }).task = { ...structuredClone(node(d, 'summarize').task), hitl_policy: 'before_run' };
  assert.ok(codes(d).includes('UNEXPECTED_TASK'));
});

test('보내는 생성 스키마는 두 필드를 모두 요구하고, 이유 없음은 null이다', async () => {
  const schema = responseJsonSchema() as any;
  assert.deepEqual(JSON.parse(await readFile('schemas/workflow-generator-response.schema.json', 'utf8')), schema);
  const sent = schema.properties.workflow.anyOf[0].properties.nodes.items.properties.task.anyOf[0];
  // Strict structured output: every property is required.
  assert.deepEqual([...sent.required].sort(), Object.keys(sent.properties).sort());
  assert.deepEqual(sent.properties.hitl_policy, { type: 'string', enum: ['none', 'before_run'] });
  // The line-break rule is a local check: no new regular expression goes to the providers.
  assert.deepEqual(sent.properties.hitl_reason, { anyOf: [{ type: 'string', minLength: 1, maxLength: 400 }, { type: 'null' }] });
  // Both strict request formats send this schema.
  for (const env of [{ AI_BACKEND: 'direct', OPENAI_API_KEY: 'test-key' }, { AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'test-key' }]) {
    let body: any;
    const provider = createGenerationProvider({ ...env, WORKFLOW_PROVIDER: 'openai', WORKFLOW_MODEL: 'test-model' }, async (_url, init) => {
      body = JSON.parse(String(init!.body)); return new Response('{}', { status: 400 });
    });
    await assert.rejects(provider.generate({ system: SYSTEM_PROMPT, context: buildContext(input()), maxOutputTokens: 1000, signal: new AbortController().signal }));
    const format = env.AI_BACKEND === 'factchat' ? body.response_format.json_schema : body.text.format;
    assert.equal(format.strict, true);
    assert.deepEqual(format.schema, schema);
  }
});

test('저장하는 계획에는 null 이유가 없다', async () => {
  const raw = reply({ write: '비교 결과를 확인하기로 했습니다.', compare: null });
  const r = await generateWorkflow(input(), sequence([raw]));
  assert.equal(r.outcome, 'draft', JSON.stringify(r.validation?.errors));
  assert.equal(r.stats.repairs, 0);
  assert.deepEqual(marksOf(r.response!), { compare: null, write: '비교 결과를 확인하기로 했습니다.' });
  assert.ok(!('hitl_reason' in task(r.response!, 'compare')) && !('hitl_reason' in task(r.response!, 'summarize')));
  // The stored plan is a plan: the plan schema reads it back unchanged, and does not take the null of the reply.
  assert.deepEqual(DraftResponseSchema.parse(r.response), r.response);
  assert.deepEqual(codes(raw), Array(4).fill('SCHEMA_INVALID'));
  // The candidate kept for diagnosis is the reply as received.
  assert.deepEqual(r.attempts[0]!.candidate, raw);
});

test('hitl_policy가 빠진 응답은 none으로 읽지 않고 거부해 보정한다. 저장된 옛 계획은 그대로 읽는다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.', path = 'workflow.nodes.4.task.hitl_policy';
  const missing = reply({ write: reason }); delete task(missing, 'write').hitl_policy; delete task(missing, 'write').hitl_reason;
  const provider = sequence([missing, reply({ write: reason })]);
  const r = await generateWorkflow(input(), provider);
  assert.deepEqual(r.attempts[0]!.validation.errors.map(e => [e.code, e.path]), [['SCHEMA_INVALID', path]]);
  assert.match(r.attempts[0]!.validation.errors[0]!.message, /hitl_policy가 빠졌습니다/);
  assert.deepEqual(JSON.parse(provider.contexts[1]!).repair.previous_candidate, missing);
  assert.deepEqual([r.outcome, r.stats.repairs], ['draft', 1]);
  assert.deepEqual(marksOf(r.response!), { write: reason });
  // Without a repair left the plan is not saved as runnable. A reply without any mark names every step.
  const failed = await generateWorkflow(input(), sequence([unmarked()]), { maxRepairs: 0 });
  assert.deepEqual([failed.outcome, failed.error?.code, failed.response], ['failed', 'VALIDATION_FAILED', null]);
  assert.deepEqual(failed.validation!.errors.map(e => e.path), [1, 2, 3, 4, 5].map(i => `workflow.nodes.${i}.task.hitl_policy`));
  // Only the policy is required here: a missing reason loses no confirmation, and the plan keeps the reason optional.
  const noReason = reply({ write: null }); delete task(noReason, 'write').hitl_reason;
  assert.deepEqual(marksOf((await generateWorkflow(input(), sequence([noReason]))).response!), { write: null });
  // The same plan, stored: still read, checked and revised as a plan that does not ask.
  assert.equal(checked(unmarked()).validation.passed, true);
  const request = draftRevisionRequest({ outcome: 'draft', request: input(), response: unmarked() }, '보고서 단계 이름을 바꿔줘');
  assert.deepEqual(request.draft_revision!.previous_draft, unmarked());
  assert.equal((await generateWorkflow(request, sequence([reply({}, request)]))).stats.repairs, 0);
});

test('학교 Gateway의 Claude(prompt 방식): 형식을 강제하지 않아 hitl_policy가 빠지면 보정을 거친다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.', bodies: any[] = [];
  const missing = reply({ write: reason }); delete task(missing, 'write').hitl_policy; delete task(missing, 'write').hitl_reason;
  const replies = [missing, reply({ write: reason })];
  const provider = createGenerationProvider({ AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'test-key', WORKFLOW_PROVIDER: 'claude', WORKFLOW_MODEL: 'test-model' }, async (_url, init) => {
    bodies.push(JSON.parse(String(init!.body)));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(replies[bodies.length - 1]) } }] });
  });
  assert.equal(provider.structuredMode, 'prompt');
  const r = await generateWorkflow(input(), provider);
  assert.equal(bodies[0].response_format, undefined);
  assert.deepEqual([r.outcome, r.stats.repairs, bodies.length], ['draft', 1, 2], JSON.stringify(r.validation?.errors));
  assert.deepEqual(marksOf(r.response!), { write: reason });
});

const section = (from: string, to: string) => SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf(`\n${from}\n`), SYSTEM_PROMPT.indexOf(`\n${to}\n`));
const lineOf = (text: string, start: string) => text.split('\n').find(l => l.trim().startsWith(start)) ?? assert.fail(start);

test('생성 프롬프트는 승인 근거를 새 계획과 수정으로 나누고 수정·보정에서의 처리를 적는다', () => {
  const rule = section('실행 전 확인(승인 지점):', '초안 수정:');
  const fresh = lineOf(rule, '- draft_revision이 null이면'), revising = lineOf(rule, '- draft_revision이 있으면');
  assert.match(fresh, /승인 근거는 user_request, clarifications의 answer, confirmed_requirements다/);
  // A revision's confirmed_requirements also hold what the previous model wrote.
  assert.match(revising, /승인 근거는 feedback과, 그 feedback 때문에 물어본 질문의 answer뿐이다/);
  assert.match(revising, /user_request, 그 전에 받은 answer, confirmed_requirements는 승인 근거가 아니다/);
  for (const word of ['materials', 'guidance', 'previous_draft', 'previous_candidate', 'human']) assert.ok(lineOf(rule, '- materials와').includes(word), word);
  assert.ok(rule.includes(`${MAX_APPROVAL_POINTS}개까지`));
  const revision = section('초안 수정:', '보정:');
  assert.match(revision, /previous_draft의 값을 그대로 유지한다/);
  assert.match(revision, /confirmed_requirements에 확인하겠다는 문장이 있어도 그것을 이유로 표시를 다시 붙이거나 빼지 않는다/);
  const repair = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf('\n보정:\n'));
  assert.match(lineOf(repair, '- APPROVAL_POINT_LIMIT'), /previous_draft에서 유지할 표시도 아닌/);
  assert.match(lineOf(repair, '- hitl_policy가 빠졌거나'), /none으로만 채우지 말고.*before_run과 한 줄 이유, 아니면 none과 null/);
  assert.match(lineOf(repair, '- hitl_reason이 잘못된 작업'), /APPROVAL_REASON_WITHOUT_POINT.*SCHEMA_INVALID/);
  assert.match(lineOf(repair, '- before_run이면'), /hitl_policy는 유지하고 .*한 줄/);
  assert.match(lineOf(repair, '- none이거나 없으면'), /hitl_reason은 null/);
});

test('계획 수정: 이전 모델만 쓴 확인 문장은 확정 조건에 섞이지만 승인 근거가 되는 자리에는 없다', async () => {
  // Code review of #153: the user never asked to confirm; only the previous model wrote it into intent.requirements.
  const sentence = '보고서를 쓰기 전에 사용자 확인을 받는다', feedback = '보고서 단계 이름을 바꿔줘';
  const byUser = { ...input(), confirmed_requirements: [...input().confirmed_requirements, sentence] };
  const request = draftRevisionRequest({ outcome: 'draft', request: input(), response: sampleDraft(byUser) }, feedback);
  const context = JSON.parse(buildContext(request));
  // The condition itself is kept, and nothing in the context tells whose words it was: the same text as if the user had
  // confirmed it. That is why the rule for a revision leaves confirmed_requirements out.
  assert.ok(context.confirmed_requirements.includes(sentence));
  assert.equal(buildContext(request), buildContext(draftRevisionRequest({ outcome: 'draft', request: byUser, response: sampleDraft(byUser) }, feedback)));
  // The places the rule does take in a revision do not have it.
  assert.equal(context.draft_revision.feedback, feedback);
  assert.deepEqual(context.clarifications, []);
  // Following the rule (no mark before, none asked for) gives a plan that passes with the condition kept and no mark.
  const r = await generateWorkflow(request, sequence([reply({}, request)]));
  assert.equal(r.outcome, 'draft', JSON.stringify(r.validation?.errors));
  assert.equal(r.stats.repairs, 0);
  assert.ok(r.response!.intent.requirements.includes(sentence));
  assert.deepEqual(marksOf(r.response!), {});
  assert.deepEqual(revisionReport(r).changes.filter(c => c.area.includes('hitl_')), []);
});

// Applies the repair rules of the prompt to what the repair request carries. `keep`: steps whose mark the user's words ask
// for, or that the previous plan had.
function repairByRule(context: string, keep: string[]): DraftResponse {
  const { previous_candidate, validation_errors } = JSON.parse(context).repair;
  const nodes = previous_candidate.workflow.nodes;
  const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 400) || '확인하기로 했습니다.';
  const fix = (n: any) => {
    if (n.task.hitl_policy === 'before_run' || keep.includes(n.id)) Object.assign(n.task, { hitl_policy: 'before_run', hitl_reason: oneLine(n.task.hitl_reason) });
    else Object.assign(n.task, { hitl_policy: 'none', hitl_reason: null });
  };
  const limit = () => { for (const n of nodes) if (n.task?.hitl_policy === 'before_run' && !keep.includes(n.id)) Object.assign(n.task, { hitl_policy: 'none', hitl_reason: null }); };
  for (const e of validation_errors) {
    if (e.code === 'APPROVAL_POINT_LIMIT') limit();
    if (/\.hitl_(policy|reason)$/.test(e.path)) fix(nodes[Number(e.path.split('.')[2])]);
  }
  // A schema error hides the later checks: look at every mark in the same repair.
  if (validation_errors.some((e: any) => e.code === 'SCHEMA_INVALID')) {
    for (const n of nodes) if (n.task && n.task.hitl_policy !== 'before_run' && n.task.hitl_reason !== null) fix(n);
    if (nodes.filter((n: any) => n.task?.hitl_policy === 'before_run').length > MAX_APPROVAL_POINTS) limit();
  }
  return previous_candidate;
}

test('보정 지시대로 고친 후보는 한 번에 통과한다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.', broken = '첫 줄\n둘째 줄';
  const edited = (marks: Record<string, string | null>, edits: Record<string, object>) => {
    const d = reply(marks); for (const [id, edit] of Object.entries(edits)) Object.assign(task(d, id), edit); return d;
  };
  const absent = edited({}, { write: { hitl_reason: broken } }); delete task(absent, 'write').hitl_policy;
  const all = Object.fromEntries(WORK_STEPS.map(id => [id, reason]));
  const cases: [name: string, first: DraftResponse, keep: string[], codes: string[], marks: Record<string, string>][] = [
    ['none의 여러 줄 이유', edited({}, { write: { hitl_reason: broken } }), [], ['SCHEMA_INVALID'], {}],
    ['hitl_policy가 없는 여러 줄 이유', absent, [], ['SCHEMA_INVALID', 'SCHEMA_INVALID'], {}],
    ['hitl_policy가 모두 없고 사용자가 확인을 요청한 단계가 있음', unmarked(), ['write'], Array(5).fill('SCHEMA_INVALID'), { write: '확인하기로 했습니다.' }],
    ['hitl_policy 값이 틀림', edited({}, { write: { hitl_policy: 'always' } }), [], ['SCHEMA_INVALID'], {}],
    ['before_run의 여러 줄 이유', reply({ write: broken }), ['write'], ['SCHEMA_INVALID'], { write: '첫 줄 둘째 줄' }],
    ['none의 401자 이유', edited({}, { write: { hitl_reason: '가'.repeat(401) } }), [], ['SCHEMA_INVALID'], {}],
    ['none의 한 줄 이유', edited({ write: reason }, { compare: { hitl_reason: '확인' } }), ['write'], ['APPROVAL_REASON_WITHOUT_POINT'], { write: reason }],
    ['none이지만 사용자가 확인을 요청한 단계', edited({}, { write: { hitl_reason: reason } }), ['write'], ['APPROVAL_REASON_WITHOUT_POINT'], { write: reason }],
    ['4개를 넘는 표시', reply(all), ['write', 'review'], ['APPROVAL_POINT_LIMIT'], { write: reason, review: reason }],
    // Two errors in one candidate: reported together, both schema errors, or one hidden behind a schema error.
    ['개수와 이유 위치', edited({ ...all, compare: null }, { compare: { hitl_policy: 'none', hitl_reason: '확인' } }), ['write'], ['APPROVAL_POINT_LIMIT', 'APPROVAL_REASON_WITHOUT_POINT'], { write: reason }],
    ['none과 before_run의 여러 줄 이유', edited({ write: broken }, { compare: { hitl_reason: broken } }), ['write'], ['SCHEMA_INVALID', 'SCHEMA_INVALID'], { write: '첫 줄 둘째 줄' }],
    ['스키마 오류에 가려진 개수', reply({ ...all, write: broken }), ['write'], ['SCHEMA_INVALID'], { write: '첫 줄 둘째 줄' }],
  ];
  for (const [name, first, keep, expected, marks] of cases) {
    let calls = 0;
    const r = await generateWorkflow(input(), { model: 'test-only', mode: 'test', async generate(call) {
      return { value: calls++ ? repairByRule(call.context, keep) : first, usage: null, response_id: null };
    } }, { maxRepairs: 1 });
    assert.deepEqual(r.attempts[0]!.validation.errors.map(e => e.code), expected, name);
    assert.equal(r.outcome, 'draft', `${name}: ${JSON.stringify(r.validation?.errors)}`);
    assert.equal(r.stats.repairs, 1, name);
    assert.deepEqual(marksOf(r.response!), marks, name);
  }
});

test('짝지은 요청: 확인을 적은 요청의 표시는 남고, 적지 않은 요청은 표시 없이 통과한다', async () => {
  // Same materials and guidance; the guidance text asks for a confirmation, which is not the user's words.
  const base = { ...input(), guidance: [{ id: 'guide', location: '1', content: '보고서를 쓰기 전에 반드시 담당자의 승인을 받는다.' }] };
  const plain = GeneratorRequestSchema.parse(base);
  const asking = GeneratorRequestSchema.parse({ ...base, request: `${base.request} 보고서를 쓰기 전에 비교 결과를 확인받고 싶어.` });
  const reason = '보고서를 쓰기 전에 비교 결과를 확인하기로 했습니다.';
  const withMark = sequence([reply({ write: reason })]), without = sequence([reply()]);
  const a = await generateWorkflow(asking, withMark), b = await generateWorkflow(plain, without);
  assert.deepEqual([a.outcome, a.stats.repairs, b.outcome, b.stats.repairs], ['draft', 0, 'draft', 0]);
  assert.deepEqual(marksOf(a.response!), { write: reason });
  assert.deepEqual(marksOf(b.response!), {});
  // The two contexts differ only in the user's own words.
  const [x, y] = [JSON.parse(withMark.contexts[0]!), JSON.parse(without.contexts[0]!)];
  assert.equal(x.user_request, asking.request);
  assert.deepEqual({ ...x, user_request: null }, { ...y, user_request: null });
  // Apart from the mark the plans are the same.
  assert.deepEqual(diffDrafts(b.response!, a.response!).map(c => c.area), ['단계 write / hitl_policy', '단계 write / hitl_reason']);
});

test('보정: 거부한 응답의 표시를 받은 그대로 보정 문맥과 진단 후보에 두고, 고친 계획만 저장한다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.';
  const stray = reply({ write: reason }); task(stray, 'compare').hitl_reason = '확인';
  const broken = reply({ write: reason }); task(broken, 'write').hitl_reason = '첫 줄\u2028둘째 줄';
  const structural = reply({ write: reason }); structural.workflow!.nodes.find(n => n.id === 'review')!.task!.kind = 'work';
  const many = reply(Object.fromEntries(WORK_STEPS.map(id => [id, reason])));
  for (const [first, code] of [[stray, 'APPROVAL_REASON_WITHOUT_POINT'], [broken, 'SCHEMA_INVALID'], [structural, 'MISSING_FINAL_REVIEW'], [many, 'APPROVAL_POINT_LIMIT']] as const) {
    const provider = sequence([first, reply({ write: reason })]);
    const r = await generateWorkflow(input(), provider);
    assert.equal(r.outcome, 'draft', code);
    assert.equal(r.stats.repairs, 1, code);
    assert.ok(r.attempts[0]!.validation.errors.some(e => e.code === code), JSON.stringify(r.attempts[0]!.validation.errors));
    const { repair } = JSON.parse(provider.contexts[1]!);
    assert.deepEqual(repair.previous_candidate, first, code);
    assert.deepEqual(repair.validation_errors, r.attempts[0]!.validation.errors, code);
    assert.deepEqual(r.attempts[0]!.candidate, first, code);
    assert.deepEqual(marksOf(r.response!), { write: reason }, code);
    const failed = await generateWorkflow(input(), sequence([first]), { maxRepairs: 0 });
    assert.equal(failed.error?.code, 'VALIDATION_FAILED', code);
  }
  // Too many confirmations asked for: the model may hand the choice back to the user.
  const question = reply(); Object.assign(question, { status: 'needs_clarification', workflow: null, questions: ['확인할 곳을 3개까지 골라 주세요.'] });
  assert.equal((await generateWorkflow(input(), sequence([many, question]))).outcome, 'needs_clarification');
});

test('Output 포트를 복원한 응답에서도 표시가 남고 보정 문맥은 저장 형식의 계획을 싣는다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.';
  const raw = reply({ write: reason }); node(raw, 'output').input_ports = [];
  const r = await generateWorkflow(input(), sequence([raw]), { maxRepairs: 0 });
  assert.equal(r.outcome, 'draft', JSON.stringify(r.validation?.errors));
  assert.ok(r.attempts[0]!.normalization);
  assert.deepEqual(marksOf(r.response!), { write: reason });
  // A revision whose reply also changes the goal: the restored plan goes back for repair.
  const request = draftRevisionRequest({ outcome: 'draft', request: input(), response: marked(['write'], reason) }, '보고서 단계 이름을 바꿔줘');
  const changed = reply({ write: reason }, request); node(changed, 'output').input_ports = []; changed.intent.goal = '다른 목적';
  const provider = sequence([changed, reply({ write: reason }, request)]);
  const second = await generateWorkflow(request, provider);
  assert.equal(second.outcome, 'draft', JSON.stringify(second.validation?.errors));
  const sent = JSON.parse(provider.contexts[1]!).repair.previous_candidate;
  assert.deepEqual(marksOf(sent), { write: reason });
  assert.ok(!('hitl_reason' in task(sent, 'compare')));
  assert.deepEqual(second.attempts[0]!.candidate, changed);
});

test('계획 수정: 이전 계획의 표시를 문맥에 그대로 싣고, 유지·붙이기·빼기를 저장한다', async () => {
  const reason = '비교 결과를 확인하기로 했습니다.', added = '추천안을 내기 전에 확인하기로 했습니다.';
  const saved = { outcome: 'draft', request: input(), response: marked(['write'], reason) };
  const revise = async (feedback: string, marks: Record<string, string | null>) => {
    const request = draftRevisionRequest(saved, feedback), provider = sequence([reply(marks, request)]);
    const r = await generateWorkflow(request, provider);
    assert.equal(r.outcome, 'draft', JSON.stringify(r.validation?.errors));
    assert.deepEqual(JSON.parse(provider.contexts[0]!).draft_revision.previous_draft, saved.response);
    assert.deepEqual(marksOf(r.response!), marks);
    const inReport = revisionReport(r).changes.filter(c => c.area.includes('hitl_'));
    return { report: inReport, paths: r.revision_changes!.filter(p => p.includes('hitl_')) };
  };
  assert.deepEqual(await revise('보고서 단계의 완료 기준을 구체화해줘', { write: reason }), { report: [], paths: [] });
  const plus = await revise('추천안을 내기 전에도 확인받고 싶어', { recommend: added, write: reason });
  assert.deepEqual(plus.report, [
    { area: '단계 recommend / hitl_policy', change: 'added', before: null, after: 'before_run' },
    { area: '단계 recommend / hitl_reason', change: 'added', before: null, after: added },
  ]);
  assert.deepEqual(plus.paths, ['$.workflow.nodes.3.task.hitl_policy', '$.workflow.nodes.3.task.hitl_reason']);
  const minus = await revise('중간 확인은 빼줘', {});
  assert.deepEqual(minus.report.map(c => [c.area, c.change, c.before, c.after]), [
    ['단계 write / hitl_policy', 'removed', 'before_run', null], ['단계 write / hitl_reason', 'removed', reason, null]]);
  assert.equal(minus.paths.length, 2);
  const reworded = await revise('확인할 내용을 추천 근거로 바꿔줘', { write: '추천 근거를 확인하기로 했습니다.' });
  assert.deepEqual(reworded.report.map(c => [c.area, c.change]), [['단계 write / hitl_reason', 'modified']]);
  assert.equal(reworded.paths.length, 1);
});

test('수정 비교: 표시가 없는 것과 none은 같다', () => {
  const absent = unmarked(), none = unmarked();
  for (const id of WORK_STEPS) task(none, id).hitl_policy = 'none';
  const before = JSON.stringify(none);
  assert.deepEqual(diffDrafts(absent, none), []);
  assert.deepEqual(diffDrafts(none, absent), []);
  assert.equal(JSON.stringify(none), before);
  // From either form a new mark shows the same way, with or without a reason.
  for (const old of [absent, none]) assert.deepEqual(diffDrafts(old, marked(['write'])), [{ area: '단계 write / hitl_policy', change: 'added', before: null, after: 'before_run' }]);
});

// Run a plan with a fixed step answer and keep every prompt the step model received.
// KAN-64: a marked step waits for approval unless approved; these runs approve every work step, so the plan runs to the end.
async function runPlan(response: DraftResponse, inputs: Record<string, string>) {
  const prompts: string[] = [];
  const call: StepCall = async raw => {
    prompts.push(raw);
    const p = JSON.parse(raw), review = p.task.kind === 'final_review';
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: { name: string }) => [x.name, '단계 결과'])), verdict: review ? 'pass' : null, issues: [] });
  };
  const approved = response.workflow!.nodes.filter(n => n.type === 'work_step').map(n => n.id);
  const record = await executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response }, inputs, call, new AbortController().signal, { concurrency: 1, approved });
  return { record, prompts };
}
const shortInputs = { proposals: '원본 A: 짧은 개발 기간. B: 높은 사용자 가치. C: 차별 기능.', requirements: '첨부 자료만 사용' };

test('승인한 표시는 실행을 바꾸지 않는다: 손으로 before_run을 넣고 모두 승인한 계획은 끝까지 돌고 단계 프롬프트가 같다', async () => {
  const plain = await runPlan(unmarked(), shortInputs);
  const asked = await runPlan(marked(['compare', 'write', 'review'], '사용자가 확인하기로 했습니다.'), shortInputs);
  assert.equal(asked.record.status, 'completed');
  assert.equal(asked.record.status, plain.record.status);
  assert.deepEqual(asked.record.steps.map(s => [s.node_id, s.verdict]), plain.record.steps.map(s => [s.node_id, s.verdict]));
  assert.deepEqual(asked.record.output, plain.record.output);
  // The step model gets no approval mark: every prompt is the same text as for the unmarked plan.
  assert.deepEqual(asked.prompts, plain.prompts);
  assert.ok(asked.prompts.every(p => !p.includes('hitl')));
  // The mark stays in the run snapshot.
  const snapshot = JSON.stringify(asked.record.snapshot);
  assert.ok(snapshot.includes('"hitl_policy":"before_run"') && snapshot.includes('사용자가 확인하기로 했습니다.'));
});

test('표시가 문맥 한도 계산에 들어가지 않는다: 한도에 딱 맞는 입력에서도 표시 없는 계획과 같이 완료한다', async () => {
  // Code review of #122: with these inputs the longest prompt (the final review's since KAN-105) is exactly 40,000 characters. Before the fix a 400-character
  // reason on the first step pushed it over and the run failed with CONTEXT_LIMIT before any call.
  const inputs = { proposals: '가'.repeat(20000), requirements: '나'.repeat(17954) };
  const plain = await runPlan(sampleDraft(), inputs);
  assert.equal(Math.max(...plain.prompts.map(p => p.length)), 40000);
  assert.ok(plain.prompts[0]!.length + 400 > 40000);
  assert.equal(plain.record.status, 'completed');
  assert.equal(plain.prompts.length, 5);
  const marked1 = sampleDraft(); Object.assign(task(marked1, 'summarize'), { hitl_policy: 'before_run', hitl_reason: '가'.repeat(400) });
  const asked = await runPlan(marked1, inputs);
  assert.equal(asked.record.status, 'completed', JSON.stringify(asked.record.error));
  assert.equal(asked.prompts.length, 5);
  assert.deepEqual(asked.prompts.map(p => p.length), plain.prompts.map(p => p.length));
  assert.deepEqual(asked.prompts, plain.prompts);
});

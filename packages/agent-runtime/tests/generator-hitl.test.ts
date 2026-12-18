import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { DraftResponseSchema, hitlPolicy, responseJsonSchema, type DraftResponse } from '../src/generator/schema.js';
import { validateDraft, MAX_APPROVAL_POINTS } from '../src/generator/validate.js';
import { generateWorkflow } from '../src/generator/generate.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';
import { buildContext, SYSTEM_PROMPT } from '../src/generator/prompt.js';
import type { GenerationProvider } from '../src/generator/provider.js';
import { executeDraft, type StepCall } from '../src/execution/run.js';

// KAN-63 (approval design A1): plans may mark a work step "ask before it runs" (task.hitl_policy, task.hitl_reason).
// Only the plan schema and the plan check take the mark; generation and execution do not use it yet.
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
  const old = sampleDraft();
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
    const d = sampleDraft();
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

test('생성 응답 스키마·스키마 파일·생성 프롬프트·생성 문맥에는 이 필드가 나오지 않는다', async () => {
  assert.ok(!JSON.stringify(responseJsonSchema()).includes('hitl'));
  assert.ok(!(await readFile('schemas/workflow-generator-response.schema.json', 'utf8')).includes('hitl'));
  assert.ok(!SYSTEM_PROMPT.includes('hitl'));
  assert.ok(!buildContext(input()).includes('hitl'));
  // A generated plan, repaired or not, carries no mark either.
  const r = await generateWorkflow(input(), sequence([sampleDraft()]));
  assert.equal(r.outcome, 'draft');
  assert.ok(!JSON.stringify(r.response).includes('hitl'));
});

test('모델 응답에 이 필드가 들어오면 버리지 않고 거부해 보정으로 보낸다', async () => {
  for (const extra of [{ hitl_policy: 'before_run' }, { hitl_policy: 'none' }, { hitl_reason: '확인' }]) {
    const reply = sampleDraft(); Object.assign(task(reply, 'write'), extra);
    // The plan check alone would accept the first two; the generation path checks against the schema it sent.
    const provider = sequence([reply, sampleDraft()]);
    const r = await generateWorkflow(input(), provider);
    assert.equal(r.outcome, 'draft');
    assert.equal(r.stats.repairs, 1);
    const first = r.attempts[0]!.validation.errors;
    assert.ok(first.length > 0 && first.every(e => e.code === 'SCHEMA_INVALID'), JSON.stringify(first));
    assert.ok(first.some(e => e.path === 'workflow.nodes.4.task' && e.message.includes(Object.keys(extra)[0]!)), JSON.stringify(first));
    assert.ok(!JSON.stringify(r.response).includes('hitl'));
    // Without repairs left it fails instead of storing the mark.
    const failed = await generateWorkflow(input(), sequence([reply]), { maxRepairs: 0 });
    assert.equal(failed.outcome, 'failed');
    assert.equal(failed.error?.code, 'VALIDATION_FAILED');
    assert.equal(failed.response, null);
  }
});

test('실행 동작은 바뀌지 않는다: 손으로 before_run을 넣은 계획도 확인 없이 끝까지 돈다', async () => {
  const inputs = { proposals: '원본 A: 짧은 개발 기간. B: 높은 사용자 가치. C: 차별 기능.', requirements: '첨부 자료만 사용' };
  const call: StepCall = async raw => {
    const p = JSON.parse(raw), review = p.task.kind === 'final_review';
    return JSON.stringify({ outputs: Object.fromEntries(p.output_ports.map((x: { name: string }) => [x.name, '단계 결과'])), verdict: review ? 'pass' : null, issues: [] });
  };
  const run = (response: DraftResponse) => executeDraft({ outcome: 'draft', request: DEMO_REQUEST, response }, inputs, call, new AbortController().signal);
  const plain = await run(sampleDraft());
  const asked = await run(marked(['compare', 'write', 'review'], '사용자가 확인하기로 했습니다.'));
  assert.equal(asked.status, 'completed');
  assert.equal(asked.status, plain.status);
  assert.deepEqual(asked.steps.map(s => [s.node_id, s.verdict]), plain.steps.map(s => [s.node_id, s.verdict]));
  assert.deepEqual(asked.output, plain.output);
});

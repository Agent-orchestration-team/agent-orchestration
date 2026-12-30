import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { validateDraft } from '../src/generator/validate.js';
import { completePlan, fillBlanks, type SentPlan } from '../src/task/plan-fill.js';
import { savedPlan, SOURCES, TABLE } from './saved-plan-helper.js';

// KAN-103: filling the gaps of an edited plan (contract 3.13, rules 1-7). screen-plan.json holds a saved plan and what the
// desktop's workspace_query (get_workflow) really returned for it, so the fields missing here are the ones the screen misses.
const load = () => JSON.parse(readFileSync(new URL('./fixtures/screen-plan.json', import.meta.url), 'utf8')) as { saved: any; screen: SentPlan['workflow'] };
const { request } = savedPlan();
const base = (droppedRequirements: string[] = []) => ({ response: load().saved, droppedRequirements });
const node = (workflow: { nodes: any[] }, id: string) => workflow.nodes.find(n => n.id === id);
function without(workflow: SentPlan['workflow'], id: string) {
  workflow.nodes = workflow.nodes.filter(n => n.id !== id);
  workflow.edges = workflow.edges.filter(e => e.source_node !== id && e.target_node !== id);
}
const check = (plan: { workflow: unknown; intent: unknown }) =>
  validateDraft({ ...load().saved, workflow: plan.workflow, intent: plan.intent }, request).validation.errors.map(e => e.code);

test('화면이 받은 계획을 고치지 않고 채우면 저장된 계획과 같다', () => {
  const { saved, screen } = load();
  assert.notDeepEqual(screen, saved.workflow); // the screen really misses fields
  const { plan, missing } = completePlan({ workflow: screen }, base(['예전에 뺀 조건']));
  assert.deepEqual(plan, { workflow: saved.workflow, intent: saved.intent, droppedRequirements: ['예전에 뺀 조건'] });
  assert.deepEqual(missing, []);
  assert.deepEqual(check(plan), []);
});

test('보낸 값은 빈 문자열·빈 배열·null이어도 저장된 값으로 덮어쓰지 않고, 모르는 필드도 남긴다', () => {
  const { saved, screen } = load();
  const facts = node(screen, 'facts');
  Object.assign(facts, { name: '', color: '파랑' });
  Object.assign(facts.task, { instructions: '', completion_criteria: [], note: { a: 1 } });
  Object.assign(facts.input_ports[0], { description: '', hint: '모름' });
  node(screen, 'table').task = null;
  const intent = { goal: '', deliverable: '새 결과물', requirements: saved.intent.requirements, assumptions: [] };
  const { plan } = fillBlanks({ workflow: { ...screen, name: '' }, intent, droppedRequirements: [] }, base(['저장된 목록']));
  const filled = node(plan.workflow, 'facts');
  assert.equal(filled.name, ''); assert.equal(filled.color, '파랑');
  assert.equal(filled.task.instructions, ''); assert.deepEqual(filled.task.completion_criteria, []); assert.deepEqual(filled.task.note, { a: 1 });
  assert.equal(filled.input_ports[0].description, ''); assert.equal(filled.input_ports[0].hint, '모름');
  assert.deepEqual(filled.task.rationale, node(saved.workflow, 'facts').task.rationale); // absent: filled
  assert.equal(node(plan.workflow, 'table').task, null);
  assert.equal(plan.workflow.name, ''); assert.deepEqual(plan.intent, intent); assert.deepEqual(plan.droppedRequirements, []);
});

test('손으로 더한 단계와 입력은 온 그대로 두고 빠진 필드를 알린다', () => {
  const { screen } = load();
  // The shapes the editor adds: a step without a task, a step with a partly written one, and an input with a name only.
  const added = { id: 'draft-0123456789ab', type: 'work_step', name: '새 작업 단계', input_ports: [{ name: 'input' }], output_ports: [{ name: 'output' }] };
  const written = { id: 'draft-ba9876543210', type: 'work_step', name: '쓴 단계', input_ports: [], output_ports: [], task: { purpose: '', instructions: '지시' } };
  screen.nodes.push(added, written);
  node(screen, 'review').input_ports.push({ name: 'input_01234567' });
  const { plan, missing } = completePlan({ workflow: screen }, base());
  assert.deepEqual(node(plan.workflow, added.id), added);
  assert.deepEqual(node(plan.workflow, written.id), written);
  assert.deepEqual(node(plan.workflow, 'review').input_ports.at(-1), { name: 'input_01234567' });
  const port = (node_id: string, direction: string, name: string) => ['type', 'description', 'required', 'fields'].map(field => ({ node_id, port: { direction, name }, field }));
  assert.deepEqual(missing, [
    ...port('review', 'input', 'input_01234567'),
    { node_id: added.id, port: null, field: 'task' }, ...port(added.id, 'input', 'input'), ...port(added.id, 'output', 'output'),
    ...['kind', 'completion_criteria', 'rationale', 'prerequisites', 'required_tools', 'missing_capabilities', 'requirement_refs', 'partial_input']
      .map(field => ({ node_id: written.id, port: null, field })),
  ]);
});

test('ID가 같아도 종류가 다르거나, 포트의 이름·방향이 다르면 짝으로 보지 않는다', () => {
  const { screen } = load();
  const retyped = { id: 'facts', type: 'output', name: '바뀐 종류', input_ports: [{ name: 'source' }], output_ports: [], task: null };
  screen.nodes = screen.nodes.map(n => n.id === 'facts' ? retyped : n);
  const table = node(screen, 'table');
  table.input_ports = [{ name: 'renamed' }, { name: 'result' }]; // result is a saved output of this step, not an input
  const { plan, missing } = fillBlanks({ workflow: screen }, base());
  assert.deepEqual(node(plan.workflow, 'facts'), retyped);
  assert.deepEqual(node(plan.workflow, 'table').input_ports, [{ name: 'renamed' }, { name: 'result' }]);
  assert.deepEqual([...new Set(missing.map(m => `${m.node_id}.${m.port?.direction}.${m.port?.name}`))], ['facts.input.source', 'table.input.renamed', 'table.input.result']);
});

test('조건을 혼자 맡은 단계를 지우면 그 조건이 계획과 최종 검토에서 빠지고 원문이 뺀 조건 목록에 남는다', () => {
  const { screen } = load();
  without(screen, 'table'); // the only step carrying TABLE; SOURCES is also carried by merge
  node(screen, 'merge').input_ports = node(screen, 'merge').input_ports.filter((p: any) => p.name !== 'table');
  const { plan } = completePlan({ workflow: screen }, base(['예전에 뺀 조건']));
  assert.deepEqual(plan.intent.requirements, [SOURCES]);
  assert.deepEqual(node(plan.workflow, 'review').task.requirement_refs, [SOURCES]);
  assert.deepEqual(plan.droppedRequirements, ['예전에 뺀 조건', TABLE]);
  assert.deepEqual(check(plan), []);
  // Another step still carries SOURCES when facts goes.
  const other = load().screen;
  without(other, 'facts');
  const kept = completePlan({ workflow: other }, base()).plan;
  assert.deepEqual(kept.intent.requirements, [TABLE, SOURCES]); assert.deepEqual(kept.droppedRequirements, []);
});

test('최종 검토만 맡은 조건은 맡은 단계가 없는 것으로 본다', () => {
  const { screen } = load();
  node(screen, 'table').task.requirement_refs = [];
  const { plan } = completePlan({ workflow: screen }, base());
  assert.deepEqual(plan.droppedRequirements, [TABLE]);
  assert.deepEqual(node(plan.workflow, 'review').task.requirement_refs, [SOURCES]);
});

test('뺀 조건이 다시 조건으로 들어오면 목록에서 빠지고, 맡은 단계가 없으면 목록에 한 번만 남는다', () => {
  const { screen } = load();
  assert.deepEqual(completePlan({ workflow: screen }, base([TABLE, '다른 조건'])).plan.droppedRequirements, ['다른 조건']);
  const sent = load().screen;
  node(sent, 'table').task.requirement_refs = [];
  assert.deepEqual(completePlan({ workflow: sent, droppedRequirements: [TABLE] }, base()).plan.droppedRequirements, [TABLE]);
});

test('갈래를 지워 앞 작업이 둘보다 적어진 단계는 일부 입력 허용이 꺼진다', () => {
  const { screen } = load();
  assert.equal(node(completePlan({ workflow: screen }, base()).plan.workflow, 'merge').task.partial_input, true);
  without(screen, 'table');
  // The Input node is not a work step.
  screen.edges.push({ source_node: 'input', source_port: 'user_request', target_node: 'merge', target_port: 'table' });
  const { plan } = completePlan({ workflow: screen }, base());
  assert.equal(node(plan.workflow, 'merge').task.partial_input, false);
  // Two edges from one step are still one step before it.
  screen.edges.at(-1)!.source_node = 'facts'; screen.edges.at(-1)!.source_port = 'result';
  assert.equal(screen.edges.filter(e => e.target_node === 'merge' && e.source_node === 'facts').length, 2);
  assert.equal(node(completePlan({ workflow: screen }, base()).plan.workflow, 'merge').task.partial_input, false);
  // Rules 1-4 alone do not change the plan: a revision compares from there.
  assert.equal(node(fillBlanks({ workflow: screen }, base()).plan.workflow, 'merge').task.partial_input, true);
});

test('확인 이유는 확인하는 단계에만 채운다: 끄면 붙지 않고, 이유만 또는 둘 다 빠졌으면 채워진다', () => {
  const merge = (change: (task: any) => void) => {
    const { screen } = load();
    change(node(screen, 'merge').task);
    const { plan } = completePlan({ workflow: screen }, base());
    const { hitl_policy, hitl_reason } = node(plan.workflow, 'merge').task;
    return { hitl_policy, hitl_reason, errors: check(plan) };
  };
  assert.deepEqual(merge(t => { t.hitl_policy = 'none'; delete t.hitl_reason; }), { hitl_policy: 'none', hitl_reason: undefined, errors: [] });
  const saved = { hitl_policy: 'before_run', hitl_reason: '쓰기 전에 확인', errors: [] };
  assert.deepEqual(merge(t => { delete t.hitl_reason; }), saved);
  assert.deepEqual(merge(t => { delete t.hitl_reason; delete t.hitl_policy; }), saved);
  // A reason that was sent stays as sent, even where the check then refuses it.
  assert.deepEqual(merge(t => { t.hitl_policy = 'none'; }), { hitl_policy: 'none', hitl_reason: '쓰기 전에 확인', errors: ['APPROVAL_REASON_WITHOUT_POINT'] });
});

test('채우는 일은 받은 값과 저장된 계획을 고치지 않는다', () => {
  const { saved, screen } = load();
  without(screen, 'table');
  const sent = { workflow: screen }, from = { response: saved, droppedRequirements: [] as string[] }, before = JSON.stringify([sent, from]);
  completePlan(sent, from);
  assert.equal(JSON.stringify([sent, from]), before);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluatePair, patternCases, patternDemo, type PatternRow} from '../src/evaluation/pattern.js';
import {readReview, reviewMarkdown, reviewTemplate} from '../src/evaluation/pattern-review.js';
import {executeDraft} from '../src/execution/run.js';
import {DEMO_REQUEST, sampleDraft} from '../src/generator/demo.js';
import {generateWorkflow} from '../src/generator/generate.js';
import {patternReference, patternSelection} from '../src/generator/pattern.js';
import {GeneratorRequestSchema} from '../src/generator/schema.js';
import {validateDraft} from '../src/generator/validate.js';
import {planTask} from '../src/task/session.js';

const clear = patternCases[0];
const selected = {...DEMO_REQUEST, pattern: patternSelection};
const signal = () => new AbortController().signal;
const fixture = () => generateWorkflow(selected, patternDemo(clear));

test('수동 선택한 패턴은 계획 생성·보정·미리보기에서 검증 가능한 출처를 가진다', async () => {
  const demo = patternDemo(clear);
  let calls = 0;
  const record = await generateWorkflow(selected, {...demo, async generate(call) {
    calls++;
    const context = JSON.parse(call.context);
    assert.equal(context.selected_pattern.reference_id, patternReference);
    if (calls === 1) return {value:sampleDraft(), usage:null, response_id:null};
    assert.ok(context.repair.validation_errors.some((e:{code:string}) => e.code === 'PATTERN_STAGE_MAPPING'));
    return demo.generate(call);
  }});
  assert.equal(record.outcome, 'draft');
  assert.equal(record.stats.repairs, 1);
  assert.equal(record.request.pattern!.version, '1');
});

test('노드 배열 순서와 무관하게 의존 순서를 검사하며 단계 누락·중복·역할 오류를 구분한다', async () => {
  const {response} = await fixture();
  const nodes = response!.workflow!.nodes;
  nodes.reverse();
  assert.ok(validateDraft(response, selected).validation.passed);
  const scope = nodes.find(n => n.id === 'summarize')!.task!;
  const compare = nodes.find(n => n.id === 'compare')!.task!;
  [scope.rationale, compare.rationale] = [compare.rationale,scope.rationale];
  assert.ok(validateDraft(response,selected).validation.errors.some(e => e.code === 'PATTERN_STAGE_ORDER'));
  scope.rationale = compare.rationale;
  assert.ok(validateDraft(response,selected).validation.errors.some(e => e.code === 'PATTERN_STAGE_MAPPING'));
  nodes.find(n => n.id === 'review')!.task!.kind = 'work';
  assert.ok(validateDraft(response,selected).validation.errors.some(e => e.code === 'PATTERN_STAGE_MAPPING' && e.message.includes('review')));
});

test('등록되지 않은 패턴 버전과 패턴을 가장한 참고 자료를 거부한다', () => {
  assert.equal(GeneratorRequestSchema.safeParse({...selected,pattern:{...patternSelection,version:'2'}}).success,false);
  assert.equal(GeneratorRequestSchema.safeParse({...selected,guidance:[{id:patternReference,location:'scope',content:'다른 기준'}]}).success,false);
});

test('검증된 단계의 지침만 실제 실행에 전달하며 저장 후 변경된 계획은 호출 전에 차단한다', async () => {
  const record = await fixture();
  const locations: string[] = [];
  const inputs = {proposals:'세 가지 안',requirements:'사용자 조건'};
  const run = await executeDraft(record, inputs, async raw => {
    const prompt = JSON.parse(raw);
    if (prompt.pattern_guidance) {
      assert.equal(prompt.pattern_guidance.version, '1');
      assert.equal(prompt.pattern_guidance.location, prompt.task.rationale.location);
      locations.push(prompt.pattern_guidance.location);
    } else assert.equal(prompt.node.id,'write');
    return JSON.stringify({outputs:{result:'검토할 산출물'},verdict:prompt.task.kind==='final_review'?'pass':null,issues:[]});
  },signal());
  assert.equal(run.status,'completed');
  assert.deepEqual(locations,['scope','compare','recommend','review']);
  record.response!.workflow!.nodes.find(n => n.id === 'review')!.task!.rationale.location = 'scope';
  const blocked = await executeDraft(record, inputs, async () => assert.fail(),signal());
  assert.equal(blocked.error,'INVALID_WORKFLOW');
});

test('task 계획에서 패턴 선택과 원본 요청 자동 입력 계약을 함께 적용한다', async () => {
  const demo = patternDemo(clear);
  const plan = await planTask('기획안 비교', {...demo, async generate(call) {
    assert.equal(JSON.parse(call.context).capabilities.execution_input_mode, 'request');
    const reply = await demo.generate(call);
    const value = reply.value as ReturnType<typeof sampleDraft>;
    const input = value.workflow!.nodes.find(n => n.type === 'input')!;
    input.output_ports.find(p => p.name === 'requirements')!.name = 'user_request';
    for (const edge of value.workflow!.edges) if (edge.source_port === 'requirements') edge.source_port = 'user_request';
    return reply;
  }},signal(),{},patternSelection);
  assert.equal(plan.outcome,'draft');
  assert.deepEqual(plan.request.pattern,patternSelection);
});

test('같은 요청·모델에서 첫 공통 검사와 패턴 보정 결과를 구별한다', async () => {
  const demo = patternDemo(clear);
  const rows: PatternRow[] = [];
  await evaluatePair(clear,{...demo,async generate(call) {
    const context = JSON.parse(call.context);
    assert.equal(context.user_request, clear.input.request);
    if (context.selected_pattern && !context.repair) return {value:sampleDraft(),usage:null,response_id:null};
    return demo.generate(call);
  }},{},signal(),async row => {rows.push(row);});
  assert.deepEqual(rows.map(row => [row.first_common_passed,row.first_pattern_passed,row.repairs,row.final_passed]),
    [[true,null,0,true],[true,false,1,true]]);
});

test('조건 충돌은 질문이 가능하며 호출 실패 또는 취소 시 존재하지 않는 응답을 평가하지 않는다',async () => {
  const conflict = patternCases[2];
  const rows: PatternRow[] = [];
  await evaluatePair(conflict,patternDemo(conflict),{},signal(),async row => {rows.push(row);});
  assert.ok(rows.every(r => r.matched && r.outcome==='needs_clarification' && r.first_pattern_passed===null));
  const abort = new AbortController();
  await evaluatePair(clear,{...patternDemo(clear),async generate() {abort.abort();throw Error();}},{},abort.signal,
    async row => {rows.push(row);});
  assert.equal(rows.length,3);
  assert.equal(rows[2]!.first_common_passed,null);
  assert.equal(rows[2]!.error,'CANCELLED');
});

test('사람 평가에서 생성 기록과 항목 대응을 검증하고 미평가 및 판단 유보를 보존한다',async () => {
  const rows: PatternRow[] = [];
  await evaluatePair(clear,patternDemo(clear),{},signal(),async row => {rows.push(row);});
  assert.equal(reviewTemplate(clear,rows.slice(0,1)),null);
  const template = reviewTemplate(clear,rows)!;
  const review = readReview(template,template);
  review.items[0]!.verdict='insufficient';
  assert.throws(()=>readReview(review,template));
  review.items[0]!.reason='자료 누락 처리의 구체성이 양쪽 모두 부족함';
  assert.match(reviewMarkdown([readReview(review,template)],'demo'),/판정 1\/3개 항목/);
  assert.throws(()=>readReview({...review,pattern_run:review.baseline_run},template));
  assert.throws(()=>readReview({...review,items:review.items.slice(1)},template));
});

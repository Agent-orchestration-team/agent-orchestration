import assert from 'node:assert/strict';
import { test } from 'node:test';
import registryJson from '../registry/tools.json' with { type: 'json' };
import { ToolRegistrySchema, ToolRequestSchema, ToolResultSchema, type GatewayLink, type ToolRequest, type ToolResult } from '../src/tools/contract.js';
import { calculators } from '../src/tools/calculators/index.js';
import { allowedActions, calculate, executeTool, findAction, toolDefinitions, toolRegistry } from '../src/tools/registry.js';
import { runToolLoop, type ToolSession } from '../src/tool-loop.js';
import { executeDraft } from '../src/execution/run.js';
import { DEMO_REQUEST, sampleDraft } from '../src/generator/demo.js';

const permission = { host_request_id: 'host-1', task_id: 'task-1', run_id: 'run-1', node_id: 'review', attempt: 1 };
const text = { id: 'c-text', name: 'text_stats', args: { text: '안녕 세상' } };
const read = { id: 'c-read', name: 'file.read', args: { path: 'notes.md' } };
const unknown = { id: 'c-shell', name: 'shell', args: { command: 'ls' } };
const stats = { characters: 5, words: 2, lines: 1 };
const metadata = { decision: 'ALLOW' as const, risk: 'LOW' as const, reason_code: 'LOW_RISK', duration_ms: 1 };
const success = (output: string): ToolResult => ({ success: true, output, error: null, artifacts: [], metadata });
const failure = (code: NonNullable<ToolResult['error']>['code']): ToolResult => ({ success: false, output: null, error: { code, message: '오류' }, artifacts: [],
  metadata: { decision: null, risk: 'LOW', reason_code: null, duration_ms: 0 } });
const denied: ToolResult = { success: false, output: null, error: { code: 'POLICY_DENIED', message: '거부' }, artifacts: [],
  metadata: { decision: 'DENY', risk: null, reason_code: 'UNREGISTERED_ACTION', duration_ms: 0 } };

test('등록 항목: 설계 3.3의 도구·동작·능력·기본 위험도와 같다', () => {
  assert.deepEqual(toolRegistry.map(t => [t.tool_id, t.effect, ...t.actions.map(a => `${a.action} ${a.capability} ${a.base_risk}`)]), [
    ['file', 'local', 'file.read file_read LOW', 'file.create file_write MEDIUM', 'file.overwrite file_write HIGH', 'file.delete file_write HIGH'],
    ['text_stats', 'none', 'text_stats other LOW'],
  ]);
});
test('등록 항목: 중복 ID·모르는 값과 필드·빈 동작·설명 없는 계산 도구를 거부한다', () => {
  const broken = (change: (tools: any[]) => void) => { const copy = structuredClone(registryJson) as any[]; change(copy); return ToolRegistrySchema.safeParse(copy).success; };
  assert.equal(broken(() => {}), true);
  const changes: ((tools: any[]) => void)[] = [
    t => { t[1].tool_id = 'file'; }, t => { t[1].actions[0].action = 'file.read'; }, t => { t[0].actions[1].action = 'file.read'; },
    t => { t[0].tool_id = 'File'; }, t => { t[0].effect = 'network'; }, t => { delete t[0].effect; }, t => { t[0].actions = []; },
    t => { t[0].actions[0].capability = 'shell'; }, t => { t[0].actions[0].base_risk = 'low'; }, t => { delete t[0].actions[0].base_risk; },
    t => { t[0].actions[0].extra = true; }, t => { t[0].extra = true; }, t => { delete t[1].actions[0].description; }, t => { delete t[1].actions[0].parameters; },
    ...[{ type: 'string' }, { properties: undefined }, { properties: 'text' }, { properties: ['text'] }, { properties: { text: 'string' } },
      { required: undefined }, { required: 'text' }, { required: [1] }, { required: ['text', 'path'] }, { required: ['toString'] }]
      .map(part => (t: any[]) => { Object.assign(t[1].actions[0].parameters, part); }),
  ];
  changes.forEach((change, i) => assert.equal(broken(change), false, `${i}번째 변경`));
});
test('effect: "none" 동작과 Runtime의 계산 구현이 하나씩 맞는다', () => {
  assert.deepEqual([...calculators.keys()].sort(), toolRegistry.filter(t => t.effect === 'none').flatMap(t => t.actions.map(a => a.action)).sort());
});
test('모델에 보여 주는 정의는 text_stats 하나이고 내용이 전과 같다', () => {
  assert.equal(JSON.stringify(toolDefinitions), JSON.stringify([{
    name: 'text_stats',
    description: '문자열의 Unicode 코드 포인트 수, 공백으로 구분한 단어 수, 줄 수를 정확히 계산합니다. 원문을 그대로 전달하세요.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  }]));
});

test('도구 ID와 동작 ID는 등록 항목에서 짝일 때만 찾는다', () => {
  assert.equal(findAction('file', 'file.delete')?.base_risk, 'HIGH');
  assert.equal(findAction('text_stats', 'text_stats')?.effect, 'none');
  for (const [tool, action] of [['text_stats', 'file.read'], ['file', 'text_stats'], ['file', 'file'], ['file', 'file.move'], ['shell', 'shell'], ['file', 'constructor']] as const)
    assert.equal(findAction(tool, action), undefined, `${tool} / ${action}`);
});
test('단계가 쓸 수 있는 동작은 required_tools와 계획 요청의 capabilities가 모두 허락한 것이다', () => {
  const plan = (id: string, ...capabilities: ('web_search' | 'file_read' | 'file_write' | 'other')[]) => ({ id, description: '도구', capabilities });
  const writes = ['file.create', 'file.overwrite', 'file.delete'];
  assert.deepEqual(allowedActions(['file'], [plan('file', 'file_read')]), ['file.read']);
  assert.deepEqual(allowedActions(['file'], [plan('file', 'file_write')]), writes);
  assert.deepEqual(allowedActions(['file', 'text_stats'], [plan('file', 'file_read', 'file_write'), plan('text_stats', 'other')]), ['file.read', ...writes, 'text_stats']);
  assert.deepEqual(allowedActions([], [plan('file', 'file_read')]), [], '단계가 요구하지 않은 도구');
  assert.deepEqual(allowedActions(['file'], []), [], '계획 요청에 없는 도구');
  assert.deepEqual(allowedActions(['file'], [plan('text_stats', 'file_read')]), [], '다른 도구에 준 능력');
  assert.deepEqual(allowedActions(['file'], [plan('file', 'other', 'web_search')]), [], '맞지 않는 능력');
  assert.deepEqual(allowedActions(['shell'], [plan('shell', 'other')]), [], '등록되지 않은 도구');
});

test('ToolRequest: 필드가 빠지거나 더 있거나 형식이 다르면 거부한다', () => {
  const request = { request_id: '3f0c8a52-6f0e-4b53-9a53-0d6f3c1f7a11', tool_id: 'file', action: 'file.read', arguments: { path: 'a.md' },
    permission_context: permission, execution_context: { call_id: 'c1', reason: '이'.repeat(400) } };
  assert.deepEqual(ToolRequestSchema.parse(request), request);
  for (const bad of [
    { ...request, request_id: 'r1' }, { ...request, tool_id: '' }, { ...request, action: undefined }, { ...request, arguments: undefined }, { ...request, arguments: () => 1 },
    { ...request, grants: [] }, { ...request, permission_context: { ...permission, grants: [] } }, { ...request, permission_context: { ...permission, attempt: 0 } },
    { ...request, permission_context: { ...permission, run_id: undefined } }, { ...request, execution_context: { reason: '이유' } },
    { ...request, execution_context: { call_id: 'c1', reason: '이'.repeat(401) } },
  ]) assert.equal(ToolRequestSchema.safeParse(bad).success, false, JSON.stringify(bad));
});
test('ToolResult: 성공과 오류가 섞이거나 모르는 값이 있으면 거부한다', () => {
  const file = { path: 'out/a.md', bytes: 3, sha256: 'a'.repeat(64) };
  for (const good of [success('내용'), denied, { ...success('내용'), artifacts: [file] }]) assert.deepEqual(ToolResultSchema.parse(good), good);
  const ok = success('내용');
  for (const bad of [
    { ...ok, error: { code: 'TOOL_FAILED', message: '' } }, { ...ok, output: undefined }, { ...denied, error: null }, { ...denied, output: '내용' },
    { ...denied, error: { code: 'TOOL_NOT_ALLOWED', message: '' } }, { ...ok, artifacts: [{ ...file, sha256: 'A'.repeat(64) }] }, { ...ok, artifacts: [{ ...file, bytes: -1 }] },
    { ...ok, metadata: { ...metadata, decision: 'MAYBE' } }, { ...ok, metadata: { ...metadata, duration_ms: undefined } }, { ...ok, extra: true },
  ]) assert.equal(ToolResultSchema.safeParse(bad).success, false, JSON.stringify(bad));
});
test('text_stats는 계약의 결과를 만들고, 짝이 아니거나 로컬인 동작은 계산하지 않는다', () => {
  const done = calculate({ tool_id: 'text_stats', action: 'text_stats', arguments: text.args })!;
  assert.deepEqual(ToolResultSchema.parse(done), done);
  assert.deepEqual(done.output, stats);
  assert.deepEqual({ ...done.metadata, duration_ms: 0 }, { decision: null, risk: 'LOW', reason_code: null, duration_ms: 0 });
  const invalid = calculate({ tool_id: 'text_stats', action: 'text_stats', arguments: { text: 1 } })!;
  assert.deepEqual(ToolResultSchema.parse(invalid), invalid); assert.equal(invalid.error?.code, 'INVALID_TOOL_INPUT');
  for (const [tool_id, action] of [['file', 'text_stats'], ['file', 'file.read'], ['shell', 'shell']] as const)
    assert.equal(calculate({ tool_id, action, arguments: text.args }), undefined);
});

/** 첫 차례에 `calls`를 내고, 돌려받은 결과를 적은 뒤 끝내는 세션. */
function session(calls: object[]) {
  const seen: unknown[] = []; let turns = 0;
  const value: ToolSession = { next: async results => {
    if (turns++ === 0) return { text: '', calls: calls as never };
    seen.push(...results); return { text: '끝', calls: [] };
  } };
  return { value, seen, turns: () => turns };
}
function fakeGateway(answer: (batch: ToolRequest[]) => unknown) {
  const batches: ToolRequest[][] = [];
  const link: GatewayLink = { permission, gateway: { submit: async batch => { batches.push(batch); return answer(batch) as ToolResult[]; } } };
  return { link, batches };
}
test('Gateway가 없으면 등록되지 않은 이름과 로컬 동작을 TOOL_NOT_ALLOWED로 막는다', async () => {
  for (const name of ['shell', 'file', 'file.read', 'file.create', 'file.overwrite', 'file.delete', 'constructor', '__proto__'])
    assert.deepEqual(executeTool({ id: 'c', name, args: { path: 'a.md' } }), { id: 'c', name, ok: false, code: 'TOOL_NOT_ALLOWED' });
  const s = session([read, text, unknown]);
  assert.equal((await runToolLoop(s.value)).status, 'Completed');
  assert.deepEqual(s.seen, [
    { id: 'c-read', name: 'file.read', ok: false, code: 'TOOL_NOT_ALLOWED' }, { id: 'c-text', name: 'text_stats', ok: true, data: stats },
    { id: 'c-shell', name: 'shell', ok: false, code: 'TOOL_NOT_ALLOWED' },
  ]);
});
test('Gateway가 있으면 계산 도구를 뺀 호출을 계약 형식의 한 묶음으로 넘기고 원래 순서로 돌려준다', async () => {
  const { link, batches } = fakeGateway(batch => batch.map(r => success(`결과 ${r.action}`)));
  const s = session([read, text, unknown]);
  assert.equal((await runToolLoop(s.value, undefined, undefined, link)).status, 'Completed');
  assert.equal(batches.length, 1);
  for (const request of batches[0]!) assert.deepEqual(ToolRequestSchema.parse(request), request);
  assert.equal(new Set(batches[0]!.map(r => r.request_id)).size, 2);
  assert.deepEqual(batches[0]!.map(({ request_id: _, ...rest }) => rest), [
    { tool_id: 'file', action: 'file.read', arguments: read.args, permission_context: permission, execution_context: { call_id: 'c-read' } },
    { tool_id: 'shell', action: 'shell', arguments: unknown.args, permission_context: permission, execution_context: { call_id: 'c-shell' } },
  ]);
  assert.deepEqual(s.seen, [
    { id: 'c-read', name: 'file.read', ok: true, data: '결과 file.read' }, { id: 'c-text', name: 'text_stats', ok: true, data: stats },
    { id: 'c-shell', name: 'shell', ok: true, data: '결과 shell' },
  ]);
});
test('계산 도구만 부르면 Gateway를 쓰지 않는다', async () => {
  const { link, batches } = fakeGateway(() => assert.fail('넘기면 안 됩니다'));
  const s = session([text]);
  assert.equal((await runToolLoop(s.value, undefined, undefined, link)).status, 'Completed');
  assert.equal(batches.length, 0); assert.equal(s.seen.length, 1);
});
test('인수 오류는 모델에 돌려주고 같은 차례의 나머지는 NOT_EXECUTED로, 원래 순서와 개수 그대로 돌려준다', async () => {
  const other = { ...read, id: 'c-read-2' }, badText = { ...text, id: 'c-bad', args: { text: 1 } };
  const reply = (call: { id: string; name: string }, code: string) => ({ id: call.id, name: call.name, ok: false, code });
  // Gateway가 찾은 인수 오류. 계산 도구가 앞뒤에 섞여 있다.
  const found = fakeGateway(() => [failure('NOT_EXECUTED'), failure('INVALID_TOOL_INPUT')]);
  const first = session([text, other, read, { ...text, id: 'c-text-2' }]);
  const result = await runToolLoop(first.value, undefined, undefined, found.link);
  assert.equal(result.status, 'Completed'); assert.equal(first.turns(), 2);
  assert.deepEqual(first.seen, [reply(text, 'NOT_EXECUTED'), reply(other, 'NOT_EXECUTED'), reply(read, 'INVALID_TOOL_INPUT'), reply({ ...text, id: 'c-text-2' }, 'NOT_EXECUTED')]);
  assert.deepEqual(result.tools, first.seen);
  // 계산 도구의 인수 오류. 판정 전이므로 Gateway에 넘기지 않는다.
  const unused = fakeGateway(() => assert.fail('넘기면 안 됩니다'));
  const second = session([read, badText, text]);
  assert.equal((await runToolLoop(second.value, undefined, undefined, unused.link)).status, 'Completed');
  assert.equal(unused.batches.length, 0);
  assert.deepEqual(second.seen, [reply(read, 'NOT_EXECUTED'), reply(badText, 'INVALID_TOOL_INPUT'), reply(text, 'NOT_EXECUTED')]);
  // 계산 도구만 부른 차례는 전과 같이 호출마다 따로 답한다.
  const third = session([badText, text]);
  await runToolLoop(third.value, undefined, undefined, unused.link);
  assert.deepEqual(third.seen, [reply(badText, 'INVALID_TOOL_INPUT'), { id: 'c-text', name: 'text_stats', ok: true, data: stats }]);
});
test('Gateway가 거부하거나 형식이 다른 결과를 주면 모델을 다시 부르지 않고 실패한다', async () => {
  for (const answer of [
    () => [success('내용'), denied], () => [success('내용')], () => [success('1'), success('2'), success('3')], () => undefined,
    () => [{ ok: true }, { ok: true }],
    // 인수 오류가 있어도 이미 실행했거나 다른 실패가 섞였으면 멈춘다. 인수 오류 없는 NOT_EXECUTED도 멈춘다.
    () => [failure('INVALID_TOOL_INPUT'), success('내용')], () => [failure('INVALID_TOOL_INPUT'), denied], () => [failure('NOT_EXECUTED'), failure('NOT_EXECUTED')],
    ...(['APPROVAL_REQUIRED', 'DENIED_BY_USER', 'OUT_OF_SCOPE', 'CONTEXT_MISMATCH', 'STATE_CHANGED', 'TOOL_FAILED'] as const).map(code => () => [failure(code), failure('NOT_EXECUTED')]), () => { throw new Error('PRIVATE'); },
  ]) {
    const s = session([read, unknown]);
    const result = await runToolLoop(s.value, undefined, undefined, fakeGateway(answer).link);
    assert.equal(result.status, 'Failed'); assert.equal(s.turns(), 1); assert.deepEqual(result.tools, []);
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
});
test('D8: 등록된 도구도 앱 경로에서는 준비 검사가 막고 모델을 부르지 않는다', async () => {
  for (const [id, capability] of [['file', 'file_read'], ['text_stats', 'other']] as const) {
    const saved = { outcome: 'draft', request: structuredClone(DEMO_REQUEST), response: sampleDraft() };
    saved.request.tools.push({ id, description: '도구', capabilities: [capability] });
    saved.response.workflow!.nodes[1]!.task!.required_tools.push(id);
    const run = await executeDraft(saved, { proposals: '자료', requirements: '조건' }, async () => assert.fail('모델을 부르면 안 됩니다'), new AbortController().signal);
    assert.equal(run.error, 'TOOLS_NOT_SUPPORTED');
  }
});

// Canonical Workflow Schema draft (src/workflow/canonical.ts): every pinned live draft maps to a valid Canonical workflow.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGuidance } from '../src/guidance/load.js';
import { sampleDraft, DEMO_REQUEST } from '../src/generator/demo.js';
import { CanonicalWorkflowSchema, canonicalJsonSchema, draftToCanonical } from '../src/workflow/canonical.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const fx = join(root, 'tests', 'fixtures');
const load = (...p: string[]) => JSON.parse(readFileSync(join(fx, ...p), 'utf8'));

test('Canonical JSON Schema 파일이 코드와 같다', () => {
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'schemas', 'canonical-workflow.schema.json'), 'utf8')), canonicalJsonSchema());
});

test('예시 초안: 작업은 prompt 하나, 최종 검토는 사용자 확인 정책, 산출물 단계만 Artifact', () => {
  const c = draftToCanonical({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }, { id: 'demo', provider: 'claude' });
  assert.equal(c.origin, 'generated'); assert.equal(c.lifecycle, 'temporary');
  const steps = c.nodes.filter(n => n.type === 'work_step');
  const review = steps.find(n => n.id === 'review')!, summarize = steps.find(n => n.id === 'summarize')!;
  assert.match(summarize.prompt, /완료 기준:\n- /);
  assert.deepEqual(review.hitl_policy, { before: 'none', after: 'review' });
  assert.deepEqual(review.agent_config, { role: 'reviewer' });
  assert.deepEqual(steps.filter(n => n.output_persistence === 'artifact').map(n => n.id), ['review']);
  assert.deepEqual(summarize.model_config, { provider: 'claude' });
  assert.equal(summarize.execution_mode, 'model');
  assert.ok(c.edges.every(e => e.dependency === 'required' && /^e\d+$/.test(e.id)));
  const meta = c.metadata as { steps: Record<string, { rationale: unknown }>; intent: { goal: string } };
  assert.ok(meta.steps.review?.rationale); assert.equal(meta.intent.goal, sampleDraft().intent.goal);
});

test('고정한 실제 초안(기본 세트·패턴)은 모두 Canonical Schema를 통과한다', async () => {
  await loadGuidance(join(root, 'guidance'));
  const files = [
    ...(load('live-generation', 'manifest.json') as { file: string }[]).map(m => ['live-generation', m.file]),
    ...(load('live-patterns', 'manifest.json') as { file: string }[]).map(m => ['live-patterns', m.file]),
  ];
  let converted = 0;
  for (const [dir, file] of files) {
    const f = load(dir!, file!);
    if (f.status === 'needs_clarification' || f.response?.status === 'needs_clarification') continue;
    const c = draftToCanonical(f.response ? f : { response: f });
    assert.ok(CanonicalWorkflowSchema.safeParse(c).success, file);
    converted++;
  }
  assert.ok(converted >= 20, String(converted));
  // Structured ports keep their shape; file inputs become File.
  const rs = draftToCanonical(load('live-patterns', 'rs_service_survey.v0.1.8.json'));
  assert.ok(rs.nodes.some(n => n.type === 'input' && n.output_ports.some(p => p.type === 'file')));
  assert.ok(rs.nodes.some(n => n.type === 'work_step' && n.output_ports.some(p => p.type === 'structured_data' && p.shape === 'table' && p.fields!.length)));
});

test('잘못된 Canonical 정의는 거부한다: 순환, 타입 불일치, 중복 출처, 선택 입력의 required 의존성', () => {
  const ok = () => draftToCanonical({ response: sampleDraft() });
  const fail = (edit: (c: any) => void) => { const c: any = ok(); edit(c); return CanonicalWorkflowSchema.safeParse(c).success; };
  assert.equal(fail(() => {}), true);
  const loop = (c: any) => {
    c.edges.push({ id: 'loop', source_node: 'review', source_port: 'result', target_node: 'summarize', target_port: 'extra', dependency: 'optional' });
    c.nodes.find((n: any) => n.id === 'summarize').input_ports.push({ name: 'extra', type: 'text', description: '', required: false });
  };
  assert.equal(fail(loop), false);
  const c: any = ok(); loop(c);
  assert.deepEqual(CanonicalWorkflowSchema.safeParse(c).error!.issues.map(i => i.message), ['순환 연결은 지원하지 않습니다.']);
  assert.equal(fail(c => { c.nodes.find((n: any) => n.id === 'summarize').input_ports[0].type = 'url'; }), false);
  assert.equal(fail(c => c.edges.push({ ...c.edges[0], id: 'dup' })), false);
  assert.equal(fail(c => { c.nodes.find((n: any) => n.id === 'summarize').input_ports[0].required = false; }), false);
  assert.equal(fail(c => { c.nodes.find((n: any) => n.id === 'summarize').output_ports[0].fields = [{ name: 'x', type: 'text', required: true }]; }), false);
});

test('CLI는 생성기 기록을 Canonical JSON으로 바꾸고 질문 상태는 거부한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonical-'));
  const plan = join(dir, 'record.json'), out = join(dir, 'canonical.json');
  writeFileSync(plan, JSON.stringify({ outcome: 'draft', request: DEMO_REQUEST, response: sampleDraft() }));
  const run = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'src/workflow/canonical-cli.ts', ...args], { cwd: root, encoding: 'utf8' });
  const ok = run(['--plan', plan, '--out', out]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(CanonicalWorkflowSchema.safeParse(JSON.parse(readFileSync(out, 'utf8'))).success);
  assert.match(ok.stderr, /Canonical canonical-0\.1-draft/);
  assert.equal(run(['--plan', plan, '--out', out]).status, 1);
  writeFileSync(plan, JSON.stringify({ response: { ...sampleDraft(), status: 'needs_clarification', workflow: null, questions: ['무엇을?'] } }));
  assert.match(run(['--plan', plan]).stderr, /질문 상태/);
});

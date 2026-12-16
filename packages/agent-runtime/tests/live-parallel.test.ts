// The first live draft with topology=dag (prompt 0.1.9, `request --parallel`): three research steps fan out from the
// request and fan in at the comparison step. It must pass validation first try, preview as one parallel group,
// convert to the Runtime with that group as one level, and convert to the Canonical schema.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { GeneratorRequestSchema } from '../src/generator/schema.js';
import { validateDraft } from '../src/generator/validate.js';
import { previewGeneration } from '../src/generator/preview.js';
import { proposalToWorkflow } from '../src/workflow/proposal.js';
import { draftToCanonical } from '../src/workflow/canonical.js';

const f = JSON.parse(readFileSync(new URL('./fixtures/live-parallel/ai-services.v0.1.9.json', import.meta.url), 'utf8'));
const request = GeneratorRequestSchema.parse(f.request);
const research = ['research_chatgpt', 'research_claude', 'research_gemini'];

test('병렬 실제 초안: dag에서는 통과하고 순차 모드에서는 막힌다', () => {
  assert.equal(request.topology, 'dag');
  assert.deepEqual(validateDraft(f.response, request).validation.errors, []);
  assert.equal(validateDraft(f.response, { ...request, topology: 'sequential' }).validation.errors[0]?.code, 'NON_SEQUENTIAL_GRAPH');
});

test('병렬 실제 초안: 조사 세 단계가 한 묶음, 변환하면 한 실행 수준', () => {
  const p = previewGeneration({ outcome: 'draft', request, response: f.response });
  const group = (id: string) => p.groups![p.node_order.indexOf(id)];
  assert.ok(research.every(id => group(id) === group(research[0]!)));
  assert.match(p.markdown, /같은 묶음의 단계는/);
  // No search tool is registered for `request`, so research needs a tool connection before it can run.
  assert.equal(p.readiness?.status, 'blocked');
  assert.ok(p.readiness!.issues.some(i => i.code === 'TOOL_CONNECTION_REQUIRED' && research.includes(i.node_id)));
  const converted = proposalToWorkflow({ outcome: 'draft', request, response: f.response }, { provider: 'claude' });
  assert.deepEqual(converted.levels, [research, ['compare_services'], ['final_review']]);
  const canonical = draftToCanonical({ request, response: f.response });
  assert.equal(canonical.edges.filter(e => e.target_node === 'compare_services').length, 3);
});

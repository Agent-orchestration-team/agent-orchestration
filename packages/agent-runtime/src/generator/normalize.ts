import { GeneratedDraftSchema, type GeneratorRequest } from './schema.js';
import { validateDraft, type Issue } from './validate.js';

export interface OutputPortRepair {
  node_id: string;
  input_port: string;
  original_errors: Issue[];
}

// A model reply is read with the generation schema (KAN-75): a null task.hitl_reason becomes an absent field, so the
// returned plan has the stored form. attempts[].candidate keeps the raw reply. A repair sends that raw reply back too, except
// when the Output port was restored below: then it sends the restored plan, in the stored form (generate.ts).
// Only an explicit final-review edge can supply a missing terminal port declaration.
// Never create an edge, choose between sources, or change an existing port.
export function validateGeneratedCandidate(value: unknown, request: GeneratorRequest):
  ReturnType<typeof validateDraft> & { normalization?: OutputPortRepair } {
  const original = validateDraft(value, request, GeneratedDraftSchema);
  const draft = original.response;
  if (original.validation.passed || !draft?.workflow || draft.status !== 'draft') return original;
  const { nodes, edges } = draft.workflow;
  const outputs = nodes.filter(node => node.type === 'output');
  const reviews = nodes.filter(node => node.type === 'work_step' && node.task?.kind === 'final_review');
  if (outputs.length !== 1 || reviews.length !== 1) return original;
  const output = outputs[0]!, review = reviews[0]!;
  if (output.input_ports.length || output.output_ports.length || output.task !== null) return original;
  const incoming = edges.filter(edge => edge.target_node === output.id);
  if (incoming.length !== 1 || incoming[0]!.source_node !== review.id) return original;
  const edge = incoming[0]!;
  const sources = review.output_ports.filter(port => port.name === edge.source_port && port.required);
  if (sources.length !== 1) return original;

  const candidate = { ...draft, workflow: { ...draft.workflow, nodes: nodes.map(node => node === output
    ? { ...output, input_ports: [{ ...sources[0]!, name: edge.target_port }] } : node) } };
  const checked = validateDraft(candidate, request, GeneratedDraftSchema);
  if (!checked.validation.passed) return original;
  return { ...checked, normalization: { node_id: output.id, input_port: edge.target_port,
    original_errors: original.validation.errors } };
}

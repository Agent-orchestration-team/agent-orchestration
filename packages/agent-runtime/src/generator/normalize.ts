import { GeneratedDraftSchema, type DraftResponse, type GeneratorRequest } from './schema.js';
import { validateDraft, type Issue } from './validate.js';

type Workflow = NonNullable<DraftResponse['workflow']>;
/** One thing the code repaired. `port` is a port of `node_id`; `source` is the "node.port" its value comes from. */
export type StructureRepair =
  | { kind: 'output_port_restored' | 'review_input_connected' | 'review_input_declared' | 'review_input_required' | 'duplicate_prerequisite_removed'; node_id: string; port: string; source: string }
  | { kind: 'rationale_without_guidance'; node_id: string; reference_id: string | null; location: string | null };
export interface Normalization { repairs: StructureRepair[]; original_errors: Issue[] }

// A model reply is read with the generation schema (KAN-75): a null task.hitl_reason becomes an absent field, so the
// returned plan has the stored form. attempts[].candidate keeps the raw reply. A repair sends that raw reply back too, except
// when the structure was repaired below: then it sends the repaired plan, in the stored form (generate.ts).
//
// Only an error with a single possible answer is repaired here (KAN-108); a choice always goes back to the model.
// This used to say "never create an edge". One edge is now created: from an Input port to the final review. The validator
// requires that exact edge in every plan (REVIEW_ORIGINAL_INPUT_MISSING), both of its ends are known, and it only shows the
// review one more original, so the code decides nothing that the model could have decided otherwise.
// Still never: choose between sources, change where an existing edge goes, change a port's type or fields, or drop a
// human/tool prerequisite or material that has not arrived.
// All or nothing: unless the repaired plan passes every check, the original reply and its errors are returned unchanged.
export function validateGeneratedCandidate(value: unknown, request: GeneratorRequest):
  ReturnType<typeof validateDraft> & { normalization?: Normalization } {
  const original = validateDraft(value, request, GeneratedDraftSchema);
  if (original.validation.passed || !original.response?.workflow || original.response.status !== 'draft') return original;
  const candidate = structuredClone(original.response), workflow = candidate.workflow!;
  const repairs = [...restoreOutputPort(workflow), ...connectOriginalsToReview(workflow),
    ...removeDuplicatePrerequisites(workflow, request), ...clearRationaleWithoutGuidance(workflow, request)];
  if (!repairs.length) return original;
  const checked = validateDraft(candidate, request, GeneratedDraftSchema);
  if (!checked.validation.passed) return original;
  return { ...checked, normalization: { repairs, original_errors: original.validation.errors } };
}

const only = <T>(items: T[]): T | undefined => items.length === 1 ? items[0] : undefined;
const finalReview = (nodes: Workflow['nodes']) => only(nodes.filter(n => n.type === 'work_step' && n.task?.kind === 'final_review'));

/** Only an explicit final-review edge can supply a missing terminal port declaration. */
function restoreOutputPort({ nodes, edges }: Workflow): StructureRepair[] {
  const output = only(nodes.filter(n => n.type === 'output')), review = finalReview(nodes);
  if (!output || !review || output.input_ports.length || output.output_ports.length || output.task !== null) return [];
  const edge = only(edges.filter(e => e.target_node === output.id));
  if (!edge || edge.source_node !== review.id) return [];
  const source = only(review.output_ports.filter(p => p.name === edge.source_port && p.required));
  if (!source) return [];
  output.input_ports = [{ ...structuredClone(source), name: edge.target_port }];
  return [{ kind: 'output_port_restored', node_id: output.id, port: edge.target_port, source: `${review.id}.${source.name}` }];
}

/** The final review takes every Input port directly. The port name carries the match: a differently named port is a choice. */
function connectOriginalsToReview({ nodes, edges }: Workflow): StructureRepair[] {
  const input = only(nodes.filter(n => n.type === 'input')), review = finalReview(nodes), repairs: StructureRepair[] = [];
  if (!input || !review) return repairs;
  for (const source of input.output_ports) {
    const from = `${input.id}.${source.name}`;
    const links = edges.filter(e => e.source_node === input.id && e.source_port === source.name && e.target_node === review.id);
    if (links.length > 1) continue;
    const name = links[0]?.target_port ?? source.name;
    const feeding = edges.filter(e => e.target_node === review.id && e.target_port === name);
    if (feeding.length !== links.length) continue; // the port also takes, or already takes, another source
    const declared = review.input_ports.filter(p => p.name === name);
    if (declared.length > 1) continue;
    const port = declared[0];
    if (port && (port.type !== source.type || JSON.stringify(port.fields) !== JSON.stringify(source.fields))) continue;
    if (!port) review.input_ports.push({ ...structuredClone(source), name });
    else if (source.required && !port.required) {
      port.required = true;
      repairs.push({ kind: 'review_input_required', node_id: review.id, port: name, source: from });
    }
    if (!links.length) {
      edges.push({ source_node: input.id, source_port: source.name, target_node: review.id, target_port: name });
      repairs.push({ kind: 'review_input_connected', node_id: review.id, port: name, source: from });
    } else if (!port) repairs.push({ kind: 'review_input_declared', node_id: review.id, port: name, source: from });
  }
  return repairs;
}

/** An input prerequisite that names a port already fed by an earlier step repeats the edge. The port and the edge stay. */
function removeDuplicatePrerequisites({ nodes, edges }: Workflow, request: GeneratorRequest): StructureRepair[] {
  const steps = new Set(nodes.filter(n => n.type === 'work_step').map(n => n.id)), repairs: StructureRepair[] = [];
  const inputPorts = new Set(nodes.filter(n => n.type === 'input').flatMap(n => n.output_ports.map(p => p.name)));
  // A port may be named differently from the material it stands for, so names cannot tell which prerequisite means material
  // that has not arrived. With any such material in the request, every input prerequisite is left to the model.
  if (request.materials.some(m => m.availability === 'not_provided')) return repairs;
  for (const n of nodes) if (n.task) n.task.prerequisites = n.task.prerequisites.filter(pre => {
    // A name of an Input port may mean the user's material, not the earlier step's result.
    if (pre.kind !== 'input' || !pre.input_port || inputPorts.has(pre.input_port)) return true;
    const edge = only(edges.filter(e => e.target_node === n.id && e.target_port === pre.input_port));
    if (!edge || !steps.has(edge.source_node) || !n.input_ports.some(p => p.name === pre.input_port)) return true;
    repairs.push({ kind: 'duplicate_prerequisite_removed', node_id: n.id, port: pre.input_port, source: `${edge.source_node}.${edge.source_port}` });
    return false;
  });
  return repairs;
}

/** Without guidance there is nothing to cite, so the only valid rationale is the model's own proposal. The reason is kept. */
function clearRationaleWithoutGuidance({ nodes }: Workflow, request: GeneratorRequest): StructureRepair[] {
  const repairs: StructureRepair[] = [];
  if (request.guidance.length) return repairs;
  for (const n of nodes) {
    const why = n.task?.rationale;
    if (!why || (why.kind === 'model_proposal' && why.reference_id === null && why.location === null)) continue;
    repairs.push({ kind: 'rationale_without_guidance', node_id: n.id, reference_id: why.reference_id, location: why.location });
    n.task!.rationale = { kind: 'model_proposal', reference_id: null, location: null, reason: why.reason };
  }
  return repairs;
}

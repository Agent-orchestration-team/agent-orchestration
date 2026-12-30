import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonical, MAX_CASE_CRITERIA, MAX_CASES, MAX_CRITERION_CHARS } from './generator.js';

/**
 * What the result evaluation adds to the test requests (examples/generator/result-cases.json): the materials a user would put
 * in, and the criteria a finished result is scored by. Kept apart from evaluation-cases.json because a plan report's
 * fingerprint covers the whole case: adding a field there would make every earlier plan evaluation incomparable.
 */
const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const MaterialSchema = z.object({
  id, name: z.string().trim().min(1).max(100),
  /** Names of this material. An input port whose description or name has one of them asks for it. */
  words: z.array(z.string().trim().min(2).max(40)).min(1).max(10),
  /** Tells apart materials of one kind ("기획안 A·B·C"): a port may ask for one of them, or for all. */
  key: z.string().regex(/^[A-Z]$/).optional(),
  text: z.string().trim().min(1).max(4000).optional(),
  /** Name of a file already attached in the request. A plan may ask for it again, and its text is then taken from there. */
  attachment: z.string().trim().min(1).max(200).optional(),
}).strict().refine(m => (m.text === undefined) !== (m.attachment === undefined), 'text와 attachment 가운데 하나만 적습니다.');
const ResultCaseSchema = z.object({ id, materials: z.array(MaterialSchema).max(10).default([]), criteria: z.array(z.string().trim().min(1).max(MAX_CRITERION_CHARS)).min(1).max(MAX_CASE_CRITERIA) }).strict()
  .refine(c => new Set(c.materials.map(m => m.id)).size === c.materials.length, '자료 ID가 중복되었습니다.');
export const ResultBundleSchema = z.object({ version: z.string().trim().min(1).max(20), cases: z.array(ResultCaseSchema).min(1).max(MAX_CASES) }).strict()
  .refine(b => new Set(b.cases.map(c => c.id)).size === b.cases.length, '사례 ID가 중복되었습니다.');
export type ResultBundle = z.infer<typeof ResultBundleSchema>;
export type ResultCase = z.infer<typeof ResultCaseSchema>;
export interface Material { id: string; name: string; words: string[]; key: string | null; text: string; attached: boolean }

export const fingerprint = (value: unknown): string => createHash('sha256').update(canonical(value)).digest('hex');
/** Version and content of all the materials. Criteria are not in it: they have their own fingerprint in every row. */
export const bundleIdentity = (b: ResultBundle) => ({ version: b.version, fingerprint: fingerprint(b.cases.map(c => ({ id: c.id, materials: c.materials }))) });

/** The text of a file the app attached to the request as "[첨부 자료: 이름]". */
export function attachedText(request: string, name: string): string | null {
  const parts = request.split(/^\[첨부 자료: (.+)\]$/m), at = parts.findIndex((p, i) => i % 2 === 1 && p === name);
  return at < 0 ? null : parts[at + 1]!.trim() || null;
}
export class MaterialsError extends Error {}
export function materialsOf(entry: ResultCase | undefined, request: string): Material[] {
  return (entry?.materials ?? []).map(({ id, name, words, key, text, attachment }) => {
    const body = text ?? attachedText(request, attachment!);
    if (!body) throw new MaterialsError(`자료 묶음의 ${entry!.id}: 요청에 "${attachment}" 첨부가 없습니다.`);
    return { id, name, words, key: key ?? null, text: body, attached: text === undefined };
  });
}

export interface InputPort { name: string; description: string; required: boolean }
export interface PlacedInput { port: string; materials: string[] }
export type Placement =
  | { ok: true; inputs: Record<string, string>; placed: PlacedInput[]; /** Prepared, but the plan did not ask for it. */ unplaced: string[] }
  | { ok: false; code: 'MATERIAL_NOT_PREPARED' | 'MATERIAL_PLACE_UNCLEAR'; detail: string };

/** The materials a port asks for. A port that names one of a kind ("기획안 A") asks for that one, otherwise for every one of the kind. */
function asked(port: InputPort, materials: Material[]): Material[] {
  const words = `${port.description}\n${port.name}`.toLowerCase(), named = materials.filter(m => m.words.some(w => words.includes(w.toLowerCase())));
  const says = (key: string) => new RegExp(`(?<![A-Za-z0-9])${key}(?![A-Za-z0-9])`).test(port.description) || port.name.split(/[_-]/).includes(key.toLowerCase());
  const keyed = named.filter(m => m.key && says(m.key));
  return keyed.length ? named.filter(m => !m.key || keyed.includes(m)) : named;
}
/**
 * Puts the materials of a request into the input ports of one plan. The model names ports as it likes, so a port is matched by
 * what it asks for. Nothing is guessed: a required port that asks for none of them, a material two ports ask for, or a kind of
 * which only some found a place makes the plan one that is not run.
 */
export function placeMaterials(ports: InputPort[], materials: Material[]): Placement {
  const open = ports.filter(p => p.name !== 'user_request'), label = (p: InputPort) => `${p.name}(${p.description.slice(0, 80)})`;
  if (!materials.length) {
    const needed = open.filter(p => p.required);
    return needed.length ? { ok: false, code: 'MATERIAL_NOT_PREPARED', detail: `계획이 요청한 자료가 자료 묶음에 없습니다: ${needed.map(label).join(', ')}` } : { ok: true, inputs: {}, placed: [], unplaced: [] };
  }
  const unclear = (detail: string): Placement => ({ ok: false, code: 'MATERIAL_PLACE_UNCLEAR', detail });
  const wants = open.map(port => ({ port, materials: asked(port, materials) }));
  const unknown = wants.filter(w => w.port.required && !w.materials.length);
  if (unknown.length) return unclear(`준비한 자료와 맞지 않는 입력: ${unknown.map(w => label(w.port)).join(', ')}`);
  const users = (m: Material) => wants.filter(w => w.materials.includes(m));
  const shared = materials.find(m => users(m).length > 1);
  if (shared) return unclear(`"${shared.name}"을 넣을 자리가 둘 이상입니다: ${users(shared).map(w => label(w.port)).join(', ')}`);
  const keyed = materials.filter(m => m.key), lost = keyed.filter(m => !users(m).length);
  if (lost.length && lost.length < keyed.length) return unclear(`자리를 찾지 못한 자료: ${lost.map(m => m.name).join(', ')}`);
  const used = wants.filter(w => w.materials.length);
  return { ok: true, placed: used.map(w => ({ port: w.port.name, materials: w.materials.map(m => m.id) })),
    inputs: Object.fromEntries(used.map(w => [w.port.name, w.materials.length === 1 ? w.materials[0]!.text : w.materials.map(m => `[${m.name}]\n${m.text}`).join('\n\n')])),
    unplaced: materials.filter(m => !m.attached && !users(m).length).map(m => m.id) };
}

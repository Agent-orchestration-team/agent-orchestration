import type { Workflow } from './context.js';
import { writerIds } from './node-runs.js';

/**
 * The final result of a run whose review passed (KAN-105). A review may answer with its opinion instead of the work it
 * reviewed. The review's `pass` is about the drafts it read, so when its answer does not hold them, the drafts are the result.
 * Text comparison only: no model call, and the review's own answer stays in `steps`.
 *
 * Limits (packages/agent-runtime/docs/final-output.md): the values below come from two recorded runs and simulated edits, to be
 * confirmed with Live use. A step that feeds both another step and the review is not checked for being left out.
 */
/** A draft is in the answer when at least this share of its pieces is there. */
export const HELD = 0.5;
/** The answer is a shorter version of the drafts when at least this share of its pieces comes from them. */
export const DERIVED = 0.7;
/** Appending a missing draft needs another draft held at least this much ... */
export const WHOLE = 0.7;
/** ... and at most this share of the pieces only the missing draft has. */
export const ABSENT = 0.05;
/** A draft with fewer different pieces is too short to compare: it never changes the result. */
export const MIN_PIECES = 30;

/** Present on a record only when the Runtime changed the result. drafts: the drafts replaced the review's answer;
 * review_and_drafts: drafts the answer left out follow it. nodes: the steps those drafts came from, in plan order. */
export interface OutputFrom { kind: 'drafts' | 'review_and_drafts'; nodes: string[] }

const CJK = '\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
const TOKENS = new RegExp(`([${CJK}]+)|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}])+`, 'gu');
/**
 * The different pieces of a text, without spacing, symbols and Markdown marks: letter pairs for Korean, Chinese and Japanese
 * (particles and endings change when a sentence is edited), whole words and numbers otherwise (letter pairs of unrelated English
 * texts are mostly the same).
 */
export function pieces(text: string): Set<string> {
  const found = new Set<string>();
  let run = '';
  const flush = () => { for (let i = 0; i + 1 < run.length; i++) found.add(run.slice(i, i + 2)); run = ''; };
  for (const m of text.normalize('NFC').toLowerCase().matchAll(TOKENS)) {
    if (m[1]) run += m[1];
    else { flush(); found.add(m[0]); }
  }
  flush();
  return found;
}
/** Share of `part` that is also in `whole` (0 when `part` has nothing to compare). */
function share(part: ReadonlySet<string>, whole: ReadonlySet<string>): number {
  let same = 0;
  for (const p of part) if (whole.has(p)) same++;
  return part.size ? same / part.size : 0;
}
const union = (sets: ReadonlySet<string>[]) => new Set(sets.flatMap(s => [...s]));

export interface Draft { node: string; name: string; text: string; /** Only the review reads this step (`writerIds`). */ end: boolean }
/** What the final result is: the review's answer as is, the drafts instead of it, or the answer and the drafts it left out. */
export function judgeAnswer(answer: string, drafts: Draft[]): { kind: 'review' } | { kind: 'drafts' } | { kind: 'review_and_drafts'; missing: Draft[] } {
  const said = pieces(answer);
  const read = drafts.map(draft => { const own = pieces(draft.text); return { draft, own, held: share(own, said) }; });
  const comparable = read.filter(d => d.own.size >= MIN_PIECES), ends = comparable.filter(d => d.draft.end);
  if (!ends.length) return { kind: 'review' };
  // Left out: another draft is there whole, and next to nothing of what only this one says is. A draft the review shortened
  // or merged leaves more than that, and then the answer stays as it is.
  const whole = comparable.filter(d => d.held >= WHOLE), known = union(whole.map(d => d.own));
  const missing = !whole.length ? [] : ends.filter(d => {
    const only = new Set([...d.own].filter(p => !known.has(p)));
    return d.held < HELD && only.size >= MIN_PIECES && share(only, said) <= ABSENT;
  });
  if (missing.length) return { kind: 'review_and_drafts', missing: missing.map(d => d.draft) };
  // The drafts are compared together: a short text merged from several branches holds little of each one.
  if (ends.some(d => d.held >= HELD) || share(said, union(read.map(d => d.own))) >= DERIVED) return { kind: 'review' };
  return { kind: 'drafts' };
}

/** Before the appended drafts: the plan does not tell a deliverable from a check list or an option not chosen, so the reader is told. */
export const APPENDED_NOTICE = '> 아래는 최종 검토의 답에 없어서 덧붙인 단계의 결과입니다.';
const oneLine = (name: string) => name.replace(/\s+/g, ' ').trim();
/** Drafts under their step names, in plan order; the drafts of one step share its heading. */
function sections(drafts: Draft[]): string {
  return drafts.map((d, i) => (d.node === drafts[i - 1]?.node ? '' : `## ${oneLine(d.name)}\n\n`) + d.text).join('\n\n');
}

/**
 * `output` (and `output_from` when it is not the review's answer) of a run that reached the Output node.
 * routed: the Output node's inputs, i.e. the review's answer. results: the latest output of each node, which is what the review
 * read. gone: steps without an output (left out, rejected, or blocked by those).
 */
export function finalOutput(workflow: Workflow, routed: Record<string, string>, results: ReadonlyMap<string, Record<string, string>>, gone: ReadonlySet<string>): { output: Record<string, string>; output_from?: OutputFrom } {
  const review = workflow.nodes.find(n => n.task?.kind === 'final_review'), ports = Object.keys(routed);
  if (!review || !ports.length) return { output: routed };
  const end = new Set(writerIds(workflow));
  const drafts = workflow.nodes.filter(n => n.type === 'work_step').flatMap(n =>
    [...new Set(workflow.edges.filter(e => e.source_node === n.id && e.target_node === review.id).map(e => e.source_port))]
      .map(port => results.get(n.id)?.[port]).filter((text): text is string => !!text?.trim())
      .map(text => ({ node: n.id, name: n.name, text, end: end.has(n.id) })));
  const judged = judgeAnswer(Object.values(routed).join('\n\n'), drafts);
  if (judged.kind === 'review') return { output: routed };
  const used = judged.kind === 'drafts' ? drafts : judged.missing;
  const output_from: OutputFrom = { kind: judged.kind, nodes: [...new Set(used.map(d => d.node))] };
  if (judged.kind === 'review_and_drafts') {
    const last = ports.at(-1)!;
    return { output: { ...routed, [last]: `${routed[last]}\n\n${APPENDED_NOTICE}\n\n${sections(used)}` }, output_from };
  }
  // The review's answer named the missing branches (MISSING_RULES); without it the result has to.
  const names = workflow.nodes.filter(n => gone.has(n.id)).map(n => oneLine(n.name));
  const notice = names.length ? `> 빠진 단계: ${names.join(', ')}. 이 결과에는 그 단계의 내용이 들어 있지 않습니다.\n\n` : '';
  return { output: { [ports[0]!]: notice + (new Set(used.map(d => d.node)).size > 1 ? sections(used) : used.map(d => d.text).join('\n\n')) }, output_from };
}

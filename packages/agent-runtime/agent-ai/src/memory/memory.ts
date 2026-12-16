import { z } from 'zod';
import { randomUUID } from 'node:crypto';

/**
 * Project memory (PoC). Two kinds of entry, never mixed:
 * - fact: stated by the user, quoted from a document, or an inference the user later confirmed.
 * - inference: derived by a model run or from other entries. It keeps a confidence and its basis until a user confirms it.
 * Entries are looked up by ID, tags, and keywords. Nothing is deleted: a wrong entry is retracted, an outdated one superseded.
 */
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'ID는 영소문자·숫자·_·- 64자 이하');
const tag = z.string().trim().toLowerCase().min(1).max(32).regex(/^[\p{L}\p{N}_-]+$/u, '태그는 글자·숫자·_·-만');
export const MemorySourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('user'), note: z.string().trim().min(1).max(200).optional() }).strict(),
  z.object({ type: z.literal('document'), name: z.string().trim().min(1).max(200), quote: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ type: z.literal('run'), runId: z.string().min(1).max(64), stepId: z.string().min(1).max(64) }).strict(),
]);
export type MemorySource = z.infer<typeof MemorySourceSchema>;

export const MemoryEntrySchema = z.object({
  id, kind: z.enum(['fact', 'inference']),
  text: z.string().trim().min(1).max(4000),
  tags: z.array(tag).max(10).refine(xs => new Set(xs).size === xs.length, '태그 중복'),
  source: MemorySourceSchema,
  /** Other entries this one was derived from. */
  basis: z.array(id).max(20),
  /** Inference only. */
  confidence: z.enum(['low', 'medium', 'high']).nullable(),
  status: z.enum(['active', 'superseded', 'retracted']),
  supersededBy: id.nullable(),
  createdAt: z.iso.datetime(),
  /** Set when a user confirmed an inference. The entry then counts as a fact; source and basis stay as history. */
  confirmedAt: z.iso.datetime().nullable(),
}).strict().superRefine((e, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (e.kind === 'fact') {
    if (e.confidence !== null) bad('확정 사실에는 confidence를 두지 않습니다.');
    if (e.source.type === 'run' && !e.confirmedAt) bad('실행 결과는 사용자가 확인하기 전까지 추론입니다.');
  } else {
    if (e.confirmedAt) bad('확인된 항목은 fact여야 합니다.');
    if (e.confidence === null) bad('추론에는 confidence가 필요합니다.');
    if (e.source.type !== 'run' && !e.basis.length) bad('추론에는 실행 출처나 근거 항목(basis)이 필요합니다.');
  }
  if ((e.status === 'superseded') !== (e.supersededBy !== null)) bad('superseded 상태와 supersededBy가 맞지 않습니다.');
  if (e.basis.includes(e.id)) bad('자기 자신을 근거로 둘 수 없습니다.');
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;

export const NewMemorySchema = z.object({
  id: id.optional(), kind: z.enum(['fact', 'inference']), text: z.string(), tags: z.array(z.string()).default([]),
  source: MemorySourceSchema, basis: z.array(id).default([]), confidence: z.enum(['low', 'medium', 'high']).optional(),
}).strict();
export type NewMemory = z.input<typeof NewMemorySchema>;

/** Where entries live. The PoC keeps all entries in one list; a product store would index tags and text. */
export interface MemoryBackend { get(id: string): MemoryEntry | undefined; put(entry: MemoryEntry): void; all(): MemoryEntry[] }
export class InMemoryBackend implements MemoryBackend {
  private items = new Map<string, MemoryEntry>();
  get(id: string) { return this.items.get(id); }
  put(entry: MemoryEntry) { this.items.set(entry.id, structuredClone(entry)); }
  all() { return [...this.items.values()].map(e => structuredClone(e)); }
}

export interface MemoryQuery { text?: string; tags?: string[]; kind?: 'fact' | 'inference'; includeInactive?: boolean; limit?: number }
export interface MemoryHit { entry: MemoryEntry; score: number }
export const MAX_ENTRIES = 5000;

export class MemoryError extends Error { constructor(readonly code: 'INVALID' | 'NOT_FOUND' | 'DUPLICATE' | 'STATE' | 'FULL', message: string) { super(message); } }

function words(text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter(Boolean))];
}
/** A keyword matches when it appears in the text. Korean particles: a word of 3+ characters also matches without its last character (인터뷰를 → 인터뷰). */
function matches(word: string, haystack: string): boolean {
  return haystack.includes(word) || ([...word].length >= 3 && /\p{Script=Hangul}$/u.test(word) && haystack.includes([...word].slice(0, -1).join('')));
}

export class Memory {
  constructor(private backend: MemoryBackend, private now: () => Date = () => new Date()) {}

  add(input: NewMemory): MemoryEntry {
    const raw = NewMemorySchema.safeParse(input);
    if (!raw.success) throw new MemoryError('INVALID', raw.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
    const n = raw.data;
    if (n.id && this.backend.get(n.id)) throw new MemoryError('DUPLICATE', `이미 있는 ID입니다: ${n.id}`);
    if (this.backend.all().length >= MAX_ENTRIES) throw new MemoryError('FULL', `메모리는 ${MAX_ENTRIES}개까지 저장합니다.`);
    for (const b of n.basis) if (!this.backend.get(b)) throw new MemoryError('NOT_FOUND', `근거 항목이 없습니다: ${b}`);
    return this.save({
      id: n.id ?? `mem-${randomUUID().slice(0, 8)}`, kind: n.kind, text: n.text, tags: [...new Set(n.tags.map(t => t.trim().toLowerCase()))],
      source: n.source, basis: n.basis, confidence: n.kind === 'inference' ? n.confidence ?? null : null,
      status: 'active', supersededBy: null, createdAt: this.now().toISOString(), confirmedAt: null,
    });
  }
  get(id: string): MemoryEntry | undefined { return this.backend.get(id); }

  /** Only a user turns an inference into a fact. */
  confirm(id: string): MemoryEntry {
    const e = this.active(id);
    if (e.kind === 'fact') throw new MemoryError('STATE', `${id}는 이미 확정 사실입니다.`);
    return this.save({ ...e, kind: 'fact', confidence: null, confirmedAt: this.now().toISOString() });
  }
  retract(id: string): MemoryEntry { return this.save({ ...this.active(id), status: 'retracted' }); }
  /** Replace an outdated entry. The old one stays readable and points to the new one. */
  supersede(id: string, replacement: NewMemory): MemoryEntry {
    this.active(id);
    const next = this.add(replacement);
    this.save({ ...this.backend.get(id)!, status: 'superseded', supersededBy: next.id });
    return next;
  }

  /**
   * An exact ID match comes first. Then entries with every requested tag, ranked by keyword hits (tags count double),
   * facts before inferences, newest first. Without text, every entry with the tags matches. Inactive entries are skipped by default.
   */
  search(q: MemoryQuery): MemoryHit[] {
    const tags = (q.tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean);
    const terms = words(q.text ?? ''), limit = Math.min(Math.max(q.limit ?? 10, 1), 50);
    const hits: MemoryHit[] = [];
    for (const entry of this.backend.all()) {
      if (!q.includeInactive && entry.status !== 'active') continue;
      if (q.kind && entry.kind !== q.kind) continue;
      if (!tags.every(t => entry.tags.includes(t))) continue;
      if (q.text?.trim() === entry.id) { hits.push({ entry, score: Number.MAX_SAFE_INTEGER }); continue; }
      const text = entry.text.toLowerCase(), tagText = entry.tags.join(' ');
      const score = terms.reduce((s, w) => s + (matches(w, tagText) ? 2 : 0) + (matches(w, text) ? 1 : 0), 0);
      if (terms.length && !score) continue;
      hits.push({ entry, score });
    }
    return hits.sort((a, b) => b.score - a.score || (a.entry.kind === b.entry.kind ? 0 : a.entry.kind === 'fact' ? -1 : 1)
      || b.entry.createdAt.localeCompare(a.entry.createdAt)).slice(0, limit);
  }

  private active(id: string): MemoryEntry {
    const e = this.backend.get(id);
    if (!e) throw new MemoryError('NOT_FOUND', `항목이 없습니다: ${id}`);
    if (e.status !== 'active') throw new MemoryError('STATE', `${id}는 ${e.status} 상태라 바꿀 수 없습니다.`);
    return e;
  }
  private save(entry: MemoryEntry): MemoryEntry {
    const parsed = MemoryEntrySchema.safeParse(entry);
    if (!parsed.success) throw new MemoryError('INVALID', parsed.error.issues.map(i => i.message).join('; '));
    this.backend.put(parsed.data);
    return parsed.data;
  }
}

/** What a model sees. `kind` says in words whether it may be stated as fact. */
export interface MemoryView {
  id: string; kind: '확정 사실' | '추론'; text: string; tags: string[];
  source: string; basis: string[]; confidence: 'low' | 'medium' | 'high' | null;
}
export function viewOf(e: MemoryEntry): MemoryView {
  const source = e.source.type === 'user' ? '사용자 입력' : e.source.type === 'document' ? `문서 ${e.source.name}: "${e.source.quote}"` : `실행 ${e.source.runId}/${e.source.stepId}`;
  return { id: e.id, kind: e.kind === 'fact' ? '확정 사실' : '추론', text: e.text, tags: e.tags,
    source: e.confirmedAt ? `${source} (사용자 확인 ${e.confirmedAt})` : source, basis: e.basis, confidence: e.confidence };
}

import { compilePassages, maxUserMessageLength, textSource, type PassageSelection } from './passages.js';
import type { BoundInput } from './citations.js';

/**
 * Automatic excerpting when a step's inputs do not fit in one request.
 * Long text inputs are cut into chunks at line breaks. Chunks that share words with the task and output names come first,
 * then the opening chunk of each input, then the rest in document order, until the request fits. The model is told that it
 * sees excerpts only (the same rule as host-chosen passages), and citations are checked against the selected ranges.
 * Chunks are scored BM25-style: a keyword found in most chunks (the document's topic, e.g. 회의 in meeting notes) counts
 * for little, a rare one for much, and repeating one keyword saturates. Raw counts let filler that repeats the topic word
 * crowd out the one section the task is about.
 * This is keyword overlap, not semantic search: a relevant passage that shares no words with the task can be left out.
 * When the caller passes reranker scores (excerpt-rerank.ts), the order is the two rankings fused (reciprocal rank fusion),
 * so a chunk either ranking puts near the top is kept.
 */
const CHUNK = 700, LONG = 1_500, MARGIN = 300, MAX_RANGES = 64, RRF = 60;
const STOP = new Set(['그리고', '또는', '및', '등', '각', '각각', '대한', '위해', '통해', '하는', '한다', '있는', '있다', '없는', '없다', '이를',
  '그', '이', '저', '것', '수', '를', '을', '에', '의', '로', '으로', '에서', '하고', '하며', '모든', '작성', '정리', '결과', '내용', '사용',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into']);

export interface AutoExcerpt { selections: PassageSelection[]; keywords: string[] }
interface Message { task: string; inputs: readonly BoundInput[]; outputs: readonly { name: string; fields?: readonly { name: string }[] }[]; [key: string]: unknown }

export function keywordsOf(message: Pick<Message, 'task' | 'outputs'>): string[] {
  const names = message.outputs.flatMap(o => [o.name, ...(o.fields ?? []).map(f => f.name)]).join(' ').replace(/[_-]/g, ' ');
  const counts = new Map<string, number>();
  for (const word of `${message.task} ${names}`.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if ([...word].length < 2 || STOP.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([w]) => w);
}

const stemOf = (k: string) => [...k].length >= 3 && /\p{Script=Hangul}$/u.test(k) ? [...k].slice(0, -1).join('') : k;

/** Occurrences of each keyword in the text. */
function counts(text: string, keywords: readonly string[]): number[] {
  const lower = text.toLowerCase();
  return keywords.map(k => {
    // Korean particles: a word of 3+ characters ending in Hangul also matches without its last character.
    const stem = stemOf(k);
    let n = 0;
    for (let at = lower.indexOf(stem); at >= 0; at = lower.indexOf(stem, at + stem.length)) n++;
    return n;
  });
}

const K1 = 1.2;
/** BM25 without length normalisation (chunks are about the same size). A keyword present in every chunk scores 0. */
export function scoreChunks(texts: readonly string[], keywords: readonly string[]): number[] {
  const tf = texts.map(t => counts(t, keywords));
  const n = texts.length;
  const idf = keywords.map((_, k) => {
    const df = tf.filter(row => row[k]! > 0).length;
    return df === 0 || df === n ? 0 : Math.log(1 + (n - df + 0.5) / (df + 0.5));
  });
  return tf.map(row => row.reduce((sum, f, k) => sum + idf[k]! * (f * (K1 + 1)) / (f + K1), 0));
}

/** Chunks of at most CHUNK UTF-16 units, cut after a line break when there is one, never inside a surrogate pair. */
export function chunksOf(text: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(text.length, start + CHUNK);
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end);
      if (nl > start + CHUNK / 3) end = nl + 1;
      const c = text.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--;
    }
    out.push({ start, end }); start = end;
  }
  return out;
}

function longInputs(message: Message, limit: number) {
  if (JSON.stringify(message).length <= limit) return null;
  const long = message.inputs.flatMap(input => {
    const source = textSource(input);
    return source && source.text.length > LONG ? [{ input, text: source.text }] : [];
  });
  return long.length ? long : null;
}

/** The chunks autoExcerpt ranks, in the order of its `rerank` argument, or null when no excerpt is needed. */
export function excerptChunks(message: Message, limit = maxUserMessageLength): string[] | null {
  return longInputs(message, limit)?.flatMap(({ text }) => chunksOf(text).map(c => text.slice(c.start, c.end))) ?? null;
}

/**
 * Returns null when the message already fits, or when nothing can be selected that makes it fit.
 * `rerank`: a relevance score per chunk of excerptChunks; ignored unless there is one score per chunk.
 */
export function autoExcerpt(message: Message, limit = maxUserMessageLength, rerank?: readonly number[]): AutoExcerpt | null {
  const long = longInputs(message, limit);
  if (!long) return null;
  const keywords = keywordsOf(message);
  type Candidate = { port: string; start: number; end: number; rank: number; cost: number };
  const candidates: Candidate[] = [];
  const pieces = long.flatMap(({ input, text }) => chunksOf(text).map((c, i) => ({ port: input.port, ...c, i, text: text.slice(c.start, c.end) })));
  // Document frequency is counted over the chunks of all long inputs together.
  const scores = scoreChunks(pieces.map(p => p.text), keywords);
  pieces.forEach(({ port, start, end, i, text }, at) => {
    const score = scores[at]!;
    // Rank: keyword chunks by score, then each input's opening chunk, then document order.
    const rank = score > 0 ? 2_000_000 + Math.round(score * 1_000) - i : i === 0 ? 1_000_000 : -i;
    candidates.push({ port, start, end, rank, cost: JSON.stringify(text).length + 40 });
  });
  if (rerank?.length === candidates.length && rerank.every(Number.isFinite)) {
    // Position in each ranking (1 = first); ties keep document order.
    const positions = (key: (i: number) => number) => {
      const out = new Array<number>(candidates.length);
      candidates.map((_, i) => i).sort((a, b) => key(b) - key(a) || a - b).forEach((i, p) => { out[i] = p + 1; });
      return out;
    };
    const words = positions(i => candidates[i]!.rank), meaning = positions(i => rerank[i]!);
    candidates.forEach((c, i) => { c.rank = 1 / (RRF + words[i]!) + 1 / (RRF + meaning[i]!); });
  }
  candidates.sort((a, b) => b.rank - a.rank);
  const fixed = JSON.stringify({ ...message, inputs: message.inputs.map(i => long.some(l => l.input === i) ? { ...i, value: { passages: [] } } : i) }).length;
  let room = limit - fixed - MARGIN;
  const chosen: Candidate[] = [];
  for (const c of candidates) {
    if (c.cost > room || chosen.filter(x => x.port === c.port).length >= MAX_RANGES) continue;
    chosen.push(c); room -= c.cost;
  }
  // Exact check against the real serialisation; drop the lowest-ranked chunk until it fits.
  while (chosen.length) {
    const selections = long.flatMap(({ input }) => {
      const ranges = chosen.filter(c => c.port === input.port).map(({ start, end }) => ({ start, end })).sort((a, b) => a.start - b.start);
      return ranges.length ? [{ port: input.port, mode: 'ranges' as const, ranges }] : [];
    });
    const compiled = compilePassages(selections, message.inputs, limit);
    if (compiled.ok && JSON.stringify({ ...message, inputs: compiled.inputs }).length <= limit) return { selections, keywords };
    chosen.pop();
  }
  return null;
}

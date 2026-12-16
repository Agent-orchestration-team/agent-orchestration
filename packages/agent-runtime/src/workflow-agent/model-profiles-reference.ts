import type { ModelProfile, Score, Skill, Strength, Tier } from './model-select.js';
import { priceOf } from './model-prices.js';

/**
 * Per-skill model strengths taken from public benchmark tables (BenchLM, Artificial Analysis, Firecrawl, Parallel, LMArena),
 * read on 2026-12-04. General benchmarks, not our tasks: every strength says so in its source, and a skill without a
 * table stays unknown (never guessed). The level cut-offs below are a PROPOSAL the team has to agree on.
 *
 * Skill ← table:
 *   coding   ← BenchLM weighted coding (11/27)            >= 85 → 3, >= 75 → 2, else 1
 *   writing  ← BenchLM instruction following (12/02)      >= 80 → 3, >= 70 → 2, else 1   (BenchLM has no direct writing benchmark)
 *   analysis ← BenchLM reasoning (12/02)                  >= 85 → 3, >= 75 → 2, else 1
 *   search   ← rank in a web-search leaderboard           top third → 3, middle third → 2, last third → 1
 *   research, extraction, review: no per-model table found → unknown
 * quality ← BenchLM overall (12/02) >= 85 → 3, >= 75 → 2, else 1.   cost ← Artificial Analysis cost per task: <= 1.5 USD → 1, <= 7.5 → 2, else 3.
 * speed ← Artificial Analysis time per task: <= 15 min → 3, <= 30 → 2, else 1.   Both are measured at the highest reasoning setting.
 */
export const REFERENCE_DATE = '2026-12-04';
export const LEVEL_RULES = {
  coding: [85, 75], writing: [80, 70], analysis: [85, 75], quality: [85, 75],
  cost: { cheap: 1.5, standard: 7.5 }, speedMinutes: { fast: 15, standard: 30 },
} as const;

interface Row {
  provider: ModelProfile['provider']; model: string;
  /** BenchLM overall; null when the model is outside the top 25 of the table (then at most `overallCeiling`). */
  overall: number | null; overallCeiling?: number;
  coding: number | null; reasoning: number | null;
  /** Instruction following; `ifCeiling` is the 25th place score when the model is not in the top 25. */
  instruction: number | null; instructionCeiling?: number;
  /** Artificial Analysis at max reasoning: USD per task and minutes per task. */
  aaCost: number | null; aaMinutes: number | null;
  /** Web-search leaderboard rank as [rank, total, board]. */
  searchRank?: [number, number, string];
  /** BenchLM factuality (low hallucination), 12/03. Published for the top 29 only; missing means not listed, not zero. */
  factuality?: number;
  note?: string;
}

const ROWS: Row[] = [
  { provider: 'claude', model: 'claude-fable-5-2', overall: 93.2, coding: 92.3, reasoning: 94, instruction: 87.6, aaCost: 26.54, aaMinutes: 42.0, factuality: 73.2 },
  { provider: 'claude', model: 'claude-opus-5-5', overall: 82.6, coding: 88.2, reasoning: 81, instruction: 76.1, aaCost: 10.04, aaMinutes: 25.4, factuality: 64.4 },
  { provider: 'claude', model: 'claude-sonnet-5-5', overall: 77.7, coding: 86.5, reasoning: 75, instruction: 69.8, aaCost: 10.02, aaMinutes: 31.8, factuality: 56.9 },
  { provider: 'claude', model: 'claude-haiku-5-5', overall: null, overallCeiling: 69.2, coding: 68.3, reasoning: null, instruction: null, instructionCeiling: 64.0, aaCost: 0.41, aaMinutes: 15.2,
    searchRank: [8, 10, 'Firecrawl 웹 검색(도구 사용 시)'], factuality: 45.9 },
  { provider: 'openai', model: 'gpt-6.2-astra', overall: 91.4, coding: 90.0, reasoning: 93, instruction: 83.4, aaCost: 4.0, aaMinutes: 18.4 },
  { provider: 'openai', model: 'gpt-6.2-sol', overall: 84.9, coding: 83.5, reasoning: 89, instruction: 76.3, aaCost: 1.01, aaMinutes: 12.2 },
  { provider: 'openai', model: 'gpt-6.1-sol', overall: 80.9, coding: 80.4, reasoning: 83, instruction: 73.9, aaCost: null, aaMinutes: null,
    searchRank: [9, 43, 'LMArena Search Arena'] },
  { provider: 'openai', model: 'gpt-6.1-terra', overall: 80.6, coding: 80.2, reasoning: 80, instruction: 73.1, aaCost: 0.96, aaMinutes: 19.1 },
  { provider: 'gemini', model: 'gemini-4-neon', overall: 92.1, coding: 86.1, reasoning: 94, instruction: 87.3, aaCost: 6.44, aaMinutes: 26.4 },
  { provider: 'gemini', model: 'gemini-4-carbon', overall: 88.5, coding: 91.8, reasoning: 89, instruction: 82.9, aaCost: 7.76, aaMinutes: 39.2 },
  { provider: 'gemini', model: 'gemini-4-argon', overall: 79.3, coding: 78.9, reasoning: 78, instruction: 74.2, aaCost: 7.06, aaMinutes: 25.0 },
  { provider: 'gemini', model: 'gemini-4-hydrogen', overall: 79.0, coding: 78.0, reasoning: 77, instruction: 73.9, aaCost: 3.16, aaMinutes: 15.6 },
  // Older generations that FactChat also lists. Overall and reasoning come from the BenchLM main table read on 2026-12-04 (reasoning is a whole number there);
  // coding and instruction following are the same tables as above. No Artificial Analysis row was read for them, so cost and speed stay at the middle (2).
  { provider: 'openai', model: 'gpt-6-astra', overall: 83.7, coding: 82.1, reasoning: 88, instruction: 78.7, aaCost: null, aaMinutes: null },
  { provider: 'claude', model: 'claude-fable-5-1', overall: 78.7, coding: 81.4, reasoning: 75, instruction: 73.3, aaCost: null, aaMinutes: null, factuality: 60.9 },
  { provider: 'claude', model: 'claude-opus-5', overall: 75.1, coding: 77.1, reasoning: 75, instruction: 72.6, aaCost: null, aaMinutes: null, factuality: 56.3 },
  { provider: 'claude', model: 'claude-fable-5', overall: 74.8, coding: 77.9, reasoning: 71, instruction: 70.8, aaCost: null, aaMinutes: null },
  { provider: 'openai', model: 'gpt-6-sol', overall: 73.5, coding: 74.4, reasoning: 73, instruction: 68.1, aaCost: null, aaMinutes: null },
  { provider: 'openai', model: 'gpt-5-5', overall: 69.1, coding: 64.8, reasoning: 73, instruction: 65.8, aaCost: null, aaMinutes: null },
];

const byScore = (score: number, [hi, mid]: readonly [number, number]): Tier => score >= hi ? 3 : score >= mid ? 2 : 1;
const byRank = (rank: number, total: number): Tier => rank <= total / 3 ? 3 : rank <= (2 * total) / 3 ? 2 : 1;
const SUFFIX = '(제안 기준, 일반 벤치마크·우리 과제 미검증)';
const SUFFIX_SCORE = '(일반 벤치마크·우리 과제 미검증)';

function strengthsOf(r: Row): Partial<Record<Skill, Strength>> {
  const s: Partial<Record<Skill, Strength>> = {};
  if (r.coding !== null) s.coding = { level: byScore(r.coding, LEVEL_RULES.coding), source: `BenchLM 코딩 ${r.coding}(11/27), 85 이상=3·75 이상=2 ${SUFFIX}` };
  if (r.reasoning !== null) s.analysis = { level: byScore(r.reasoning, LEVEL_RULES.analysis), source: `BenchLM 추론 ${r.reasoning}(12/02), 85 이상=3·75 이상=2 ${SUFFIX}` };
  if (r.instruction !== null) s.writing = { level: byScore(r.instruction, LEVEL_RULES.writing), source: `BenchLM 지시 따르기 ${r.instruction}(12/02, 글쓰기 직접 점수 없어 대용), 80 이상=3·70 이상=2 ${SUFFIX}` };
  else if (r.instructionCeiling !== undefined) s.writing = { level: byScore(r.instructionCeiling, LEVEL_RULES.writing), source: `BenchLM 지시 따르기 상위 25위 밖(25위 ${r.instructionCeiling} 이하, 글쓰기 직접 점수 없어 대용), 70 미만=1 ${SUFFIX}` };
  if (r.searchRank) {
    const [rank, total, board] = r.searchRank;
    s.search = { level: byRank(rank, total), source: `${board} ${total}개 중 ${rank}위, 상위 3분의 1=3·중간=2·나머지=1 ${SUFFIX}` };
  }
  return s;
}

function profileOf(r: Row): ModelProfile {
  const overall = r.overall ?? r.overallCeiling ?? 0;
  const cost: Tier = r.aaCost === null ? 2 : r.aaCost <= LEVEL_RULES.cost.cheap ? 1 : r.aaCost <= LEVEL_RULES.cost.standard ? 2 : 3;
  const speed: Tier = r.aaMinutes === null ? 2 : r.aaMinutes <= LEVEL_RULES.speedMinutes.fast ? 3 : r.aaMinutes <= LEVEL_RULES.speedMinutes.standard ? 2 : 1;
  const notes = [
    r.overall === null ? `종합 점수는 BenchLM 상위 25위 밖(${r.overallCeiling} 이하)이라 quality 1로 둠` : undefined,
    r.aaCost === null ? 'Artificial Analysis 값이 없어 비용·속도는 중간(2)으로 가정' : `Artificial Analysis 작업당 $${r.aaCost}·${r.aaMinutes}분(최대 추론 설정)`,
    '도구 지원(tools)은 가정: 연결 게이트웨이에서 확인 필요',
    'API 모델 ID는 연결 게이트웨이의 모델 목록으로 확인 필요',
  ].filter(Boolean).join(' / ');
  const price = priceOf(r.model);
  return { provider: r.provider, model: r.model, quality: byScore(overall, LEVEL_RULES.quality), cost, speed, tools: true, ...(r.aaCost !== null && { costUsd: r.aaCost }), strengths: strengthsOf(r),
    scores: scoresOf(r), ...(price && { price }), note: notes + (price ? '' : ' / 공식 단가를 찾지 못해 비용 비교에서 뒤로 밀림') };
}

/**
 * Raw 0-100 scores for score mode (one table per skill, never mixed): coding ← BenchLM coding, analysis ← reasoning, writing and
 * extraction ← instruction following (proxy), review ← factuality (proxy, published for the top 29 only), overall ← BenchLM overall.
 * A value outside a published top list is entered as its ceiling and marked, so it is never read as a measured value.
 */
function scoresOf(r: Row): Partial<Record<Skill | 'overall', Score>> {
  const S = (value: number, source: string, ceiling = false): Score => ({ value, source: `${source} ${SUFFIX_SCORE}`, ...(ceiling && { ceiling: true }) });
  const out: Partial<Record<Skill | 'overall', Score>> = {};
  if (r.overall !== null) out.overall = S(r.overall, 'BenchLM 종합(12/02)');
  else if (r.overallCeiling !== undefined) out.overall = S(r.overallCeiling, `BenchLM 종합 상위 25위 밖(25위 ${r.overallCeiling})`, true);
  if (r.coding !== null) out.coding = S(r.coding, 'BenchLM 코딩(11/27)');
  if (r.reasoning !== null) out.analysis = S(r.reasoning, 'BenchLM 추론(12/02)');
  const inst = r.instruction ?? r.instructionCeiling;
  if (inst !== undefined && inst !== null) {
    const ceil = r.instruction === null;
    out.writing = S(inst, `BenchLM 지시 따르기${ceil ? ` 상위 25위 밖(25위 ${inst})` : ''}(12/02, 글쓰기 대용)`, ceil);
    out.extraction = S(inst, `BenchLM 지시 따르기${ceil ? ` 상위 25위 밖(25위 ${inst})` : ''}(12/02, 값 정리 대용)`, ceil);
  }
  if (r.factuality !== undefined) out.review = S(r.factuality, 'BenchLM 사실성(12/03, 검토 대용)');
  return out;
}

/** Reference profiles for beginner recommendation. Strengths come from the tables above; skills without a table are left unknown. */
export function referenceProfiles(): ModelProfile[] { return ROWS.map(profileOf); }

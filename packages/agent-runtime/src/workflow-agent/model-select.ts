import { WorkflowSchema, type Step, type Workflow } from '../workflow/schema.js';
import { searchConfig } from '../workflow/web-search.js';

/**
 * Automatic model choice per step ("Auto" in the product plan), based on what each model is good at.
 * Rule-based and offline: it reads the shape of each step, decides which skill the step mostly needs (search, research,
 * coding, writing, analysis, extraction, review) and picks the model whose strength in that skill fits, from a profile table.
 *
 * Boundaries:
 * - A step that already names a model (`workStep.model`) is a direct choice and is never changed.
 * - Strengths are the team's to fill, each with its source (measured, literature, assumed). A skill without a strength is
 *   "unknown": the model's overall quality is used instead and the explanation says so. Nothing is invented.
 * - A step that no profile can serve keeps its model and gets a warning. Nothing is dropped silently.
 */
export type Tier = 1 | 2 | 3;
export type Skill = 'search' | 'research' | 'coding' | 'writing' | 'analysis' | 'extraction' | 'review';
/**
 * How a user trades quality against token cost. Three modes are shown to the user:
 *   strength (성능중심): the best scoring model, cost ignored.
 *   balanced (혼합형): models within TOLERANCE points of the best are "as good"; the cheapest of them.
 *   cost (비용중심): the cheapest model per step that can do the step (tools), whatever its score.
 * speed is kept for the app; it is not one of the three modes.
 */
export type Priority = 'strength' | 'balanced' | 'cost' | 'speed';
export const MODES = ['strength', 'balanced', 'cost'] as const;
export const MODE_LABEL: Record<Priority, string> = { strength: '성능중심', balanced: '혼합형', cost: '비용중심', speed: '속도 우선' };
/** Accepts the English and Korean names: performance/strength/성능중심, balanced/혼합형, cost/saving/비용중심, speed. */
export function parsePriority(v: string): Priority | undefined {
  const k = v.trim().toLowerCase();
  if (['performance', 'strength', '성능', '성능중심'].includes(k)) return 'strength';
  if (['balanced', '혼합', '혼합형'].includes(k)) return 'balanced';
  if (['cost', 'saving', '비용', '비용중심'].includes(k)) return 'cost';
  if (k === 'speed') return 'speed';
  return undefined;
}
export const SKILLS: readonly Skill[] = ['search', 'research', 'coding', 'writing', 'analysis', 'extraction', 'review'];
export const SKILL_LABEL: Record<Skill, string> = { search: '웹 검색', research: '자료 조사', coding: '코딩', writing: '보고서·글 작성', analysis: '비교·분석·종합', extraction: '자료에서 값 정리', review: '검토' };
/** How demanding each kind of step is: the lowest strength a model needs in that skill (balanced and speed priority). */
export const NEED: Record<Skill, Tier> = { extraction: 1, writing: 2, research: 2, search: 2, coding: 3, analysis: 3, review: 3 };

/** Score mode (profiles with `scores`): a model counts as good enough when it is within this many points of the best candidate for the skill. PROPOSAL, team to agree. */
export const TOLERANCE: Record<Skill, number> = { coding: 5, analysis: 5, review: 5, writing: 10, research: 10, search: 10, extraction: 15 };
/** Our own measurement replaces benchmark scores only when it is this big, and only when every candidate has one. */
export const MEASURE_RULE = { minTasks: 5, minRepeat: 3 } as const;
/** Tokens assumed for one step when no model was measured on the skill. PROPOSAL. */
export const ASSUMED_TOKENS = { input: 1500, output: 500 } as const;

export interface Score { value: number; source: string; /** Upper bound only: the model is outside a published top list. */ ceiling?: boolean }
export interface Price { input: number; output: number; /** USD per 1M tokens when the prompt is over `above` tokens. */ long?: { above: number; input: number; output: number }; source: string }
export interface Measured {
  passRate: number; tasks: number; repeat: number;
  /** Average tokens per task run; the split is present when the provider reported it. */
  totalTokens: number; inputTokens?: number; outputTokens?: number;
  source: string;
}
export interface CostEstimate {
  /** USD for one step; null when the model has no price. */
  usd: number | null; inputTokens: number; outputTokens: number;
  basis: 'measured' | 'measured-total' | 'measured-other' | 'assumed'; note: string;
}

export interface Strength { level: Tier; /** Where the level comes from, for example "측정 2026-12-04", "리더보드", "가정". Shown to the user. */ source: string }
export interface ModelProfile {
  provider: Step['provider']; model: string;
  /** Overall level, used for a skill whose strength is unknown. 1 light, 2 standard, 3 strongest. */
  quality: Tier;
  /** Per skill. A missing skill is unknown, not weak. */
  strengths?: Partial<Record<Skill, Strength>>;
  /** 1 cheapest, 3 most expensive. */
  cost: Tier;
  /** 1 slowest, 3 fastest. */
  speed: Tier;
  /** Measured cost of one task in USD, when known. Only breaks ties inside the same cost level. */
  costUsd?: number;
  /** The model can use tools through the connection in use. */
  tools: boolean;
  /** Raw scores 0-100 per skill (and overall). When every candidate has them, choice uses scores and token cost instead of levels. */
  scores?: Partial<Record<Skill | 'overall', Score>>;
  /** USD per 1M tokens. */
  price?: Price;
  /** Our own task results per skill (`poc:models`). */
  measured?: Partial<Record<Skill, Measured>>;
  note?: string;
}

export interface Selection {
  stepId: string; skill: Skill; need: Tier;
  /** pinned: the workflow already names the model. selected: chosen from the table. kept: nothing fit, left as it was. */
  how: 'pinned' | 'selected' | 'kept';
  provider: Step['provider']; model: string | undefined;
  /** The level used for the skill and where it comes from; null when the strength was unknown and overall quality was used. */
  strength?: { level: Tier; source: string } | null;
  /** Estimated USD for this step (score mode with a price). */
  estimatedUsd?: number | null;
  reason: string;
}
export interface CostSummary {
  /** Sum over steps with a price, for the chosen models and for "the best scoring model on every step". */
  estimatedUsd: number; topOnlyUsd: number; steps: number; unpriced: number;
  /** How many steps used measured tokens vs assumed ones. */
  measuredSteps: number; assumedSteps: number;
}
export interface SelectionWarning { stepId: string; code: 'NO_CAPABLE_MODEL' | 'QUALITY_BELOW_NEED' | 'SAME_MODEL_REVIEW' | 'COST_MODE_BELOW_NEED' | 'NO_SEARCH_MODEL'; message: string }
export interface SelectionResult {
  workflow: Workflow; selections: Selection[]; warnings: SelectionWarning[];
  /** No profile has any per-skill strength: choices rest on overall quality only. */
  strengthsKnown: boolean;
  /** The table is the built-in one, not values the team set. */
  assumedProfiles: boolean;
  priority: Priority;
  cost?: CostSummary;
  /** Next candidates per selected step, best first (up to 2): what the agent switches to after a provider failure. */
  fallbacks: Record<string, { provider: Step['provider']; model: string }[]>;
}
export interface SelectOptions {
  priority?: Priority; profiles?: readonly ModelProfile[];
  /** Models that are not connected but known (for example the reference profiles). Used only to tell which model to connect when a step falls short. */
  suggestFrom?: readonly ModelProfile[];
  /**
   * Providers that can run web_search on this connection. A step whose tools include web_search is given only these.
   * Default: from the environment (direct keys: all; FactChat: Gemini only). Omit the restriction with all three.
   */
  searchProviders?: readonly Step['provider'][];
}

/** The profiles a step may use: a step that needs web_search gets only providers whose search works on this connection. */
function poolFor(step: Step, profiles: readonly ModelProfile[], searchProviders: readonly Step['provider'][] | undefined) {
  const tools = step.workStep?.tools;
  const needsSearch = Array.isArray(tools) && tools.includes('web_search');
  if (!needsSearch || !searchProviders) return { pool: profiles, searchLimited: false };
  const pool = profiles.filter(p => searchProviders.includes(p.provider));
  return { pool, searchLimited: pool.length < profiles.length };
}
function searchMissing(stepId: string, searchProviders: readonly Step['provider'][]): SelectionWarning {
  return { stepId, code: 'NO_SEARCH_MODEL', message: `${stepId}: 웹 검색이 필요한데 이 연결에서 검색할 수 있는 공급자(${searchProviders.join(', ')})의 모델이 프로필에 없어 모델을 바꾸지 않았습니다. 학교 게이트웨이(FactChat)에서는 Gemini만 검색합니다.` };
}

/** The two models used so far, with no per-skill strengths: those have to come from measurement or from the team. */
export function defaultProfiles(env: NodeJS.ProcessEnv = process.env): ModelProfile[] {
  return [
    { provider: 'claude', model: env.CLAUDE_MODEL?.trim() || 'claude-haiku-5-5', quality: 2, cost: 1, speed: 3, tools: true, note: '가정값' },
    { provider: 'openai', model: env.OPENAI_MODEL?.trim() || 'gpt-6.1-sol', quality: 3, cost: 3, speed: 2, tools: true, note: '가정값' },
  ];
}

export function parseProfiles(raw: unknown): ModelProfile[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('모델 프로필은 비어 있지 않은 배열이어야 합니다.');
  const tier = (v: unknown, name: string, i: number): Tier => {
    if (v !== 1 && v !== 2 && v !== 3) throw new Error(`프로필 ${i + 1}번: ${name}은 1, 2, 3 중 하나여야 합니다.`);
    return v;
  };
  const seen = new Set<string>();
  return raw.map((p: any, i) => {
    if (!p || typeof p !== 'object') throw new Error(`프로필 ${i + 1}번이 객체가 아닙니다.`);
    const allowed = new Set(['provider', 'model', 'quality', 'cost', 'speed', 'costUsd', 'tools', 'note', 'strengths', 'scores', 'price', 'measured']);
    for (const k of Object.keys(p)) if (!allowed.has(k)) throw new Error(`프로필 ${i + 1}번: 알 수 없는 키 ${k}`);
    if (!['openai', 'gemini', 'claude'].includes(p.provider)) throw new Error(`프로필 ${i + 1}번: provider는 openai, gemini, claude 중 하나입니다.`);
    if (typeof p.model !== 'string' || !p.model.trim()) throw new Error(`프로필 ${i + 1}번: model이 필요합니다.`);
    if (typeof p.tools !== 'boolean') throw new Error(`프로필 ${i + 1}번: tools는 true/false여야 합니다.`);
    const key = `${p.provider}/${p.model}`;
    if (seen.has(key)) throw new Error(`프로필이 중복됩니다: ${key}`);
    seen.add(key);
    let strengths: Partial<Record<Skill, Strength>> | undefined;
    if (p.strengths !== undefined) {
      if (!p.strengths || typeof p.strengths !== 'object' || Array.isArray(p.strengths)) throw new Error(`프로필 ${i + 1}번: strengths는 객체여야 합니다.`);
      strengths = {};
      for (const [skill, s] of Object.entries<any>(p.strengths)) {
        if (!(SKILLS as readonly string[]).includes(skill)) throw new Error(`프로필 ${i + 1}번: 알 수 없는 강점 ${skill} (${SKILLS.join(', ')})`);
        if (!s || typeof s !== 'object' || typeof s.source !== 'string' || !s.source.trim()) throw new Error(`프로필 ${i + 1}번: 강점 ${skill}에는 level과 근거(source)가 필요합니다.`);
        strengths[skill as Skill] = { level: tier(s.level, `강점 ${skill}의 level`, i), source: s.source.trim() };
      }
    }
    const num = (v: unknown, name: string, min = 0, max = Infinity) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`프로필 ${i + 1}번: ${name}은 ${min}~${max === Infinity ? '' : max} 범위의 숫자여야 합니다.`);
      return v;
    };
    const src = (v: any, name: string) => { if (typeof v !== 'string' || !v.trim()) throw new Error(`프로필 ${i + 1}번: ${name}에는 근거(source)가 필요합니다.`); return v.trim(); };
    let scores: ModelProfile['scores'];
    if (p.scores !== undefined) {
      scores = {};
      for (const [k, v] of Object.entries<any>(p.scores ?? {})) {
        if (k !== 'overall' && !(SKILLS as readonly string[]).includes(k)) throw new Error(`프로필 ${i + 1}번: 알 수 없는 점수 ${k}`);
        scores[k as Skill] = { value: num(v?.value, `점수 ${k}`, 0, 100), source: src(v?.source, `점수 ${k}`), ...(v?.ceiling === true && { ceiling: true }) };
      }
    }
    let price: Price | undefined;
    if (p.price !== undefined) {
      const l = p.price?.long;
      price = { input: num(p.price?.input, 'price.input'), output: num(p.price?.output, 'price.output'), source: src(p.price?.source, 'price'),
        ...(l !== undefined && { long: { above: num(l?.above, 'price.long.above', 1), input: num(l?.input, 'price.long.input'), output: num(l?.output, 'price.long.output') } }) };
    }
    let measured: ModelProfile['measured'];
    if (p.measured !== undefined) {
      measured = {};
      for (const [k, v] of Object.entries<any>(p.measured ?? {})) {
        if (!(SKILLS as readonly string[]).includes(k)) throw new Error(`프로필 ${i + 1}번: 알 수 없는 실측 능력 ${k}`);
        measured[k as Skill] = { passRate: num(v?.passRate, `실측 ${k}.passRate`, 0, 1), tasks: num(v?.tasks, `실측 ${k}.tasks`, 1), repeat: num(v?.repeat, `실측 ${k}.repeat`, 1),
          totalTokens: num(v?.totalTokens, `실측 ${k}.totalTokens`), ...(v?.inputTokens !== undefined && { inputTokens: num(v.inputTokens, `실측 ${k}.inputTokens`), outputTokens: num(v?.outputTokens, `실측 ${k}.outputTokens`) }),
          source: src(v?.source, `실측 ${k}`) };
      }
    }
    if (p.costUsd !== undefined && (typeof p.costUsd !== 'number' || !Number.isFinite(p.costUsd) || p.costUsd < 0)) throw new Error(`프로필 ${i + 1}번: costUsd는 0 이상의 숫자여야 합니다.`);
    return { provider: p.provider, model: p.model.trim(), quality: tier(p.quality, 'quality', i), cost: tier(p.cost, 'cost', i), speed: tier(p.speed, 'speed', i),
      ...(p.costUsd !== undefined && { costUsd: p.costUsd }), tools: p.tools, ...(strengths && { strengths }), ...(scores && { scores }), ...(price && { price }), ...(measured && { measured }), ...(typeof p.note === 'string' && { note: p.note }) };
  });
}

/**
 * A step that reads earlier results is research only when it is told to investigate ("조사해", "조사한다", "검색으로").
 * Words that name what came in ("조사된 요금제", "조사 결과", "조사 근거") do not count.
 */
const RESEARCH_ACTION = /조사(해|하여|하고|한다|하라|할\s)|리서치|research|웹\s?검색|검색(해|하여|하고|한다|으로|을 통해)/i;

/** The skill a step mostly needs, from its shape and wording. First match wins. */
export function classifyStep(step: Step, dependencyCount: number): Skill {
  const prompt = step.workStep?.prompt ?? '';
  const head = step.id + ' ' + prompt.slice(0, 80);
  const tools = step.workStep && step.workStep.tools !== 'Auto' ? step.workStep.tools : [];
  if (step.agent === 'reviewer' || /검토|리뷰|검수|review/i.test(head)) return 'review';
  // Writing the manual of a script is writing, even though the script is named.
  if (/설명서|사용법|가이드|매뉴얼|readme/i.test(head)) return 'writing';
  if (/코드|코딩|구현|스크립트|함수|프로그램|code|script|program/i.test(head)) return 'coding';
  if (tools.some(t => /web|웹/i.test(String(t)))) return 'search';
  // A step that is about writing a report is writing even when it reads several results; other merging steps are analysis.
  if (/보고서|초안|메일|글쓰기|write|report|draft/i.test(head)) return 'writing';
  // Shape before wording: a step that merges two or more results is analysis, whatever else its prompt mentions.
  if (dependencyCount >= 2) return 'analysis';
  if (tools.length > 0) return 'research';
  if (dependencyCount === 0 && /조사|리서치|research/i.test(head)) return 'research';
  // A sequential plan hands a research step the earlier result (scope, the first service's table): still research, not extraction.
  if (dependencyCount === 1 && RESEARCH_ACTION.test(head)) return 'research';
  if (dependencyCount >= 1 && /비교|분석|종합|compare|analy/i.test(head)) return 'analysis';
  if (/보고서|초안|메일|글쓰기|write|report|draft/i.test(head) || (dependencyCount >= 1 && /작성/.test(head))) return 'writing';
  return 'extraction';
}

/** Level of a model for a skill: its own strength, or its overall quality when the strength is unknown. */
export const levelFor = (p: ModelProfile, skill: Skill): { level: Tier; known: boolean; source: string } => {
  const s = p.strengths?.[skill];
  return s ? { level: s.level, known: true, source: s.source } : { level: p.quality, known: false, source: '강점 정보 없음' };
};

const usd = (a: ModelProfile, b: ModelProfile) => a.costUsd !== undefined && b.costUsd !== undefined && Math.abs(a.costUsd - b.costUsd) > 1e-9 ? Math.sign(a.costUsd - b.costUsd) : 0;
const compare = (priority: Priority, skill: Skill, a: ModelProfile, b: ModelProfile) => {
  const la = levelFor(a, skill).level, lb = levelFor(b, skill).level;
  const by: Record<Priority, number[]> = {
    // strength: the model that is best at the skill, then cheaper (level, then measured USD), then faster
    strength: [lb - la, a.cost - b.cost, usd(a, b), b.speed - a.speed],
    // balanced: among models that are good enough, the cheapest; then stronger, then faster
    balanced: [a.cost - b.cost, usd(a, b), lb - la, b.speed - a.speed],
    speed: [b.speed - a.speed, a.cost - b.cost, usd(a, b), lb - la],
    cost: [a.cost - b.cost, usd(a, b), lb - la, b.speed - a.speed],
  };
  return by[priority].find(d => d !== 0) ?? 0;
};

const key = (p: ModelProfile) => `${p.provider}/${p.model}`;
const money = (v: number) => v >= 0.01 ? v.toFixed(3) : v.toPrecision(2);

/**
 * Cost of one step on a model: tokens × price. Tokens come from our measurement of this model on this skill; if this model was not
 * measured, the average of the other measured models; else an assumption. The note says which, so a guess never looks measured.
 */
export function estimateCost(p: ModelProfile, skill: Skill, pool: readonly ModelProfile[] = [p]): CostEstimate {
  const m = p.measured?.[skill];
  let t: Omit<CostEstimate, 'usd'>;
  if (m?.inputTokens !== undefined && m.outputTokens !== undefined) t = { inputTokens: m.inputTokens, outputTokens: m.outputTokens, basis: 'measured', note: '우리 실측 토큰' };
  else if (m) t = { inputTokens: 0, outputTokens: m.totalTokens, basis: 'measured-total', note: '우리 실측 토큰(입력·출력 구분 없어 전부 출력 단가로 계산한 상한)' };
  else {
    const others = pool.flatMap(q => { const x = q.measured?.[skill]; return x?.inputTokens !== undefined && x.outputTokens !== undefined ? [x] : []; });
    t = others.length
      ? { inputTokens: others.reduce((n, x) => n + x.inputTokens!, 0) / others.length, outputTokens: others.reduce((n, x) => n + x.outputTokens!, 0) / others.length, basis: 'measured-other', note: '이 모델은 실측이 없어 다른 모델의 실측 평균 토큰' }
      : { inputTokens: ASSUMED_TOKENS.input, outputTokens: ASSUMED_TOKENS.output, basis: 'assumed', note: `토큰 가정(입력 ${ASSUMED_TOKENS.input}·출력 ${ASSUMED_TOKENS.output})` };
  }
  if (!p.price) return { usd: null, ...t };
  const rate = p.price.long && t.inputTokens > p.price.long.above ? p.price.long : p.price;
  return { usd: (t.inputTokens * rate.input + t.outputTokens * rate.output) / 1e6, ...t };
}

interface ScoreView { value: number; source: string; ceiling?: boolean }
/**
 * Score mode: every usable model has a 0-100 score for the skill (or, failing that, every one has an overall score).
 * The best score sets the bar; models within TOLERANCE points of it are "as good"; among those the cheapest per step wins
 * (strength: the top score; cost: the cheapest of all; speed: the fastest). Scores of different tables are never mixed.
 */
function rankByScore(skill: Skill, usable: readonly ModelProfile[], priority: Priority, avoid: ReadonlySet<string> | undefined, needsTools: boolean) {
  const useSkill = usable.every(p => p.scores?.[skill]);
  if (!useSkill && !usable.every(p => p.scores?.overall)) return undefined;
  const qualifies = (m?: Measured) => !!m && m.tasks >= MEASURE_RULE.minTasks && m.repeat >= MEASURE_RULE.minRepeat;
  const useMeasured = usable.every(p => qualifies(p.measured?.[skill]));
  const scoreOf = (p: ModelProfile): ScoreView => {
    if (useMeasured) { const m = p.measured![skill]!; return { value: Math.round(m.passRate * 1000) / 10, source: `우리 실측 통과율, 과제 ${m.tasks}개×${m.repeat}회` }; }
    if (useSkill) return p.scores![skill]!;
    const o = p.scores!.overall!;
    return { ...o, source: `후보 일부에 이 능력 점수가 없어 종합 점수로 비교: ${o.source}` };
  };
  const tol = priority === 'strength' ? 0 : priority === 'cost' ? Infinity : TOLERANCE[skill];
  const values = new Map(usable.map(p => [p, scoreOf(p)]));
  const top = Math.max(...[...values.values()].map(v => v.value));
  const costs = new Map(usable.map(p => [p, estimateCost(p, skill, usable)]));
  const byCost = (a: ModelProfile, b: ModelProfile) => { const x = costs.get(a)!.usd, y = costs.get(b)!.usd; return x === null && y === null ? 0 : x === null ? 1 : y === null ? -1 : x - y; };
  const byScore = (a: ModelProfile, b: ModelProfile) => values.get(b)!.value - values.get(a)!.value;
  const bySpeed = (a: ModelProfile, b: ModelProfile) => b.speed - a.speed;
  const order = priority === 'strength' ? [byScore, byCost] : priority === 'speed' ? [bySpeed, byCost, byScore] : [byCost, byScore, bySpeed];
  const cmp = (a: ModelProfile, b: ModelProfile) => { for (const f of order) { const d = f(a, b); if (d) return d; } return 0; };
  let ranked = usable.filter(p => values.get(p)!.value >= top - tol - 1e-9).sort(cmp);
  let sameModel = false;
  if (avoid?.size) {
    const other = ranked.filter(p => !avoid.has(key(p)));
    if (other.length) ranked = [...other, ...ranked.filter(p => avoid.has(key(p)))];
    else sameModel = true;
  }
  const n = ranked.length;
  const explain = (p: ModelProfile) => {
    const v = values.get(p)!, c = costs.get(p)!;
    const what = `${SKILL_LABEL[skill]} ${useMeasured ? '통과율' : '점수'} ${v.value}${v.ceiling ? ' 이하' : ''}(${v.source})`;
    const gap = (top - v.value).toFixed(1);
    const how = priority === 'strength' ? '성능중심: 후보 중 점수 1등(비용 무관)'
      : priority === 'cost' ? `비용중심: 후보 ${n}개 중 단계당 예상 비용이 가장 낮음(1등 ${top}점보다 ${gap}점 낮음)`
      : `${priority === 'speed' ? '속도 우선' : '혼합형'}: 후보 1등 ${top}점과 ${gap}점 차, 허용 ${tol}점 이내 ${n}개 중 ${priority === 'speed' ? '가장 빠름' : '단계당 예상 비용이 가장 낮음'}`;
    const cost = c.usd === null ? '단가 미확인' : `예상 $${money(c.usd)}/단계(${c.note})`;
    return `${what} · ${how} · ${cost}${needsTools ? ' · 도구 지원 필요' : ''}`;
  };
  return { ranked, sameModel, explain, values, costs, top, tol, useSkill, useMeasured };
}

/**
 * The models that can serve a skill, best first. Only models that reach the needed level are ranked; when none does, all usable
 * models are ranked by strength and `belowNeed` is set. When the caller named no priority and no usable model has a known
 * strength for this skill, strength cannot decide, so cost does ("balanced") and `fellBack` says so.
 */
function rankModels(skill: Skill, needsTools: boolean, profiles: readonly ModelProfile[], priority: Priority, canFallBack: boolean, avoid?: ReadonlySet<string>) {
  const need = NEED[skill];
  const usable = profiles.filter(p => !needsTools || p.tools);
  const fellBack = canFallBack && priority === 'strength' && !usable.some(p => p.strengths?.[skill]);
  const effective: Priority = fellBack ? 'balanced' : priority;
  const enough = usable.filter(p => levelFor(p, skill).level >= need);
  const belowNeed = usable.length > 0 && enough.length === 0;
  const byScore = usable.length ? rankByScore(skill, usable, priority, avoid, needsTools) : undefined;
  if (byScore) return { need, usable, effective: priority, fellBack: false, belowNeed, ...byScore, avoided: !!avoid?.size && !byScore.sameModel };
  // cost mode: every usable model competes on price, not only those that reach the needed level
  let ranked = effective === 'cost' ? [...usable].sort((a, b) => compare('cost', skill, a, b))
    : [...(belowNeed ? usable : enough)].sort((a, b) => compare(belowNeed ? 'strength' : effective, skill, a, b));
  // A reviewer should not be the model that made the work it reads: the same model tends to miss the same mistakes.
  // Prefer another model that still reaches the needed level; never trade down below it.
  let sameModel = false;
  if (avoid?.size && !belowNeed) {
    const other = ranked.filter(p => !avoid.has(`${p.provider}/${p.model}`));
    if (other.length) ranked = [...other, ...ranked.filter(p => avoid.has(`${p.provider}/${p.model}`))];
    else sameModel = true;
  }
  return { need, usable, effective, fellBack, belowNeed, ranked, sameModel, avoided: !!avoid?.size && !sameModel && !belowNeed, explain: undefined, costs: undefined, values: undefined };
}

/** Score mode only: the step's cost with the chosen model and with the best scoring model, for the workflow total. */
function stepCost(skill: Skill, needsTools: boolean, profiles: readonly ModelProfile[], r: ReturnType<typeof rankModels>, pick: ModelProfile) {
  if (!r.costs) return undefined;
  const top = rankByScore(skill, r.usable, 'strength', undefined, needsTools)!.ranked[0]!;
  return { chosen: r.costs.get(pick)!, top: r.costs.get(top)! };
}
function summarize(items: { chosen: CostEstimate; top: CostEstimate }[]): CostSummary | undefined {
  if (!items.length) return undefined;
  const priced = items.filter(x => x.chosen.usd !== null && x.top.usd !== null);
  return { estimatedUsd: priced.reduce((n, x) => n + x.chosen.usd!, 0), topOnlyUsd: priced.reduce((n, x) => n + x.top.usd!, 0), steps: priced.length, unpriced: items.length - priced.length,
    measuredSteps: items.filter(x => x.chosen.basis === 'measured' || x.chosen.basis === 'measured-total').length, assumedSteps: items.filter(x => x.chosen.basis === 'assumed').length };
}
export function formatCost(c: CostSummary | undefined): string[] {
  if (!c) return [];
  const saved = c.topOnlyUsd > 0 ? Math.round((1 - c.estimatedUsd / c.topOnlyUsd) * 100) : 0;
  return [`  예상 비용(단계 ${c.steps}개 합): 이 선택 $${money(c.estimatedUsd)} · 단계마다 점수 1등 모델 $${money(c.topOnlyUsd)} → ${saved >= 0 ? `${saved}% 절감` : `${-saved}% 더 듦`}${c.unpriced ? ` · 단가 미확인 ${c.unpriced}단계 제외` : ''}`,
    `      토큰 근거: 실측 ${c.measuredSteps}단계 · 가정 ${c.assumedSteps}단계 · 나머지는 다른 모델 실측 평균. 단가는 공식 표준 단가이며 연결 게이트웨이 요금과 다를 수 있습니다.`];
}

function explainPick(p: ModelProfile, skill: Skill, need: Tier, effective: Priority, fellBack: boolean, needsTools: boolean, belowNeed: boolean): string {
  const lv = levelFor(p, skill);
  const why = lv.known
    ? `${SKILL_LABEL[skill]} 중심 단계 → ${p.model}의 ${SKILL_LABEL[skill]} 강점 ${lv.level}(근거: ${lv.source})`
    : `${SKILL_LABEL[skill]} 중심 단계 → ${p.model}의 ${SKILL_LABEL[skill]} 강점 정보가 없어 전체 품질 ${lv.level}을 사용`;
  const how = effective === 'strength' ? '성능중심' : effective === 'balanced' ? `필요 수준 ${need}을 채우는 모델 중 가장 저렴` : effective === 'cost' ? '비용중심: 가장 저렴' : '속도 우선';
  return `${why} · ${how}${fellBack ? '(이 능력은 모델별 강점 자료가 없어 비용 기준)' : ''}${needsTools ? ' · 도구 지원 필요' : ''}${belowNeed ? ' (필요 수준에 못 미치는 최선)' : ''}`;
}

export function selectModels(workflow: Workflow, options: SelectOptions = {}, env: NodeJS.ProcessEnv = process.env): SelectionResult {
  const assumedProfiles = !options.profiles;
  const profiles = options.profiles ?? defaultProfiles(env);
  const strengthsKnown = profiles.some(p => p.strengths && Object.keys(p.strengths).length > 0);
  // With per-skill strengths the default is to follow them; without, the lightest model that is good enough.
  // Score profiles: "good enough and cheapest" by default. Level-only profiles keep the earlier default.
  const priority = options.priority ?? (profiles.every(p => p.scores?.overall) ? 'balanced' : strengthsKnown ? 'strength' : 'balanced');
  const searchProviders = options.searchProviders ?? searchConfig(env)?.providers;
  const costs: { chosen: CostEstimate; top: CostEstimate }[] = [];
  const fallbacks: SelectionResult['fallbacks'] = {};
  const next = structuredClone(workflow);
  const selections: Selection[] = [], warnings: SelectionWarning[] = [];
  const chosen = new Map<string, string>();   // step id → "provider/model" already given to that step

  for (const step of next.steps) {
    const deps = new Set((step.workStep?.bindings ?? []).flatMap(b => b.from === 'step' ? [b.stepId] : []));
    const skill = classifyStep(step, deps.size), need = NEED[skill];
    if (!step.workStep) {
      selections.push({ stepId: step.id, skill, need, how: 'kept', provider: step.provider, model: undefined, reason: '기존 형식 단계라 모델을 바꾸지 않았습니다.' });
      continue;
    }
    if (step.workStep.model) {
      chosen.set(step.id, `${step.provider}/${step.workStep.model}`);
      selections.push({ stepId: step.id, skill, need, how: 'pinned', provider: step.provider, model: step.workStep.model, reason: '워크플로우가 모델을 직접 지정했습니다.' });
      continue;
    }
    const needsTools = step.workStep.tools !== 'Auto' && step.workStep.tools.length > 0;
    const avoid = skill === 'review' ? new Set([...deps].flatMap(d => chosen.get(d) ?? [])) : undefined;
    const { pool, searchLimited } = poolFor(step, profiles, searchProviders);
    if (!pool.length) {
      warnings.push(searchMissing(step.id, searchProviders!));
      selections.push({ stepId: step.id, skill, need, how: 'kept', provider: step.provider, model: undefined, reason: '웹 검색을 할 수 있는 모델이 없습니다.' });
      continue;
    }
    const r = rankModels(skill, needsTools, pool, priority, options.priority === undefined, avoid);
    if (!r.usable.length) {
      warnings.push({ stepId: step.id, code: 'NO_CAPABLE_MODEL', message: `${step.id}: 도구가 필요한 단계인데 도구를 쓸 수 있는 모델이 프로필에 없어 모델을 바꾸지 않았습니다.` });
      selections.push({ stepId: step.id, skill, need, how: 'kept', provider: step.provider, model: undefined, reason: '도구를 지원하는 모델이 없습니다.' });
      continue;
    }
    const pick = r.ranked[0]!;
    if (r.belowNeed) warnings.push({ stepId: step.id, code: 'QUALITY_BELOW_NEED', message: r.explain
      ? `${step.id}: ${SKILL_LABEL[skill]}에 필요한 수준 ${need}(제안 기준)을 채우는 후보가 없습니다. 후보 안에서 ${pick.model}을 골랐습니다.`
      : `${step.id}: ${SKILL_LABEL[skill]}에 필요한 수준 ${need}을 채우는 모델이 없어 가장 높은 ${pick.model}(수준 ${levelFor(pick, skill).level})을 골랐습니다.` });
    const sc = stepCost(skill, needsTools, pool, r, pick); if (sc) costs.push(sc);
    if (!r.belowNeed && priority === 'cost' && levelFor(pick, skill).level < need) warnings.push({ stepId: step.id, code: 'COST_MODE_BELOW_NEED',
      message: `${step.id}: 비용중심이라 ${SKILL_LABEL[skill]} 필요 수준 ${need}에 못 미치는 ${pick.model}을 골랐습니다. 품질이 중요하면 혼합형이나 성능중심을 쓰세요.` });

    const lv = levelFor(pick, skill);
    step.provider = pick.provider; step.workStep.model = pick.model;
    chosen.set(step.id, `${pick.provider}/${pick.model}`);
    // Fallbacks: the rest of the ranking, then the other usable models by score, never the pick itself.
    const score = (p: ModelProfile) => r.values?.get(p)?.value ?? levelFor(p, skill).level;
    const rest = [...r.ranked.slice(1), ...[...r.usable].filter(p => !r.ranked.includes(p)).sort((a, b) => score(b) - score(a))]
      .filter(p => p.model !== pick.model).slice(0, 2);
    if (rest.length) fallbacks[step.id] = rest.map(p => ({ provider: p.provider, model: p.model }));
    if (r.sameModel) warnings.push({ stepId: step.id, code: 'SAME_MODEL_REVIEW', message: `${step.id}: 검토할 결과를 만든 모델과 다른 모델이 후보에 없어 같은 ${pick.model}이 검토합니다. 같은 모델은 같은 실수를 놓치기 쉽습니다.` });
    selections.push({ stepId: step.id, skill, need, how: 'selected', provider: pick.provider, model: pick.model, strength: lv.known ? { level: lv.level, source: lv.source } : null,
      ...(sc && { estimatedUsd: sc.chosen.usd }),
      reason: (r.explain ? r.explain(pick) : explainPick(pick, skill, need, r.effective, r.fellBack, needsTools, r.belowNeed)) + (r.avoided ? ' · 앞 단계를 만든 모델과 다른 모델' : '') + (searchLimited ? ` · 웹 검색 단계라 검색 가능한 공급자(${searchProviders!.join(', ')}) 안에서 고름` : '') });
  }
  const cost = summarize(costs);
  return { workflow: WorkflowSchema.parse(next), selections, warnings, strengthsKnown, assumedProfiles, priority, fallbacks, ...(cost && { cost }) };
}

/**
 * Relative plan numbers, not measured spend: every step counted as one unit of work. Compares the chosen models with
 * "always the strongest" and "always the lightest" so the effect of the choice is visible before any model call.
 */
export function comparePlan(result: SelectionResult, profiles: readonly ModelProfile[]) {
  const byKey = new Map(profiles.map(p => [`${p.provider}/${p.model}`, p]));
  const steps = result.selections;
  const chosen = (s: Selection) => s.model ? byKey.get(`${s.provider}/${s.model}`) : undefined;
  const strongest = [...profiles].sort((a, b) => b.quality - a.quality || a.cost - b.cost)[0];
  const lightest = [...profiles].sort((a, b) => a.cost - b.cost || b.quality - a.quality)[0];
  const costOf = (pick: (s: Selection) => ModelProfile | undefined) => steps.reduce((n, s) => n + (pick(s)?.cost ?? 2), 0);
  const short = (pick: (s: Selection) => ModelProfile | undefined) => steps.filter(s => { const p = pick(s); return !p || levelFor(p, s.skill).level < s.need; }).length;
  return {
    selected: { cost: costOf(chosen), belowNeed: short(chosen) },
    alwaysStrongest: { cost: costOf(() => strongest), belowNeed: short(() => strongest), model: strongest?.model },
    alwaysLightest: { cost: costOf(() => lightest), belowNeed: short(() => lightest), model: lightest?.model },
  };
}

export function formatSelection(result: SelectionResult, profiles: readonly ModelProfile[]): string {
  const out = [`모델 선택(자동) — ${MODE_LABEL[result.priority]}:`];
  for (const s of result.selections) out.push(`  ${s.stepId} [${SKILL_LABEL[s.skill]}]: ${s.how === 'selected' ? `${s.provider}/${s.model}` : s.how === 'pinned' ? `${s.provider}/${s.model} (직접 지정)` : '변경 없음'} — ${s.reason}`);
  for (const w of result.warnings) out.push(`  [주의] ${w.message}`);
  const c = comparePlan(result, profiles);
  out.push(`  상대 비용(단계당 1~3 합): 선택 ${c.selected.cost} · 항상 ${c.alwaysStrongest.model} ${c.alwaysStrongest.cost} · 항상 ${c.alwaysLightest.model} ${c.alwaysLightest.cost} (측정값이 아닌 프로필 기준)`);
  out.push(`  필요 수준 미달 단계: 선택 ${c.selected.belowNeed}개 · 항상 ${c.alwaysLightest.model} ${c.alwaysLightest.belowNeed}개`);
  out.push(...formatCost(result.cost));
  if (!result.strengthsKnown) out.push('  [참고] 모델별 강점 정보가 없어 전체 품질로 골랐습니다. 강점은 --model-profiles 파일의 strengths에 근거와 함께 넣으세요.');
  else if (result.assumedProfiles) out.push('  [참고] 모델 프로필이 기본값입니다.');
  return out.join('\n');
}

export interface Candidate {
  provider: Step['provider']; model: string;
  /** Level used for the skill, and whether it is the model's own strength (known) or its overall quality (unknown). */
  level: Tier; known: boolean; source: string;
  cost: Tier; speed: Tier;
  /** Score mode: the score used and the estimated USD per step. */
  score?: number; estimatedUsd?: number | null;
  /** One line a beginner can read: why this model, with its source. */
  reason: string;
}
export interface Recommendation {
  stepId: string; skill: Skill; need: Tier;
  /** pinned: the step already names its model. recommended: ranked from the table. none: no model could serve the step. */
  status: 'pinned' | 'recommended' | 'none';
  pinnedModel?: string;
  best?: Candidate; alternatives: Candidate[];
  /** True when no listed model reaches the needed level for this skill. */
  belowNeed: boolean;
  /** True when the model-level strength is unknown for this skill, so the cost decided. */
  strengthUnknown: boolean;
  /** Review steps only: true when the recommended model differs from the model(s) that made the work it reads; false when no other model could do it. */
  independentReview?: boolean;
  /** Models that are not connected but would reach the needed level for this skill (from `suggestFrom`), shown when the step falls short. */
  connectSuggestions: { provider: Step['provider']; model: string; level: Tier; cost: Tier }[];
  message?: string;
}
export interface ModeOutcome {
  mode: Priority; label: string;
  /** Estimated USD over priced steps; steps the mode leaves below the needed level; distinct models used. */
  usd: number; belowNeedSteps: number; models: string[]; unpriced: number;
}
export interface RecommendationResult {
  recommendations: Recommendation[]; warnings: SelectionWarning[];
  strengthsKnown: boolean; assumedProfiles: boolean; priority: Priority;
  cost?: CostSummary;
  /** The same workflow under the three modes, so the user can pick one (score profiles only). */
  modes?: ModeOutcome[];
}

/** Runs the selection once per mode (성능중심, 혼합형, 비용중심). Score profiles only, since only they carry a cost estimate. */
export function compareModes(workflow: Workflow, options: SelectOptions = {}, env: NodeJS.ProcessEnv = process.env): ModeOutcome[] | undefined {
  const out: ModeOutcome[] = [];
  for (const mode of MODES) {
    const r = selectModels(workflow, { ...options, priority: mode }, env);
    if (!r.cost) return undefined;
    const below = new Set(r.selections.filter(s => {
      if (s.how !== 'selected') return false;
      const p = (options.profiles ?? []).find(q => q.provider === s.provider && q.model === s.model);
      return !!p && levelFor(p, s.skill).level < s.need;
    }).map(s => s.stepId));
    out.push({ mode, label: MODE_LABEL[mode], usd: r.cost.estimatedUsd, belowNeedSteps: below.size, unpriced: r.cost.unpriced,
      models: [...new Set(r.selections.flatMap(s => s.how === 'selected' && s.model ? [s.model] : []))] });
  }
  return out;
}
export function formatModes(modes: ModeOutcome[] | undefined, current: Priority): string[] {
  if (!modes) return [];
  return ['  모드별 비교(같은 워크플로우):', ...modes.map(m => `    ${m.mode === current ? '▶' : ' '} ${m.label}: 예상 $${money(m.usd)} · 필요 수준 미달 ${m.belowNeedSteps}단계 · 모델 ${m.models.length}종(${m.models.join(', ')})${m.unpriced ? ` · 단가 미확인 ${m.unpriced}단계 제외` : ''}`)];
}

/**
 * Beginner view of the same choice `selectModels` makes: for every step, the model that fits best, why, and the next best ones.
 * It changes nothing; the person (or the app) accepts a recommendation by selecting the models.
 */
export function recommendModels(workflow: Workflow, options: SelectOptions = {}, env: NodeJS.ProcessEnv = process.env, alternatives = 2): RecommendationResult {
  const assumedProfiles = !options.profiles;
  const profiles = options.profiles ?? defaultProfiles(env);
  const strengthsKnown = profiles.some(p => p.strengths && Object.keys(p.strengths).length > 0);
  const priority = options.priority ?? (profiles.every(p => p.scores?.overall) ? 'balanced' : strengthsKnown ? 'strength' : 'balanced');
  const searchProviders = options.searchProviders ?? searchConfig(env)?.providers;
  const costs: { chosen: CostEstimate; top: CostEstimate }[] = [];
  const recommendations: Recommendation[] = [], warnings: SelectionWarning[] = [];
  const chosen = new Map<string, string>();
  for (const step of workflow.steps) {
    const deps = new Set((step.workStep?.bindings ?? []).flatMap(b => b.from === 'step' ? [b.stepId] : []));
    const skill = classifyStep(step, deps.size), need = NEED[skill];
    const base = { stepId: step.id, skill, need, alternatives: [] as Candidate[], belowNeed: false, strengthUnknown: false, connectSuggestions: [] as Recommendation['connectSuggestions'] };
    if (!step.workStep) { recommendations.push({ ...base, status: 'none', message: '기존 형식 단계라 추천하지 않았습니다.' }); continue; }
    if (step.workStep.model) { chosen.set(step.id, `${step.provider}/${step.workStep.model}`); recommendations.push({ ...base, status: 'pinned', pinnedModel: step.workStep.model, message: '워크플로우가 모델을 직접 지정했습니다.' }); continue; }
    const needsTools = step.workStep.tools !== 'Auto' && step.workStep.tools.length > 0;
    const avoid = skill === 'review' ? new Set([...deps].flatMap(d => chosen.get(d) ?? [])) : undefined;
    const { pool, searchLimited } = poolFor(step, profiles, searchProviders);
    if (!pool.length) {
      warnings.push(searchMissing(step.id, searchProviders!));
      recommendations.push({ ...base, status: 'none', message: '웹 검색을 할 수 있는 모델이 없습니다.' });
      continue;
    }
    const r = rankModels(skill, needsTools, pool, priority, options.priority === undefined, avoid);
    if (!r.usable.length) {
      warnings.push({ stepId: step.id, code: 'NO_CAPABLE_MODEL', message: `${step.id}: 도구가 필요한 단계인데 도구를 쓸 수 있는 모델이 프로필에 없습니다.` });
      recommendations.push({ ...base, status: 'none', message: '도구를 지원하는 모델이 없습니다.' });
      continue;
    }
    const cand = (p: ModelProfile): Candidate => {
      const lv = levelFor(p, skill);
      if (r.values) {
        const v = r.values.get(p)!, c = r.costs!.get(p)!;
        return { provider: p.provider, model: p.model, level: lv.level, known: lv.known, source: v.source, cost: p.cost, speed: p.speed, score: v.value, estimatedUsd: c.usd,
          reason: `${SKILL_LABEL[skill]} ${r.useMeasured ? '통과율' : '점수'} ${v.value}${v.ceiling ? ' 이하' : ''} · ${c.usd === null ? '단가 미확인' : `예상 $${money(c.usd)}/단계`}` };
      }
      return { provider: p.provider, model: p.model, level: lv.level, known: lv.known, source: lv.source, cost: p.cost, speed: p.speed,
        reason: lv.known ? `${SKILL_LABEL[skill]} 강점 ${lv.level}(근거: ${lv.source}) · 비용 ${p.cost} · 속도 ${p.speed}` : `${SKILL_LABEL[skill]} 강점 정보 없음, 전체 품질 ${lv.level} 사용 · 비용 ${p.cost} · 속도 ${p.speed}` };
    };
    const [best, ...rest] = r.ranked;
    chosen.set(step.id, `${best!.provider}/${best!.model}`);
    const sc = stepCost(skill, needsTools, pool, r, best!); if (sc) costs.push(sc);
    if (!r.belowNeed && priority === 'cost' && levelFor(best!, skill).level < need) warnings.push({ stepId: step.id, code: 'COST_MODE_BELOW_NEED',
      message: `${step.id}: 비용중심이라 ${SKILL_LABEL[skill]} 필요 수준 ${need}에 못 미치는 ${best!.model}을 골랐습니다. 품질이 중요하면 혼합형이나 성능중심을 쓰세요.` });

    if (r.sameModel) warnings.push({ stepId: step.id, code: 'SAME_MODEL_REVIEW', message: `${step.id}: 검토할 결과를 만든 모델과 다른 모델이 후보에 없어 같은 ${best!.model}이 검토합니다. 같은 모델은 같은 실수를 놓치기 쉽습니다.` });
    // Not connected models that would fix a shortfall: only those whose own strength for this skill is known and reaches the need.
    const connectSuggestions = !r.belowNeed ? [] : [...(options.suggestFrom ?? [])]
      .filter(c => !profiles.some(p => p.model === c.model) && (!needsTools || c.tools) && (c.strengths?.[skill]?.level ?? 0) >= need
        && poolFor(step, [c], searchProviders).pool.length > 0)
      .sort((a, b) => a.cost - b.cost || usd(a, b) || (b.strengths![skill]!.level - a.strengths![skill]!.level))
      .slice(0, 2).map(c => ({ provider: c.provider, model: c.model, level: c.strengths![skill]!.level, cost: c.cost }));
    if (r.belowNeed) warnings.push({ stepId: step.id, code: 'QUALITY_BELOW_NEED', message: `${step.id}: ${SKILL_LABEL[skill]}에 필요한 수준 ${need}을 채우는 모델이 없어 가장 높은 ${best!.model}을 추천합니다.` });
    recommendations.push({ ...base, status: 'recommended', best: cand(best!), alternatives: rest.slice(0, alternatives).map(cand), belowNeed: r.belowNeed,
      strengthUnknown: !levelFor(best!, skill).known, connectSuggestions,
      ...(skill === 'review' && avoid?.size ? { independentReview: !r.sameModel && !r.belowNeed } : {}),
      message: (r.explain ? r.explain(best!) : explainPick(best!, skill, need, r.effective, r.fellBack, needsTools, r.belowNeed)) + (r.avoided ? ' · 앞 단계를 만든 모델과 다른 모델' : '') + (searchLimited ? ` · 웹 검색 단계라 검색 가능한 공급자(${searchProviders!.join(', ')}) 안에서 고름` : '') });
  }
  const cost = summarize(costs);
  const modes = cost ? compareModes(workflow, { ...options, profiles }, env) : undefined;
  return { recommendations, warnings, strengthsKnown, assumedProfiles, priority, ...(cost && { cost }), ...(modes && { modes }) };
}

export function formatRecommendation(result: RecommendationResult): string {
  const out = [`단계별 추천 모델 — ${MODE_LABEL[result.priority]} (워크플로우는 바꾸지 않았습니다):`];
  for (const r of result.recommendations) {
    const head = `  ${r.stepId} [${SKILL_LABEL[r.skill]}]`;
    if (r.status === 'pinned') { out.push(`${head}: ${r.pinnedModel} (직접 지정, 추천 없음)`); continue; }
    if (r.status === 'none' || !r.best) { out.push(`${head}: 추천 없음 — ${r.message}`); continue; }
    out.push(`${head}: ${r.best.provider}/${r.best.model}`, `      이유: ${r.message}`);
    if (r.connectSuggestions.length) out.push(`      연결하면 해결: ${r.connectSuggestions.map(c => `${c.provider}/${c.model}(${SKILL_LABEL[r.skill]} 강점 ${c.level}, 비용 ${c.cost})`).join(' · ')}`);
    if (r.alternatives.length) out.push(`      다른 후보: ${r.alternatives.map(a => a.score !== undefined ? `${a.provider}/${a.model}(${a.reason})` : `${a.provider}/${a.model}(${SKILL_LABEL[r.skill]} ${a.known ? `강점 ${a.level}` : `강점 미확인·품질 ${a.level}`}, 비용 ${a.cost}, 속도 ${a.speed})`).join(' · ')}`);
  }
  for (const w of result.warnings) out.push(`  [주의] ${w.message}`);
  out.push(...formatCost(result.cost));
  out.push(...formatModes(result.modes, result.priority));
  const unknown = [...new Set(result.recommendations.filter(r => r.status === 'recommended' && r.strengthUnknown).map(r => SKILL_LABEL[r.skill]))];
  if (unknown.length && !result.cost) out.push(`  [참고] ${unknown.join(', ')}은(는) 모델별 강점 자료가 없어 전체 품질과 비용으로 골랐습니다. 비용·속도 숫자는 1(저렴·느림)~3(비쌈·빠름) 상대값입니다.`);
  out.push('  [참고] 점수는 일반 벤치마크 기준이라 우리 과제에서도 같은 순서라는 보장은 없습니다.');
  return out.join('\n');
}

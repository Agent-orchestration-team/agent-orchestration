import { z } from 'zod';
import { PrepareInputError, prepareInputs } from '../execution/prepare.js';
import { assessReadiness } from '../execution/readiness.js';
import { reportMarkdown } from '../execution/report.js';
import type { ExecutionRecord } from '../execution/run.js';
import { ExecutionSaveError } from '../execution/store.js';
import type { OutputFrom } from '../execution/final-output.js';
import { runUsage } from '../execution/usage.js';
import type { Usage } from '../types.js';
import { BUDGET_STOPPED, meteredProvider, type Ledger, type LedgerSnapshot } from './budget.js';
import { byCase, byCriterion, type ContentStatus } from './content.js';
import { canonical, MAX_CASES, MAX_CONCURRENCY, MAX_REPEAT, setOf, type EvaluationCase, type SavedEvaluation } from './generator.js';
import type { Judge } from './judge.js';
import { KINDS, keys, type Kind, type SetName, type Trait } from './labels.js';
import { bundleIdentity, fingerprint, materialsOf, placeMaterials, type Material, type PlacedInput, type ResultBundle, type ResultCase } from './materials.js';
import { runPool } from './pool.js';
import { judgeResult, resultJudgeIdentity, type ResultVerdict } from './result-judge.js';
import { runPlan, type Runner } from './runner.js';

export const RESULT_SCORING_VERSION = '1';
/** Runs of one evaluation. With it the largest report stays under the limit it is read back with (saved.ts). */
export const MAX_RUNS = MAX_CASES * MAX_REPEAT;
/** A mistake in what was asked for. The message is for the user. */
export class ResultEvaluationError extends Error {}

/**
 * How one run of a saved plan ended.
 *   completed     the app's final review passed and there is a result; only these are scored
 *   needs_review  the final review still asked for changes after the last revision, so there is no final result
 *   failed        the run ended with an error (a cut answer and the time limit included)
 *   not_run       it could not start as in the app: no plan, a blocked plan, or no certain place for the materials
 *   stopped       cut off by the cost limit or a cancel; says nothing about the plan
 */
export type RunStatus = 'completed' | 'needs_review' | 'failed' | 'not_run' | 'stopped';
export interface ResultContent { status: Exclude<ContentStatus, 'no_result'>; code: string | null; score: number | null; verdicts: ResultVerdict[] }
export interface ResultRow {
  case_id: string; repetition: number; run: number; kind: Kind | null; traits: Trait[]; set: SetName;
  plan_model: string;
  /** What a comparison checks. materials: what was prepared for the request, whether or not this plan asked for it. inputs: what this plan got, by port. */
  request_fingerprint: string; plan_fingerprint: string; materials_fingerprint: string; inputs_fingerprint: string; criteria_fingerprint: string;
  status: RunStatus; code: string | null; detail: string | null;
  inputs: PlacedInput[]; unplaced_materials: string[];
  steps: { id: string; name: string; status: string; attempts: number }[];
  approvals: number; revisions: number; model_calls: number; usage: Usage & { complete: boolean }; duration_ms: number;
  output_from: OutputFrom | null; result_chars: number | null;
  /** Null when there was no result to score. A run without a result has a reason in `code`, never a score. */
  content: ResultContent | null;
}
export interface ResultSummary {
  report: 'result'; scoring_version: typeof RESULT_SCORING_VERSION; mode: 'demo' | 'live'; plans_from: string; plans_mode: 'demo' | 'live';
  planned: number; repeat: number; concurrency: number; run_concurrency: number; cancelled: boolean; runner: { model: string; mode: Runner['mode'] };
  judge: ReturnType<typeof resultJudgeIdentity> & { mode: Judge['mode'] }; materials: ReturnType<typeof bundleIdentity>; usage: LedgerSnapshot;
  metrics: ReturnType<typeof resultMetrics>; rows: ResultRow[];
}

const mean = (v: number[]) => v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
export interface ScoreSpread { runs: number; completed: number; scored: number; judge_failed: number; mean: number | null; min: number | null; max: number | null }
/** One average, of the scored results only. How many are missing stands beside it: a failed run is not a 0. */
export function spread(rows: Pick<ResultRow, 'status' | 'content'>[]): ScoreSpread {
  const scores = rows.flatMap(r => r.content?.status === 'scored' ? [r.content.score!] : []);
  return { runs: rows.length, completed: rows.filter(r => r.status === 'completed').length, scored: scores.length, judge_failed: rows.filter(r => r.content?.status === 'judge_failed').length,
    mean: mean(scores), min: scores.length ? Math.min(...scores) : null, max: scores.length ? Math.max(...scores) : null };
}
const count = <T extends string>(values: T[]) => { const n: Partial<Record<T, number>> = {}; for (const v of values) n[v] = (n[v] ?? 0) + 1; return n; };
export const rowId = (r: Pick<ResultRow, 'case_id' | 'repetition' | 'run'>) => ({ case_id: r.case_id, repetition: r.repetition, run: r.run });
export function resultMetrics(rows: ResultRow[]) {
  const scored = rows.filter(r => r.content?.status === 'scored'), low = (verdict: 'unmet' | 'partial') => (r: ResultRow) => r.content!.verdicts.filter(v => v.verdict === verdict);
  const from = (kind: OutputFrom['kind']) => rows.filter(r => r.output_from?.kind === kind).map(r => ({ ...rowId(r), nodes: r.output_from!.nodes }));
  return {
    statuses: count(rows.map(r => r.status)), reasons: count(rows.flatMap(r => r.code ? [r.code] : [])),
    approvals: rows.reduce((s, r) => s + r.approvals, 0), revisions: rows.reduce((s, r) => s + r.revisions, 0), model_calls: rows.reduce((s, r) => s + r.model_calls, 0),
    all: spread(rows), by_kind: Object.fromEntries(keys(KINDS).flatMap(k => { const group = rows.filter(r => r.kind === k); return group.length ? [[k, spread(group)]] : []; })) as Partial<Record<Kind, ScoreSpread>>,
    by_case: Object.fromEntries([...byCase(rows)].map(([id, group]) => [id, spread(group)])), by_criterion: byCriterion(rows),
    // Every completed result passed the app's final review. No score is called low here: a criterion the judge found unmet is.
    final_review: { passed: rows.filter(r => r.status === 'completed').length, scored: scored.length,
      with_unmet: scored.filter(r => low('unmet')(r).length).map(r => ({ ...rowId(r), criteria: low('unmet')(r).map(v => v.title) })),
      partial_only: scored.filter(r => !low('unmet')(r).length && low('partial')(r).length).length },
    final_output: { drafts: from('drafts'), review_and_drafts: from('review_and_drafts') },
  };
}

interface Item { c: EvaluationCase; entry: ResultCase | undefined; materials: Material[]; plan: SavedEvaluation['items'][number]; run: number }
type Ready = { inputs: Record<string, string>; placed: PlacedInput[]; unplaced: string[] };
/** Why a plan is not run, or what it is run with. Looked at before any call, with the checks the app makes. */
function prepareRun({ c, materials, plan: { record } }: Pick<Item, 'c' | 'materials' | 'plan'>): Ready | { code: string; detail: string } {
  if (record.outcome === 'needs_clarification') return { code: 'PLAN_ASKED_QUESTION', detail: '계획 대신 질문이 나온 요청이라 실행할 계획이 없습니다.' };
  if (record.outcome !== 'draft') return { code: 'PLAN_FAILED', detail: `계획을 만들지 못했습니다(${record.error?.code ?? '이유 없음'}).` };
  if (c.expected_status !== 'draft') return { code: 'PLAN_STATUS_MISMATCH', detail: '질문이 맞는 요청인데 계획이 나왔습니다. 이 요청에는 결과물을 채점할 기준이 없습니다.' };
  let prepared: ReturnType<typeof prepareInputs>;
  try { prepared = prepareInputs(record); } catch (e) { if (e instanceof PrepareInputError) return { code: 'PLAN_INVALID', detail: e.message }; throw e; }
  const { ports } = prepared, workflow = prepared.generation.response!.workflow!;
  // What stops the run even when every port is filled.
  const { issues } = assessReadiness(workflow, Object.fromEntries(ports.map(p => [p.name, 'x'])));
  if (issues.length) return { code: issues[0]!.code, detail: [...new Set(issues.map(i => `${i.code}: ${i.detail.slice(0, 120)}`))].slice(0, 3).join(' / ') };
  if (!materials.length && c.plan_checks?.materials === 'required') return { code: 'MATERIAL_NOT_PREPARED', detail: '자료가 필요한 요청인데 자료 묶음에 자료가 없습니다.' };
  const placed = placeMaterials(ports, materials);
  return placed.ok ? placed : { code: placed.code, detail: placed.detail.slice(0, 500) };
}

export interface ResultSelection { cases: string[] | null; plans: number[] | null }
export interface ResultSettings { mode: 'demo' | 'live'; runner: Runner; judge: Judge; ledger: Ledger; repeat?: number; concurrency?: number; runConcurrency: number; select?: ResultSelection }
/** Where the evaluation keeps what it makes. `result` comes before scoring, so a result is never lost with a failed score. */
export interface ResultStore {
  checkpoint(id: ReturnType<typeof rowId>, index: number, record: ExecutionRecord): Promise<void>;
  result(id: ReturnType<typeof rowId>, text: string): Promise<void>;
  row(row: ResultRow, summary: ResultSummary): Promise<void>;
}
function chooseItems(cases: EvaluationCase[], bundle: ResultBundle, saved: SavedEvaluation, repeat: number, select: ResultSelection): Item[] {
  const known = new Map(cases.map(c => [c.id, c])), entries = new Map(bundle.cases.map(c => [c.id, c]));
  const missing = select.cases?.filter(id => !saved.items.some(i => i.case_id === id)) ?? [];
  if (missing.length) throw new ResultEvaluationError(`저장된 평가에 없는 사례입니다: ${missing.join(', ')}`);
  const chosen = saved.items.filter(i => (!select.cases || select.cases.includes(i.case_id)) && (!select.plans || select.plans.includes(i.repetition)));
  if (!chosen.length) throw new ResultEvaluationError('고른 사례와 계획 번호에 맞는 저장된 계획이 없습니다.');
  const changed = new Set(chosen.filter(i => { const c = known.get(i.case_id); return !c || canonical(c.input) !== canonical(i.record.request); }).map(i => i.case_id));
  if (changed.size) throw new ResultEvaluationError(`사례 파일에 없거나 요청이 달라진 사례가 있어 실행할 수 없습니다: ${[...changed].join(', ')}`);
  if (chosen.length * repeat > MAX_RUNS) throw new ResultEvaluationError(`한 번에 ${MAX_RUNS}번까지만 실행할 수 있습니다. 사례나 계획 번호를 골라 나눠 돌리세요.`);
  return chosen.flatMap(plan => { const c = known.get(plan.case_id)!, entry = entries.get(c.id); return Array.from({ length: repeat }, (_, i) => ({ c, entry, plan, materials: materialsOf(entry, c.input.request), run: i + 1 })); });
}
/** How many runs a selection has, how many of them can start, and the steps of those: the fewest calls they can make. */
export function planRuns(cases: EvaluationCase[], bundle: ResultBundle, saved: SavedEvaluation, repeat: number, select: ResultSelection) {
  const items = chooseItems(cases, bundle, saved, repeat, select), ready = items.filter(i => 'inputs' in prepareRun(i));
  return { planned: items.length, ready: ready.length, steps: ready.reduce((s, i) => s + i.plan.record.response!.workflow!.nodes.filter(n => n.type === 'work_step').length, 0) };
}

/** Runs saved plans to the end with the app's functions and scores what the user would receive. No plan is made here. */
export async function evaluateResults(cases: EvaluationCase[], bundle: ResultBundle, saved: SavedEvaluation, settings: ResultSettings, signal: AbortSignal, store: ResultStore): Promise<ResultSummary> {
  const { mode, ledger, runConcurrency } = settings, repeat = z.number().int().min(1).max(MAX_REPEAT).parse(settings.repeat ?? 1), concurrency = z.number().int().min(1).max(MAX_CONCURRENCY).parse(settings.concurrency ?? 1);
  if ([settings.runner, settings.judge].some(x => (x.mode === 'demo') !== (mode === 'demo'))) throw new Error('EVALUATION_MODE_MISMATCH');
  if (mode === 'live' && saved.mode === 'demo') throw new ResultEvaluationError('고정 예시로 만든 계획은 실제 모델로 실행하지 않습니다. --live로 만든 평가 폴더를 적으세요.');
  // Without a limit and both prices no model is called at all.
  if (mode === 'live' && !(ledger.covers('runner') && ledger.covers('judge'))) throw new Error('EVALUATION_BUDGET_REQUIRED');
  const items = chooseItems(cases, bundle, saved, repeat, settings.select ?? { cases: null, plans: null }), rows: (ResultRow | undefined)[] = items.map(() => undefined);
  const runner = { ...settings.runner, provider: meteredProvider(settings.runner.provider, 'runner', ledger) }, judge = { ...settings.judge, provider: meteredProvider(settings.judge.provider, 'judge', ledger) };
  const summary = (): ResultSummary => {
    const done = rows.flatMap(r => r ? [r] : []);
    return { report: 'result', scoring_version: RESULT_SCORING_VERSION, mode, plans_from: saved.id, plans_mode: saved.mode, planned: items.length, repeat, concurrency, run_concurrency: runConcurrency, cancelled: signal.aborted,
      runner: { model: runner.model, mode: runner.mode }, judge: { ...resultJudgeIdentity(judge), mode: judge.mode }, materials: bundleIdentity(bundle), usage: ledger.snapshot(), metrics: resultMetrics(done), rows: done };
  };
  // Before the first call: a run that breaks off halfway still says what it was run with, and can be compared.
  const ready = items.map(prepareRun), blanks = items.map(({ c, entry, materials, plan, run }, i): ResultRow => { const p = ready[i]!, inputs = 'code' in p ? {} : p.inputs; return {
    case_id: c.id, repetition: plan.repetition, run, kind: c.kind ?? null, traits: c.traits ?? [], set: setOf(c), plan_model: plan.record.model,
    request_fingerprint: fingerprint(c.input), plan_fingerprint: fingerprint({ request: plan.record.request, response: plan.record.response }),
    materials_fingerprint: fingerprint(materials), inputs_fingerprint: fingerprint(inputs), criteria_fingerprint: fingerprint(entry?.criteria ?? []),
    status: 'not_run', code: null, detail: null, inputs: [], unplaced_materials: [], steps: [], approvals: 0, revisions: 0, model_calls: 0,
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0, complete: true }, duration_ms: 0, output_from: null, result_chars: null, content: null }; });
  const blank = (index: number): ResultRow => structuredClone(blanks[index]!);

  const runItem = async (index: number, stop: AbortSignal): Promise<ResultRow> => {
    const item = items[index]!, given = ready[index]!;
    if ('code' in given) return { ...blank(index), code: given.code, detail: given.detail };
    const row: ResultRow = { ...blank(index), inputs: given.placed, unplaced_materials: given.unplaced }, id = rowId(row), started = performance.now();
    const run = await runPlan(item.plan.record, given.inputs, runner, stop, { concurrency: runConcurrency, checkpoint: (record, index) => store.checkpoint(id, index, record) });
    const last = run.records.at(-1)!, names = new Map(item.plan.record.response!.workflow!.nodes.map(n => [n.id, n.name]));
    row.duration_ms = performance.now() - started; row.approvals = run.approvals; row.model_calls = run.model_calls; row.revisions = last.revisions; row.output_from = last.output_from ?? null;
    row.steps = (last.node_runs ?? []).map(n => ({ id: n.node_id, name: names.get(n.node_id)!.slice(0, 100), status: n.status, attempts: n.attempts.length }));
    for (const { usage, usage_complete } of run.records.map(runUsage)) {
      for (const k of ['input_tokens', 'output_tokens', 'total_tokens'] as const) row.usage[k] += usage[k];
      row.usage.complete &&= usage_complete;
    }
    const text = reportMarkdown(last);
    if (text === null) {
      row.detail = last.diagnostic ? `${last.diagnostic.node_id ?? '입력 확인'}: ${last.diagnostic.message.slice(0, 300)}` : null;
      if (run.refused) Object.assign(row, { status: 'stopped', code: BUDGET_STOPPED, detail: null });
      else if (stop.aborted) Object.assign(row, { status: 'stopped', code: 'CANCELLED', detail: null });
      else if (last.status === 'needs_review') Object.assign(row, { status: 'needs_review', code: 'NEEDS_REVIEW', detail: last.steps.at(-1)!.issues.join(' / ').slice(0, 500) || null });
      else Object.assign(row, { status: 'failed', code: last.error ?? 'RUN_FAILED' });
      return row;
    }
    row.status = 'completed'; row.result_chars = text.trim().length;
    await store.result(id, text).catch(cause => { throw new ExecutionSaveError(cause); });
    const placed = new Set(given.placed.flatMap(p => p.materials)), judged = await judgeResult(judge, { request: item.c.input.request, result: text, criteria: item.entry?.criteria ?? [],
      materials: item.materials.filter(m => placed.has(m.id) && !m.attached).map(({ id, name, text }) => ({ id, name, text })) }, stop);
    row.content = judged.status === 'scored' ? { status: 'scored', code: null, score: judged.score, verdicts: judged.verdicts } : { status: judged.status, code: judged.code, score: null, verdicts: [] };
    return row;
  };
  // One save at a time, and a row enters the report in its turn, as in the plan evaluation.
  let saving: Promise<void> = Promise.resolve();
  await runPool(items.length, concurrency, signal, () => ledger.stopped, async (index, stop) => {
    let row: ResultRow;
    try { row = await runItem(index, stop); } catch (e) {
      // A run that breaks off unexpectedly costs its own row, not the paid results of the others. A failed save stops everything.
      if (e instanceof ExecutionSaveError || stop.aborted) throw e;
      row = { ...blank(index), status: 'failed', code: 'RUN_ERROR', detail: '실행 도중 알 수 없는 오류가 났습니다. 이 사례의 실행 기록을 확인하세요.' };
    }
    await (saving = saving.then(() => { rows[index] = row; return store.row(row, summary()); }));
  });
  // What never started is in the report too, with the reason.
  for (const i of items.keys()) rows[i] ??= { ...blank(i), status: 'stopped', code: signal.aborted ? 'CANCELLED' : BUDGET_STOPPED };
  return summary();
}

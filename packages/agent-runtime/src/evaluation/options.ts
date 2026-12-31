import { parseArgs } from 'node:util';
import type { BudgetTerms, Price } from './budget.js';
import { MAX_CONCURRENCY, MAX_REPEAT } from './generator.js';
import { keys, SETS, type SetName } from './labels.js';

/** A mistake in the command line. The message is for the user and is printed as it is. */
export class UsageError extends Error {}
const LIVE_OPTIONS = ['budget', 'price', 'judge-model', 'judge-price'] as const;
const money = { budget: { type: 'string' }, 'judge-model': { type: 'string' }, 'judge-price': { type: 'string' } } as const;
const common = { demo: { type: 'boolean' }, live: { type: 'boolean' }, repeat: { type: 'string' }, help: { type: 'boolean' }, ...money } as const;

const positive = (s: string) => /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Number(s) : null;
function price(name: string, value: string | undefined, whose: string): Price {
  const [input, output, ...rest] = (value ?? '').split('/').map(positive);
  if (!input || !output || rest.length) throw new UsageError(`--${name}에 ${whose}의 100만 토큰당 단가를 "입력/출력" 달러로 적으세요(예: --${name} 1.5/6).`);
  return { input, output };
}
function limit(value: string | undefined): number {
  const usd = positive(value ?? '');
  if (!usd) throw new UsageError('실제 모델 평가에는 비용 상한이 필요합니다. --budget에 달러로 적으세요(예: --budget 5).');
  return usd;
}
function whole(name: string, value: string | undefined, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d$/.test(value) || Number(value) < min || Number(value) > max) throw new UsageError(`--${name}은 ${min}~${max} 정수입니다.`);
  return Number(value);
}
function modeOf(v: { demo?: boolean | undefined; live?: boolean | undefined } & Partial<Record<typeof LIVE_OPTIONS[number], string | undefined>>): 'demo' | 'live' {
  if (!!v.demo === !!v.live) throw new UsageError('--demo 또는 --live 중 하나만 지정하세요.');
  const extra = v.demo ? LIVE_OPTIONS.find(k => v[k] !== undefined) : undefined;
  if (extra) throw new UsageError(`--${extra}는 --live에서만 씁니다. --demo는 모델을 부르지 않습니다.`);
  return v.demo ? 'demo' : 'live';
}
function read<T>(parse: () => T): T {
  try { return parse(); } catch { throw new UsageError('알 수 없는 옵션이거나 값이 빠졌습니다. --help를 확인하세요.'); }
}

export interface EvaluationOptions {
  mode: 'demo' | 'live'; cases: string; caseId: string | null; set: SetName | 'all'; repeat: number; maxRepairs: number | undefined; concurrency: number;
  judgeModel: string | null; budget: BudgetTerms | null; rejudge: string | null;
}
/** Everything that can be wrong with the command is refused here: before a folder is made, a key is read or a model is called. */
export function parseEvaluationOptions(args: string[]): EvaluationOptions | 'help' {
  const { values: v } = read(() => parseArgs({ args, strict: true, options: { ...common, price: { type: 'string' }, cases: { type: 'string' }, case: { type: 'string' }, set: { type: 'string' }, 'max-repairs': { type: 'string' }, concurrency: { type: 'string' }, rejudge: { type: 'string' } } }));
  if (v.help) return 'help';
  const mode = modeOf(v), set = v.set ?? 'tune', rejudge = v.rejudge ?? null, judgeModel = v['judge-model']?.trim() || null;
  if (set !== 'all' && !(keys(SETS) as string[]).includes(set)) throw new UsageError('--set은 tune, final, all 중 하나입니다.');
  const unused = rejudge === null ? undefined : (['case', 'set', 'repeat', 'max-repairs', 'price'] as const).find(k => v[k] !== undefined);
  if (unused) throw new UsageError(`--rejudge는 저장된 계획을 모두 다시 채점하며 새로 만들지 않습니다. --${unused}와 함께 쓸 수 없습니다.`);
  const repeat = whole('repeat', v.repeat, 1, MAX_REPEAT) ?? 1, maxRepairs = whole('max-repairs', v['max-repairs'], 0, 5), concurrency = whole('concurrency', v.concurrency, 1, MAX_CONCURRENCY) ?? 2;
  let budget: BudgetTerms | null = null;
  if (mode === 'live') {
    if (rejudge !== null && !judgeModel) throw new UsageError('--rejudge에는 --judge-model이 필요합니다.');
    if (!judgeModel && v['judge-price'] !== undefined) throw new UsageError('--judge-price는 --judge-model과 함께 씁니다.');
    const limitUsd = limit(v.budget);
    budget = { limitUsd, prices: { ...(rejudge === null && { generator: price('price', v.price, '계획을 만드는 모델') }), ...(judgeModel && { judge: price('judge-price', v['judge-price'], '채점 모델') }) } };
  }
  return { mode, cases: v.cases ?? 'examples/generator/evaluation-cases.json', caseId: v.case ?? null, set: set as SetName | 'all', repeat, maxRepairs, concurrency, judgeModel, budget, rejudge };
}

export interface ResultOptions {
  mode: 'demo' | 'live'; plans: string; cases: string; materials: string; select: { cases: string[] | null; plans: number[] | null }; repeat: number; concurrency: number; judgeModel: string | null; budget: BudgetTerms | null;
}
const list = (value: string | undefined) => value === undefined ? null : [...new Set(value.split(',').map(s => s.trim()))];
export function parseResultOptions(args: string[]): ResultOptions | 'help' {
  const { values: v } = read(() => parseArgs({ args, strict: true, options: { ...common, price: { type: 'string' }, plans: { type: 'string' }, case: { type: 'string' }, 'plan-number': { type: 'string' }, cases: { type: 'string' }, materials: { type: 'string' }, concurrency: { type: 'string' } } }));
  if (v.help) return 'help';
  const mode = modeOf(v), judgeModel = v['judge-model']?.trim() || null, cases = list(v.case), numbers = list(v['plan-number']);
  if (!v.plans?.trim()) throw new UsageError('--plans에 저장된 계획 평가 폴더를 적으세요.');
  if (cases?.some(id => !id)) throw new UsageError('--case에 사례 ID를 쉼표로 나눠 적으세요(예: --case clear,expense_table).');
  if (numbers?.some(n => !/^[1-9]$/.test(n) || Number(n) > MAX_REPEAT)) throw new UsageError(`--plan-number에 저장된 계획의 반복 번호를 1~${MAX_REPEAT}에서 쉼표로 나눠 적으세요(예: --plan-number 1,3).`);
  const repeat = whole('repeat', v.repeat, 1, MAX_REPEAT) ?? 1, concurrency = whole('concurrency', v.concurrency, 1, MAX_CONCURRENCY) ?? 2;
  let budget: BudgetTerms | null = null;
  if (mode === 'live') {
    const limitUsd = limit(v.budget), runner = price('price', v.price, '단계를 실행하는 모델');
    if (!judgeModel) throw new UsageError('실제 결과물 평가에는 --judge-model이 필요합니다.');
    budget = { limitUsd, prices: { runner, judge: price('judge-price', v['judge-price'], '채점 모델') } };
  }
  return { mode, plans: v.plans.trim(), cases: v.cases ?? 'examples/generator/evaluation-cases.json', materials: v.materials ?? 'examples/generator/result-cases.json',
    select: { cases, plans: numbers?.map(Number) ?? null }, repeat, concurrency, judgeModel, budget };
}

export interface JudgeCheckOptions { target: 'plan' | 'result'; mode: 'demo' | 'live'; repeat: number; judgeModel: string | null; budget: BudgetTerms | null }
export function parseJudgeCheckOptions(args: string[]): JudgeCheckOptions | 'help' {
  const { values: v } = read(() => parseArgs({ args, strict: true, options: { ...common, target: { type: 'string' } } }));
  if (v.help) return 'help';
  const target = v.target ?? 'plan';
  if (target !== 'plan' && target !== 'result') throw new UsageError('--target은 plan(계획) 또는 result(결과물)입니다.');
  const mode = modeOf(v), repeat = whole('repeat', v.repeat, 1, MAX_REPEAT) ?? 1, judgeModel = v['judge-model']?.trim() || null;
  if (mode === 'demo') return { target, mode, repeat, judgeModel: null, budget: null };
  if (!judgeModel) throw new UsageError('실제 채점 모델로 점검하려면 --judge-model이 필요합니다.');
  return { target, mode, repeat, judgeModel, budget: { limitUsd: limit(v.budget), prices: { judge: price('judge-price', v['judge-price'], '채점 모델') } } };
}

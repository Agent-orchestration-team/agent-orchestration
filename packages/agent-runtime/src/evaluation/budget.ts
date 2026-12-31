import { GenerationError, type GenerationProvider } from '../generator/provider.js';
import { workflowDraftOutput } from '../generator/schema.js';
import { ProviderError, type Provider, type Usage } from '../types.js';

/** USD per 1,000,000 tokens. Always given by the caller: prices change and are never kept in the code. */
export interface Price { input: number; output: number }
/** generator makes plans, runner runs their steps, judge scores. */
export type Role = 'generator' | 'runner' | 'judge';
export interface BudgetTerms { limitUsd: number; prices: Partial<Record<Role, Price>> }
export interface RoleUsage { calls: number; input_tokens: number; output_tokens: number; unknown_usage_calls: number; usd: number | null }
export interface LedgerSnapshot { limit_usd: number | null; prices: Partial<Record<Role, Price>>; spent_usd: number | null; budget_stopped: boolean; generator: RoleUsage; runner: RoleUsage; judge: RoleUsage }

export class BudgetStoppedError extends Error { constructor() { super('비용 상한을 넘길 수 있어 다음 호출을 시작하지 않았습니다.'); } }
export const BUDGET_STOPPED = 'BUDGET_STOPPED';

/** Message framing and provider-side wrapping that our own text does not show. */
const FRAMING_TOKENS = 2_000;
/**
 * Most input tokens a request can use. A token of the tokenizers in use covers at least one UTF-8 byte, so the byte
 * count is an upper bound. Korean text really uses far fewer; the difference only makes the run stop a little early.
 */
export function maxInputTokens(...parts: (string | undefined)[]): number {
  return parts.reduce((sum, part) => sum + (part ? Buffer.byteLength(part, 'utf8') : 0), FRAMING_TOKENS);
}

/**
 * Counts calls and tokens, and with terms also money. A call starts only when everything spent, every call still running
 * at its most expensive, and this call at its most expensive fit in the limit together. The first refusal is final.
 */
export class Ledger {
  private spent = 0;
  private reserved = 0;
  private refused = false;
  private readonly usage: Record<Role, RoleUsage> = { generator: Ledger.empty(), runner: Ledger.empty(), judge: Ledger.empty() };
  private static empty(): RoleUsage { return { calls: 0, input_tokens: 0, output_tokens: 0, unknown_usage_calls: 0, usd: null }; }
  constructor(private readonly terms: BudgetTerms | null = null) {
    if (!terms) return;
    const positive = (n: number) => Number.isFinite(n) && n > 0;
    if (!positive(terms.limitUsd)) throw new Error('BUDGET_LIMIT_INVALID');
    for (const price of Object.values(terms.prices)) if (!positive(price.input) || !positive(price.output)) throw new Error('BUDGET_PRICE_INVALID');
  }
  get stopped(): boolean { return this.refused; }
  /** Whether calls of this role can be paid for: false when no price or no limit was given. */
  covers(role: Role): boolean { return !!this.terms?.prices[role]; }
  private cost(role: Role, input: number, output: number): number {
    if (!this.terms) return 0;
    const price = this.terms.prices[role];
    if (!price) throw new Error('BUDGET_PRICE_MISSING');
    return (input * price.input + output * price.output) / 1_000_000;
  }
  /** Reserves the most expensive outcome. Returns the function that settles the call with its real usage (null: unknown). */
  reserve(role: Role, inputTokens: number, outputTokens: number): (usage: Usage | null) => void {
    const worst = this.cost(role, inputTokens, outputTokens);
    if (this.terms && (this.refused || this.spent + this.reserved + worst > this.terms.limitUsd)) {
      this.refused = true;
      throw new BudgetStoppedError();
    }
    this.reserved += worst;
    const total = this.usage[role];
    total.calls++;
    return usage => {
      this.reserved -= worst;
      // Hidden reasoning can be missing from output_tokens; the total still has it, and it is billed as output.
      const output = usage ? Math.max(usage.output_tokens, usage.total_tokens - usage.input_tokens) : 0;
      const paid = usage ? this.cost(role, usage.input_tokens, output) : worst;
      if (usage) { total.input_tokens += usage.input_tokens; total.output_tokens += output; } else total.unknown_usage_calls++;
      this.spent += paid;
      if (this.terms) total.usd = (total.usd ?? 0) + paid;
    };
  }
  snapshot(): LedgerSnapshot {
    return structuredClone({ limit_usd: this.terms?.limitUsd ?? null, prices: this.terms?.prices ?? {}, spent_usd: this.terms ? this.spent : null, budget_stopped: this.refused, ...this.usage });
  }
}

/** Every model call of plan generation, retries and structure repairs included, goes through the ledger. */
export function meteredGenerator(provider: GenerationProvider, ledger: Ledger): GenerationProvider {
  const schema = JSON.stringify(workflowDraftOutput().schema);
  return {
    model: provider.model, mode: provider.mode, ...(provider.structuredMode && { structuredMode: provider.structuredMode }),
    async generate(input) {
      let settle;
      try { settle = ledger.reserve('generator', maxInputTokens(input.system, input.context, schema), input.maxOutputTokens); }
      catch (e) { throw e instanceof BudgetStoppedError ? new GenerationError(BUDGET_STOPPED, e.message) : e; }
      let usage: Usage | null = null;
      try {
        const reply = await provider.generate(input);
        usage = reply.usage;
        return reply;
      } catch (e) {
        if (e instanceof GenerationError) usage = e.usage;
        throw e;
      } finally { settle(usage); }
    },
  };
}

/** The same for a provider of the common contract (step and judge calls). Throws BudgetStoppedError before a call that is not covered. */
export function meteredProvider(provider: Provider, role: Role, ledger: Ledger): Provider {
  return {
    async generate(request) {
      const settle = ledger.reserve(role, maxInputTokens(request.system, request.prompt, request.output && JSON.stringify(request.output.schema)), request.maxOutputTokens);
      let usage: Usage | null = null;
      try {
        const result = await provider.generate(request);
        usage = result.usage;
        return result;
      } catch (e) {
        if (e instanceof ProviderError) usage = e.usage;
        throw e;
      } finally { settle(usage); }
    },
  };
}

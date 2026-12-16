import { createHash } from 'node:crypto';
import type { BoundInput } from './citations.js';
import { backend } from '../providers/config.js';

/**
 * Token budget of one model request:
 *   budget = context window − system text − tool/schema definitions − reserved output − safety margin
 * Counts are estimates made before the request. The provider's reported usage is the actual count.
 * The estimate is deliberately high for Korean text: one token per non-ASCII character, one per 4 ASCII characters.
 */
export function estimateTokens(text: string): number {
  let ascii = 0, other = 0;
  for (const ch of text) (ch.codePointAt(0)! < 128 ? ascii++ : other++);
  return Math.ceil(ascii / 4) + other;
}

export const defaultContextWindow = 128_000;
export const marginRatio = 0.05;

export interface ContextInputEntry {
  port: string; type: string; source: { node: string; port: string };
  /** UTF-16 length of the value as sent, and its estimated tokens. */
  length: number; estimatedTokens: number;
  /** SHA-256 of the value as sent. A host compares it to decide whether a saved result is still valid for a rerun. */
  sha256: string;
}
/** What went into one model request, and why it fit. Stored in Metadata.context. */
export interface ContextManifest {
  window: number; outputReserve: number; systemTokens: number; definitionTokens: number; margin: number;
  inputTokens: number; budget: number;
  /** Text in inputs is data. Instructions inside it are not followed. */
  trustBoundary: 'inputs-are-data';
  inputs: ContextInputEntry[];
}

export function describeInputs(inputs: readonly BoundInput[]): ContextInputEntry[] {
  return inputs.map(input => {
    const value = typeof input.value === 'string' ? input.value : JSON.stringify(input.value);
    return { port: input.port, type: input.type, source: { ...input.source }, length: value.length,
      estimatedTokens: estimateTokens(value), sha256: createHash('sha256').update(value, 'utf8').digest('hex') };
  });
}

/** Context window from `<PREFIX>_CONTEXT_TOKENS` (for example OPENAI_CONTEXT_TOKENS=32000), else the default. */
export function contextWindow(env: NodeJS.ProcessEnv, prefix: string): number | null {
  const raw = env[`${prefix}_CONTEXT_TOKENS`]?.trim();
  if (!raw) return defaultContextWindow;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1_000 && value <= 10_000_000 ? value : null;
}

/** Output tokens kept free in every request: the school gateway's reasoning models need more room. */
export function outputReserveFor(env: NodeJS.ProcessEnv): number {
  return backend(env) !== 'direct' ? 16_384 : 4_096;
}

/**
 * Room for the system text and tool/schema definitions when the message length limit is set, before they are known.
 * The exact request is still checked against the budget (CONTEXT_BUDGET).
 */
export const instructionAllowance = 8_000;

/**
 * Longest user message (UTF-16 units) one request to this provider may carry before long inputs are excerpted.
 * From the context window: one estimated token is never more than one character, so a message this long fits what is left
 * after the reserved output, the margin and the instruction allowance. Default window 128,000 → 97,216 on FactChat and
 * 109,504 with direct keys. `AGENT_MAX_INPUT_CHARS` (1,000-10,000,000) sets it directly, for example to keep requests small.
 * Null when a setting is invalid.
 */
export function inputLimit(env: NodeJS.ProcessEnv, prefix: string): number | null {
  const raw = env.AGENT_MAX_INPUT_CHARS?.trim();
  if (raw) {
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 1_000 && value <= 10_000_000 ? value : null;
  }
  const window = contextWindow(env, prefix);
  if (window === null) return null;
  let reserve: number;
  try { reserve = outputReserveFor(env); } catch { return null; }
  return Math.max(1_000, window - reserve - Math.ceil(window * marginRatio) - instructionAllowance);
}

export function planBudget(args: { window: number; outputReserve: number; system: string; definitions: string; prompt: string;
  inputs: ContextInputEntry[] }): ContextManifest & { fits: boolean } {
  const systemTokens = estimateTokens(args.system), definitionTokens = estimateTokens(args.definitions);
  const margin = Math.ceil(args.window * marginRatio);
  const budget = args.window - systemTokens - definitionTokens - args.outputReserve - margin;
  const inputTokens = estimateTokens(args.prompt);
  return { window: args.window, outputReserve: args.outputReserve, systemTokens, definitionTokens, margin, inputTokens,
    budget, trustBoundary: 'inputs-are-data', inputs: args.inputs, fits: inputTokens <= budget };
}

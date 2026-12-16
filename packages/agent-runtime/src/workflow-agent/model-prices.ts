import type { Price } from './model-select.js';

/**
 * Official list prices in USD per 1M tokens (standard tier, no cache, no batch), read on PRICE_DATE.
 * These are the providers' own prices. The connection gateway (FactChat) may bill differently: replace the values here, or set
 * `price` in a profile file, when its own price list is known. A model without a row has no price and is ranked after priced ones.
 */
export const PRICE_DATE = '2026-12-05';

const p = (input: number, output: number, source: string, long?: Price['long']): Price => ({ input, output, ...(long && { long }), source: `${source} (${PRICE_DATE} 조회, 공식 표준 단가)` });

export const PRICES: Record<string, Price> = {
  'claude-fable-5-2': p(8, 40, 'Anthropic Claude Fable 페이지'),
  'claude-opus-5-5': p(4, 20, 'Anthropic 가격표'),
  'claude-sonnet-5-5': p(2, 10, 'Anthropic 가격표'),
  // Haiku 5.5 bills five times more when the prompt is over 100,000 tokens.
  'claude-haiku-5-5': p(0.1, 0.5, 'Anthropic 가격표(입력 10만 토큰 이하)', { above: 100_000, input: 0.5, output: 2.5 }),
  'claude-fable-5-1': p(10, 50, 'Anthropic 가격표'),
  'claude-opus-5': p(5, 25, 'Opus 5 출시 가격'),
  'claude-fable-5': p(10, 50, 'Fable 5 출시 가격'),
  'gpt-6.2-astra': p(8, 40, 'OpenAI 가격표(27.2만 토큰 이하)'),
  'gpt-6.2-sol': p(2, 10, 'OpenAI 가격표(27.2만 토큰 이하)'),
  'gpt-6.1-sol': p(2, 10, 'OpenAI 가격표'),
  // OpenAI's pricing page lists 0.50/2.50; several trackers still show the launch price 1/5.
  'gpt-6.1-terra': p(0.5, 2.5, 'OpenAI 가격표(출시가 $1/$5에서 인하된 값)'),
  // One cached copy of OpenAI's page shows 5/25; most sources and the help center show 10/50.
  'gpt-6-astra': p(10, 50, 'OpenAI 도움말 가격표'),
  'gpt-6-sol': p(2, 10, 'OpenAI 도움말 가격표'),
  'gemini-4-neon': p(3, 15, 'Google Gemini API 가격표'),
  // Carbon and Argon went from 2/10 to 4/20 on 2026-12-01.
  'gemini-4-carbon': p(4, 20, 'Google Gemini API 가격표(12/01부터)'),
  'gemini-4-argon': p(4, 20, 'Google Gemini API 가격표(12/01부터)'),
  'gemini-4-hydrogen': p(1.5, 7.5, 'Google Gemini API 가격표'),
};

export const priceOf = (model: string): Price | undefined => PRICES[model];

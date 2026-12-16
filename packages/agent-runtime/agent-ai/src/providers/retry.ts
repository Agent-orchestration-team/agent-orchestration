import { setTimeout as delay } from 'node:timers/promises';
import { AgentError } from '../types.js';
import { creditExhausted, isStreaming, RETRYABLE_STATUS, type Transport } from './http.js';

/**
 * Automatic retry for transient provider failures only.
 * A model request has no side effects outside the provider, so repeating it is safe.
 * Tool calls are executed by the tool loop after a complete response, never inside this wrapper,
 * so a retried request cannot run a tool twice.
 */
export interface RetryPolicy {
  /** Extra attempts after the first request. 0 disables retry. */
  maxRetries: number;
  /** Delay before the first retry. Later retries double it. */
  baseDelayMs: number;
  /** Upper bound for computed backoff and for a provider Retry-After value. */
  maxDelayMs: number;
}
export const defaultRetryPolicy: Readonly<RetryPolicy> = Object.freeze({ maxRetries: 2, baseDelayMs: 500, maxDelayMs: 8_000 });

export interface ProviderRetry {
  /** 1 for the first retry. */
  attempt: number;
  /** HTTP status that triggered the retry, or null for a network failure before a response. */
  status: number | null;
  reason: 'rate_limit' | 'unavailable' | 'network';
  delayMs: number;
}

export function resolveRetryPolicy(value: Partial<RetryPolicy> | undefined): RetryPolicy | AgentError {
  const policy = { ...defaultRetryPolicy, ...value };
  const int = (x: unknown, max: number) => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= max;
  if (!int(policy.maxRetries, 5) || !int(policy.baseDelayMs, 60_000) || !int(policy.maxDelayMs, 60_000))
    return new AgentError('재시도 설정은 maxRetries 0~5, 지연 0~60,000ms 정수여야 합니다.');
  return policy;
}

/** Seconds or an HTTP date, per RFC 9110. Returns undefined when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

export function retryingTransport(base: Transport, policy: RetryPolicy, onRetry?: (retry: ProviderRetry) => void): Transport {
  if (policy.maxRetries === 0) return base;
  const wrapped: Transport = async (url, init) => {
    const signal = init?.signal ?? undefined;
    for (let attempt = 1; ; attempt++) {
      let status: number | null = null, hint: number | undefined;
      try {
        const response = await base(url, init);
        if (response.ok || !RETRYABLE_STATUS.includes(response.status) || attempt > policy.maxRetries) return response;
        // A 429 for an empty account is final: retrying only spends time (direct probe 2026-12-15, OpenAI).
        if (response.status === 429 && creditExhausted(429, await response.clone().text().catch(() => ''))) return response;
        status = response.status;
        hint = retryAfterMs(response.headers.get('retry-after'));
        await response.body?.cancel().catch(() => {});
      } catch (error) {
        // A cancelled or timed-out request and a validated stream failure are final.
        if (error instanceof AgentError || signal?.aborted || attempt > policy.maxRetries) throw error;
      }
      const backoff = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
      const delayMs = hint === undefined ? backoff : Math.min(policy.maxDelayMs, hint);
      onRetry?.({ attempt, status, reason: status === null ? 'network' : status === 429 ? 'rate_limit' : 'unavailable', delayMs });
      // Rejects with the abort reason when the step is cancelled or its request time runs out.
      await delay(delayMs, undefined, signal ? { signal } : {});
    }
  };
  // Keep the streaming mark so post() applies the streaming time limit.
  return isStreaming(base) ? Object.assign(wrapped, { streaming: true }) : wrapped;
}

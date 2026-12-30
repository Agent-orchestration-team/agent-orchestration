export type ProviderId = "openai" | "gemini" | "claude";
/** Structured output request: the name and JSON Schema come from the caller; each adapter wraps them in its own wire format. */
export interface OutputFormat { name: string; schema: Record<string, unknown> }
export interface Usage { input_tokens: number; output_tokens: number; total_tokens: number }
/** One contract for step execution and plan generation (agent-internals 4.2, D1). */
export interface ModelRequest { prompt: string; system: string; maxOutputTokens: number; signal?: AbortSignal; output?: OutputFormat }
/** Why the model stopped. `blocked` is a provider safety filter, `refused` is the model's own refusal. */
export type FinishReason = "completed" | "incomplete" | "refused" | "blocked" | "tool_calls";
/** `generate` resolves only for `completed`; every other finish is thrown as a ProviderError. */
export interface ModelResult { provider: ProviderId; model: string; text: string; finish: FinishReason; usage: Usage | null; responseId: string | null }
export interface Provider { generate(request: ModelRequest): Promise<ModelResult> }
export interface Settings { key: string; model: string }
export class AgentError extends Error {}
export type ProviderErrorCode = "config" | "http" | "timeout" | "too_large" | "refused" | "blocked" | "incomplete" | "empty"
  | "unsupported_output" | "invalid_response" | "network" | "cancelled";
/**
 * A provider failure classified by code, never by its message (D2). The message is Korean guidance for the user and
 * must not contain provider responses or keys. The caller decides whether to retry; `retryable` is only a hint.
 */
export class ProviderError extends AgentError {
  readonly retryable: boolean;
  /** HTTP status, only for `http`. */
  readonly status: number | null;
  readonly usage: Usage | null;
  /** Which safety filter stopped it, only for `blocked`. A documented name chosen by the adapter, for diagnostics only (D6). */
  readonly blockKind: string | null;
  /** How long the server asked to wait before another try (`Retry-After`), only for `http`. Null when absent or unreadable. */
  readonly retryAfterMs: number | null;
  constructor(readonly code: ProviderErrorCode, message: string, detail: { retryable?: boolean; status?: number; usage?: Usage | null; blockKind?: string | null; retryAfterMs?: number | null } = {}) {
    super(message);
    this.retryable = detail.retryable ?? false;
    this.status = detail.status ?? null;
    this.usage = detail.usage ?? null;
    this.blockKind = detail.blockKind ?? null;
    this.retryAfterMs = detail.retryAfterMs ?? null;
  }
}

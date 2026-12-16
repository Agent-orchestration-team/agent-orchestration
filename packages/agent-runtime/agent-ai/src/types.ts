import type { UsageObserver } from './providers/usage.js';
export type ProviderId = "openai" | "gemini" | "claude";
export interface ModelRequest { onUsage?: UsageObserver; prompt: string; system: string; maxTokens: number; signal?: AbortSignal; responseSchema?: Record<string, unknown>; /** Lower the model's reasoning (see step/reasoning.ts). Omitted: the model's default. */ reasoning?: 'low' }
export interface ModelResult { provider: ProviderId; model: string; text: string }
export interface Provider { generate(request: ModelRequest): Promise<ModelResult> }
export interface Settings { key: string; model: string }
export class AgentError extends Error {}

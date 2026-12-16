import { z } from 'zod';
import type { ToolCall, ToolResult } from './registry.js';
import { viewOf, type Memory, type MemoryView } from '../memory/memory.js';

/** Looks up project memory for a model. The host decides which memory a step may read. */
export type MemorySearcher = (query: { text: string; tags: string[] }, signal?: AbortSignal) => Promise<MemoryView[]> | MemoryView[];
export const MEMORY_TOOL_LIMIT = 8;

export function memorySearcher(memory: Memory): MemorySearcher {
  return q => memory.search({ text: q.text, tags: q.tags, limit: MEMORY_TOOL_LIMIT }).map(h => viewOf(h.entry));
}

export async function memorySearch(call: ToolCall, search: MemorySearcher | undefined, signal?: AbortSignal): Promise<ToolResult> {
  const base = { id: call.id, name: call.name };
  const args = z.object({ query: z.string().trim().max(400), tags: z.array(z.string().trim().min(1).max(32)).max(5) }).strict()
    .refine(a => a.query.length > 0 || a.tags.length > 0).safeParse(call.args);
  if (!args.success) return { ...base, ok: false, code: 'INVALID_TOOL_INPUT' };
  if (!search) return { ...base, ok: false, code: 'PERMISSION_DENIED' };
  signal?.throwIfAborted();
  try {
    const entries = (await search({ text: args.data.query, tags: args.data.tags }, signal)).slice(0, MEMORY_TOOL_LIMIT);
    signal?.throwIfAborted();
    return { ...base, ok: true, data: { query: args.data.query, tags: args.data.tags, entries } };
  } catch {
    signal?.throwIfAborted();
    return { ...base, ok: false, code: 'GATEWAY_ERROR' };
  }
}

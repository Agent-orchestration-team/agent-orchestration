// Saved results of `npm run models -- --probe`. Work Steps read them to adapt to what a gateway model actually accepts:
// a model that rejects strict JSON schemas gets the relaxed schema, one that cannot stream runs without deltas, and one that
// does not call tools runs Auto steps without tools (explicit tool steps fail early with a clear message).
import { readFileSync, statSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { ProbeResult } from './capabilities.js';

const Entry = z.object({
  strictSchema: z.enum(['ok', 'rejected', 'error']), relaxedSchema: z.enum(['ok', 'rejected', 'error', 'skipped']),
  tools: z.enum(['ok', 'no_call', 'rejected', 'error']), streaming: z.enum(['ok', 'rejected', 'error']), probedAt: z.iso.datetime(),
}).strict();
const FileSchema = z.object({ version: z.literal(1), models: z.record(z.string(), Entry) }).strict();
export type ProbedCapabilities = z.infer<typeof Entry>;

export const probeFile = (env: NodeJS.ProcessEnv) => resolve(env.AGENT_CAPABILITIES_FILE?.trim() || '.local/model-capabilities.json');
const keyOf = (provider: string, model: string) => `factchat/${provider}/${model}`;
let cache: { path: string; mtime: number; data: z.infer<typeof FileSchema> } | null = null;

function read(path: string): z.infer<typeof FileSchema> {
  let mtime: number;
  try { mtime = statSync(path).mtimeMs; } catch { return { version: 1, models: {} }; }
  if (cache?.path === path && cache.mtime === mtime) return cache.data;
  let data: z.infer<typeof FileSchema>;
  // A damaged or foreign file is ignored rather than failing every step; the probe CLI rewrites it.
  try { data = FileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))); } catch { data = { version: 1, models: {} }; }
  cache = { path, mtime, data };
  return data;
}

export function probedCapabilities(env: NodeJS.ProcessEnv, provider: string, model: string): ProbedCapabilities | null {
  return read(probeFile(env)).models[keyOf(provider, model)] ?? null;
}

export function saveProbe(env: NodeJS.ProcessEnv, r: ProbeResult, now = new Date()): string {
  const path = probeFile(env), data = read(path);
  data.models[keyOf(r.provider, r.model)] = { strictSchema: r.strictSchema, relaxedSchema: r.relaxedSchema, tools: r.tools, streaming: r.streaming, probedAt: now.toISOString() };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n');
  renameSync(temp, path);
  cache = null;
  return path;
}

/** What a Work Step changes for this model. */
export function adjustmentsFor(p: ProbedCapabilities | null) {
  return {
    relaxSchema: !!p && p.strictSchema !== 'ok' && p.relaxedSchema === 'ok',
    noStreaming: !!p && p.streaming !== 'ok',
    noTools: !!p && p.tools !== 'ok',
  };
}

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory, memorySearcher, type MemorySearcher } from 'agent-ai-execution';
import { SqliteMemoryBackend } from './sqlite-store.js';

export function memoryDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.AGENT_MEMORY_DB?.trim() || env.AGENT_RUNTIME_DB?.trim() || fileURLToPath(new URL('../../.local/agent-runtime.sqlite', import.meta.url)));
}
/** Opens project memory for memory_search only when the host allowed that tool. */
export function openMemoryTool(env: NodeJS.ProcessEnv = process.env): { memory?: MemorySearcher; close: () => void } {
  const allowed = env.AGENT_RUNTIME_ALLOWED_TOOLS?.split(',').map(t => t.trim()).includes('memory_search');
  if (!allowed) return { close: () => {} };
  const backend = new SqliteMemoryBackend(memoryDbPath(env));
  return { memory: memorySearcher(new Memory(backend)), close: () => backend.close() };
}

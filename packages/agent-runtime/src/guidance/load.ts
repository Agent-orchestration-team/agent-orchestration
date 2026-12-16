// Loads team Guidance patterns (guidance/*.json) into the AI executor's registry, so `--pattern <id>` can use them.
// Files are data, validated by GuidancePatternSchema; a pattern already registered under the same id@version is skipped.
import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { GuidancePatternSchema, registerGuidance, findGuidance, type GuidancePattern } from 'agent-ai-execution';
import { AgentError } from '../types.js';

export const guidanceDir = (env: NodeJS.ProcessEnv = process.env) => resolve(env.AGENT_GUIDANCE_DIR?.trim() || 'guidance');

export async function loadGuidance(dir = guidanceDir()): Promise<GuidancePattern[]> {
  let names: string[];
  try { names = (await readdir(dir)).filter(n => n.endsWith('.json')).sort(); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  const loaded: GuidancePattern[] = [];
  for (const name of names.slice(0, 50)) {
    const path = join(dir, name);
    if ((await stat(path)).size > 100_000) throw new AgentError(`Guidance 파일이 너무 큽니다: ${name}`);
    let parsed;
    try { parsed = GuidancePatternSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
    catch { throw new AgentError(`Guidance 파일 형식이 올바르지 않습니다: ${name}. docs/guidance.md의 형식을 확인하세요.`); }
    if (!findGuidance(parsed)) registerGuidance(parsed);
    loaded.push(parsed);
  }
  return loaded;
}

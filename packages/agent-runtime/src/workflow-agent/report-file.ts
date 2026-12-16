import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentReport } from './agent.js';

/** Writes a report JSON atomically and returns its absolute path. Default: .local/agent-runs/<agentRunId>.json. */
export function saveAgentReport(report: AgentReport, out?: string, redact: (text: string) => string = text => text): string {
  const path = resolve(out ?? fileURLToPath(new URL(`../../.local/agent-runs/${report.agentRunId}.json`, import.meta.url)));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, redact(JSON.stringify(report, null, 2)));
  renameSync(`${path}.tmp`, path);
  return path;
}

/** 0 completed, 1 failed, 2 needs the user or hit a limit, 130 cancelled. */
export function exitCodeOf(report: Pick<AgentReport, 'outcome'>): number {
  return report.outcome === 'completed' ? 0 : report.outcome === 'cancelled' ? 130 : report.outcome === 'failed' ? 1 : 2;
}

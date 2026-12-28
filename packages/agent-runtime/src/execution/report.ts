import type { ExecutionRecord } from './run.js';
import { snapshotWriters, writerSteps } from './node-runs.js';
export function reportMarkdown(result: ExecutionRecord): string | null {
  if (result.status !== 'completed') return null;
  const entries = Object.entries(result.output);
  if (entries.length === 1) return entries[0]![1] + '\n';
  return entries.map(([port, text]) => `## ${port}\n\n${text}`).join('\n\n') + '\n';
}
export function redactSecrets(text: string, env: NodeJS.ProcessEnv): string {
  for (const key of ['FACTCHAT_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'CLAUDE_API_KEY']) {
    // Providers send the trimmed key, so hide both the raw and the trimmed value.
    for (const value of new Set([env[key], env[key]?.trim()])) {
      if (value && value.length > 4) text = text.split(value).join('[REDACTED]');
    }
  }
  return text;
}

export function pendingArtifacts(result: ExecutionRecord): { draft: string | null; review: string | null } {
  // A run waiting for approval (KAN-64) has no unfinished draft to hand over: approving continues it.
  if (result.status === 'completed' || result.status === 'running' || result.status === 'waiting_approval') return { draft: null, review: null };
  // The draft is the last result of the review's writers (KAN-29); without a readable plan or writer result, the last work step.
  const latest = [...result.steps].reverse().find(s => s.verdict === null);
  const work = writerSteps(result.steps, snapshotWriters(result.snapshot)) ?? (latest ? [latest] : []);
  const review = [...result.steps].reverse().find(s => s.verdict !== null);
  return {
    draft: work.length ? '# 미완료 작업 결과 — 최종 승인되지 않음\n\n' + work.map(s => Object.values(s.outputs).join('\n\n')).join('\n\n') + '\n' : null,
    review: review ? '# 검토 기록 — 최종 보고서 아님\n\n' + Object.values(review.outputs).join('\n\n') + '\n\n## 미해결 사항\n\n' + review.issues.map(i => '- ' + i).join('\n') + '\n' : null,
  };
}

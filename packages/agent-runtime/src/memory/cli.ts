import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory, MemoryError, viewOf, type MemoryEntry, type NewMemory } from 'agent-ai-execution';
import { SqliteMemoryBackend } from './sqlite-store.js';
import { memoryDbPath } from './db-path.js';
import { SqliteWorkflowStore } from '../workflow/sqlite-store.js';
import { AgentError } from '../types.js';

const HELP = `프로젝트 메모리 (PoC). 확정 사실과 추론을 나눠 저장하고 ID·태그·키워드로 찾습니다.

npm.cmd run memory -- add --kind fact --text "발표일은 12월 18일" --tag 일정 [--id deadline]
npm.cmd run memory -- add --kind fact --text "..." --source document --doc 회의록.md --quote "원문 인용"
npm.cmd run memory -- add --kind inference --text "..." --basis deadline --confidence medium
npm.cmd run memory -- search [--text "키워드"] [--tag 일정] [--kind fact|inference] [--all]
npm.cmd run memory -- get ID | confirm ID | retract ID
npm.cmd run memory -- from-run 실행ID   (완료된 단계 결과를 추론으로 가져오기)

추론은 confirm으로 사용자가 확인해야 확정 사실이 됩니다. 삭제 대신 retract로 철회합니다.
워크플로 단계에서 쓰려면 AGENT_RUNTIME_ALLOWED_TOOLS에 memory_search를 넣으세요.`;

function show(e: MemoryEntry) {
  const v = viewOf(e);
  const label = e.kind === 'fact' ? '[확정 사실]' : `[추론 ${e.confidence}]`;
  const state = e.status === 'active' ? '' : ` (${e.status}${e.supersededBy ? ` → ${e.supersededBy}` : ''})`;
  console.log(`${label} ${e.id}${state}${e.tags.length ? ` #${e.tags.join(' #')}` : ''}\n  ${e.text.replace(/\n/g, '\n  ')}\n  출처: ${v.source}${e.basis.length ? ` | 근거: ${e.basis.join(', ')}` : ''}`);
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') { console.log(HELP); return; }
  const { values: v, positionals } = parseArgs({ args: rest, allowPositionals: true, strict: true, options: {
    kind: { type: 'string' }, text: { type: 'string' }, tag: { type: 'string', multiple: true }, id: { type: 'string' },
    source: { type: 'string' }, doc: { type: 'string' }, quote: { type: 'string' }, basis: { type: 'string', multiple: true },
    confidence: { type: 'string' }, all: { type: 'boolean' },
  } });
  const backend = new SqliteMemoryBackend(memoryDbPath());
  const memory = new Memory(backend);
  try {
    if (command === 'add') {
      const source = v.source === 'document' ? { type: 'document' as const, name: v.doc ?? '', quote: v.quote ?? '' } : { type: 'user' as const };
      if (v.source && !['user', 'document'].includes(v.source)) throw new AgentError('--source는 user 또는 document입니다. 실행 결과는 from-run으로 가져오세요.');
      const entry = memory.add({ kind: v.kind as NewMemory['kind'], text: v.text ?? '', tags: v.tag ?? [], source, basis: v.basis ?? [],
        ...(v.id && { id: v.id }), ...(v.confidence && { confidence: v.confidence as 'medium' }) });
      console.log('저장했습니다.'); show(entry);
    } else if (command === 'search' || command === 'list') {
      const hits = memory.search({ ...(v.text && { text: v.text }), tags: v.tag ?? [], ...(v.kind && { kind: v.kind as 'fact' }), includeInactive: !!v.all, limit: 50 });
      if (!hits.length) console.log('찾은 항목이 없습니다.');
      for (const h of hits) show(h.entry);
    } else if (['get', 'confirm', 'retract'].includes(command)) {
      const id = positionals[0];
      if (!id || positionals.length !== 1) throw new AgentError(`사용법: npm.cmd run memory -- ${command} ID`);
      if (command === 'get') { const e = memory.get(id); if (!e) throw new MemoryError('NOT_FOUND', `항목이 없습니다: ${id}`); show(e); }
      else { show(command === 'confirm' ? memory.confirm(id) : memory.retract(id)); console.log(command === 'confirm' ? '확정 사실로 바꿨습니다.' : '철회했습니다. 검색에서 빠집니다(--all로 볼 수 있음).'); }
    } else if (command === 'from-run') {
      const runId = positionals[0];
      if (!runId || positionals.length !== 1) throw new AgentError('사용법: npm.cmd run memory -- from-run 실행ID');
      const runs = new SqliteWorkflowStore(resolve(process.env.AGENT_RUNTIME_DB?.trim() || fileURLToPath(new URL('../../.local/agent-runtime.sqlite', import.meta.url))));
      try {
        const run = runs.get(runId);
        if (!run) throw new AgentError('실행 ID를 찾을 수 없습니다.');
        let added = 0, skipped = 0;
        for (const step of run.steps.filter(s => s.status === 'Completed')) {
          const values = step.outputs ?? (step.output ? { output: step.output } : {});
          for (const [port, value] of Object.entries(values)) {
            const text = typeof value === 'string' ? value : JSON.stringify(value);
            const id = `run-${slug(runId).slice(0, 8)}-${slug(step.id)}-${slug(port)}`.slice(0, 64);
            if (memory.get(id)) { skipped++; continue; }
            if (text.length > 4000) { console.log(`건너뜀 ${step.id}.${port}: 4,000자를 넘습니다 (${text.length}자). 잘라서 저장하지 않습니다.`); skipped++; continue; }
            if (!text.trim()) { skipped++; continue; }
            show(memory.add({ id, kind: 'inference', text, tags: [slug(step.id) || 'step', `run-${slug(runId).slice(0, 8)}`].filter(Boolean),
              source: { type: 'run', runId, stepId: step.id }, confidence: 'medium' }));
            added++;
          }
        }
        console.log(`\n추론 ${added}개를 가져왔습니다. 건너뜀 ${skipped}개. 맞는 내용은 confirm ID로 확정하세요.`);
      } finally { runs.close(); }
    } else throw new AgentError(`알 수 없는 명령입니다: ${command}. --help로 사용법을 보세요.`);
  } finally { backend.close(); }
}
try { main(); } catch (e) {
  console.error(e instanceof AgentError || e instanceof MemoryError ? e.message : `메모리 처리 중 오류가 발생했습니다.${(e as NodeJS.ErrnoException)?.code ? ` (${(e as NodeJS.ErrnoException).code})` : ''}`);
  process.exitCode = 1;
}

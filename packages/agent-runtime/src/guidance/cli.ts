import { isProvided, listGuidance } from 'agent-ai-execution';
import { loadGuidance, guidanceDir } from './load.js';

async function main() {
  const dir = guidanceDir();
  const files = await loadGuidance(dir);
  console.log(`Guidance 폴더: ${dir} (파일 ${files.length}개)\n`);
  // Provided Guidance first: those are the ones users pick. Internal patterns help the generator and cite no Reference.
  const all = listGuidance(), sorted = [...all.filter(isProvided), ...all.filter(p => !isProvided(p))];
  for (const p of sorted) {
    const tags = [isProvided(p) ? 'Provided Guidance' : '내부 패턴', ...(files.some(f => f.id === p.id && f.version === p.version) ? [] : ['내장'])];
    console.log(`■ ${p.id}@${p.version} (${tags.join(', ')})`);
    if (p.reference) console.log(`  Reference: ${p.reference.title} ${p.reference.url}`);
    console.log(`  출처: ${p.source}`);
    for (const a of p.appliesTo ?? []) console.log(`  적용: ${a}`);
    for (const s of p.stages) console.log(`  ${s.kind === 'final_review' ? '검토' : '작업'} ${s.location}: ${s.content}`);
    console.log('');
  }
  console.log('사용: npm.cmd run request -- --request "요청" --pattern <ID>');
}
main().catch(e => { console.error(e instanceof Error ? e.message : 'Guidance를 읽지 못했습니다.'); process.exitCode = 1; });

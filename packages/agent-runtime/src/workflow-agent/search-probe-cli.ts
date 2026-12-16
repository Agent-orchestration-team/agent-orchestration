import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { factchatCredentials, factchatEndpoint } from '../providers/config.js';
import { formatProbe, PROBE_QUESTION, PROBE_VARIANTS, probeModel, runProbe } from './search-probe.js';

const USAGE = `사용법: npm.cmd run probe:search -- [--live --yes] [--only openai,gemini,claude]
  FactChat을 거쳐 공급자 내장 검색이 되는지 확인합니다. 방식마다 짧은 요청 1번(기본 5번)을 보냅니다.
  인자 없이 실행하면 보낼 요청만 보여 주고, --live --yes가 있어야 실제로 보냅니다.
  모델: OPENAI_MODEL / GEMINI_MODEL / CLAUDE_MODEL (없으면 gpt-6.2-sol, gemini-4-neon, claude-haiku-5-5).`;

async function main() {
  const { values: v } = parseArgs({ options: { live: { type: 'boolean' }, yes: { type: 'boolean' }, only: { type: 'string' }, help: { type: 'boolean' } }, strict: true });
  if (v.help) { console.log(USAGE); return; }
  const only = v.only?.split(',').map(s => s.trim()).filter(Boolean);
  if (only?.some(p => !['openai', 'gemini', 'claude'].includes(p))) throw new Error('--only는 openai, gemini, claude 중에서 고르세요.');
  const variants = PROBE_VARIANTS.filter(x => !only || only.includes(x.provider));
  const { key, baseUrl } = factchatCredentials(process.env);
  const endpoint = factchatEndpoint(baseUrl, 'chat/completions');
  console.log(`질문: ${PROBE_QUESTION}\n보낼 곳: ${endpoint}`);
  for (const x of variants) console.log(`  - ${x.label} · 모델 ${probeModel(x.provider, process.env)} · 추가 옵션 ${JSON.stringify(x.extra)}`);
  console.log(`요청 ${variants.length}번. 한 번에 입력 약 100토큰·출력 최대 4,096토큰이라 모델 요금은 몇 센트 이하입니다. 검색이 실제로 돌면 공급자 검색 요금이 1회분씩 더 붙을 수 있습니다.`);
  if (!v.live) { console.log('\n보내지 않았습니다. 실제로 보내려면 --live --yes'); return; }
  if (!v.yes) { console.log('\n실제로 보내려면 --yes를 함께 주세요.'); return; }

  const results = await runProbe(variants, process.env, endpoint, key);
  console.log('\n' + formatProbe(results));
  const dir = fileURLToPath(new URL(`../../.local/search-probe/${new Date().toISOString().replace(/[:.]/g, '-')}`, import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'probe.json'), JSON.stringify({ question: PROBE_QUESTION, results }, null, 2));
  console.log(`\n기록: ${resolve(dir, 'probe.json')}`);
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

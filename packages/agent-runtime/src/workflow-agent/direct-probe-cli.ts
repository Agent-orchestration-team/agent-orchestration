import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PROBE_QUESTION } from './search-probe.js';
import { BASIC_PROMPT, DIRECT_CHECKS, DIRECT_PROVIDERS, directEnv, directModel, formatDirectProbe, hasKey, outputLimit, plannedCost,
  PROBE_MAX_SEARCHES, runDirectProbe, type DirectProvider } from './direct-probe.js';

const USAGE = `사용법: npm.cmd run probe:direct -- [--live --yes] [--only openai,gemini,claude]
  공급자 키로 직접 연결(AI_BACKEND=direct)했을 때 이 런타임의 요청이 동작하는지 확인합니다.
  공급자마다 요청 3번: 기본 응답, 추론 수준 'low', 내장 검색. 키가 없는 공급자는 건너뜁니다.
  인자 없이 실행하면 보낼 요청과 예상 비용만 보여 주고, --live --yes가 있어야 실제로 보냅니다.
  모델: OPENAI_MODEL / GEMINI_MODEL / CLAUDE_MODEL (없으면 gpt-6.2-sol, gemini-4-hydrogen, claude-haiku-5-5).`;

async function main() {
  const { values: v } = parseArgs({ options: { live: { type: 'boolean' }, yes: { type: 'boolean' }, only: { type: 'string' }, help: { type: 'boolean' } }, strict: true });
  if (v.help) { console.log(USAGE); return; }
  const only = v.only?.split(',').map(s => s.trim()).filter(Boolean);
  if (only?.some(p => !DIRECT_PROVIDERS.includes(p as DirectProvider))) throw new Error('--only는 openai, gemini, claude 중에서 고르세요.');
  const env = directEnv(process.env);
  const wanted = DIRECT_PROVIDERS.filter(p => !only || only.includes(p));
  const providers = wanted.filter(p => hasKey(p, env));
  for (const p of wanted) console.log(`  - ${p} · 모델 ${directModel(p, env)} · 키 ${hasKey(p, env) ? '있음' : '없음(건너뜀)'} · 출력 한도 ${DIRECT_CHECKS.map(c => `${c} ${outputLimit(p, c, env)}`).join(', ')}`);
  console.log(`기본·low 질문: ${BASIC_PROMPT}\n검색 질문: ${PROBE_QUESTION}`);
  if (!providers.length) { console.log('\n키가 있는 공급자가 없습니다. .env에 OPENAI_API_KEY / GEMINI_API_KEY / CLAUDE_API_KEY를 넣으세요.'); return; }
  const cost = plannedCost(providers, env);
  console.log(`요청 최대 ${cost.calls}번(키 오류가 나면 그 공급자는 1번으로 끝).`);
  console.log(`모델 요금 상한 약 $${cost.usd.toFixed(2)}: 공식 단가, 요청마다 입력 300토큰·출력은 한도까지 다 쓴다고 가정${cost.unpriced.length ? ` · 단가 미확인 ${cost.unpriced.join(', ')} 제외` : ''}. 보통은 이보다 훨씬 적습니다.`);
  console.log(`검색 요금 별도: Claude 검색 최대 ${PROBE_MAX_SEARCHES}회(1,000회당 $10), Gemini 1,000회당 $14(월 5,000회 무료), OpenAI는 호출당 요금(가격표 확인). 검색 결과가 입력에 붙으면 입력 토큰도 늘 수 있습니다(얼마인지는 모름).`);
  if (!v.live) { console.log('\n보내지 않았습니다. 실제로 보내려면 --live --yes'); return; }
  if (!v.yes) { console.log('\n실제로 보내려면 --yes를 함께 주세요.'); return; }

  const results = await runDirectProbe(providers, env);
  console.log('\n' + formatDirectProbe(results));
  const dir = fileURLToPath(new URL(`../../.local/direct-probe/${new Date().toISOString().replace(/[:.]/g, '-')}`, import.meta.url));
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'probe.json'), JSON.stringify({ basicPrompt: BASIC_PROMPT, searchQuestion: PROBE_QUESTION, results }, null, 2));
  console.log(`\n기록: ${resolve(dir, 'probe.json')}`);
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

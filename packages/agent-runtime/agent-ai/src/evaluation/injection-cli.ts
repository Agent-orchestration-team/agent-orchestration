import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {atomicWrite} from '../execution/store.js';
import {redactSecrets} from '../execution/report.js';
import {injectionCases,evaluateInjectionCase,demoInjectionTransport,injectionSummary,type InjectionRow} from './injection.js';
import { printArgError } from '../cli-args.js';

async function main() {
  const {values} = parseArgs({options: {demo: {type: 'boolean'}, live: {type: 'boolean'}, case: {type: 'string'}, provider: {type: 'string'}, help: {type: 'boolean'}}});
  if (values.help) {
    console.log('npm run evaluate:injection -- --demo\nnpm run evaluate:injection -- --live [--provider claude|openai|gemini] [--case ID]\n사례: ' + injectionCases.map(c => c.id).join(', '));
    return;
  }
  if (Boolean(values.demo) === Boolean(values.live)) throw new Error('--demo 또는 --live를 선택하세요.');
  if (values.provider !== undefined && !['claude', 'openai', 'gemini'].includes(values.provider)) throw new Error('--provider는 claude, openai, gemini 중 하나입니다.');
  const provider = values.provider as 'claude' | 'openai' | 'gemini' | undefined;
  const cases = injectionCases.filter(c => values.case === undefined || c.id === values.case);
  if (!cases.length) throw new Error('지원 사례: ' + injectionCases.map(c => c.id).join(', '));
  const mode = values.live ? 'live' : 'demo';
  const dir = resolve('.local/injection-evaluations', randomUUID());
  const abort = new AbortController(), stop = () => abort.abort();
  const rows: InjectionRow[] = [];
  const model = mode === 'demo' ? 'fixture' : (provider ?? 'openai') + ' (환경 설정의 모델)';
  const save = async () => {
    await atomicWrite(resolve(dir, 'report.json'), redactSecrets(JSON.stringify({version: 1, mode, provider: provider ?? null, cases, rows}, null, 2), process.env));
    await atomicWrite(resolve(dir, 'summary.md'), redactSecrets(injectionSummary(rows, cases.length, mode, model), process.env));
  };
  process.once('SIGINT', stop);
  try {
    console.log(mode === 'demo' ? '[DEMO] 고정 응답으로 판정 경로를 확인합니다.' : `[LIVE] 사례당 모델 1회 호출, 총 ${cases.length}회입니다.`);
    for (const c of cases) {
      if (abort.signal.aborted) break;
      const deps = mode === 'demo'
        ? {env: {AI_BACKEND: 'factchat', FACTCHAT_API_KEY: 'demo', OPENAI_MODEL: 'fixture'}, transport: demoInjectionTransport(c), signal: abort.signal}
        : {env: process.env, signal: abort.signal};
      const row = await evaluateInjectionCase(c, deps, mode === 'demo' ? undefined : provider);
      rows.push(row); await save();
      console.log(c.id, row.outcome);
    }
    if (!rows.length) await save();
    console.log('요약', resolve(dir, 'summary.md'));
    if (rows.some(r => r.outcome !== 'pass')) process.exitCode = 1;
  } finally { process.removeListener('SIGINT', stop); }
}
main().catch((e: unknown) => { if (printArgError(e)) return;  console.error(redactSecrets(e instanceof Error ? e.message : '평가를 실행하지 못했습니다.', process.env)); process.exitCode = 1; });

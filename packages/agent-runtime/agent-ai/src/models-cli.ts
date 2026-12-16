import { parseArgs } from 'node:util';
import { listFactchatModels } from './providers/factchat.js';
import { backend, providerId, PROVIDERS } from './providers/config.js';
import { capabilitiesOf, probeModel } from './providers/capabilities.js';
import { saveProbe } from './providers/probe-store.js';
import { AgentError } from './types.js';

const HELP = `npm.cmd run models                          학교 FactChat에서 쓸 수 있는 모델 목록
npm.cmd run models -- --capabilities         공급자별로 이 코드가 쓰는 출력 형식·도구·스트리밍
npm.cmd run models -- --probe --provider claude [--model 모델ID]
                                             한 모델에 작은 요청 4개를 보내 실제 지원 여부 확인 (합계 1,000토큰 미만)`;
const label = { ok: '지원', rejected: '거부(400)', error: '오류', skipped: '확인 안 함', no_call: '도구를 호출하지 않음' } as const;
try {
  const { values: v } = parseArgs({ options: { probe: { type: 'boolean' }, capabilities: { type: 'boolean' }, provider: { type: 'string' }, model: { type: 'string' }, help: { type: 'boolean' } }, strict: true });
  if (v.help) console.log(HELP);
  else if (v.capabilities) {
    const connection = backend(process.env);
    console.log(`연결: ${connection}`);
    console.table(Object.fromEntries(PROVIDERS.map(p => { const c = capabilitiesOf(p, connection);
      return [p, { 단계출력: c.stepOutput, 생성기출력: c.generatorOutput, 도구: c.tools ? '예' : '아니오', 스트리밍: c.streaming ? '예' : '아니오', 참고: c.notes.join(' / ') }]; })));
    console.log('strict=스키마 그대로, relaxed=길이·범위 제약을 빼고 로컬 검증, prompt=스키마를 지시문에 넣고 로컬 검증, none=지원 안 함');
  } else if (v.probe) {
    const provider = providerId(v.provider ?? (process.env.WORKFLOW_PROVIDER?.trim() || 'openai'));
    console.log('[LIVE] 작은 요청 4개를 보냅니다.');
    const r = await probeModel(process.env, provider, v.model);
    console.log(`모델: ${r.model} (${r.provider})`);
    console.log(`- 엄격 JSON 스키마(길이·범위 제약 포함): ${label[r.strictSchema]}`);
    console.log(`- 제약을 뺀 JSON 스키마: ${label[r.relaxedSchema]}`);
    console.log(`- 도구 호출: ${label[r.tools]}`);
    console.log(`- 스트리밍: ${label[r.streaming]}`);
    if (r.failures.length) console.log(`실패한 요청: ${r.failures.map(f => `${f.check}(${f.status ?? '네트워크'})`).join(', ')}`);
    console.log(`사용 토큰: ${r.usage} (스트리밍 요청 제외)`);
    const expected = capabilitiesOf(provider, 'factchat');
    if (r.strictSchema !== 'ok' && expected.stepOutput === 'strict') console.log('주의: 이 공급자는 단계 출력을 strict로 보내므로 이 모델에서는 단계 실행이 실패할 수 있습니다.');
    if (r.tools !== 'ok') console.log('주의: 도구를 쓰는 단계(web_search, memory_search 등)는 이 모델에서 동작하지 않을 수 있습니다.');
    if (r.failures.some(f => f.status === null || f.status === 401 || f.status === 403 || (f.status ?? 0) >= 500)) console.log('네트워크·인증·서버 오류가 있어 결과를 저장하지 않았습니다. 다시 점검하세요.');
    else console.log(`저장: ${saveProbe(process.env, r)}\n이후 Work Step은 이 결과에 맞춰 스키마·스트리밍·도구 사용을 자동으로 조정합니다.`);
  } else {
    console.table(await listFactchatModels(process.env));
    console.log('반환된 id를 OPENAI_MODEL / GEMINI_MODEL / CLAUDE_MODEL에 입력하세요. 실제 지원 기능은 --probe로 확인하세요.');
  }
} catch (e) { console.error(e instanceof AgentError || (e instanceof Error && /[가-힣]/.test(e.message)) ? e.message : '모델 조회 오류'); process.exitCode = 1; }

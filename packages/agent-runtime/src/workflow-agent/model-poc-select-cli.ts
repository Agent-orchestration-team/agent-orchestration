import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { connectedProfiles } from './model-connect.js';
import { COMMANDS, compareSelectModes, formatSelectModes, formatSelectPoc, runSelectPoc } from './model-poc-select.js';
import { referenceProfiles } from './model-profiles-reference.js';
import { applyMeasurements } from './model-poc.js';
import { defaultProfiles, parsePriority, parseProfiles } from './model-select.js';

const USAGE = `사용법: npm.cmd run poc:select -- [--profiles reference(기본, 18종 전체)|env|파일.json] [--models a,b] [--measurements report.json] [--mode 성능중심|혼합형|비용중심] [--json]
  대표 명령 ${COMMANDS.length}개(웹 비교 보고서, 회의록 정리, 코드 작성, 논문 조사, 메일 초안 등)마다 단계별로 어떤 모델이 골라지는지 보여 주고,
  능력 분류·필요 수준·도구·비용이 맞는지와 "모델 하나로 전부 처리"와의 차이를 요약합니다. 모델을 호출하지 않습니다(비용 없음).
  후보는 기본으로 참고 프로필 전체(18종)입니다. .env의 MODEL_CANDIDATES로 보려면 --profiles env. 실제 요청 문장으로 보려면: npm.cmd run request -- --request "…" --plan-only --recommend-models`;
const { values: v } = parseArgs({ options: { profiles: { type: 'string' }, models: { type: 'string' }, measurements: { type: 'string' }, priority: { type: 'string' }, mode: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } }, strict: true });
if (v.help) console.log(USAGE);
else {
  let profiles = !v.profiles || v.profiles === 'reference' ? referenceProfiles()   // PoC는 기본으로 참고 프로필 전체(18종)
    : v.profiles === 'env' ? connectedProfiles(process.env)?.profiles ?? defaultProfiles(process.env) : parseProfiles(JSON.parse(readFileSync(v.profiles, 'utf8')));
  if (v.models) { const want = v.models.split(',').map(x => x.trim()); profiles = profiles.filter(p => want.includes(p.model)); if (!profiles.length) { console.error('후보에 없는 모델입니다.'); process.exit(1); } }
  if (v.measurements) profiles = applyMeasurements(profiles, JSON.parse(readFileSync(v.measurements, 'utf8')));
  const modeArg = v.mode ?? v.priority, mode = modeArg ? parsePriority(modeArg) : undefined;
  if (modeArg && !mode) { console.error('--mode는 성능중심(performance), 혼합형(balanced), 비용중심(cost) 중 하나입니다.'); process.exit(1); }
  const report = runSelectPoc(profiles, undefined, mode);
  const modes = compareSelectModes(profiles);
  console.log(v.json ? JSON.stringify({ ...report, modes }, null, 2) : formatSelectPoc(report) + (modes ? '\n\n' + formatSelectModes(modes, report.priority ?? 'balanced') : ''));
  if (profiles.length < 2 && !v.json) console.log('\n[참고] 후보가 하나뿐이라 모든 단계가 그 모델입니다. 선택이 갈리는 모습을 보려면 --models 없이 18종 전체로 돌려 보세요.');
}

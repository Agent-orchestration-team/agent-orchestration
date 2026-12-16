import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { assertWorkflowConfig, workflowExecutor } from '../workflow/executors.js';
import { AgentError } from '../types.js';
import { connectedProfiles } from './model-connect.js';
import { estimateCalls, estimatePocUsd, formatPoc, MEASURED_SKILLS, POC_TASKS, runPoc } from './model-poc.js';
import { referenceProfiles } from './model-profiles-reference.js';
import { defaultProfiles, parseProfiles, SKILL_LABEL, type Skill } from './model-select.js';
import { agentTaskRunner, taskWorkflow } from './task-eval.js';

const USAGE = `사용법: npm.cmd run poc:models -- [--live --yes] [--demo] [--models a,b] [--skills coding,writing] [--repeat 1] [--profiles reference(기본, 18종 전체)|env|파일.json] [--out 폴더]
  같은 작은 과제를 후보 모델마다 돌려, 능력별로 "추천한 모델"이 "실측 1등"과 같은지 확인합니다.
  인자 없이 실행하면 모델을 호출하지 않고 후보, 과제 수, 최대 호출 수만 보여 줍니다.
  --live --yes 가 있어야 실제 모델을 호출합니다(호출 수 = 모델 × 과제 × 반복, 보완 1회 포함 최대 2배).
  --demo는 고정 답변으로 출력 형식만 점검합니다(통과율에 의미 없음). 후보는 기본으로 참고 프로필 전체(18종)이고, .env의 MODEL_CANDIDATES로 돌리려면 --profiles env.`;

async function main() {
  const { values: v } = parseArgs({ options: { live: { type: 'boolean' }, yes: { type: 'boolean' }, demo: { type: 'boolean' }, models: { type: 'string' }, skills: { type: 'string' },
    repeat: { type: 'string' }, profiles: { type: 'string' }, out: { type: 'string' }, help: { type: 'boolean' } }, strict: true });
  if (v.help) { console.log(USAGE); return; }
  if (v.live && v.demo) throw new AgentError('--live와 --demo는 함께 쓸 수 없습니다.');
  const repeat = v.repeat === undefined ? 1 : Number(v.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 5) throw new AgentError('--repeat는 1~5 사이 정수입니다.');
  const skills = (v.skills ? v.skills.split(',').map(x => x.trim()) : MEASURED_SKILLS) as Skill[];
  for (const s of skills) if (!POC_TASKS[s]) throw new AgentError(`${s}은(는) 측정하지 않는 능력입니다. 측정 가능: ${MEASURED_SKILLS.join(', ')}`);

  let profiles = !v.profiles || v.profiles === 'reference' ? referenceProfiles()   // PoC는 기본으로 참고 프로필 전체(18종)
    : v.profiles === 'env' ? connectedProfiles(process.env)?.profiles ?? defaultProfiles(process.env) : parseProfiles(JSON.parse(readFileSync(v.profiles, 'utf8')));
  if (v.models) {
    const want = v.models.split(',').map(x => x.trim()).filter(Boolean);
    const missing = want.filter(m => !profiles.some(p => p.model === m));
    if (missing.length) throw new AgentError(`후보에 없는 모델: ${missing.join(', ')}. 후보: ${profiles.map(p => p.model).join(', ')}`);
    profiles = profiles.filter(p => want.includes(p.model));
  }
  const calls = estimateCalls(profiles.length, repeat, skills);
  console.log(`후보 모델 ${profiles.length}개: ${profiles.map(p => `${p.provider}/${p.model}`).join(', ')}`);
  console.log(`측정 능력: ${skills.map(s => `${SKILL_LABEL[s]}(과제 ${POC_TASKS[s]!.length}개)`).join(', ')} · 반복 ${repeat}회`);
  console.log(`최대 모델 호출: ${calls}회 (모델 ${profiles.length} × 과제 ${skills.reduce((n, s) => n + POC_TASKS[s]!.length, 0)} × 반복 ${repeat} × 보완 포함 2)`);
  const spend = estimatePocUsd(profiles, repeat, skills);
  console.log(`최대 예상 비용: 약 $${spend.usd.toFixed(2)} (공식 단가, 호출당 입력 1,500·출력 500 토큰 가정 상한${spend.unpriced.length ? ` · 단가 미확인 ${spend.unpriced.join(', ')} 제외` : ''}. FactChat 요금과 다를 수 있음)`);
  if (profiles.length < 2) console.log('[참고] 모델이 하나뿐이라 모델끼리 비교는 안 되고, 그 모델이 능력별로 얼마나 통과하는지만 보입니다.');
  if (!v.live && !v.demo) { console.log('\n호출하지 않았습니다. 실행하려면 --live --yes (비용 발생) 또는 --demo (형식 점검).'); return; }
  if (v.live && !v.yes) { console.log('\n실제 모델을 호출하려면 --yes를 함께 주세요. 위 호출 수만큼 크레딧이 듭니다.'); return; }
  if (v.live) for (const p of profiles) assertWorkflowConfig(taskWorkflow(POC_TASKS[skills[0]!]![0]!, p.provider, p.model), process.env);

  const executor = workflowExecutor(v.demo ? 'demo' : 'live', v.demo ? {} : { onDelta: () => undefined });
  const report = await runPoc(profiles, p => agentTaskRunner(executor, {}, p.provider, p.model), { repeat, skills });
  console.log('\n' + formatPoc(report));
  const dir = resolve(v.out ?? fileURLToPath(new URL(`../../.local/model-poc/${report.evaluatedAt.replace(/[:.]/g, '-')}`, import.meta.url)));
  mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, 'report.json'), JSON.stringify(report, null, 2));
  console.log(`\n보고서: ${resolve(dir, 'report.json')}`);
  if (v.demo) console.log('(데모 답변이라 통과율에 의미가 없습니다.)');
  process.exitCode = report.skills.some(s => s.verdict === 'worse' || !s.classificationOk) ? 1 : 0;
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

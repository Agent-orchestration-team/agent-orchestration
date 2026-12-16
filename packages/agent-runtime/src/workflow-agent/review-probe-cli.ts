import { parseArgs } from 'node:util';
import { demoModelCaller, modelCallerFor } from './llm-reviewer.js';
import { formatProbe, probeReviewer } from './review-probe.js';

const USAGE = `사용법: npm.cmd run probe:review -- [--repeat 3] [--demo]
  모델 검토(--llm-review)가 지어낸 값을 반려하고 올바른 결과는 통과시키는지 고정된 결과(표 5개, 서술형 3개)로 시험합니다.
  검토 모델 호출이 (결과 수 × 반복 횟수)회 듭니다. REVIEWER_PROVIDER / REVIEWER_MODEL을 지정하면 그 모델을 시험합니다.
  --demo는 API 없이 항상 통과로 답하는 가짜 검토기로 동작만 확인합니다.`;
async function main() {
  const { values } = parseArgs({ options: { repeat: { type: 'string' }, demo: { type: 'boolean' }, help: { type: 'boolean' } }, strict: true });
  if (values.help) { console.log(USAGE); return; }
  const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('--repeat는 1~10 사이 정수여야 합니다.');
  const call = values.demo ? demoModelCaller() : modelCallerFor(process.env);
  console.log(formatProbe(await probeReviewer(call, repeat)));
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });

import type { WorkflowRun } from './records.js';

export function printRun(run: WorkflowRun) {
  console.log(`\n워크플로: ${run.status} / 실행 ID: ${run.runId} / ${run.mode}`);
  if (run.approval) console.log(`승인 기록: ${run.approval.stepId} / ${run.approval.approvedAt}`);
  if (run.status === 'Attention') console.log(`사용자 승인 대기: ${run.steps.find(s => s.status === 'Attention')?.id}. 초안을 확인한 뒤 approve:${run.mode === 'demo' ? 'demo' : 'live'} 명령으로 승인하세요.`);
  if (run.parentRunId) console.log(`원본 실행: ${run.parentRunId}`);
  if (run.rerunFromStepId) console.log(`다시 실행한 시작 단계: ${run.rerunFromStepId}`);
  for (const step of run.steps) {
    console.log(`\n--- ${step.id} (${step.status}) ---`);
    if (step.resolvedExecution) console.log('실행 모드:',step.resolvedExecution);
    console.log(step.output ?? step.error ?? (step.status === 'Attention' ? '사용자 승인 대기' : '실행하지 않음'));
    if (step.errorCode) console.log(`오류 코드: ${step.errorCode}`);
    if (step.toolTrace) console.log(`도구 실행 기록: 모델 ${step.toolTrace.modelTurns}회 / 도구 ${step.toolTrace.tools.length}회\n${JSON.stringify(step.toolTrace.tools, null, 2)}`);
  }
}

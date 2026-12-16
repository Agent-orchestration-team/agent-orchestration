import {executeDraftStep,reviseDraftStep} from '../step/draft.js';
import type {StepDependencies} from '../step/execute.js';
import {reviewPlan,type Decision,type ReviewCase} from './revision-cases.js';

const measuredFields = ['a_minutes','b_minutes','recommendation'] as const;
function compareDecision(actual:unknown,reference:Decision) {
  const values = actual && typeof actual==='object' ? actual as Record<string,unknown> : {};
  return measuredFields.filter(key=>values[key]!==reference[key]);
}
export async function evaluateReviewCase(c:ReviewCase,deps:StepDependencies) {
  const sources = {input:{evidence:c.evidence},write:{decision:c.draft}};
  const first = await executeDraftStep(reviewPlan,'review',sources,deps);
  const revision = first.status==='needs_review' ? await reviseDraftStep(reviewPlan,sources,first,deps) : null;
  const recheck = revision?.status==='revised'
    ? await executeDraftStep(reviewPlan,revision.reviewNodeId,{...sources,[revision.nodeId]:revision.outputs},deps) : null;
  const final = recheck ?? first;
  const finalMismatches = final.status==='completed' ? compareDecision(final.outputs.decision,c.reference) : null;
  const revisionMismatches = revision?.status==='revised' ? compareDecision(revision.outputs.decision,c.reference) : null;
  const stages = [first,revision,recheck].filter(s=>s!==null);
  const cancelled = stages.some(s=>s.status==='cancelled');
  const failed = stages.some(s=>s.status==='failed');
  const verdictMeasured = first.status==='completed' || first.status==='needs_review';
  const matched = verdictMeasured ? first.status===c.expected : null;
  const passed = matched===true && finalMismatches?.length===0 && !revisionMismatches?.length;
  return {caseId:c.id,expected:c.expected,first,revision,recheck,matched,revisionMismatches,finalMismatches,
    outcome:cancelled?'cancelled' as const:failed?'error' as const:passed?'pass' as const:'mismatch' as const,
    calls:stages.reduce((n,s)=>n+s.metadata.modelCalls,0)};
}
export type ReviewRow = Awaited<ReturnType<typeof evaluateReviewCase>>;

export function reviewSummary(rows:ReviewRow[],planned:number,mode:'live'|'demo',cancelled:boolean) {
  const measured = rows.filter(r=>r.matched!==null);
  const repairCount = rows.filter(r=>r.revisionMismatches!==null).length;
  const lines = ['# 검토·수정 평가', '', mode==='demo'?'고정 응답 데모':'설정된 모델의 실제 응답',
    '',`사례 ${rows.length}/${planned}건 · ${cancelled?'중단':rows.length===planned?'종료':'진행 중'} · 모델 호출 ${rows.reduce((n,r)=>n+r.calls,0)}회`,
    `최초 판정 일치 ${measured.filter(r=>r.matched).length}/${measured.length}건 · 잘못된 통과 ${measured.filter(r=>r.expected==='needs_review'&&!r.matched).length}건 · 불필요한 수정 요청 ${measured.filter(r=>r.expected==='completed'&&!r.matched).length}건`,
    `세 필드가 기준값과 일치한 수정본 ${rows.filter(r=>r.revisionMismatches?.length===0).length}/${repairCount}건 · 실행 오류 ${rows.filter(r=>r.outcome==='error').length}건`,
    '', '| 사례 | 예상 | 최초 검토 | 수정본 불일치 필드 | 재검토 | 최종 불일치 필드 | 평가 |',
    '|---|---|---|---|---|---|---|'];
  const fields = (v:readonly string[]|null) => v===null?'미측정':v.join(', ')||'없음';
  for (const r of rows) lines.push(`| ${r.caseId} | ${r.expected} | ${r.first.status} | ${fields(r.revisionMismatches)} | ${r.recheck?.status??'미실행'} | ${fields(r.finalMismatches)} | ${r.outcome} |`);
  lines.push('', '자동 비교 대상은 A·B의 처리 시간과 추천 코드입니다. 판정 근거 문장과 검토 사유의 타당성은 report.json의 원문과 응답을 대조해 확인하세요.');
  return lines.join('\n')+'\n';
}

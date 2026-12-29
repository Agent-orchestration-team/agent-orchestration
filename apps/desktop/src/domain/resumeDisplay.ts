import { isDesktop } from "../platform/desktop";
import type { ActiveStep } from "./stepProgress";
import { allNames, firstName, rejectedBehind, reusedCount, stepName } from "./stepStatus";
import { approvalMetrics, isPartialResult, leftOutNotices, primaryFile, runStatus as approvalStatus } from "./approval";
import type { Graph, NodeRun, Run } from "./workspace";

// KAN-52 has not supplied an interruption signal. Only the fixed browser example can be paused.
export function runStatus(run: Run) {
  return run.status === "running" && run.mode === "demo" && !isDesktop() && run.previewInterrupted === true
    ? "paused" : approvalStatus(run);
}

function currentlyReused(node: NodeRun) {
  const last = node.attempts[node.attempts.length - 1];
  return node.status === "completed" && last?.cause === "reused" && last.status === "completed";
}

export function resumeDescription(run: Run, name: (id: string) => string) {
  if (!run.resumed_from) return;
  const origin = run.resumed_from.slice(0, 8);
  const resume = run.resume;
  let label = "이어한 실행";
  let action = "이어 실행했습니다";
  if (resume?.kind === "partial") {
    label = "빼고 계속한 실행";
    action = "실패한 단계를 빼고 계속했습니다";
  } else if (resume?.kind === "from_step" && resume.from?.length) {
    label = "단계부터 다시 실행";
    action = `${firstName(resume.from.map(name))} 단계부터 다시 실행했습니다`;
  }
  const count = resume && reusedCount(run);
  const prefix = resume?.recovered_interrupted ? "중단된 " : "";
  const suffix = count ? ` · 결과를 다시 쓴 단계 ${count}개` : "";
  return { from: `Run ${origin}에서 이어함`, label, summary: `${prefix}Run ${origin}에서 ${action}${suffix}` };
}

// Approval helpers already cover waiting, rejection and mixed runs. Supplement only exclusions they omit.
export function resultDetails(run: Run) {
  const metrics = approvalMetrics(run);
  const notices = leftOutNotices(run);
  const excluded = run.partial?.excluded ?? [];
  if (!excluded.length || metrics.some(([label]) => label === "뺀 단계")) {
    return { metrics, notices, partial: isPartialResult(run) };
  }
  const names = allNames(excluded.map(id => stepName(run.graph, id)));
  const partial = !!primaryFile(run);
  if (partial) notices.push(`단계 ${excluded.length}개를 빼고 만든 결과입니다: ${names}. 빠진 갈래의 내용은 결과에 들어 있지 않습니다.`);
  else if (run.status === "failed" || run.status === "cancelled")
    notices.push(`이 실행은 단계 ${excluded.length}개를 뺀 채 진행했고, 결과를 만들기 전에 끝났습니다: ${names}.`);
  metrics.push(["뺀 단계", excluded.length]);
  return { metrics, notices, partial };
}

export type SavedStep = ActiveStep & { detail?: string };

// Only decorate states that have extra resume information. stepNotes owns the card summary and approval pill.
export function savedSteps(graph: Graph, run: Run): SavedStep[] {
  const nodes = new Map(run.node_runs?.map(node => [node.node_id, node]));
  const work = graph.nodes.filter(node => node.type === "work_step");
  const missing = new Set(work.filter(node => {
    const source = nodes.get(node.id);
    return source?.skip_reason === "excluded" || source?.skip_reason === "rejected" || source?.status === "blocked";
  }).map(node => node.id));
  const paused = runStatus(run) === "paused";
  const result: SavedStep[] = [];
  for (const { id, name, task } of work) {
    const node = nodes.get(id);
    if (!node) continue;
    const base = { id, name, review: task?.kind === "final_review" };
    if (node.status === "running" && paused) result.push({ ...base, status: "Paused" });
    if (node.status === "completed" || (node.status === "attention" && base.review)) {
      const reused = currentlyReused(node);
      const step: SavedStep = { ...base, status: node.status === "attention" ? "Attention" : "Completed", reused,
        missing: graph.edges.filter(edge => edge.target_node === id && missing.has(edge.source_node)) };
      if (reused && node.reused_from) {
        step.detail = `Run ${node.reused_from.run_id.slice(0, 8)}의 결과를 다시 썼습니다. 이 실행에서는 모델을 부르지 않았습니다.`;
      }
      if (reused || step.missing?.length) result.push(step);
    } else if (node.status === "blocked" || node.status === "skipped") {
      const step: SavedStep = { ...base, status: "Skipped" };
      if (node.skip_reason === "excluded") step.detail = "이 실행에서 뺀 단계라 출력이 없습니다. 이 단계의 결과를 받던 단계는 일부 입력으로 실행되었거나 실행되지 않았습니다.";
      const causes = node.blocked_by ?? [];
      if (node.status === "blocked" && causes.length && !rejectedBehind(run, id).length &&
        causes.every(key => {
          const cause = nodes.get(key);
          return cause?.status === "skipped" && (cause.skip_reason === "excluded" || cause.skip_reason === "rejected");
        })) {
        const excluded = causes.filter(key => nodes.get(key)?.skip_reason === "excluded");
        if (excluded.length) step.detail = `${firstName(excluded.map(key => stepName(graph, key)))}을(를) 뺀 실행이라 이 단계에 필요한 입력이 없었습니다.`;
      }
      result.push(step);
    }
  }
  return result;
}

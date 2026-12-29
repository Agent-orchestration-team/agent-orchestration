import { runStatus } from "./resumeDisplay";
import type { Run } from "./workspace";

export type PastRun = Run & {
  /** Which run of its task this is, counted from the first. Absent when the count cannot be trusted. */
  order?: number;
  /** The same task has a newer run. */
  rerun: boolean;
};
export type TaskRuns = { taskId: string; title: string; runs: PastRun[] };

/**
 * The runs of each task, newest first; the task run last comes first. `runs` is the reply of list_runs (newest first).
 * `complete` is false when some records were not read: then no run is given a number.
 */
export function runsByTask(runs: Run[], complete: boolean): TaskRuns[] {
  const tasks = new Map<string, Run[]>();
  for (const run of runs) tasks.set(run.taskId, [...(tasks.get(run.taskId) ?? []), run]);
  return Array.from(tasks, ([taskId, items]) => {
    const ordered = items.every(run => !Number.isNaN(Date.parse(run.time)));
    return {
      taskId,
      title: items[0].title,
      runs: items.map((run, at) => ({ ...run, order: ordered && complete ? items.length - at : undefined, rerun: ordered && at > 0 })),
    };
  });
}

// What a stopped run asks for, and where a press on its row leads.
const todo: Record<string, { text: string; action: string }> = {
  waiting_approval: { text: "승인을 기다리고 있습니다", action: "승인하러 가기" },
  needs_review: { text: "결과를 사람이 한 번 확인해야 합니다", action: "결과 보기" },
  failed: { text: "끝까지 실행하지 못했습니다", action: "원인 보기" },
  paused: { text: "중간에 멈췄습니다", action: "원인 보기" },
};
/** Only the last run of a task asks for something. A cancelled run was stopped on purpose, a decided one is done. */
export const runTodo = (run: PastRun) => (run.rerun ? undefined : todo[runStatus(run)]);

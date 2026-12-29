import { describe, expect, it } from "vitest";
import { nodeStatuses, reusedCount, stepNotes } from "../src/domain/stepStatus";
import type { Graph, NodeRun, Run } from "../src/domain/workspace";

// Hand-made records for the rules of UI spec 5.1; the Runtime's own records are in approval.test.tsx.
const names: Record<string, string> = { a: "자료 조사", b: "비교", c: "정리", d: "초안" };
const graph: Graph = {
  name: "계획", edges: [],
  nodes: [
    { id: "input", name: "입력", type: "input" },
    ...Object.entries(names).map(([id, name]) => ({ id, name, type: "work_step" as const, task: { kind: "work", purpose: "목적" } })),
    { id: "output", name: "출력", type: "output" },
  ],
};
const node = (node_id: string, status: string, more: Partial<NodeRun> = {}): NodeRun => ({ node_id, status, attempts: [], ...more });
const run = (status: string, ...node_runs: NodeRun[]) => ({ status, node_runs });
const summary = (record: ReturnType<typeof run> & Pick<Run, "approvals">, id: string) => stepNotes(graph, record)[id].summary;

describe("step states of a finished record", () => {
  it("reads every node_runs status, not the saved steps", () => {
    const saved = [{ node_id: "a", attempt: 1, outputs: { r: "x" }, issues: [], verdict: "needs_revision" }];
    const of = (status: string) => nodeStatuses(graph, run("failed", node("a", status)), saved).a;
    expect(["pending", "queued", "running", "completed", "attention", "waiting_approval", "failed", "cancelled", "skipped", "blocked"].map(of)).toEqual(
      ["not_started", "not_started", "running", "completed", "attention", "waiting_approval", "step_failed", "step_cancelled", "skipped", "skipped"]);
  });
  it("shows Output as waiting its turn until the run completes", () => {
    expect(nodeStatuses(graph, run("waiting_approval"), [])).toMatchObject({ input: "completed", output: "not_started" });
    expect(nodeStatuses(graph, run("completed"), [])).toMatchObject({ output: "completed" });
  });
  it("keeps the older rule for a record without node_runs, and for a step node_runs does not have", () => {
    const steps = [{ node_id: "a", attempt: 1, outputs: { r: "x" }, issues: [], verdict: null }];
    expect(nodeStatuses(graph, { status: "failed" }, steps)).toEqual({ input: "completed", a: "completed", b: "pending", c: "pending", d: "pending", output: "pending" });
    expect(nodeStatuses(graph, run("failed", node("b", "failed")), steps)).toMatchObject({ a: "completed", b: "step_failed", c: "pending" });
    expect(stepNotes(graph, { status: "failed" }).b).toEqual({ summary: undefined, pill: undefined });
  });
});

describe("why a step did not run", () => {
  const excluded = node("a", "skipped", { skip_reason: "excluded" }), rejected = node("b", "skipped", { skip_reason: "rejected" });
  const blocked = (...blocked_by: string[]) => node("d", "blocked", { blocked_by });
  it("names the failed step first, whatever else blocked it", () => {
    expect(summary(run("failed", node("a", "failed"), blocked("a")), "d")).toBe("앞 단계 ‘자료 조사’이(가) 실패해서 실행하지 않았습니다.");
    expect(summary(run("failed", excluded, rejected, node("c", "failed"), blocked("a", "b", "c")), "d")).toBe("앞 단계 ‘정리’이(가) 실패해서 실행하지 않았습니다.");
  });
  it("counts only the steps of the same cause", () => {
    expect(summary(run("failed", excluded, node("b", "failed"), node("c", "failed"), blocked("a", "b", "c")), "d")).toBe("앞 단계 ‘비교’ 외 1개이(가) 실패해서 실행하지 않았습니다.");
  });
  it("names left-out and rejected steps, and follows the first of blocked_by when both are there", () => {
    const left = "뺀 단계 ‘자료 조사’의 결과가 없어 실행하지 않았습니다.", refused = "거절한 단계 ‘비교’의 결과가 없어 실행하지 않았습니다.";
    expect(summary(run("completed", excluded, blocked("a")), "d")).toBe(left);
    expect(summary(run("completed", rejected, blocked("b")), "d")).toBe(refused);
    expect(summary(run("completed", excluded, rejected, blocked("a", "b")), "d")).toBe(left);
    expect(summary(run("completed", excluded, rejected, blocked("b", "a")), "d")).toBe(refused);
  });
  it("says what happened to the left-out, rejected and never started steps themselves", () => {
    const never = node("c", "skipped");
    expect(summary(run("completed", excluded), "a")).toBe("앞선 실행에서 실패해, 이 실행에서는 빼고 계속한 단계입니다.");
    expect(summary(run("cancelled", rejected), "b")).toBe("승인을 거절해서 실행하지 않은 단계입니다.");
    expect(summary(run("cancelled", never), "c")).toBe("실행이 멈춰서 실행하지 않았습니다.");
    // Not started, in a run that ended another way: nothing says it was stopped.
    expect(summary(run("failed", never), "c")).toBe("앞 단계가 끝나지 않아 실행하지 않았습니다.");
  });
  it("does not guess when blocked_by explains nothing", () => {
    for (const step of [node("d", "blocked"), blocked(), blocked("zz"), blocked("a", "zz")])
      expect(summary(run("completed", excluded, step), "d")).toBe("앞 단계가 끝나지 않아 실행하지 않았습니다.");
  });
});

it("puts one pill on a step: the decision instead of the plan's approval point", () => {
  const marked: Graph = { ...graph, nodes: graph.nodes.map(item => (item.type === "work_step" ? { ...item, task: { ...item.task, hitl_policy: "before_run" } } : item)) };
  const approved = (node_id: string, decision = "approved") => ({ node_id, decision, decided_at: "2026-12-22T00:05:00.000Z", asked_in: "x" });
  const notes = stepNotes(marked, {
    ...run("cancelled", node("a", "completed"), node("b", "skipped", { skip_reason: "rejected" }), node("c", "skipped"), node("d", "skipped")),
    approvals: [approved("a"), approved("b", "rejected"), approved("c")],
  });
  expect(["a", "b", "c", "d", "input"].map(id => notes[id].pill)).toEqual(["승인함", undefined, "승인함", "승인 후 실행", undefined]);
  expect(notes.c.summary).toBe("실행이 멈춰서 실행하지 않았습니다.");
  expect(stepNotes(marked, run("waiting_approval", node("a", "waiting_approval"))).a).toEqual({ summary: "이 단계를 실행하기 전에 승인을 기다립니다." });
});

it("counts a reused result only when it is the step's last completed attempt", () => {
  const attempt = (cause: string, status = "completed") => ({ sequence: 1, cause, status });
  expect(reusedCount(run("failed",
    node("a", "completed", { attempts: [attempt("reused")] }),
    node("b", "completed", { attempts: [attempt("reused"), attempt("revision")] }),
    node("c", "failed", { attempts: [attempt("reused"), attempt("revision", "failed")] }),
    node("d", "cancelled", { attempts: [attempt("reused", "cancelled")] })))).toBe(1);
  expect(reusedCount({})).toBe(0);
});

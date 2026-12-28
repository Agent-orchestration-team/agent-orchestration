import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { Graph, GraphNode } from "../src/domain/workspace";
import { StepDetail } from "../src/features/Workflow";

const notice = "일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.";
const step = (partial_input?: boolean): GraphNode => ({
  id: "merge", name: "결과 합치기", type: "work_step",
  task: { kind: "work", purpose: "두 갈래를 합친다", instructions: "합친다", ...(partial_input === undefined ? {} : { partial_input }) },
});
const graph = (node: GraphNode): Graph => ({ name: "계획", nodes: [node], edges: [] });

it("shows the partial-input note only for steps marked partial_input", () => {
  const { unmount } = render(<StepDetail graph={graph(step(true))} node={step(true)} />);
  expect(screen.getByText(notice).className).toBe("subtle");
  unmount();
  for (const value of [false, undefined]) {
    const view = render(<StepDetail graph={graph(step(value))} node={step(value)} />);
    expect(screen.queryByText(notice)).toBeNull();
    view.unmount();
  }
});

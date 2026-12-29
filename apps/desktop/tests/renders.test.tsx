import { invoke } from "@tauri-apps/api/core";
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import type { GeneratedPlan, PlanMode } from "../src/domain/plan";
import fixture from "../src/platform/browserDemo.fixture.json";

// Count how often the sidebar and the graph canvas render while someone types.
const renders = vi.hoisted(() => ({ sidebar: 0, canvas: 0 }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
vi.mock("../src/components/Sidebar", async importOriginal => {
  const original = await importOriginal<typeof import("../src/components/Sidebar")>();
  // Calling the component inside the wrapper keeps its hooks here, so every render is counted.
  const Sidebar: typeof original.Sidebar = props => {
    renders.sidebar++;
    return original.Sidebar(props);
  };
  return { ...original, Sidebar };
});
vi.mock("@xyflow/react", async importOriginal => {
  const original = await importOriginal<typeof import("@xyflow/react")>();
  const ReactFlow = ((props: Parameters<typeof original.ReactFlow>[0]) => {
    renders.canvas++;
    return createElement(original.ReactFlow, props);
  }) as typeof original.ReactFlow;
  return { ...original, ReactFlow };
});

const ipc = vi.mocked(invoke);
const initial = useWorkspace.getState();
const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
const notes = { name: "notes", description: "회의록 원문", required: true, type: "text" };
const graph = {
  ...fixture.graph,
  nodes: fixture.graph.nodes.map(node => (node.type === "input" ? { ...node, output_ports: [...node.output_ports, notes] } : node)),
};
const workflow = {
  kind: "workflow", taskId, title: graph.name, mode: "demo", status: "draft", time: "2026-12-15T07:00:00Z",
  request: "회의록을 정리해줘", goal: "회의 결정 사항 정리", graph, markdown: "# 저장된 계획",
};
const plan: GeneratedPlan & { mode: PlanMode } = { kind: "generated", taskId, markdown: "# 계획", inputs: [notes], blockers: [], mode: "demo" };

beforeEach(() => {
  useWorkspace.setState(initial, true);
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async (command: string, args?: unknown) => {
    const request = (args as { request?: { action: string } } | undefined)?.request;
    if (command === "workspace_query" && request?.action === "get_workflow") return { items: [workflow], warnings: [] };
    if (command === "workspace_query") return { items: [], warnings: [] };
    throw "unexpected";
  });
  renders.sidebar = 0;
  renders.canvas = 0;
});

function typeInto(field: HTMLElement, text: string) {
  for (let i = 1; i <= text.length; i++) fireEvent.change(field, { target: { value: text.slice(0, i) } });
}

it("does not re-render the sidebar while the Home request is typed", async () => {
  history.replaceState(null, "", "/");
  render(<App />);
  const request = screen.getByRole("textbox", { name: "업무 요청" });
  const before = renders.sidebar;
  typeInto(request, "회의록을 정리해줘");
  expect((request as HTMLTextAreaElement).value).toBe("회의록을 정리해줘");
  expect(renders.sidebar).toBe(before);
});

it("does not redraw the sidebar or the graph while a workflow input is typed", async () => {
  history.replaceState(null, "", `/workflows/${taskId}`);
  useWorkspace.setState({ plans: { [taskId]: plan } });
  const { act } = await import("react");
  render(<App />);
  await act(async () => { await vi.dynamicImportSettled(); });
  const field = await screen.findByRole("textbox", { name: /회의록 원문/ });
  await screen.findByText(graph.nodes[0].name, { selector: ".graph-step strong" });
  const sidebar = renders.sidebar;
  const canvas = renders.canvas;
  typeInto(field, "결정: 금요일 배포");
  expect((field as HTMLTextAreaElement).value).toBe("결정: 금요일 배포");
  expect(useWorkspace.getState().inputs[taskId]).toEqual({ notes: "결정: 금요일 배포" });
  expect(renders.sidebar).toBe(sidebar);
  expect(renders.canvas).toBe(canvas);
});

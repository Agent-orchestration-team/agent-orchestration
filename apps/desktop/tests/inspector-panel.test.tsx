import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { loadPanelWidth, panelLayout, useInspectorPanel } from "../src/app/inspectorPanel";
import { useWorkspace } from "../src/app/store";
import { InspectorSplit, PanelToggle } from "../src/components/InspectorSplit";
import type { Run } from "../src/domain/workspace";
import fixture from "../src/platform/browserDemo.fixture.json";
import waitingReplies from "./fixtures/approval-waiting-reply.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const initial = useWorkspace.getState();
const key = "agent-workspace:inspector-width";
const saved = () => localStorage.getItem(key);

// The size of the workspace: jsdom has no layout.
let workspace = 1365;
let resized: (() => void)[] = [];
function resize(width: number) {
  workspace = width;
  act(() => resized.forEach(notify => notify()));
}
beforeEach(() => {
  workspace = 1365;
  resized = [];
  localStorage.clear();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => workspace);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: () => void) {}
    observe(target: Element) {
      if (target.classList.contains("workspace-grid")) resized.push(this.notify);
    }
    unobserve() {}
    disconnect() {
      resized = resized.filter(notify => notify !== this.notify);
    }
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const edge = () => screen.getByRole("separator", { name: "패널 폭 조절" });
const now = () => Number(edge().getAttribute("aria-valuenow"));
const pointer = { pointerId: 1, isPrimary: true, button: 0, buttons: 1 };
const press = (name: string) => fireEvent.keyDown(edge(), { key: name });

describe("panelLayout", () => {
  it.each([
    // workspace, chosen, width, max, overlay
    [1365, undefined, 340, 640, false],
    [885, undefined, 300, 445, false],
    [885, 640, 445, 445, false],
    [1080, 640, 640, 640, false],
    [1079, 640, 639, 639, false],
    [1000, undefined, 340, 560, false],
    [999, undefined, 300, 559, false],
    [740, 640, 300, 300, false],
    [739, 640, 420, 420, true],
    [616, undefined, 300, 420, true],
    [400, 640, 320, 320, true],
    [200, 640, 300, 300, true],
    [Infinity, undefined, 340, 640, false],
  ])("fits a workspace of %s with %s chosen", (size, chosen, width, max, overlay) => {
    expect(panelLayout(size, chosen)).toEqual({ overlay, min: 300, max, width });
  });
});

describe("loadPanelWidth", () => {
  it("restores the saved width", () => {
    localStorage.setItem(key, "512");
    expect(loadPanelWidth()).toBe(512);
  });
  it.each(["", "{", "null", "[]", "NaN", "Infinity", "400.5", "400px", "-400", "0", "299", "641"])("uses the first width for unreadable data %j", raw => {
    localStorage.setItem(key, raw);
    expect(loadPanelWidth()).toBeUndefined();
  });
  it("uses the first width when nothing is saved or storage is blocked", () => {
    expect(loadPanelWidth()).toBeUndefined();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    expect(loadPanelWidth()).toBeUndefined();
  });
});

describe("InspectorSplit", () => {
  const drawn = vi.fn();
  let outside: (open: boolean) => void;
  function Canvas() {
    drawn();
    return <div>흐름도</div>;
  }
  function Page() {
    const panel = useInspectorPanel();
    outside = panel.setOpen;
    return (
      <InspectorSplit panel={panel}>
        <section>
          <Canvas />
          {!panel.open && <PanelToggle panel={panel} />}
        </section>
        <div>
          <p>내용</p>
          <PanelToggle panel={panel} />
        </div>
      </InspectorSplit>
    );
  }

  it("draws the canvas at its final size from the start, because it fits the plan only once", () => {
    workspace = 885;
    const widths: string[] = [];
    function Probe() {
      const probe = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => {
        widths.push(probe.current!.closest<HTMLElement>(".workspace-grid")!.style.getPropertyValue("--inspector-width"));
      }, []);
      return <div ref={probe} />;
    }
    function ProbePage() {
      return <InspectorSplit panel={useInspectorPanel()}><Probe /><p>내용</p></InspectorSplit>;
    }
    render(<ProbePage />);
    expect(widths).toEqual(["300px"]);
  });

  it("follows the pointer, saves once at the end and does not redraw the canvas meanwhile", () => {
    render(<Page />);
    expect(now()).toBe(340);
    drawn.mockClear();
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 900 });
    expect(now()).toBe(440);
    expect(edge().closest<HTMLElement>(".workspace-grid")!.style.getPropertyValue("--inspector-width")).toBe("440px");
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 100 });
    expect(now()).toBe(640);
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 950 });
    expect(drawn).not.toHaveBeenCalled();
    expect(saved()).toBeNull();
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 950 });
    fireEvent.lostPointerCapture(edge(), pointer);
    expect(now()).toBe(390);
    expect(saved()).toBe("390");
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 700 });
    expect(now()).toBe(390);
  });

  it.each([
    ["the pointer is cancelled", () => fireEvent.pointerCancel(edge(), pointer)],
    ["the capture is lost", () => fireEvent.lostPointerCapture(edge(), pointer)],
    ["it comes back without a pressed button", () => fireEvent.pointerMove(edge(), { ...pointer, buttons: 0, clientX: 300 })],
  ])("finishes the drag when %s", (_, end) => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 960 });
    end();
    expect(edge()).not.toHaveClass("dragging");
    expect(saved()).toBe("380");
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 800 });
    expect(now()).toBe(380);
  });

  it("ignores other buttons and other pointers", () => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, button: 2, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 900 });
    expect(now()).toBe(340);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, pointerId: 2, clientX: 900 });
    expect(now()).toBe(340);
  });

  it.each([
    ["pointerup", fireEvent.pointerUp],
    ["pointercancel", fireEvent.pointerCancel],
    ["lostpointercapture", fireEvent.lostPointerCapture],
  ])("keeps dragging when another pointer ends with %s", (_, end) => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 930 });
    end(edge(), { ...pointer, pointerId: 2, isPrimary: false, buttons: 0, clientX: 930 });
    expect(edge()).toHaveClass("dragging");
    expect(saved()).toBeNull();
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 880 });
    expect(now()).toBe(460);
    end(edge(), { ...pointer, buttons: 0, clientX: 880 });
    expect(edge()).not.toHaveClass("dragging");
    expect(saved()).toBe("460");
  });

  it("stays with the first pointer when another one is pressed", () => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 930 });
    // A mouse is primary too while a finger is dragging.
    fireEvent.pointerDown(edge(), { ...pointer, pointerId: 2, clientX: 930 });
    fireEvent.pointerMove(edge(), { ...pointer, pointerId: 2, clientX: 700 });
    expect(now()).toBe(410);
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 900 });
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 900 });
    expect(saved()).toBe("440");
  });

  describe.each([
    ["its button", () => fireEvent.click(screen.getByRole("button", { name: "패널 접기" }))],
    ["Enter", () => press("Enter")],
    ["the screen", () => act(() => outside(false))],
    ["dragging very narrow", () => fireEvent.pointerMove(edge(), { ...pointer, clientX: 1400 })],
  ])("folding with %s during a drag", (_, fold) => {
    beforeEach(() => {
      localStorage.setItem(key, "500");
      render(<Page />);
      fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
      fireEvent.pointerMove(edge(), { ...pointer, clientX: 940 });
      expect(now()).toBe(560);
      fold();
      expect(screen.queryByRole("separator")).toBeNull();
      // The released pointer no longer reaches the edge.
      fireEvent.pointerUp(document.body, { ...pointer, buttons: 0, clientX: 940 });
      fireEvent.click(screen.getByRole("button", { name: "패널 펼치기" }));
    });

    it("drops the drag, and another pointer can start a new one", () => {
      expect(edge()).not.toHaveClass("dragging");
      expect(now()).toBe(500);
      expect(saved()).toBe("500");
      fireEvent.pointerDown(edge(), { ...pointer, pointerId: 2, clientX: 1000 });
      fireEvent.pointerMove(edge(), { ...pointer, pointerId: 2, clientX: 980 });
      expect(now()).toBe(520);
      fireEvent.pointerUp(edge(), { ...pointer, pointerId: 2, buttons: 0, clientX: 980 });
      expect(saved()).toBe("520");
    });

    it("saves nothing when the same pointer only passes over", () => {
      fireEvent.pointerMove(edge(), { ...pointer, buttons: 0, clientX: 900 });
      fireEvent.pointerMove(edge(), { ...pointer, clientX: 800 });
      expect(now()).toBe(500);
      expect(saved()).toBe("500");
    });
  });

  it("keeps the width of a drag whose end was missed when the same pointer presses again", () => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 940 });
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 940 });
    expect(saved()).toBe("400");
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 940 });
    expect(now()).toBe(400);
  });

  it.each([
    ["ArrowLeft", () => press("ArrowLeft")],
    ["ArrowRight", () => press("ArrowRight")],
    ["Home", () => press("Home")],
    ["End", () => press("End")],
    ["a double click of another pointer", () => fireEvent.doubleClick(edge())],
  ])("ignores %s during a drag, so the saved width stays the one on the screen", (_, interrupt) => {
    localStorage.setItem(key, "500");
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    interrupt();
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 940 });
    interrupt();
    expect(now()).toBe(560);
    expect(saved()).toBe("500");
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 940 });
    expect(now()).toBe(560);
    expect(saved()).toBe("560");
    interrupt();
    expect(now()).not.toBe(560);
  });

  it("keeps the width when arrow keys are pressed on an edge that is held but not moved", () => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    for (let i = 0; i < 3; i++) press("ArrowLeft");
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 1000 });
    expect(now()).toBe(340);
    expect(saved()).toBeNull();
  });

  it("still folds with Enter during a drag", () => {
    localStorage.setItem(key, "500");
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 940 });
    press("Enter");
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "패널 펼치기" }));
    expect(now()).toBe(500);
    expect(saved()).toBe("500");
  });

  it("goes on when the window changes during a drag and saves the width that was dragged", () => {
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 740 });
    expect(now()).toBe(600);
    resize(885);
    expect(edge()).toHaveClass("dragging");
    expect(now()).toBe(445);
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 740 });
    expect(saved()).toBe("600");
    resize(1365);
    expect(now()).toBe(600);
  });

  it("saves nothing when the screen is left during a drag", () => {
    const view = render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 900 });
    view.unmount();
    expect(saved()).toBeNull();
  });

  it("folds when dragged very narrow and comes back at the width before the drag", () => {
    localStorage.setItem(key, "500");
    render(<Page />);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 1320 });
    expect(now()).toBe(300);
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 1321 });
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.queryByText("내용")).toBeNull();
    expect(saved()).toBe("500");
    expect(screen.getByRole("button", { name: "패널 펼치기" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "패널 펼치기" }));
    expect(now()).toBe(500);
    expect(saved()).toBe("500");
  });

  it("moves with the keyboard and tells assistive technology its value", () => {
    render(<Page />);
    expect(edge()).toHaveAttribute("tabindex", "0");
    expect(edge()).toHaveAttribute("aria-orientation", "vertical");
    expect(edge()).toHaveAttribute("aria-valuemin", "300");
    expect(edge()).toHaveAttribute("aria-valuemax", "640");
    expect(edge()).toHaveAttribute("aria-valuetext", "340px");
    expect(document.getElementById(edge().getAttribute("aria-controls")!)).toHaveClass("inspector");
    press("ArrowLeft");
    expect(now()).toBe(356);
    press("ArrowRight");
    press("ArrowRight");
    expect(now()).toBe(324);
    press("End");
    expect(now()).toBe(640);
    press("Home");
    expect(now()).toBe(300);
    expect(saved()).toBe("300");
    fireEvent.keyDown(edge(), { key: "ArrowLeft", metaKey: true });
    press("Tab");
    expect(now()).toBe(300);
    press("Enter");
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByRole("button", { name: "패널 펼치기" })).toHaveFocus();
    expect(saved()).toBe("300");
  });

  it("forgets the chosen width on a double click", () => {
    localStorage.setItem(key, "500");
    render(<Page />);
    fireEvent.doubleClick(edge());
    expect(now()).toBe(340);
    expect(saved()).toBeNull();
    resize(885);
    expect(now()).toBe(300);
  });

  it("does not save a width that only the window limits", () => {
    localStorage.setItem(key, "600");
    render(<Page />);
    resize(885);
    expect(now()).toBe(445);
    // A click and a key that cannot move the edge are not choices either.
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 500 });
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 500 });
    press("ArrowLeft");
    press("End");
    expect(saved()).toBe("600");
    press("Enter");
    expect(saved()).toBe("600");
    fireEvent.click(screen.getByRole("button", { name: "패널 펼치기" }));
    resize(1365);
    expect(now()).toBe(600);
  });

  it("floats over the canvas only when both do not fit", () => {
    render(<Page />);
    const grid = edge().closest(".workspace-grid")!;
    resize(616);
    expect(grid).toHaveClass("inspector-over");
    expect(edge()).toHaveAttribute("aria-valuemax", "420");
    const foldButton = screen.getByRole("button", { name: "패널 접기" });
    foldButton.focus();
    fireEvent.click(foldButton);
    expect(screen.getByRole("button", { name: "패널 펼치기" })).toHaveFocus();
    expect(grid).not.toHaveClass("inspector-over");
    fireEvent.click(screen.getByRole("button", { name: "패널 펼치기" }));
    expect(screen.getByRole("button", { name: "패널 접기" })).toHaveFocus();
    resize(885);
    expect(grid).not.toHaveClass("inspector-over");
  });

  it("changes between side by side and floating at 740px", () => {
    render(<Page />);
    const grid = edge().closest(".workspace-grid")!;
    resize(740);
    expect(grid).not.toHaveClass("inspector-over");
    expect(now()).toBe(300);
    resize(739);
    expect(grid).toHaveClass("inspector-over");
  });

  it("still moves and folds when the choice cannot be saved", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    render(<Page />);
    press("ArrowLeft");
    expect(now()).toBe(356);
    press("Enter");
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it.each([
    ["a new width", "setItem", () => press("ArrowLeft"), 516],
    ["going back to the first width", "removeItem", () => fireEvent.doubleClick(edge()), 340],
  ] as const)("opens at the last saved width after %s could not be saved", (_, method, change, shown) => {
    localStorage.setItem(key, "500");
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    const first = render(<Page />);
    change();
    expect(now()).toBe(shown);
    first.unmount();
    render(<Page />);
    expect(now()).toBe(500);
  });
});

describe("the Workflow screen", () => {
  const taskId = "11111111-aaaa-4aaa-8aaa-111111111111";
  const workflow = {
    kind: "workflow", taskId, title: fixture.graph.name, mode: "demo", status: "draft", time: "2026-12-15T07:00:00Z",
    request: "회의록을 정리해줘", goal: "회의 결정 사항 정리", graph: fixture.graph, markdown: "# 저장된 계획",
  };
  async function open() {
    history.replaceState(null, "", `/workflows/${taskId}`);
    useWorkspace.setState(initial, true);
    vi.mocked(invoke).mockImplementation(async (_, args) =>
      ({ items: (args as { request: { action: string } }).request.action === "get_workflow" ? [workflow] : [], warnings: [] }));
    const view = render(<App />);
    await act(async () => { await vi.dynamicImportSettled(); });
    await screen.findByRole("button", { name: "편집" });
    return view;
  }

  it("keeps the canvas, the selected step and the layout while the edge moves", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "편집" }));
    fireEvent.click(screen.getByRole("tab", { name: "Step" }));
    const canvas = document.querySelector(".canvas-side .react-flow")!;
    const viewport = canvas.querySelector<HTMLElement>(".react-flow__viewport")!;
    const before = [viewport.style.transform, canvas.querySelector(".graph-step.selected")?.textContent,
      ...Array.from(canvas.querySelectorAll<HTMLElement>(".react-flow__node"), node => node.style.transform)];
    expect(before[1]).toBeTruthy();
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 900 });
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 900 });
    press("ArrowLeft");
    expect(now()).toBe(456);
    expect(document.querySelector(".canvas-side .react-flow")).toBe(canvas);
    expect([viewport.style.transform, canvas.querySelector(".graph-step.selected")?.textContent,
      ...Array.from(canvas.querySelectorAll<HTMLElement>(".react-flow__node"), node => node.style.transform)]).toEqual(before);
  });

  it("remembers the width but not the folding, and finishing an edit opens the panel", async () => {
    const first = await open();
    press("End");
    fireEvent.click(screen.getByRole("button", { name: "패널 접기" }));
    expect(screen.queryByRole("separator")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "편집" }));
    fireEvent.click(screen.getByRole("button", { name: "편집 마치기" }));
    expect(now()).toBe(640);
    fireEvent.click(screen.getByRole("button", { name: "패널 접기" }));
    first.unmount();
    await open();
    expect(now()).toBe(640);
    expect(saved()).toBe("640");
  });
});

describe("the run flow", () => {
  const run = structuredClone((waitingReplies as unknown as { reply: { items: Run[] } }[])[1].reply.items[0]);
  const other = "00000000-0000-4000-8000-000000000086";
  const path = (runId: string) => `/runs/${run.taskId}/${runId}`;
  async function open(submit: () => unknown = () => { throw "failed"; }) {
    history.replaceState(null, "", path(run.runId));
    useWorkspace.setState(initial, true);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "agent_task") return submit();
      const { action, runId } = (args as { request: { action: string; runId?: string } }).request;
      return { items: action === "get_run" ? [{ ...run, runId }] : [], warnings: [] };
    });
    const view = render(<App />);
    await act(async () => { await vi.dynamicImportSettled(); });
    fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
    return view;
  }
  const request = () => screen.queryByRole("heading", { name: /실행하기 전에 승인이 필요합니다/ });
  const button = (name: string | RegExp) => screen.getByRole("button", { name });

  it("shares the width with the Workflow screen and opens again after folding", async () => {
    localStorage.setItem(key, "500");
    const first = await open();
    expect(now()).toBe(500);
    fireEvent.pointerDown(edge(), { ...pointer, clientX: 1000 });
    fireEvent.pointerMove(edge(), { ...pointer, clientX: 940 });
    fireEvent.pointerUp(edge(), { ...pointer, buttons: 0, clientX: 940 });
    expect(saved()).toBe("560");
    button("패널 접기").focus();
    fireEvent.click(button("패널 접기"));
    expect(screen.queryByRole("separator")).toBeNull();
    expect(button("패널 펼치기")).toHaveFocus();
    expect(button("패널 펼치기").closest(".canvas-toolbar")).not.toBeNull();
    first.unmount();
    await open();
    expect(now()).toBe(560);
  });

  it("keeps the canvas and the selected step while the edge moves and the panel folds", async () => {
    await open();
    const card = document.querySelector<HTMLElement>(".graph-step")!;
    act(() => useWorkspace.getState().select(run.graph!.nodes[0].id));
    const canvas = document.querySelector(".canvas-side .react-flow")!;
    const transform = canvas.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
    press("ArrowLeft");
    fireEvent.click(button("패널 접기"));
    expect(document.querySelector(".canvas-side .react-flow")).toBe(canvas);
    expect(card.isConnected).toBe(true);
    expect(canvas.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform).toBe(transform);
    expect(useWorkspace.getState().selected).toBe(run.graph!.nodes[0].id);
    // Choosing a step does not open what the person folded, like the Workflow screen.
    act(() => useWorkspace.getState().select(run.graph!.nodes[1].id));
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("opens a folded panel to show the approval request asked for on the result screen", async () => {
    await open();
    fireEvent.click(button("패널 접기"));
    fireEvent.click(button(/결과 보기/));
    fireEvent.click(screen.getAllByRole("button", { name: /승인 요청 보기$/ })[0]);
    expect(request()).not.toBeNull();
    await waitFor(() => expect(request()).toHaveFocus());
  });

  it("opens the panel folded while waiting when the decision could not be submitted", async () => {
    await open();
    fireEvent.click(screen.getAllByRole("button", { name: /승인 요청 보기$/ })[0]);
    fireEvent.click(screen.getByRole("radio", { name: "승인" }));
    fireEvent.click(button(/^승인 제출/));
    fireEvent.click(button("패널 접기"));
    expect(await screen.findByRole("alert")).toHaveTextContent("결정 처리 결과를 확인하지 못했습니다.");
    expect(button("패널 접기")).toBeVisible();
  });

  it("keeps the chosen tab and decision while the panel is folded", async () => {
    await open();
    const refold = () => {
      fireEvent.click(button("패널 접기"));
      expect(document.querySelector(".inspector")).toBeNull();
      fireEvent.click(button("패널 펼치기"));
    };
    fireEvent.click(screen.getByRole("tab", { name: /^Artifacts \d/ }));
    refold();
    expect(screen.getByRole("tab", { name: /^Artifacts \d/ })).toHaveClass("active");
    expect(screen.queryByRole("heading", { name: "실행 활동" })).toBeNull();
    // The list of waiting steps is only in Activity (spec 2.3, D38).
    fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
    fireEvent.click(screen.getAllByRole("button", { name: /승인 요청 보기$/ })[0]);
    fireEvent.click(screen.getByRole("radio", { name: "승인" }));
    refold();
    expect(request()).not.toBeNull();
    expect(screen.getByRole("radio", { name: "승인" })).toBeChecked();
    expect(button("승인 제출 · 1개")).toBeEnabled();
  });

  /** Submits an approval that stays unanswered until the returned function is called. */
  async function submitAndWait() {
    let answer!: (value: unknown) => void;
    await open(() => new Promise(resolve => { answer = resolve; }));
    fireEvent.click(screen.getAllByRole("button", { name: /승인 요청 보기$/ })[0]);
    fireEvent.click(screen.getByRole("radio", { name: "승인" }));
    fireEvent.click(button("승인 제출 · 1개"));
    return (value: unknown) => act(async () => answer(value));
  }

  it("goes to the result of the new run when the decision is accepted while the panel is folded", async () => {
    const answer = await submitAndWait();
    fireEvent.click(button("패널 접기"));
    await answer({
      taskId: run.taskId, runId: other, mode: run.mode, status: "waiting_approval", markdown: "", issues: [], artifacts: [],
      recordPath: `desktop-tasks/${run.taskId}/runs/${other}/execution.json`,
    });
    expect(location.pathname).toBe(path(other));
    // The result, not the flow with a panel that opened by itself.
    const flow = await screen.findByRole("button", { name: "실행 흐름 보기" });
    expect(document.querySelector(".inspector")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // Folding belonged to the run before; the new one starts with its panel open and no decision.
    fireEvent.click(flow);
    expect(button("패널 접기")).toBeVisible();
    expect(request()).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /승인 요청 보기$/ })[0]);
    expect(screen.getByRole("radio", { name: "미선택" })).toBeChecked();
  });

  it("leaves the panel of the run on the screen alone when the decision of another run fails late", async () => {
    const answer = await submitAndWait();
    act(() => useWorkspace.getState().navigate({ screen: "run", taskId: run.taskId, runId: other }));
    fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
    fireEvent.click(button("패널 접기"));
    await answer({ status: "failed", error: "RUNTIME_ERROR", message: "failed" });
    const failure = /결정 처리 결과를 확인하지 못했습니다/;
    expect(screen.getByText(failure).closest(".toast")).not.toBeNull();
    expect(location.pathname).toBe(path(other));
    expect(document.querySelector(".inspector")).toBeNull();
    fireEvent.click(button("패널 펼치기"));
    expect(document.querySelector(".inspector")).not.toHaveTextContent(failure);
  });
});

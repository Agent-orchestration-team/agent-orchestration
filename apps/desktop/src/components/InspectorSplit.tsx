import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { PanelRight } from "lucide-react";
import { panelLayout, type InspectorPanel } from "../app/inspectorPanel";

const keyStep = 16;
/** Dragging the panel narrower than this folds it. */
const foldWidth = 180;

/**
 * The canvas and the right panel with a movable edge between them. The width being dragged stays
 * in here, so the canvas and the panel content are not drawn again on every pointer move.
 * Put one PanelToggle in the panel while it is open and one in the canvas while it is folded.
 */
export function InspectorSplit({ panel, children: [canvas, content] }: { panel: InspectorPanel; children: [canvas: ReactNode, content: ReactNode] }) {
  const id = useId();
  const grid = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; from: number; width: number }>(undefined);
  const [dragged, setDragged] = useState<number>();
  const [measured, setWorkspace] = useState<number>();
  const workspace = measured ?? Infinity;
  useLayoutEffect(() => {
    const element = grid.current!;
    // Zero means not laid out yet.
    const measure = () => setWorkspace(element.clientWidth || Infinity);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const wasOpen = useRef(panel.open);
  useLayoutEffect(() => {
    if (wasOpen.current === panel.open) return;
    wasOpen.current = panel.open;
    // What had the focus went away with the panel or the button; go on from the button that undoes it.
    if (document.activeElement === document.body) grid.current!.querySelector<HTMLElement>("[data-panel-toggle]")?.focus();
  }, [panel.open]);
  const { overlay, min, max, width } = panelLayout(workspace, dragged ?? panel.width);

  const drop = useCallback(() => {
    drag.current = undefined;
    setDragged(undefined);
  }, []);
  // However the panel folds, its edge goes away without hearing how the pointer ended. This drops
  // the drag, unsaved, whenever the edge leaves the screen.
  const edge = useCallback(() => drop, [drop]);
  function fold() {
    // Not left to the edge: the pointer may be released before React takes the edge away.
    drop();
    panel.setOpen(false);
  }
  function finish() {
    const done = drag.current;
    if (!done) return;
    drop();
    // A click without a move keeps the chosen width, also while the window limits it.
    if (done.width !== done.from) panel.setWidth(done.width);
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    // Another finger leaving the edge does not end this drag.
    if (event.pointerId === drag.current?.pointer) finish();
  }
  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    // A finger and a mouse are both primary, so the first one to press keeps the drag.
    if (drag.current && drag.current.pointer !== event.pointerId) return;
    // The same pointer pressed again: the end of its last drag was missed.
    finish();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    drag.current = { pointer: event.pointerId, x: event.clientX, from: width, width };
    setDragged(width);
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    // The button was released where the app could not see it.
    if (!event.buttons) return finish();
    const next = Math.round(current.from + current.x - event.clientX);
    if (next < foldWidth) return fold();
    current.width = panelLayout(workspace, next).width;
    setDragged(current.width);
  }
  function press(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const next = { ArrowLeft: width + keyStep, ArrowRight: width - keyStep, Home: min, End: max }[event.key];
    if (next === undefined && event.key !== "Enter") return;
    event.preventDefault();
    if (next === undefined) return fold();
    // The pointer has the edge: saving another width now would differ from the one on the screen.
    if (drag.current) return;
    const limited = panelLayout(workspace, next).width;
    if (limited !== width) panel.setWidth(limited);
  }
  return (
    <div
      ref={grid}
      className={`workspace-grid ${panel.open ? (overlay ? "inspector-over" : "") : "inspector-hidden"}`}
      style={{ "--inspector-width": `${width}px` } as CSSProperties}
    >
      {/* Measured before anything is drawn: the canvas fits the plan to the size it first gets. */}
      {measured !== undefined && canvas}
      {measured !== undefined && panel.open && (
        <aside className="inspector" id={id}>
          <div
            ref={edge}
            className={`inspector-edge ${dragged === undefined ? "" : "dragging"}`}
            role="separator"
            tabIndex={0}
            aria-label="패널 폭 조절"
            aria-orientation="vertical"
            aria-controls={id}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={width}
            aria-valuetext={`${width}px`}
            title="끌어서 폭 조절 · 두 번 누르면 처음 폭"
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            // Keeps the drag from selecting text; the edge took the focus itself.
            onMouseDown={event => event.preventDefault()}
            onDoubleClick={() => { if (!drag.current) panel.setWidth(undefined); }}
            onKeyDown={press}
          >
            <span aria-hidden="true">{width}px</span>
          </div>
          {content}
        </aside>
      )}
    </div>
  );
}

export function PanelToggle({ panel }: { panel: InspectorPanel }) {
  const label = panel.open ? "패널 접기" : "패널 펼치기";
  return (
    <button className="icon-button panel-toggle" data-panel-toggle aria-label={label} title={label} onClick={() => panel.setOpen(!panel.open)}>
      <PanelRight size={15} />
    </button>
  );
}

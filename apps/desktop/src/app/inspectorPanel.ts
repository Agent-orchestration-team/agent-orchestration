import { useState } from "react";

const key = "agent-workspace:inspector-width";
const minWidth = 300;
const maxWidth = 640;
const canvasWidth = 440;
/** The spec counts the app body with its 1px borders; the workspace is what is inside them. */
const bodyBorders = 2;

/**
 * The widths that fit a workspace of this size. The chosen width is only limited here,
 * never rewritten, so it comes back when the window grows again (docs/design/ui-spec.md 2.3).
 */
export function panelLayout(workspace: number, chosen?: number) {
  const body = workspace + bodyBorders;
  // No room for both side by side: the panel floats over the canvas and leaves part of it visible.
  const overlay = body < 722;
  const room = overlay ? Math.min(420, body - 80) : Math.min(maxWidth, workspace - canvasWidth);
  const max = Math.max(minWidth, Math.floor(room));
  const width = Math.min(max, Math.max(minWidth, chosen ?? (body < 1000 ? 300 : 340)));
  return { overlay, min: minWidth, max, width };
}

/** The chosen width, or undefined when none is saved or it cannot be read. */
export function loadPanelWidth() {
  try {
    const width = Number(localStorage.getItem(key));
    if (Number.isInteger(width) && width >= minWidth && width <= maxWidth) return width;
  } catch {
    // Storage is blocked: use the first width.
  }
}

function savePanelWidth(width?: number) {
  try {
    if (width === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(width));
  } catch {
    // Remembering the width is optional.
  }
}

export type InspectorPanel = ReturnType<typeof useInspectorPanel>;

/** The right panel of a screen. Every screen shares the width; folding lasts only while the screen is open. */
export function useInspectorPanel() {
  // No width means the person never chose one, so the first width applies.
  const [width, setWidth] = useState(loadPanelWidth);
  const [open, setOpen] = useState(true);
  return {
    width,
    open,
    setOpen,
    setWidth(next?: number) {
      setWidth(next);
      savePanelWidth(next);
    },
  };
}

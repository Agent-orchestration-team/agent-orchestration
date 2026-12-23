import { useLayoutEffect, useRef, useState } from "react";
import { deleteDraft, loadDraft, saveDraft, type GraphDraft, type SaveState } from "./graphDraftStorage";
import type { Workflow } from "../domain/workspace";

const limit = 50;
type InputEdit = { id: symbol; previous: string; value: string };
type InputGroup = { id: symbol; original: string; draft: GraphDraft; past: GraphDraft[]; future: GraphDraft[] };

// WorkflowPage is keyed by taskId. Only the current snapshot survives a remount.
export function useGraphHistory(taskId: string, workflow?: Workflow) {
  const [draft, setDraft] = useState<GraphDraft>();
  const [past, setPast] = useState<GraphDraft[]>([]);
  const [future, setFuture] = useState<GraphDraft[]>([]);
  const [state, setState] = useState<SaveState>({ status: "idle" });
  const restored = useRef(false);
  const pending = useRef<GraphDraft | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const group = useRef<InputGroup | undefined>(undefined);

  useLayoutEffect(() => {
    if (restored.current || !workflow?.graph || workflow.status !== "draft") return;
    restored.current = true;
    const saved = loadDraft(workflow);
    setDraft(saved.draft);
    setState(saved.state);
  }, [workflow]);

  function flush() {
    clearTimeout(timer.current);
    if (!pending.current) return;
    const result = saveDraft(taskId, pending.current);
    if (result.status === "saved") pending.current = undefined;
    setState(result);
  }

  useLayoutEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [taskId]);

  function apply(next: GraphDraft) {
    setDraft(next);
    pending.current = next;
    setState({ status: "pending" });
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 500);
  }

  function commit(next: GraphDraft, edit?: InputEdit) {
    if (!draft) return;
    const active = group.current;
    if (!edit || edit.id !== active?.id) {
      group.current = edit && { id: edit.id, original: edit.previous, draft, past, future };
      setPast([...past.slice(1 - limit), draft]);
      setFuture([]);
    } else if (edit.value === active.original) {
      // IME cancellation or native text undo can restore the entire input session.
      group.current = undefined;
      setPast(active.past);
      setFuture(active.future);
      apply(active.draft);
      return;
    }
    apply(next);
  }

  function undo() {
    if (!draft || !past.length) return;
    group.current = undefined;
    setPast(past.slice(0, -1));
    setFuture([...future, draft]);
    apply(past[past.length - 1]);
  }

  function redo() {
    if (!draft || !future.length) return;
    group.current = undefined;
    setFuture(future.slice(0, -1));
    setPast([...past, draft]);
    apply(future[future.length - 1]);
  }

  function discard() {
    group.current = undefined;
    clearTimeout(timer.current);
    pending.current = undefined;
    try {
      deleteDraft(taskId);
    } catch {
      setState({ status: "deleteFailed" });
      return false;
    }
    setState({ status: "idle" });
    setDraft(undefined);
    setPast([]);
    setFuture([]);
    return true;
  }

  return { draft, setDraft, commit, undo, redo, canUndo: !!past.length, canRedo: !!future.length, discard, state, flush };
}

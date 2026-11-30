import { createContext, useContext, useState } from "react";
import type { WorkspaceRoute } from "../pages/workspaceDemo";

export type Activity = { id: string; owner: "chat" | "agent"; title: string; status: string;
  pending: boolean; anchor: string; saved?: WorkspaceRoute };
export type Owner = Activity["owner"];
export const ActivityContext = createContext<(activity: Activity) => void>(() => {});
export const SessionContext = createContext<Map<string, unknown> | null>(null);

export function useSessionValue<T>(key: string, initial: T) {
  const session = useContext(SessionContext);
  const [value, set] = useState<T>(() => session?.has(key) ? session.get(key) as T : initial);
  function update(next: T) {
    session?.set(key, next);
    set(next);
  }
  return [value, update] as const;
}

export function focusTarget(id: string) {
  requestAnimationFrame(() => {
    const target = document.getElementById(id);
    if (target && !target.closest("[hidden]")) {
      target.focus();
      target.scrollIntoView?.({ block: "nearest" });
    }
  });
}

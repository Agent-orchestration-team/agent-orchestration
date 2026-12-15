import { invoke } from "@tauri-apps/api/core";

export type PlanMode = "demo" | "live";

export function requestPlan<T = unknown>(request: string, mode: PlanMode) {
  return invoke<T>("agent_task", { payload: { action: "plan", request, mode } });
}

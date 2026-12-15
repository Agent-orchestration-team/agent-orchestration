import { invoke } from "@tauri-apps/api/core";

export function requestRun<T = unknown>(taskId: string, inputs: Record<string, string>) {
  return invoke<T>("agent_task", { payload: { action: "run", taskId, inputs } });
}

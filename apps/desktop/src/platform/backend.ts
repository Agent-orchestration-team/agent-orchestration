import { invoke } from "@tauri-apps/api/core";
import type { PlanMode } from "../domain/plan";
import type { Query } from "../domain/workspace";
import type { UserInputRequest } from "../domain/userInputRequest";
import { isDesktop } from "./desktop";
import { browserDemo } from "./browserDemo";
import type { StepProgress } from "../domain/stepProgress";

/**
 * The three Rust commands the desktop app exposes. In a plain browser the same calls
 * are answered by an in-memory preview so screens can be reviewed without the Runtime.
 */
export const backend = {
  plan(request: string, mode: PlanMode): Promise<unknown> {
    return isDesktop()
      ? invoke("agent_task", { payload: { action: "plan", request, mode } })
      : browserDemo.plan(request, mode);
  },
  run(taskId: string, inputs: Record<string, string>, publish: (value: StepProgress) => void): Promise<unknown> {
    return isDesktop()
      ? invoke("agent_task", { payload: { action: "run", taskId, inputs } })
      : browserDemo.run(taskId, inputs, publish);
  },
  query(request: Query): Promise<unknown> {
    return isDesktop() ? invoke("workspace_query", { request }) : browserDemo.query(request);
  },
  receive(request: UserInputRequest): Promise<unknown> {
    return isDesktop() ? invoke("receive_user_input", { request }) : browserDemo.receive(request);
  },
};

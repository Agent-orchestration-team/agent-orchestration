import type { PlanMode } from "../agent-task/requestPlan";

export type WorkflowReply =
  | { kind: "generating" }
  | { kind: "generated" | "needs_clarification"; taskId: string; markdown: string }
  | { kind: "failed"; message: string; taskId?: string };

const invalid = "Workflow 계획 응답 형식이 올바르지 않습니다.";
const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const knownErrors = new Set([
  "CONFIG_MISSING", "CONFIG_INVALID", "CONFIG_UNSUPPORTED", "NETWORK_ERROR", "API_TIMEOUT",
  "GENERATION_TIMEOUT", "RUNTIME_TIMEOUT", "MODEL_REFUSAL", "INCOMPLETE_RESPONSE",
  "SAVE_ERROR", "VALIDATION_FAILED", "RESPONSE_TOO_LARGE", "CONTEXT_LIMIT", "CANCELLED",
  "GENERATION_ERROR", "API_RESPONSE_INVALID", "EMPTY_RESPONSE", "RUNTIME_ERROR",
]);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validatePlan(value: unknown, mode: PlanMode): WorkflowReply {
  const bad = { kind: "failed", message: invalid } as const;
  if (!object(value) || "runId" in value || "requestId" in value || (value.mode !== undefined && value.mode !== mode)) return bad;
  const id = value.taskId;
  if (id !== undefined && (typeof id !== "string" || !taskIdPattern.test(id))) return bad;
  if (value.status === "failed") {
    if (typeof value.error !== "string" || !value.error.trim()) return bad;
    const code = knownErrors.has(value.error) || /^HTTP_[1-5]\d\d$/.test(value.error) ? value.error : undefined;
    const message = code?.includes("TIMEOUT") ? "Workflow 생성 시간이 초과되었습니다."
      : "계획을 생성하지 못했습니다. Runtime과 Provider 설정을 확인하세요.";
    return { kind: "failed", message: code ? `${message} (${code})` : message, taskId: id };
  }
  if (value.status !== "draft" && value.status !== "needs_clarification") return bad;
  if (value.mode !== mode || !id || typeof value.markdown !== "string" || !value.markdown.trim()
    || value.error != null || !Array.isArray(value.inputs) || !value.inputs.every(item =>
      object(item) && typeof item.name === "string" && typeof item.description === "string"
      && typeof item.required === "boolean")) return bad;
  return { kind: value.status === "draft" ? "generated" : "needs_clarification", taskId: id, markdown: value.markdown };
}

export function bridgeFailure(reason: unknown): WorkflowReply {
  const safe = ["이미 AI 작업이 실행 중입니다.", "Runtime 시간 초과 또는 프로세스 오류",
    "Runtime JSON 응답 오류", "Runtime 응답 형식 오류", "Runtime 응답 크기 초과",
    "Node 24 설치와 AGENT_NODE_PATH를 확인하세요."];
  return { kind: "failed", message: typeof reason === "string" && safe.includes(reason)
    ? reason : "Workflow 통신 오류입니다. 데스크톱 앱과 Runtime 연결을 확인하세요." };
}

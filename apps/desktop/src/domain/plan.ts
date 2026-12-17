export type PlanMode = "demo" | "live";

export type PlanInput = { name: string; description: string; required: boolean; type: string };
export type GeneratedPlan = { kind: "generated"; taskId: string; markdown: string; inputs: PlanInput[]; blockers: string[] };

export type WorkflowReply =
  | { kind: "generating" }
  | GeneratedPlan
  | { kind: "needs_clarification"; taskId: string; markdown: string }
  | { kind: "failed"; message: string; taskId?: string };

const invalid = "Workflow 계획 응답 형식이 올바르지 않습니다.";
export const taskIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const knownErrors = new Set([
  "CONFIG_MISSING", "CONFIG_INVALID", "CONFIG_UNSUPPORTED", "NETWORK_ERROR", "API_TIMEOUT",
  "GENERATION_TIMEOUT", "RUNTIME_TIMEOUT", "MODEL_REFUSAL", "INCOMPLETE_RESPONSE",
  "SAVE_ERROR", "VALIDATION_FAILED", "RESPONSE_TOO_LARGE", "CONTEXT_LIMIT", "CANCELLED",
  "GENERATION_ERROR", "API_RESPONSE_INVALID", "EMPTY_RESPONSE", "RUNTIME_ERROR",
]);

export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validationFailureMessage(codes: unknown) {
  const details: Record<string, string> = {
    INVALID_PREREQUISITE: "입력 선행 조건 참조",
    BOUNDARY_COUNT: "입력·출력 노드 개수",
    INVALID_REFERENCE: "단계 또는 포트 연결",
    UNEXPECTED_TASK: "작업 노드 유형",
    BOUNDARY_ORDER: "입력에서 출력까지의 연결",
    UNREACHABLE_NODE: "입력에서 이어지지 않는 단계",
    MISSING_FINAL_REVIEW: "최종 검토 단계",
    NOT_REVIEWED: "최종 검토로 이어지지 않는 단계",
    REVIEW_NOT_LAST: "최종 검토 뒤의 연결(출력으로만 이어져야 함)",
    REVIEW_RESULT_MISSING: "최종 검토가 받지 않은 작업 결과",
    PARTIAL_INPUT_NOT_FAN_IN: "일부 입력 허용 표시(앞 작업이 둘 이상인 단계에만 가능)",
    SCHEMA_INVALID: "응답 자료 구조",
    INTENT_CHANGED_DURING_REPAIR: "보정 중 요청 조건 변경",
  };
  const labels = Array.isArray(codes) ? Object.entries(details)
    .filter(([code]) => codes.includes(code)).map(([, label]) => label) : [];
  return labels.length ? `생성된 계획이 검증을 통과하지 못했습니다. 확인 항목: ${labels.join(", ")}.`
    : "생성된 계획이 구조 또는 정책 검증을 통과하지 못했습니다.";
}

export function validatePlan(value: unknown, mode: PlanMode): WorkflowReply {
  const bad = { kind: "failed", message: invalid } as const;
  if (!object(value) || "runId" in value || "requestId" in value || (value.mode !== undefined && value.mode !== mode)) return bad;
  const id = value.taskId;
  if (id !== undefined && (typeof id !== "string" || !taskIdPattern.test(id))) return bad;
  if (value.status === "failed") {
    if (typeof value.error !== "string" || !value.error.trim()) return bad;
    const code = knownErrors.has(value.error) || /^HTTP_[1-5]\d\d$/.test(value.error) ? value.error : undefined;
    const message = code === "VALIDATION_FAILED" ? validationFailureMessage(value.validationCodes)
      : code?.includes("TIMEOUT") ? "Workflow 생성 시간이 초과되었습니다."
      : "계획을 생성하지 못했습니다. Runtime과 Provider 설정을 확인하세요.";
    return { kind: "failed", message: code ? `${message} (${code})` : message, taskId: id };
  }
  if (value.status !== "draft" && value.status !== "needs_clarification") return bad;
  if (value.mode !== mode || !id || typeof value.markdown !== "string" || !value.markdown.trim()
    || value.error != null || !Array.isArray(value.inputs) || !value.inputs.every(item =>
      object(item) && typeof item.name === "string" && typeof item.description === "string"
      && typeof item.required === "boolean")) return bad;
  if (value.status === "needs_clarification") return { kind: "needs_clarification", taskId: id, markdown: value.markdown };
  const names = new Set<string>();
  const inputs: PlanInput[] = [];
  for (const field of value.inputs) {
    if (!/^[a-z][a-z0-9_-]{0,63}$/.test(field.name) || names.has(field.name)
      || field.name === "user_request" || (field.type !== undefined && typeof field.type !== "string")) return bad;
    names.add(field.name);
    inputs.push({ name: field.name, description: field.description, required: field.required, type: field.type ?? "text" });
  }
  const blockers = value.blockers === undefined ? [] : value.blockers;
  if (!Array.isArray(blockers) || !blockers.every(code => typeof code === "string")) return bad;
  return { kind: "generated", taskId: id, markdown: value.markdown, inputs, blockers };
}

export function bridgeFailure(reason: unknown): { kind: "failed"; message: string } {
  // Messages the Rust agent_task command returns, compared verbatim (src-tauri/src/agent_task.rs).
  const safe = ["이미 AI 작업이 실행 중입니다.", "Runtime 시간 초과 또는 프로세스 오류",
    "Runtime JSON 응답 오류", "Runtime 응답 형식 오류", "Runtime 응답 크기 초과",
    "Node 24 설치와 AGENT_NODE_PATH를 확인하세요.", "앱 데이터 폴더를 만들 수 없습니다.",
    "Runtime 작업 처리 실패", "요청 형식 오류", "입력 자료 크기 초과", "Runtime 입력 오류",
    "Runtime 입력 전달 실패", "Runtime 출력 오류", "Runtime 출력 읽기 실패"];
  if (reason === "DATA_DIR_UNAVAILABLE")
    return { kind: "failed", message: "앱 데이터 폴더를 찾을 수 없습니다. AGENT_WORKSPACE_DATA_DIR 설정을 확인하세요." };
  return { kind: "failed", message: typeof reason === "string" && safe.includes(reason)
    ? reason : "Workflow 통신 오류입니다. 데스크톱 앱과 Runtime 연결을 확인하세요." };
}

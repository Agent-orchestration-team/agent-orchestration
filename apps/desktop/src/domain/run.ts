import type { PlanMode } from "./plan";
import { object, taskIdPattern } from "./plan";

export type Artifact = { name: string; path: string };
export type RunResult = {
  /** waiting_approval (KAN-64): the run stopped before a step that waits for the person's approval. */
  kind: "completed" | "needs_review" | "failed" | "blocked" | "waiting_approval";
  message: string;
  saveFailed?: true;
  runId?: string;
  markdown?: string;
  draft?: string;
  review?: string;
  artifacts?: Artifact[];
  recordPath?: string;
};

const blockedReasons: Record<string, string> = {
  MISSING_INPUT: "필수 자료를 입력해야 합니다.",
  TEXT_PORTS_ONLY: "현재 실행기는 텍스트 자료만 지원합니다.",
  TOOLS_NOT_SUPPORTED: "이 계획에 필요한 도구를 실행할 수 없습니다.",
  HUMAN_ACTION_REQUIRED: "이 계획에는 사람의 작업이 필요합니다.",
  TOOL_CONNECTION_REQUIRED: "이 계획에 필요한 도구 연결이 없습니다.",
  CAPABILITY_REVIEW_REQUIRED: "이 계획에는 지원 여부를 검토해야 하는 작업이 있습니다.",
};
export function blockMessage(code: string) {
  return Object.prototype.hasOwnProperty.call(blockedReasons, code) ? blockedReasons[code] : "현재 실행할 수 없는 조건이 있습니다.";
}
export type InputField = { name: string; description: string; required: boolean; type: string };
export const inputLimit = 20000;

/** The first reason a plan cannot run yet, in the order the person can fix them. */
export function inputProblem(fields: InputField[], blockers: string[], values: Record<string, string>) {
  if (blockers.length) return blockMessage(blockers[0]);
  for (const field of fields) {
    if (field.type !== "text") return "이 계획에는 현재 실행기가 지원하지 않는 자료형이 있습니다.";
    const value = Object.prototype.hasOwnProperty.call(values, field.name) ? values[field.name] : "";
    if (field.required && !value.trim()) return "필수 자료를 입력하면 실행할 수 있습니다.";
    if (value.length > inputLimit) return "각 자료는 20,000자 이내로 입력하세요.";
  }
  return "";
}
export function runErrorMessage(code: string) {
  // KAN-42: the person's cancellation. RUN_TIMEOUT and records before KAN-42 (CANCELLED_OR_TIMEOUT) keep the time-limit message.
  if (code === "CANCELLED") return "취소됨: 실행을 멈췄습니다. 실행 기록을 확인하세요.";
  // KAN-72: the person rejected a step the final review needs, so the run ended without a result.
  if (code === "APPROVAL_REJECTED") return "거절한 단계 없이는 결과를 만들 수 없어 실행을 끝냈습니다.";
  if (code.includes("TIMEOUT")) return "실행 제한 시간이 지났습니다. 실행 기록을 확인하세요.";
  if (/^API_HTTP_[45]\d\d$/.test(code)) return `모델 요청에 실패했습니다. 계정 권한과 한도를 확인하세요. (${code})`;
  if (code === "CONTEXT_LIMIT") return "단계 입력과 작업 지시가 전체 문맥 한도(40,000자)를 초과했습니다.";
  if (code === "SAVE_ERROR") return "실행 기록을 저장할 수 없습니다.";
  if (code === "STRUCTURED_OUTPUT_UNSUPPORTED") return "선택한 모델 연결이 구조화 출력을 지원하지 않습니다. 모델 연결 설정을 확인하세요.";
  if (code.startsWith("MODEL_")) return "모델 연결 설정 또는 모델 응답을 확인하세요.";
  return "저장된 계획과 실행 환경을 확인하세요.";
}
function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}
function savedPath(value: unknown, suffix: string): value is string {
  if (!text(value) || /[\u0000-\u001f]/.test(value)) return false;
  const path = value.replace(/\\/g, "/");
  return !path.includes("://") && !path.split("/").includes("..") && path.endsWith("/" + suffix);
}

export function validateRun(value: unknown, taskId: string, mode: PlanMode): RunResult {
  const bad: RunResult = { kind: "failed", message: "실행 응답 형식 또는 계획 식별자가 일치하지 않습니다." };
  if (!object(value) || "requestId" in value) return bad;
  // The CLI can fail before opening the stored session and allocating a run ID.
  if (value.status === "failed" && !("runId" in value) && !("taskId" in value) && !("mode" in value)
    && typeof value.error === "string" && ["RUNTIME_TIMEOUT", "SAVE_ERROR", "RUNTIME_ERROR"].includes(value.error)) {
    if (value.error === "SAVE_ERROR") return { kind: "failed", message: runErrorMessage(value.error), saveFailed: true };
    return { kind: "failed", message: runErrorMessage(value.error) };
  }
  if (value.taskId !== taskId || value.mode !== mode || typeof value.runId !== "string"
    || !taskIdPattern.test(value.runId) || typeof value.markdown !== "string") return bad;
  const folder = taskId + "/runs/" + value.runId + "/";
  if (!savedPath(value.recordPath, folder + "execution.json") || !Array.isArray(value.issues)
    || !value.issues.every(issue => object(issue) && text(issue.code) && text(issue.node_id) && text(issue.detail))
    || (value.draft != null && !text(value.draft)) || (value.review != null && !text(value.review))) return bad;
  const draft = text(value.draft) ? value.draft : undefined;
  const review = text(value.review) ? value.review : undefined;
  const expected = new Set<string>();
  if (value.markdown.trim()) expected.add("answer.md");
  if (draft) expected.add("draft.md");
  if (review) expected.add("review.md");
  const artifacts: Artifact[] = [];
  if (value.artifacts !== undefined) {
    if (!Array.isArray(value.artifacts)) return bad;
    for (const file of value.artifacts) {
      if (!object(file) || typeof file.name !== "string" || !expected.delete(file.name)
        || !savedPath(file.path, folder + file.name)
        || file.path.replace(/\\/g, "/") !== value.recordPath.replace(/\\/g, "/").replace(/execution\.json$/, file.name)) return bad;
      artifacts.push({name: file.name, path: file.path});
    }
    if (expected.size) return bad;
  }
  const files = { runId: value.runId, recordPath: value.recordPath, artifacts, draft, review };
  if (value.status === "completed" && value.error == null && text(value.markdown) && !draft && !review && !value.issues.length)
    return { ...files, kind: "completed", message: "Workflow 실행 완료", markdown: value.markdown };
  if (value.markdown !== "") return bad;
  if (value.status === "waiting_approval" && value.error == null && !draft && !review && !value.issues.length)
    return { ...files, kind: "waiting_approval", message: "승인을 기다리며 멈췄습니다 · 실행 기록에서 기다리는 단계를 확인하세요." };
  if (value.status === "needs_review" && value.error == null && draft && review)
    return { ...files, kind: "needs_review", message: "검토가 필요합니다. 초안과 검토 의견을 확인하세요." };
  if ((value.status === "failed" || value.status === "cancelled") && text(value.error)) {
    if (value.status === "failed" && value.issues.some(issue => issue.code === value.error) && Object.prototype.hasOwnProperty.call(blockedReasons, value.error))
      return { ...files, kind: "blocked", message: blockMessage(value.error) };
    return { ...files, kind: "failed", message: runErrorMessage(value.error) };
  }
  return bad;
}

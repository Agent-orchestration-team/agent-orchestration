import MarkdownContent from "../../components/markdown/MarkdownContent";
import type { WorkflowReply } from "./workflowReply";
import type { PlanMode } from "../agent-task/requestPlan";

const labels = {
  generating: "Workflow를 생성하고 있습니다…",
  generated: "Workflow 계획 생성 완료",
  needs_clarification: "추가 설명 필요",
  failed: "Workflow 생성 실패",
};

export function WorkflowMessage({ requestId, reply, mode, latest }: { requestId: string; reply: WorkflowReply; mode: PlanMode; latest: boolean }) {
  return <div className="chat-core workflow-message" id={`workflow-${requestId}`}>
    <span className="speaker">{mode === "demo" ? "Workflow Demo · 고정 예시" : "Workflow Live · 실제 AI"}</span>
    <div className="bubble" data-kind={reply.kind}>
      <p role={latest ? "status" : undefined}>{labels[reply.kind]}</p>
      {"markdown" in reply && <details open><summary>계획 전문</summary><MarkdownContent content={reply.markdown} /></details>}
      {reply.kind === "needs_clarification" && <p>답변과 원래 요청을 함께 입력해 새 계획을 요청하세요.</p>}
      {reply.kind === "failed" && <p>{reply.message}</p>}
      {"taskId" in reply && reply.taskId && <small>계획 ID: {reply.taskId}</small>}
    </div>
  </div>;
}

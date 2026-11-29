import { workflows } from "./workspaceDemo";
import { requestPlan, type PlanMode } from "../features/agent-task/requestPlan";
import { bridgeFailure, validatePlan, type WorkflowReply } from "../features/workflow-chat/workflowReply";
import { useRef, useState } from "react";
import { createChatEntry, type ChatEntry } from "../features/user-input/chatEntry";
import type { UserInputRequest } from "../features/user-input/userInputRequest";
import { WorkspaceIcon } from "../layouts/WorkspaceIcon";
import { useTransmission } from "../features/user-input/hooks/useTransmission";
import UserInputRequestForm from "../features/user-input/components/UserInputRequestForm";

import ChatConversation from "../features/user-input/components/ChatConversation";

export default function MainPage({ hidden = false }: { hidden?: boolean }) {
  const { state, send } = useTransmission();

  const [history, setHistory] = useState<ChatEntry[]>([]);
  const entries = state.status === "sending" ? [...history, createChatEntry(state)] : history;

  const [mode, setMode] = useState<"core" | PlanMode>("demo");
  const activePlan = useRef(false);
  const last = history[history.length - 1];
  const sending = state.status === "sending" || last?.workflow?.kind === "generating";

  async function submit(request: UserInputRequest) {
    if (activePlan.current || sending) return;
    if (mode !== "core") {
      activePlan.current = true;
      const turn = { request, mode, createdAt: Date.now(), workflow: { kind: "generating" } } as const;
      setHistory(history => [...history, turn]);
      let workflow: WorkflowReply;
      try {
        workflow = validatePlan(await requestPlan(request.rawText, mode), mode);
      } catch (error) {
        workflow = bridgeFailure(error);
      } finally {
        activePlan.current = false;
      }
      setHistory(history => history.map(entry =>
        entry.request.requestId === request.requestId ? { ...turn, workflow } : entry));
      return;
    }
    void send(request, result => {
      const entry = createChatEntry(result);
      setHistory(previous => [...previous, entry]);
    });
  }

  return (
    <main className={`page ${entries.length ? "chat-page" : "home-page"}`} hidden={hidden}>
      {entries.length === 0 ? <div className="welcome">
        <span className="brand-mark"><WorkspaceIcon name="workspace" /></span>
        <div className="eyebrow">FROM INTENT TO IMPACT</div>
        <h1>어떤 일을 함께 해볼까요?</h1>
        <p>업무 목적을 알려 주세요. 요청 모드를 선택하고 메시지를 전송하세요.</p>
        <div role="status" />
      </div> : <ChatConversation entries={entries} hidden={hidden} />}
      <div className="composer">
        <UserInputRequestForm onRequest={submit} sending={sending} modeControl={
          <select aria-label="요청 모드" value={mode} disabled={sending}
            onChange={event => {
              const next = event.target.value;
              if (next === "core" || next === "demo" || next === "live") setMode(next);
            }}>
            <option value="demo">Workflow Demo · 고정 예시</option>
            <option value="live">Workflow Live · 실제 AI 호출</option>
            <option value="core">Core 수신 확인</option>
          </select>
        } examples={entries.length === 0 ? [workflows[1], workflows[2], workflows[0]] : undefined} />
      </div>
    </main>
  );
}

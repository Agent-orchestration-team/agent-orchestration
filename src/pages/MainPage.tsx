import { ActivityContext } from "../app/workSession";
import type { ComposerActions } from "../features/user-input/components/UserInputForm";
import { requestRun } from "../features/agent-task/requestRun";
import { validateRun, type RunResult } from "../features/workflow-chat/executionReply";
import { WorkflowExecution, emptyForm, inputProblem, type ExecutionForm } from "../features/workflow-chat/WorkflowExecution";
import { desktopWorkspace } from "../features/workspace/query";
import { workflows, type WorkspaceRoute } from "./workspaceDemo";
import { requestPlan, type PlanMode } from "../features/agent-task/requestPlan";
import { bridgeFailure, validatePlan, type WorkflowReply } from "../features/workflow-chat/workflowReply";
import { useContext, useRef, useState, type RefObject } from "react";
import { createChatEntry, type ChatEntry } from "../features/user-input/chatEntry";
import type { UserInputRequest } from "../features/user-input/userInputRequest";
import { WorkspaceIcon } from "../layouts/WorkspaceIcon";
import { useTransmission } from "../features/user-input/hooks/useTransmission";
import UserInputRequestForm from "../features/user-input/components/UserInputRequestForm";

import ChatConversation from "../features/user-input/components/ChatConversation";

export default function MainPage({ hidden = false, navigate, onSaved, composer }: { hidden?: boolean; composer?: RefObject<ComposerActions | null>; navigate?:(route:WorkspaceRoute, origin?: string)=>void; onSaved?:()=>void }) {
  const localComposer = useRef<ComposerActions>(null);
  const actions = composer ?? localComposer;
  const report = useContext(ActivityContext);
  const { state, send } = useTransmission();

  const [history, setHistory] = useState<ChatEntry[]>([]);
  const entries = state.status === "sending" ? [...history, createChatEntry(state)] : history;

  const [mode, setMode] = useState<"core" | PlanMode>("demo");
  const activeRequest = useRef(false);
  const submittedTasks = useRef(new Set<string>());
  const last = history[history.length - 1];
  const sending = state.status === "sending" || last?.workflow?.kind === "generating"
    || history.some(entry => entry.workflow && entry.execution?.attempt && !entry.execution.attempt.result);

  function submit(request: UserInputRequest) {
    if (activeRequest.current || sending) return;
    const id = request.requestId;
    const event = { id, owner: "chat" as const, title: request.rawText, anchor: "turn-" + id };
    if (mode !== "core") {
      activeRequest.current = true;
      const turn = { request, mode, createdAt: Date.now(), workflow: { kind: "generating" } } as const;
      setHistory(history => [...history, turn]);
      report({ ...event, status: "계획 생성 중", pending: true });
      async function generate() {
        let workflow: WorkflowReply;
        try {
          workflow = validatePlan(await requestPlan(request.rawText, turn.mode), turn.mode);
        } catch (error) {
          workflow = bridgeFailure(error);
        } finally {
          activeRequest.current = false;
          onSaved?.();
        }
        setHistory(history => history.map(entry => entry.request.requestId === id ? { ...turn, workflow } : entry));
        report({ ...event, pending: false, status: workflow.kind === "generated" ? "계획 생성 완료"
          : workflow.kind === "needs_clarification" ? "추가 설명 필요" : "계획 생성 실패" });
        return workflow.kind === "generated";
      }
      return { requestId: id, completed: generate() };
    }
    let accepted = false;
    const completed = new Promise<boolean>(resolve => {
      void send(request, result => {
        const entry = createChatEntry(result);
        setHistory(previous => [...previous, entry]);
        report({ ...event, pending: false, status: entry.notice.message });
        resolve(entry.notice.kind === "received");
      }, () => {
        accepted = true;
        report({ ...event, pending: true, status: "Core 수신 확인 중" });
      });
    });
    if (accepted) return { requestId: id, completed };
  }

  function renderExecution(entry: ChatEntry) {
    if (!("mode" in entry) || entry.workflow.kind !== "generated") return null;
    const plan = entry.workflow;
    const planMode = entry.mode;
    const form = entry.execution ?? emptyForm;
    const id = entry.request.requestId;
    function change(next: ExecutionForm) {
      setHistory(turns => turns.map(turn => turn.request.requestId === id && turn.workflow && !turn.execution?.attempt
        ? { ...turn, execution: next } : turn));
    }
    async function approve() {
      if (!form.confirming || activeRequest.current || sending || submittedTasks.current.has(plan.taskId)
        || inputProblem(plan, form.inputs)) return;
      const attemptId = crypto.randomUUID();
      const inputs = Object.fromEntries(Object.entries(form.inputs).filter(([, value]) => value.trim()));
      activeRequest.current = true;
      submittedTasks.current.add(plan.taskId);
      change({ ...form, confirming: false, attempt: { id: attemptId } });
      const event = { id: attemptId, owner: "chat" as const, title: entry.request.rawText, anchor: "execution-" + attemptId };
      report({ ...event, pending: true, status: "실행 중" });
      let result: RunResult;
      try {
        result = validateRun(await requestRun(plan.taskId, inputs), plan.taskId, planMode);
      } catch (reason) {
        result = bridgeFailure(reason);
      } finally {
        activeRequest.current = false;
        onSaved?.();
      }
      report({ ...event, pending: false, status: result.message });
      setHistory(turns => turns.map(turn => turn.request.requestId === id && turn.workflow
        && turn.execution?.attempt?.id === attemptId
        ? { ...turn, execution: { ...turn.execution, attempt: { id: attemptId, result } } } : turn));
    }
    return <WorkflowExecution title={entry.request.rawText} plan={plan} mode={entry.mode} form={form}
      busy={sending || submittedTasks.current.has(plan.taskId)} onChange={change} onApprove={approve} />;
  }

  return (
    <main className={`page ${entries.length ? "chat-page" : "home-page"}`} hidden={hidden}>
      {entries.length > 0 && <h1 className="sr-only">업무 채팅</h1>}
      {entries.length > 0 && <button className="compose-jump" onClick={() => document.getElementById("user-input")?.focus()}>요청 작성으로 이동</button>}
      {entries.length === 0 ? <div className="welcome">
        <span className="brand-mark"><WorkspaceIcon name="workspace" /></span>
        <div className="eyebrow">FROM INTENT TO IMPACT</div>
        <h1>어떤 일을 함께 해볼까요?</h1>
        <p>업무 목적을 알려 주세요. 요청 모드를 선택하고 메시지를 전송하세요.</p>
        <div role="status" />
      </div> : <ChatConversation entries={entries} hidden={hidden} renderExecution={entry=>{
        const reply=entry.workflow;
        const taskId=reply && "taskId" in reply ? reply.taskId : undefined;
        const result = "execution" in entry ? entry.execution?.attempt?.result : undefined;
        const runId = result?.runId;
        const origin = "turn-" + entry.request.requestId;
        const failed = reply ? reply.kind === "failed" || reply.kind === "needs_clarification" : "notice" in entry && !["sending", "received"].includes(entry.notice.kind);
        return <div id={origin} tabIndex={-1}>{failed && <button onClick={() => actions.current?.load(entry.request.rawText)}>원문 불러오기</button>}{renderExecution(entry)}{desktopWorkspace()&&navigate&&taskId&&<div className="row">
          <button onClick={()=>navigate({page:"preview",taskId},origin)}>저장된 계획 보기</button>
          {runId&&<button onClick={()=>navigate({page:"run",taskId,runId},origin)}>저장된 실행 보기</button>}
          {runId && result?.artifacts?.map(({name}) => {
            if (name!=="answer.md" && name!=="draft.md" && name!=="review.md") return null;
            return <button key={name} onClick={()=>navigate({page:"artifact",taskId,runId,name},origin)}>{name} 보기</button>;
          })}
        </div>}</div>;
      }} />}
      <div className="composer">
        <UserInputRequestForm actions={actions} scope={mode} onRequest={submit} sending={sending} modeControl={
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

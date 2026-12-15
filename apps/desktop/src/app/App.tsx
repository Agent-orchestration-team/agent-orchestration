import { ActivityContext, SessionContext, focusTarget, type Activity } from "./workSession";
import type { ComposerActions } from "../features/user-input/components/UserInputForm";
import AgentTaskPanel from "../features/agent-task/AgentTaskPanel";
import { useRef, useState } from "react";
import AppLayout from "../layouts/AppLayout";
import MainPage from "../pages/MainPage";
import WorkspacePages from "../pages/WorkspacePages";
import type { WorkspaceRoute } from "../pages/workspaceDemo";
import { useTheme } from "../theme/useTheme";

export default function App() {
  const [route, setRoute] = useState<WorkspaceRoute>({ page: "home" });
  const theme = useTheme();
  const [revision,setRevision]=useState(0);
  const refresh=()=>setRevision(n=>n+1);
  const [agentMode, setAgentMode] = useState(false);
  const [session] = useState(() => new Map<string, unknown>());
  const [events, setEvents] = useState<Activity[]>([]);
  const composer = useRef<ComposerActions>(null);
  const [origin, setOrigin] = useState<string>();
  function navigate(next: WorkspaceRoute, fromTurn?: string) {
    setOrigin(fromTurn);
    setRoute(next);
  }
  function openEvent(event: Activity) {
    if (event.saved && !document.getElementById(event.anchor)) { navigate(event.saved); return; }
    if (!document.getElementById(event.anchor) && event.owner === "agent") { navigate({page:"runs"}); return; }
    navigate({ page: "home" });
    setAgentMode(event.owner === "agent");
    focusTarget(event.anchor);
  }
  function report(event: Activity) {
    setEvents(list => [...list.filter(item => item.id !== event.id), event]);
  }
  return (<SessionContext.Provider value={session}><ActivityContext.Provider value={report}>
    <AppLayout events={events} openEvent={openEvent} dismiss={id => setEvents(list => list.filter(event => event.id !== id))}
      newWork={() => { navigate({page:"home"}); setAgentMode(false); requestAnimationFrame(() => composer.current?.start()); }} revision={revision} route={route} navigate={navigate} {...theme}>
      {route.page === "home" && <div className="row agent-mode-tabs">
        <button aria-pressed={!agentMode} onClick={() => setAgentMode(false)}>업무 채팅</button>
        <button aria-pressed={agentMode} onClick={() => setAgentMode(true)}>AI 계획·실행</button>
      </div>}
      {origin && route.page !== "home" && <button className="origin-link" onClick={() => {
        navigate({page:"home"}); setAgentMode(origin.startsWith("agent-")); focusTarget(origin);
      }}>{origin.startsWith("agent-") ? "요청한 실행 탭으로 돌아가기" : "요청한 대화로 돌아가기"}</button>}
      {!origin && "taskId" in route && <small className="origin-hint">저장 기록에서 연 화면입니다. 목록에서 다른 기록을 찾을 수 있습니다.</small>}
      <MainPage composer={composer} navigate={navigate} onSaved={refresh} hidden={route.page !== "home" || agentMode} />
      <AgentTaskPanel onOpen={navigate} onSaved={refresh} hidden={route.page !== "home" || !agentMode} />
      {route.page !== "home" && <WorkspacePages key={route.page} revision={revision} route={route} navigate={next => navigate(next, ["preview","run","artifact"].includes(next.page) ? origin : undefined)} {...theme} />}
    </AppLayout></ActivityContext.Provider></SessionContext.Provider>
  );
}

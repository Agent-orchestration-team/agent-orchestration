import AgentTaskPanel from "../features/agent-task/AgentTaskPanel";
import { useState } from "react";
import AppLayout from "../layouts/AppLayout";
import MainPage from "../pages/MainPage";
import WorkspacePages from "../pages/WorkspacePages";
import type { WorkspaceRoute } from "../pages/workspaceDemo";
import { useTheme } from "../theme/useTheme";

export default function App() {
  const [route, navigate] = useState<WorkspaceRoute>({ page: "home" });
  const theme = useTheme();
  const [revision,setRevision]=useState(0);
  const refresh=()=>setRevision(n=>n+1);
  const [agentMode, setAgentMode] = useState(false);
  return (
    <AppLayout revision={revision} route={route} navigate={navigate} {...theme}>
      {route.page === "home" && <div className="row agent-mode-tabs">
        <button aria-pressed={!agentMode} onClick={() => setAgentMode(false)}>업무 채팅</button>
        <button aria-pressed={agentMode} onClick={() => setAgentMode(true)}>AI 계획·실행</button>
      </div>}
      <MainPage navigate={navigate} onSaved={refresh} hidden={route.page !== "home" || agentMode} />
      <AgentTaskPanel onSaved={refresh} hidden={route.page !== "home" || !agentMode} />
      {route.page !== "home" && <WorkspacePages key={route.page} revision={revision} route={route} navigate={navigate} {...theme} />}
    </AppLayout>
  );
}

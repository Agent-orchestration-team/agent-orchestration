import { lazy, Suspense, useEffect, useState } from "react";
import { X } from "lucide-react";
import { Sidebar } from "../components/Sidebar";
import { Titlebar } from "../components/Titlebar";
import { keepDots } from "../components/keepDots";
import { Dialog } from "../components/ui";
import { formatTime, useQuery } from "../domain/workspace";
import { Home } from "../features/Home";
import { initializeNavigation, syncNavigation } from "../platform/navigation";
import { useWorkspace } from "./store";
import { useShallow } from "zustand/react/shallow";

const WorkflowPage = lazy(() => import("../features/Workflow").then(m => ({ default: m.WorkflowPage })));
const RunPage = lazy(() => import("../features/Run").then(m => ({ default: m.RunPage })));
const LibraryPage = lazy(() => import("../features/Library").then(m => ({ default: m.LibraryPage })));
const RunsPage = lazy(() => import("../features/Library").then(m => ({ default: m.RunsPage })));
const ArtifactsPage = lazy(() => import("../features/Library").then(m => ({ default: m.ArtifactsPage })));
const SettingsPage = lazy(() => import("../features/Settings").then(m => ({ default: m.SettingsPage })));

function SearchDialog({ onClose }: { onClose(): void }) {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate, revision: state.revision })));
  const [query, setQuery] = useState("");
  const workflows = useQuery({ action: "list_workflows" }, s.revision);
  const runs = useQuery({ action: "list_runs" }, s.revision);
  const term = query.trim().toLowerCase();
  const match = (text: string) => !term || text.toLowerCase().includes(term);
  const go = (route: Parameters<typeof s.navigate>[0]) => {
    s.navigate(route);
    onClose();
  };
  return (
    <Dialog title="Workspace 검색" onClose={onClose}>
      <label className="field-label">
        계획 또는 실행
        <input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="검색어를 입력하세요" />
      </label>
      {(workflows.page?.items ?? [])
        .filter(item => item.kind === "workflow" && match(item.title))
        .slice(0, 8)
        .map(item => (
          <button className="artifact-row" key={item.taskId} onClick={() => go({ screen: "workflow", taskId: item.taskId })}>
            {keepDots(`Workflow · ${item.title}`)}
          </button>
        ))}
      {(runs.page?.items ?? [])
        .filter(item => item.kind === "run" && match(`${item.title} ${item.runId}`))
        .slice(0, 8)
        .map(item =>
          item.kind === "run" ? (
            <button className="artifact-row" key={item.runId} onClick={() => go({ screen: "run", taskId: item.taskId, runId: item.runId })}>
              {keepDots(`Run · ${item.title} · ${formatTime(item.time)}`)}
            </button>
          ) : null,
        )}
      {(workflows.error || runs.error) && <p className="subtle">저장 기록을 조회하지 못했습니다.</p>}
    </Dialog>
  );
}

export default function App() {
  const s = useWorkspace(useShallow(state => ({ error: state.error, notify: state.notify, route: state.route })));
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const root = document.documentElement;
    const onResize = () => {
      root.classList.add("window-resizing");
      clearTimeout(timer);
      timer = setTimeout(() => root.classList.remove("window-resizing"), 160);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      clearTimeout(timer);
      root.classList.remove("window-resizing");
    };
  }, []);
  useEffect(() => {
    initializeNavigation();
    useWorkspace.getState().restorePath(location.pathname);
    const pop = () => {
      syncNavigation();
      useWorkspace.getState().restorePath(location.pathname);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useEffect(() => {
    // Move focus to the new screen's heading so keyboard and screen reader users follow navigation.
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading && document.activeElement === document.body) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [s.route]);
  const route = s.route;
  return (
    <div className="desktop">
      <Titlebar
        expanded={expanded}
        onToggleSidebar={() => setExpanded(value => !value)}
        onSearch={() => setSearch(true)}
        onError={s.notify}
      />
      <Sidebar expanded={expanded} onCollapse={() => setExpanded(false)} />
      <main className={`main ${expanded ? "with-sidebar" : ""}`}>
        <Suspense fallback={<div className="loading">화면을 준비하고 있습니다…</div>}>
          {route.screen === "home" ? (
            <Home />
          ) : route.screen === "workflow" ? (
            <WorkflowPage key={route.taskId} taskId={route.taskId} />
          ) : route.screen === "run" ? (
            <RunPage key={route.runId} taskId={route.taskId} runId={route.runId} />
          ) : route.screen === "library" ? (
            <LibraryPage />
          ) : route.screen === "runs" ? (
            <RunsPage />
          ) : route.screen === "artifacts" ? (
            <ArtifactsPage />
          ) : (
            <SettingsPage />
          )}
        </Suspense>
      </main>
      {s.error && (
        <div className="toast" role="alert">
          <span>{s.error}</span>
          <button aria-label="알림 닫기" title="알림 닫기" onClick={() => s.notify("")}>
            <X size={15} />
          </button>
        </div>
      )}
      {search && <SearchDialog onClose={() => setSearch(false)} />}
    </div>
  );
}

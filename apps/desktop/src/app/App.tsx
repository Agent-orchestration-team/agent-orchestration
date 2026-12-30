import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { CirclePlay, Workflow, X } from "lucide-react";
import { SearchField } from "../components/RecordList";
import { Sidebar } from "../components/Sidebar";
import { Titlebar } from "../components/Titlebar";
import { Dialog, statusLabel } from "../components/ui";
import { dayTime } from "../domain/recordTime";
import { runStatus } from "../domain/resumeDisplay";
import { queryErrorMessage, useQuery } from "../domain/workspace";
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

const searchLimit = 5;

/** One kind of record in the search: how many were found, how many are shown, and the newest of them. */
function SearchGroup<T>({ title, list, items, none, row }: {
  title: string; list: ReturnType<typeof useQuery>; items: T[]; none: string; row(item: T): ReactNode;
}) {
  const shown = items.slice(0, searchLimit);
  const warnings = list.page?.warnings.length;
  return (
    <section aria-label={title}>
      <div className="record-day">
        <span aria-hidden="true">{title}</span>
        {!!shown.length && <span>{`${items.length}개 가운데 ${shown.length}개`}</span>}
      </div>
      {shown.map(row)}
      {list.error ? (
        <p>{queryErrorMessage(list.error)}</p>
      ) : !list.page ? (
        <p>저장 기록을 불러오고 있습니다…</p>
      ) : warnings ? (
        <p>일부 저장 기록을 읽지 못했습니다 · {warnings}건</p>
      ) : (
        !shown.length && <p>{none}</p>
      )}
    </section>
  );
}

function SearchDialog({ onOpen, onClose }: { onOpen(): void; onClose(): void }) {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate, revision: state.revision })));
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  // Runs after Dialog has opened: showModal() gives the focus to the first button, whatever autoFocus asked for.
  useEffect(() => field.current?.focus(), []);
  const workflows = useQuery({ action: "list_workflows" }, s.revision);
  const runs = useQuery({ action: "list_runs" }, s.revision);
  const term = query.trim().toLowerCase();
  const match = (text: string) => text.toLowerCase().includes(term);
  const go = (route: Parameters<typeof s.navigate>[0]) => {
    onOpen();
    s.navigate(route);
    onClose();
  };
  return (
    <Dialog title="Workspace 검색" onClose={onClose}>
      <SearchField ref={field} label="계획 또는 실행" placeholder="검색어를 입력하세요" value={query} onChange={setQuery} />
      <div className="search-results">
        <SearchGroup
          title="계획"
          list={workflows}
          items={(workflows.page?.items ?? []).filter(item => item.kind === "workflow").filter(item => match(item.title))}
          none={term ? "검색 결과가 없습니다" : "저장된 계획이 없습니다"}
          row={item => (
            <button className="record-row search-row" key={item.taskId} title={item.title} onClick={() => go({ screen: "workflow", taskId: item.taskId })}>
              <Workflow size={16} strokeWidth={1.6} aria-hidden="true" />
              <strong>{item.title}</strong>
              <small>{dayTime(item.time)}</small>
            </button>
          )}
        />
        <SearchGroup
          title="실행"
          list={runs}
          items={(runs.page?.items ?? []).filter(item => item.kind === "run").filter(item => match(`${item.title} ${item.runId}`))}
          none={term ? "검색 결과가 없습니다" : "아직 실행 이력이 없습니다"}
          row={item => (
            <button className="record-row search-row" key={`${item.taskId}/${item.runId}`} title={item.title} onClick={() => go({ screen: "run", taskId: item.taskId, runId: item.runId })}>
              <CirclePlay size={16} strokeWidth={1.6} aria-hidden="true" />
              <strong>{item.title}</strong>
              <small>{`${statusLabel(runStatus(item))} · ${dayTime(item.time)}`}</small>
            </button>
          )}
        />
      </div>
    </Dialog>
  );
}

export default function App() {
  const s = useWorkspace(useShallow(state => ({ error: state.error, notify: state.notify, route: state.route })));
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState(false);
  // Set when a search result is opened, until the focus has been sent to its screen.
  const fromSearch = useRef(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!search) return;
    // Runs after Dialog has given the focus back to what had it. WebKit does not focus a button that the mouse
    // presses, so that can be another place than the search button, or none.
    return () => {
      if (!fromSearch.current) searchButton.current?.focus();
    };
  }, [search]);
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
    // The search closes first and gives the focus back to its button, so that is not a place someone chose.
    const from = document.activeElement;
    const opened = fromSearch.current;
    fromSearch.current = false;
    if (!opened && from !== document.body) return;
    const follow = () => {
      const heading = document.querySelector<HTMLElement>("main h1");
      if (!heading) return false;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      // While a screen's code loads, React keeps the last screen in the page, hidden: its heading takes no focus.
      return document.activeElement === heading;
    };
    if (follow() || !opened) return;
    // The record is still loading. Its heading gets the focus unless the person moves it first, even if it comes back
    // to where it was. A press on an empty place focuses nothing, so that is seen only when the page changes.
    const loading = new MutationObserver(() => {
      if (document.activeElement !== from || follow()) stop();
    });
    const stop = () => {
      loading.disconnect();
      document.removeEventListener("focusin", stop);
    };
    loading.observe(document.querySelector("main")!, { childList: true, subtree: true });
    document.addEventListener("focusin", stop);
    return stop;
  }, [s.route]);
  const route = s.route;
  return (
    <div className="desktop">
      <Titlebar
        expanded={expanded}
        onToggleSidebar={() => setExpanded(value => !value)}
        onSearch={() => setSearch(true)}
        searchButton={searchButton}
        onError={s.notify}
      />
      <Sidebar expanded={expanded} />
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
      {search && <SearchDialog onOpen={() => { fromSearch.current = true; }} onClose={() => setSearch(false)} />}
    </div>
  );
}

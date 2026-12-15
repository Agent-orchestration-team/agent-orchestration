import { getCurrentWindow } from "@tauri-apps/api/window";
import type { Activity } from "../app/workSession";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { pageNames, workflows, type WorkspaceRoute } from "../pages/workspaceDemo";

import { desktopWorkspace, useWorkspace } from "../features/workspace/query";

type Props = {
  events?: Activity[]; openEvent?: (event: Activity) => void; dismiss?: (id: string) => void; newWork?: () => void;
  revision?: number;
  children: ReactNode;
  route: WorkspaceRoute;
  navigate: (route: WorkspaceRoute) => void;
  theme: "light" | "dark";
  toggleTheme: () => void;
};
const destinations = [
  { page: "home", label: "홈", icon: "home" },
  { page: "workflows", label: "Workflows", icon: "workflows" },
  { page: "runs", label: "실행 이력", icon: "clock" },
  { page: "artifacts", label: "결과물", icon: "file" },
  { page: "settings", label: "설정", icon: "settings" },
] as const;

export default function AppLayout({ children, route, navigate, theme, toggleTheme, revision=0, events=[], openEvent, dismiss, newWork }: Props) {
  const desktop=desktopWorkspace();
  const stored=useWorkspace(desktop?{action:"list_workflows"}:null,revision);
  const [collapsed, setCollapsed] = useState(() => window.matchMedia?.("(max-width: 750px)").matches ?? false);
  const menu = useRef<HTMLElement>(null);
  const [showEvents, setShowEvents] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const previous = useRef(route);
  useEffect(() => {
    if (previous.current === route) return;
    previous.current = route;
    if (document.activeElement?.matches("[data-row]")) return;
    const heading = document.querySelector<HTMLElement>(".content-page h1,main:not([hidden]) h1,.agent-task-panel:not([hidden]) h1");
    if (heading && !heading.closest("[hidden]")) { heading.tabIndex = -1; heading.focus(); }
  }, [route]);
  useEffect(() => {
    let fullscreenChange = Promise.resolve();
    function onKey(event: KeyboardEvent) {
      if (event.key === "F11" && desktopWorkspace() && !event.defaultPrevented
          && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        if (!event.repeat) {
          fullscreenChange = fullscreenChange.then(async () => {
            const appWindow = getCurrentWindow();
            await appWindow.setFullscreen(!(await appWindow.isFullscreen()));
          }).catch(() => console.error("Unable to change the window fullscreen state."));
        }
        return;
      }
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || !event.ctrlKey
        || event.metaKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== "b"
        || (event.target instanceof Element && event.target.closest("input,[contenteditable]:not([contenteditable=false]),[data-editor-shortcuts],dialog[open]"))) return;
      event.preventDefault();
      if (document.activeElement?.closest("#workspace-sidebar")) toggle.current?.focus();
      setCollapsed(value => !value);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const current = route.page === "preview" ? "workflows" : route.page === "run" || route.page === "review" ? "runs"
    : route.page === "artifact" ? "artifacts" : route.page;
  function go(next: WorkspaceRoute) {
    navigate(next);
    if (window.matchMedia?.("(max-width: 750px)").matches) setCollapsed(true);
  }
  return (
    <div className={`workspace-shell ${collapsed ? "collapsed" : ""}`}>
      <nav className="rail" aria-label="주 탐색">
        <span className="brand-mark"><WorkspaceIcon name="workspace" /></span>
        {destinations.map(item => <button key={item.page} title={item.label} aria-label={item.label}
          aria-current={current === item.page ? "page" : undefined}
          onClick={() => go({ page: item.page })}><WorkspaceIcon name={item.icon} /></button>)}
        <button ref={toggle} aria-keyshortcuts="Control+B" title="사이드바 열기 또는 닫기 (Ctrl+B · 서식 편집기 제외)" className="rail-bottom" aria-label={collapsed ? "사이드바 펼치기" : "사이드바 접기"}
          aria-expanded={!collapsed} aria-controls="workspace-sidebar" onClick={() => setCollapsed(!collapsed)}>
          <WorkspaceIcon name="panel" />
        </button>
      </nav>
      <aside id="workspace-sidebar" className="sidebar" aria-label="Workspace 사이드바" hidden={collapsed}>
        <strong className="brand">Agent<br />Workspace<span>업무의 시작부터 결과까지</span></strong>
        <nav aria-label="Workspace 탐색">
          <button aria-current={route.page === "home" ? "page" : undefined} onClick={() => go({ page: "home" })}>
            <WorkspaceIcon name="home" />Home · 업무 입력</button>
          <h2 className="nav-label">My Workflows {!desktop && <small>데모</small>}</h2>
          {desktop && stored.page?.items.filter(w=>w.kind==="workflow").slice(0,3).map(w=><button key={w.taskId} onClick={()=>go({page:"preview",taskId:w.taskId})} aria-current={route.page==="preview"&&"taskId" in route&&route.taskId===w.taskId?"page":undefined}><WorkspaceIcon name="workflows"/>{w.title}</button>)}
          {desktop && stored.error && <small>목록 조회 실패</small>}
          {!desktop && workflows.map((flow, index) => <button key={flow.id} onClick={() => go({ page: "preview", workflow: index })}
            aria-current={route.page === "preview" && "workflow" in route && route.workflow === index ? "page" : undefined}>
            <WorkspaceIcon name="workflows" />{flow.name}</button>)}
          <button aria-current={route.page === "workflows" ? "page" : undefined} onClick={() => go({ page: "workflows" })}>전체 Workflow 보기</button>
          <div className="nav-divider" />
          <button aria-current={route.page === "runs" || route.page === "run" ? "page" : undefined} onClick={() => go({ page: "runs" })}><WorkspaceIcon name="clock" />실행 이력</button>
          <button aria-current={current === "artifacts" ? "page" : undefined} onClick={() => go({ page: "artifacts" })}><WorkspaceIcon name="file" />결과물</button>
          <button aria-current={route.page === "review" ? "page" : undefined} onClick={() => go({ page: "review", run: 1 })}><WorkspaceIcon name="check" />사용자 검토</button>
          <button aria-current={route.page === "settings" ? "page" : undefined} onClick={() => go({ page: "settings" })}><WorkspaceIcon name="settings" />설정</button>
        </nav>
        <button className="new-work" onClick={() => { if (window.matchMedia?.("(max-width: 750px)").matches) setCollapsed(true); if (newWork) newWork(); else go({ page: "home" }); }}><WorkspaceIcon name="plus" />새 업무 시작</button>
      </aside>
      {!collapsed && <button className="sidebar-backdrop" aria-label="사이드바 닫기" onClick={() => setCollapsed(true)} />}
      <div className="workspace">
        <header className="app-header">
          <div className="breadcrumb"><span>개인 워크스페이스</span><span aria-hidden="true">/</span><strong>{pageNames[route.page]}</strong></div>
          <div className="row"><details className="activity-menu" onToggle={event => setShowEvents(event.currentTarget.open)}><summary ref={menu}>{events.some(event => event.pending) ? "작업 진행 중" : "작업 알림"}{events.length > 0 && ` · ${events.length}`}</summary>
            {showEvents && <section aria-label="현재 작업 및 알림">{events.length === 0 && <p>이번 세션의 작업이 없습니다.</p>}
              {[...events].reverse().map(event => <div key={event.id}><button onClick={e => {
                e.currentTarget.closest("details")?.removeAttribute("open"); openEvent?.(event);
              }}>{event.owner === "chat" ? "업무 채팅" : "AI 계획·실행"} · {event.status}<small>{event.title}</small></button>
              {!event.pending && <button aria-label="이 알림 지우기" onClick={() => { dismiss?.(event.id); menu.current?.focus(); }}>지우기</button>}</div>)}</section>}
            </details>{route.page !== "home" && <span className="sr-only" aria-live="polite">{events.length ? "작업 알림 · " + events[events.length - 1].status : ""}</span>}<span className="sr-only" aria-live="polite">{theme === "dark" ? "다크 테마 적용" : "라이트 테마 적용"}</span><span className="workspace-state" title="앱 배포 버전 · 요청의 Demo/Live 모드는 각 화면에서 선택">Demo 버전</span>
            <button className="theme-toggle" onClick={toggleTheme}
              aria-label={theme === "light" ? "현재 라이트 모드 · 다크 모드로 전환" : "현재 다크 모드 · 라이트 모드로 전환"}>
              <WorkspaceIcon name={theme === "light" ? "moon" : "sun"} />
            </button>
          </div>
        </header>
        {children}
      </div>
    </div>
  );
}

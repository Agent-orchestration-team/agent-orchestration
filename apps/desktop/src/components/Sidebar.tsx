import { useRef, useState } from "react";
import { Home, Workflow, CirclePlay, Files, Settings, ChevronLeft, Plus } from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import type { Screen } from "../app/routes";
import { runStatus } from "../domain/approval";
import { useQuery, type Query } from "../domain/workspace";
import { statusLabel } from "./ui";

const nav = [
  { screen: "home", label: "Home", icon: Home },
  { screen: "library", label: "Workflows", icon: Workflow },
  { screen: "runs", label: "Runs", icon: CirclePlay },
  { screen: "artifacts", label: "Artifacts", icon: Files },
  { screen: "settings", label: "Settings", icon: Settings },
] as const;
type NavScreen = (typeof nav)[number]["screen"];

const panelQuery: Partial<Record<NavScreen, Query>> = {
  library: { action: "list_workflows" },
  runs: { action: "list_runs" },
  artifacts: { action: "list_artifacts" },
};

export function activeSection(screen: Screen): NavScreen {
  return screen === "workflow" ? "library" : screen === "run" ? "runs" : screen;
}

export function Sidebar({ expanded, onCollapse }: { expanded: boolean; onCollapse(): void }) {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate, revision: state.revision, route: state.route, startNewTask: state.startNewTask })));
  const [hovered, setHovered] = useState<NavScreen>();
  const sidebar = useRef<HTMLElement>(null);
  const pointerInside = useRef(false);
  const overlay = !expanded && hovered !== undefined;
  const active = activeSection(s.route.screen);
  const panel = expanded ? active : overlay ? hovered : undefined;
  const { page, error } = useQuery((panel && panelQuery[panel]) || null, s.revision);
  // The expanded Workflows panel also shows how many runs are saved.
  const counts = useQuery(expanded && panel === "library" ? { action: "list_runs" } : null, s.revision);
  const items = page?.items ?? [];
  const workflows = items.filter(item => item.kind === "workflow");
  const runs = (panel === "runs" ? items : counts.page?.items ?? []).filter(item => item.kind === "run");
  const artifacts = items.filter(item => item.kind === "artifact");
  const navigate = (screen: NavScreen) => {
    s.navigate({ screen });
  };
  const newTask = () => {
    s.startNewTask();
    navigate("home");
  };
  const unavailable = error && <p className="subtle">저장 기록을 불러오지 못했습니다.</p>;
  return (
    <aside
      ref={sidebar}
      className={`sidebar ${expanded ? "expanded" : overlay ? "hover-expanded" : ""}`}
      onMouseEnter={() => {
        pointerInside.current = true;
      }}
      onMouseLeave={() => {
        pointerInside.current = false;
        setHovered(undefined);
      }}
      onBlur={event => {
        if (!pointerInside.current && !event.currentTarget.contains(event.relatedTarget)) setHovered(undefined);
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && overlay) {
          sidebar.current?.querySelector<HTMLButtonElement>(`[data-screen="${hovered}"]`)?.focus();
          setHovered(undefined);
        }
      }}
    >
      <nav className="icon-rail" aria-label="주요 메뉴">
        {nav.map(({ screen, label, icon: Icon }) => (
          <button
            key={screen}
            data-screen={screen}
            className={`rail-button ${active === screen ? "active" : ""} ${screen === "settings" ? "rail-bottom" : ""}`}
            title={label}
            aria-label={label}
            aria-current={active === screen ? "page" : undefined}
            aria-expanded={overlay && hovered === screen}
            aria-controls={overlay && hovered === screen ? "sidebar-options" : undefined}
            onMouseEnter={() => {
              if (!expanded) setHovered(screen);
            }}
            onFocus={() => {
              if (!expanded) setHovered(screen);
            }}
            onClick={() => navigate(screen)}
          >
            <Icon size={19} strokeWidth={1.6} />
          </button>
        ))}
        <div className="avatar" title="Local workspace">
          A
        </div>
      </nav>
      {panel && (
        <div
          id="sidebar-options"
          className="detail-sidebar"
          aria-label={`${nav.find(item => item.screen === panel)?.label} 옵션`}
        >
          <div className="row">
            <h2>{nav.find(item => item.screen === panel)?.label}</h2>
            {expanded && (
              <button
                className="icon-button"
                aria-label="사이드 패널 접기"
                onClick={() => {
                  setHovered(undefined);
                  onCollapse();
                }}
              >
                <ChevronLeft size={16} />
              </button>
            )}
          </div>
          {panel === "home" && (
            <>
              <button className="sidebar-item" onClick={newTask}>
                <Plus size={14} />새 업무 시작
              </button>
              <button className="sidebar-item" onClick={() => navigate("library")}>
                <Workflow size={14} />
                저장한 계획
              </button>
              <button className="sidebar-item" onClick={() => navigate("runs")}>
                <CirclePlay size={14} />
                최근 실행
              </button>
            </>
          )}
          {panel === "library" && (
            <>
              <div className="eyebrow">MY WORKFLOWS</div>
              {workflows.slice(0, 8).map(workflow => (
                <button
                  className="sidebar-item"
                  key={workflow.taskId}
                  onClick={() => s.navigate({ screen: "workflow", taskId: workflow.taskId })}
                >
                  <Workflow size={14} />
                  <span>{workflow.title}</span>
                </button>
              ))}
              {unavailable}
              {!error && page && !workflows.length && <p className="subtle">생성한 계획이 여기에 표시됩니다.</p>}
              <button className="sidebar-item" onClick={() => navigate("library")}>
                <Workflow size={14} />
                전체 Workflow 보기
              </button>
              <div className="eyebrow sidebar-section">WORKSPACE</div>
              <button className="sidebar-item" onClick={() => navigate("runs")}>
                <CirclePlay size={14} />
                실행 이력 {expanded && counts.page && <small>{runs.length}</small>}
              </button>
              <button className="sidebar-item" onClick={() => navigate("artifacts")}>
                <Files size={14} />
                결과물
              </button>
              <button className="button secondary sidebar-new" onClick={newTask}>
                <Plus size={14} />새 업무 시작
              </button>
            </>
          )}
          {panel === "runs" && (
            <>
              <div className="eyebrow">RECENT RUNS</div>
              {runs.slice(0, 6).map(run => (
                <button
                  className="sidebar-item"
                  key={run.runId}
                  onClick={() => s.navigate({ screen: "run", taskId: run.taskId, runId: run.runId })}
                >
                  <CirclePlay size={14} />
                  <span>{run.title}</span>
                  <small>{statusLabel(runStatus(run))}</small>
                </button>
              ))}
              {unavailable}
              {!error && page && !runs.length && <p className="subtle">아직 실행 이력이 없습니다.</p>}
              <button className="sidebar-item" onClick={() => navigate("runs")}>
                전체 실행 이력 {page && <small>{runs.length}</small>}
              </button>
            </>
          )}
          {panel === "artifacts" && (
            <>
              <div className="eyebrow">RECENT ARTIFACTS</div>
              {artifacts.slice(0, 6).map(artifact => (
                <button
                  className="sidebar-item"
                  key={artifact.taskId + artifact.runId + artifact.name}
                  onClick={() => s.navigate({ screen: "run", taskId: artifact.taskId, runId: artifact.runId })}
                >
                  <Files size={14} />
                  <span>{artifact.name} · {artifact.title}</span>
                </button>
              ))}
              {unavailable}
              {!error && page && !artifacts.length && <p className="subtle">저장된 결과물이 없습니다.</p>}
              <button className="sidebar-item" onClick={() => navigate("artifacts")}>
                전체 결과물 보기 {page && <small>{artifacts.length}</small>}
              </button>
            </>
          )}
          {panel === "settings" && (
            <>
              <p className="subtle">실행 모드와 데스크톱 연결을 확인하세요.</p>
              <button className="sidebar-item" onClick={() => navigate("settings")}>
                <Settings size={14} />
                설정 열기
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}

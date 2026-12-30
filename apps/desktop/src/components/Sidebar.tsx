import { Home, Workflow, CirclePlay, Files, Settings, Plus, type LucideIcon } from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import type { Route, Screen } from "../app/routes";
import { runStatus } from "../domain/approval";
import { useQuery, type FileName, type Item, type Query } from "../domain/workspace";
import { statusLabel } from "./ui";

const nav = [
  { screen: "home", label: "Home", icon: Home },
  { screen: "library", label: "Workflows", icon: Workflow },
  { screen: "runs", label: "Runs", icon: CirclePlay },
  { screen: "artifacts", label: "Artifacts", icon: Files },
  { screen: "settings", label: "Settings", icon: Settings },
] as const;
type NavScreen = (typeof nav)[number]["screen"];

type Recent = { title: string; query: Query; empty: string };
const recentPlans: Recent = { title: "최근 계획", query: { action: "list_workflows" }, empty: "생성한 계획이 여기에 표시됩니다." };
const recentLists: Partial<Record<NavScreen, Recent>> = {
  runs: { title: "최근 실행", query: { action: "list_runs" }, empty: "아직 실행 이력이 없습니다." },
  artifacts: { title: "최근 결과물", query: { action: "list_artifacts" }, empty: "저장된 결과물이 없습니다." },
};

export function activeSection(screen: Screen): NavScreen {
  return screen === "workflow" ? "library" : screen === "run" ? "runs" : screen;
}

/** Today's records show the time and older ones the day: this short list has no day titles. */
function recentTime(time: string) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return "시각 미확인";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "어제";
  return date.toLocaleDateString("ko-KR", {
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric", month: "long", day: "numeric",
  });
}

// A run's draft and review have the same title and time, so their rows name the kind. A final answer needs no name.
const recentKinds: Partial<Record<FileName, string>> = { "draft.md": "초안", "review.md": "검토 의견" };

/** Two plans may hold the same run ID, so every key starts with the plan's own ID. */
function recentRow(item: Item): { key: string; route: Route; detail?: string; hint?: string } {
  if (item.kind === "workflow") return { key: item.taskId, route: { screen: "workflow", taskId: item.taskId } };
  const route: Route = { screen: "run", taskId: item.taskId, runId: item.runId };
  if (item.kind === "run") return { key: `${item.taskId}/${item.runId}`, route, detail: statusLabel(runStatus(item)) };
  const detail = [recentKinds[item.name], recentTime(item.time)].filter(Boolean).join(" · ");
  return { key: `${item.taskId}/${item.runId}/${item.name}`, route, detail, hint: `${item.title} · ${item.name}` };
}

export function Sidebar({ expanded }: { expanded: boolean }) {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate, revision: state.revision, route: state.route, startNewTask: state.startNewTask })));
  const active = activeSection(s.route.screen);
  const recent = recentLists[active] ?? recentPlans;
  const { page, error } = useQuery(expanded ? recent.query : null, s.revision);
  const items = page?.items ?? [];
  const newTask = () => {
    s.startNewTask();
    s.navigate({ screen: "home" });
  };
  // Collapsed, the name is the small label that appears next to the icon on hover and keyboard focus.
  const content = (label: string, Icon: LucideIcon) => (
    <>
      <Icon size={18} strokeWidth={1.6} aria-hidden="true" />
      <span className="nav-label">{label}</span>
    </>
  );
  const menu = ({ screen, label, icon }: (typeof nav)[number]) => (
    <button
      key={screen}
      className={`nav-button ${active === screen ? "active" : ""}`}
      aria-label={label}
      aria-current={active === screen ? "page" : undefined}
      onClick={() => s.navigate({ screen })}
    >
      {content(label, icon)}
    </button>
  );
  return (
    <aside className={`sidebar ${expanded ? "expanded" : ""}`}>
      <nav aria-label="주요 메뉴">
        <button className="nav-button nav-new" aria-label="새 업무 시작" onClick={newTask}>
          {content("새 업무 시작", Plus)}
        </button>
        {nav.filter(item => item.screen !== "settings").map(menu)}
        {/* The list takes the free space, so Settings stays at the bottom with or without it. */}
        <div className="sidebar-recent">
          {expanded && (
            <section aria-labelledby="sidebar-recent-title">
              <h2 id="sidebar-recent-title">{recent.title}</h2>
              {items.slice(0, 6).map(item => {
                const { key, route, detail, hint } = recentRow(item);
                return (
                  <button className="sidebar-item" key={key} title={hint ?? item.title} onClick={() => s.navigate(route)}>
                    <span>{item.title}</span>
                    {detail && <small>{detail}</small>}
                  </button>
                );
              })}
              {/* Unreadable records are not an empty list. */}
              {error || (page?.warnings.length && !items.length) ? (
                <p>저장 기록을 불러오지 못했습니다.</p>
              ) : (
                page && !items.length && <p>{recent.empty}</p>
              )}
            </section>
          )}
        </div>
        {nav.filter(item => item.screen === "settings").map(menu)}
      </nav>
      <div className="avatar" title="Local workspace">
        A
      </div>
    </aside>
  );
}

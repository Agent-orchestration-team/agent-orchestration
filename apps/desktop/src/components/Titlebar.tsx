import type { Ref } from "react";
import { ArrowLeft, ArrowRight, PanelLeft, Search } from "lucide-react";
import { useWorkspace } from "../app/store";
import { isDesktop, usesNativeMacTitlebar } from "../platform/desktop";
import { useNavigation } from "../platform/navigation";
import { WindowControls } from "./WindowControls";

export function Titlebar({
  expanded,
  onToggleSidebar,
  onSearch,
  searchButton,
  onError,
}: {
  expanded: boolean;
  onToggleSidebar(): void;
  onSearch(): void;
  searchButton: Ref<HTMLButtonElement>;
  onError(message: string): void;
}) {
  const { canGoBack, canGoForward, goBack, goForward } = useNavigation();
  const job = useWorkspace(state => state.job);
  const native = isDesktop();
  const runtime = native ? "데스크톱 · Node Runtime" : "브라우저 미리보기 · 데모 데이터";
  return (
    <header className="titlebar" data-tauri-drag-region={native ? "deep" : undefined}>
      <div className="titlebar-left">
        {usesNativeMacTitlebar() ? (
          <span className="native-titlebar-space" aria-hidden="true" />
        ) : native ? (
          <WindowControls onError={onError} />
        ) : (
          <div className="traffic" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        )}
        <nav className="titlebar-navigation" aria-label="화면 이동">
          <button
            className="icon-button"
            aria-label="사이드바 표시 또는 숨김"
            title="사이드바 표시 또는 숨김"
            aria-expanded={expanded}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={15} />
          </button>
          <button className="icon-button" aria-label="뒤로 가기" title="뒤로 가기" disabled={!canGoBack} onClick={goBack}>
            <ArrowLeft size={15} />
          </button>
          <button
            className="icon-button"
            aria-label="앞으로 가기"
            title="앞으로 가기"
            disabled={!canGoForward}
            onClick={goForward}
          >
            <ArrowRight size={15} />
          </button>
        </nav>
      </div>
      <div className="titlebar-center" title={runtime}>
        <span className={`runtime-indicator ${job ? "busy" : ""}`} aria-hidden="true" />
        <span className="app-name">Agent Workspace</span>
        {job && (
          <span className="titlebar-job" role="status">
            {job.kind === "plan" ? "계획 생성 중" : "Workflow 실행 중"}
          </span>
        )}
      </div>
      <div className="titlebar-right">
        <button ref={searchButton} className="icon-button" aria-label="검색" title="Workspace 검색" onClick={onSearch}>
          <Search size={15} />
        </button>
      </div>
    </header>
  );
}

import { runStatus } from "../domain/resumeDisplay";
import { useState } from "react";
import { ArrowLeft, Plus, Search, ArrowUpRight, Workflow as WorkflowIcon } from "lucide-react";
import { keepDots } from "../components/keepDots";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { Empty, PageHead, Status, statusLabel } from "../components/ui";

import { formatTime, queryErrorMessage, useQuery, type Query, type Warning } from "../domain/workspace";
import { ArtifactContent, ArtifactDownload, fileLabels, useArtifact } from "./Run";
import { samples } from "./Home";
import { isDesktop } from "../platform/desktop";
import type { Artifact } from "../domain/workspace";
import { useEffect, useRef, type KeyboardEvent } from "react";

export function QueryWarnings({ warnings }: { warnings: Warning[] }) {
  if (!warnings.length) return null;
  return (
    <details className="notice query-warnings" role="status">
      <summary>일부 저장 기록을 읽지 못했습니다 · {warnings.length}건</summary>
      <ul>
        {warnings.map((warning, i) => (
          <li key={i}>
            {warning.file} · {warning.code} · {warning.runId ?? warning.taskId}
          </li>
        ))}
      </ul>
    </details>
  );
}

function useList(query: Query) {
  const revision = useWorkspace(s => s.revision);
  const [retry, setRetry] = useState(0);
  const state = useQuery(query, revision + retry);
  const failure = state.error && (
    <Empty title={queryErrorMessage(state.error)}>
      <p className="subtle">{state.error}</p>
      <button className="button secondary" onClick={() => setRetry(n => n + 1)}>
        다시 조회
      </button>
    </Empty>
  );
  const loading = !state.page && !state.error && <div className="loading">저장 기록을 불러오고 있습니다…</div>;
  return { ...state, fallback: failure || loading };
}
const when = formatTime;
const modeLabel = (mode: string) => (mode === "live" ? "Live" : mode === "demo" ? "Demo" : "모드 미확인");
const storage = () => (isDesktop() ? "앱 데이터 폴더 · desktop-tasks" : "브라우저 미리보기 · 이 탭");

export function LibraryPage() {
  const s = useWorkspace(useShallow(state => ({ job: state.job, navigate: state.navigate, setDraft: state.setDraft })));
  const [tab, setTab] = useState<"saved" | "samples">("saved");
  const [search, setSearch] = useState("");
  const { page, fallback } = useList({ action: "list_workflows" });
  const workflows = (page?.items ?? []).filter(item => item.kind === "workflow");
  const visible = workflows.filter(item => `${item.title} ${item.taskId}`.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="page">
      <PageHead kicker="YOUR WORKSPACE" title="Workflows" description="생성한 계획을 다시 열어 흐름을 확인하고, 새 자료로 실행하세요.">
        <button className="button primary" onClick={() => s.navigate({ screen: "home" })}>
          <Plus size={15} />새 업무 시작
        </button>
      </PageHead>
      <div className="toolbar">
        <div className="tabs">
          <button className={tab === "saved" ? "active" : ""} aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>
            My Workflows
          </button>
          <button className={tab === "samples" ? "active" : ""} aria-pressed={tab === "samples"} onClick={() => setTab("samples")}>
            요청 예시
          </button>
        </div>
        {tab === "saved" && (
          <label className="search-field">
            <Search size={15} />
            <input aria-label="Workflow 검색" placeholder="Workflow 검색" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
        )}
      </div>
      {tab === "samples" ? (
        <div className="library-grid">
          {samples.map(sample => (
            <article className="card workflow-card" key={sample.title}>
              <div className="row">
                <div className="artifact-icon">
                  <sample.icon size={22} />
                </div>
                <span className="pill">요청 예시</span>
              </div>
              <h2>{sample.title}</h2>
              <p>{sample.description}</p>
              <div className="card-actions">
                <button
                  className="button secondary"
                  onClick={() => {
                    // While a job runs, keep the request the person typed; just go Home.
                    if (!s.job) s.setDraft(sample.request);
                    s.navigate({ screen: "home" });
                  }}
                >
                  이 요청으로 시작 <ArrowUpRight size={13} />
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        fallback || (
          <>
            <QueryWarnings warnings={page!.warnings} />
            {visible.length ? (
              <div className="library-grid">
                {visible.map(workflow => (
                  <article className="card workflow-card" key={workflow.taskId}>
                    <div className="row">
                      <div className="artifact-icon">
                        <WorkflowIcon size={22} />
                      </div>
                      <span className="pill">{modeLabel(workflow.mode)}</span>
                    </div>
                    <h2>{keepDots(workflow.title)}</h2>
                    <div className="row">
                      <Status value={workflow.status} />
                    </div>
                    <div className="subtle">{when(workflow.time)}</div>
                    <div className="card-actions">
                      <button className="button secondary" onClick={() => s.navigate({ screen: "workflow", taskId: workflow.taskId })}>
                        흐름 살펴보기 <ArrowUpRight size={13} />
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <Empty title={search ? "검색 결과가 없습니다" : "저장된 계획이 없습니다"}>
                <p>Home에서 업무를 요청하면 Runtime이 만든 계획이 이곳에 쌓입니다.</p>
                <button className="button secondary" onClick={() => (search ? setSearch("") : s.navigate({ screen: "home" }))}>
                  {search ? "검색 지우기" : "첫 업무 시작"}
                </button>
              </Empty>
            )}
          </>
        )
      )}
    </div>
  );
}

export function RunsPage() {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate })));
  const [search, setSearch] = useState("");
  const { page, fallback } = useList({ action: "list_runs" });
  const runs = (page?.items ?? []).filter(item => item.kind === "run");
  const visible = runs.filter(run => `${run.title} ${run.runId} ${statusLabel(runStatus(run))}`.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="page">
      <PageHead kicker="EXECUTION HISTORY" title="Runs" description="승인한 실행의 결과와 단계별 기록을 확인하세요." />
      {fallback || (
        <>
          <QueryWarnings warnings={page!.warnings} />
          <div className="stats">
            <div>
              <span>전체 실행</span>
              <strong>{runs.length}</strong>
            </div>
            <div>
              <span>완료</span>
              <strong>{runs.filter(run => run.status === "completed").length}</strong>
            </div>
            <div>
              <span>확인 필요</span>
              <strong>{runs.filter(run => ["needs_review", "failed", "cancelled", "running", "waiting_approval", "paused"].includes(runStatus(run))).length}</strong>
            </div>
          </div>
          <div className="toolbar">
            <span className="subtle">저장 위치 · {storage()}</span>
            <label className="search-field">
              <Search size={15} />
              <input aria-label="실행 검색" placeholder="실행 검색" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
          </div>
          {visible.length ? (
            <div className="table-scroll">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Workflow</th>
                    <th>상태</th>
                    <th>갱신</th>
                    <th>Artifacts</th>
                    <th aria-label="열기" />
                  </tr>
                </thead>
                <tbody>
                  {visible.map(run => (
                    <tr key={run.taskId + run.runId}>
                      <td>
                        <strong>{keepDots(run.title)}</strong>
                        <small>
                          {modeLabel(run.mode)} · Run {run.runId.slice(0, 8)}
                          {run.resumed && " · 이어한 실행"}
                        </small>
                      </td>
                      <td>
                        <div className="step-marks">
                          <Status value={runStatus(run)} />
                          {run.hasPartial && run.files.length > 0 && <span className="pill">부분 결과</span>}
                        </div>
                      </td>
                      <td>{when(run.time)}</td>
                      <td>{run.files.length}</td>
                      <td>
                        <button
                          className="text-button"
                          aria-label={`${run.title} 실행 열기`}
                          onClick={() => s.navigate({ screen: "run", taskId: run.taskId, runId: run.runId })}
                        >
                          열기 <ArrowUpRight size={13} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={search ? "검색 결과가 없습니다" : "아직 실행 이력이 없습니다"}>
              <p>계획을 확인하고 실행을 승인하면 기록이 남습니다.</p>
            </Empty>
          )}
        </>
      )}
    </div>
  );
}

const artifactKey = (artifact: Artifact) => `${artifact.taskId}/${artifact.runId}/${artifact.name}`;

// The year is written only when it is not this year.
const monthDay = (date: Date): Intl.DateTimeFormatOptions => ({
  year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "long", day: "numeric",
});
/** Splits saved records into days, newest first as the query returns them. The day is read in the computer's time zone. */
function groupByDay<T extends { time: string }>(items: T[]) {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  const days = new Map<string, { label: string; items: T[] }>();
  for (const item of items) {
    const date = new Date(item.time);
    // Every unreadable time has the same key, so those records share one group.
    const key = date.toDateString();
    if (!days.has(key))
      days.set(key, {
        label: Number.isNaN(date.getTime()) ? "시각 미확인"
          : key === now.toDateString() ? "오늘"
          : key === yesterday ? "어제"
          : date.toLocaleDateString("ko-KR", monthDay(date)),
        items: [],
      });
    days.get(key)!.items.push(item);
  }
  return [...days.values()];
}
/** The time without seconds. A row leaves the day to its group title; elsewhere withDay adds it. */
const shortTime = (time: string, withDay = false) => {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR", { ...(withDay && monthDay(date)), hour: "numeric", minute: "2-digit" });
};

function ArtifactReader({ artifact, onBack }: { artifact: Artifact; onBack(): void }) {
  const navigate = useWorkspace(state => state.navigate);
  const [retry, setRetry] = useState(0);
  const { error, markdown } = useArtifact(artifact.taskId, artifact.runId, artifact.name, retry);
  const time = shortTime(artifact.time, true) || "시각 미확인";
  return (
    <section className="artifact-reader" aria-label="결과물 미리보기">
      <header>
        <button className="icon-button artifact-back" aria-label="목록으로" title="목록으로" onClick={onBack}>
          <ArrowLeft size={16} />
        </button>
        <div>
          <h2 title={artifact.title}>{artifact.title}</h2>
          <p title={artifact.name}>
            {fileLabels[artifact.name]} · {time} · {modeLabel(artifact.mode)}
          </p>
        </div>
        <button className="button secondary" onClick={() => navigate({ screen: "run", taskId: artifact.taskId, runId: artifact.runId })}>
          실행 보기
        </button>
        <ArtifactDownload name={artifact.name} markdown={markdown}>
          저장
        </ArtifactDownload>
      </header>
      {/* A new document starts at its top. The area takes focus so the keyboard can scroll it. */}
      <div className="artifact-scroll" key={artifactKey(artifact)} role="group" aria-label="문서 내용" tabIndex={0}>
        <ArtifactContent error={error} markdown={markdown} className="artifact-document" />
        {error && (
          <button className="button secondary" onClick={() => setRetry(n => n + 1)}>
            다시 조회
          </button>
        )}
      </div>
    </section>
  );
}

export function ArtifactsPage() {
  const navigate = useWorkspace(state => state.navigate);
  const root = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string>();
  // Only a narrow page uses this: it shows the list and the document in turn.
  const [reading, setReading] = useState(false);
  const { page, fallback } = useList({ action: "list_artifacts" });
  const artifacts = (page?.items ?? []).filter(item => item.kind === "artifact");
  const selected = artifacts.find(artifact => artifactKey(artifact) === picked) ?? artifacts[0];
  // Hold on to the first document, so a result saved meanwhile does not replace what is being read.
  if (selected && artifactKey(selected) !== picked) setPicked(artifactKey(selected));
  const word = search.trim().toLowerCase();
  const days = groupByDay(artifacts.filter(artifact => `${artifact.title}\n${artifact.name}\n${fileLabels[artifact.name]}`.toLowerCase().includes(word)));
  const visible = days.flatMap(day => day.items);
  // One row is in the tab order: the selected one, or the first when the search hides it.
  const tabStop = visible.includes(selected) ? selected : visible[0];
  const row = (artifact: Artifact) => root.current?.querySelectorAll<HTMLElement>("[role=option]")[visible.indexOf(artifact)];

  const move = (event: KeyboardEvent, from: Artifact) => {
    const at = visible.indexOf(from);
    const targets: Record<string, number | undefined> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: visible.length - 1 };
    const to = targets[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const next = visible[to];
    if (!next) return;
    setPicked(artifactKey(next));
    row(next)?.focus();
  };
  // Where the list and the document take turns, the pressed control disappears; keep the focus on the page.
  useEffect(() => {
    if (reading) root.current?.querySelector<HTMLElement>(".artifact-back")?.focus();
  }, [reading]);

  return (
    <div className={`artifacts-page${reading ? " reading" : ""}`} ref={root}>
      <section className="artifact-list">
        <header>
          <h1>
            Artifacts {page && <span>{artifacts.length}</span>}
          </h1>
          {!!artifacts.length && (
            <label className="search-field">
              <Search size={15} />
              <input aria-label="결과물 검색" placeholder="결과물 검색" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
          )}
        </header>
        {fallback || (
          <>
            <QueryWarnings warnings={page!.warnings} />
            {visible.length ? (
              <div className="record-list" role="listbox" aria-label="결과물">
                {days.map(day => (
                  <div role="group" aria-label={day.label} key={day.label}>
                    <div className="record-day" aria-hidden="true">{day.label}</div>
                    {day.items.map(artifact => (
                      <button
                        className="record-row"
                        role="option"
                        aria-selected={artifact === selected}
                        tabIndex={artifact === tabStop ? 0 : -1}
                        key={artifactKey(artifact)}
                        onClick={() => {
                          setPicked(artifactKey(artifact));
                          setReading(true);
                        }}
                        onKeyDown={event => move(event, artifact)}
                      >
                        <strong>{keepDots(artifact.title)}</strong>
                        <small>{[fileLabels[artifact.name], shortTime(artifact.time)].filter(Boolean).join(" · ")}</small>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            ) : artifacts.length ? (
              <div className="empty">
                <h2>검색 결과가 없습니다</h2>
                <p>업무 제목이나 파일 이름으로 찾습니다.</p>
                <button className="button secondary" onClick={() => setSearch("")}>
                  검색 지우기
                </button>
              </div>
            ) : (
              <div className="empty">
                <h2>아직 결과물이 없습니다</h2>
                <p>실행이 끝나면 최종 답변과 초안, 검토 의견이 여기에 모입니다.</p>
                <button className="button secondary" onClick={() => navigate({ screen: "library" })}>
                  계획 고르러 가기
                </button>
              </div>
            )}
          </>
        )}
      </section>
      {selected && (
        <ArtifactReader
          artifact={selected}
          onBack={() => {
            setReading(false);
            requestAnimationFrame(() => row(tabStop)?.focus());
          }}
        />
      )}
    </div>
  );
}

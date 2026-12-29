import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, ChevronRight, Plus } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useWorkspace } from "../app/store";
import { keepDots } from "../components/keepDots";
import { DayGroups, ListHead, SearchField } from "../components/RecordList";
import { Empty, Status, statusLabel } from "../components/ui";
import { dayTime, groupByDay, shortTime } from "../domain/recordTime";
import { runStatus } from "../domain/resumeDisplay";
import { runTodo, runsByTask, type PastRun, type TaskRuns } from "../domain/runHistory";
import { queryErrorMessage, useQuery, type Artifact, type Page, type Query, type Run, type Warning, type Workflow } from "../domain/workspace";
import { SampleRows } from "./Home";
import { ArtifactContent, ArtifactDownload, fileLabels, useArtifact } from "./Run";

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
  const [retries, setRetries] = useState(0);
  const state = useQuery(query, revision + retries);
  const retry = () => setRetries(n => n + 1);
  const failure = state.error && (
    <Empty title={queryErrorMessage(state.error)}>
      <p className="subtle">{state.error}</p>
      <button className="button secondary" onClick={retry}>
        다시 조회
      </button>
    </Empty>
  );
  const loading = !state.page && !state.error && <div className="loading">저장 기록을 불러오고 있습니다…</div>;
  return { ...state, retry, fallback: failure || loading };
}
const modeLabel = (mode: string) => (mode === "live" ? "Live" : mode === "demo" ? "Demo" : "모드 미확인");
const runsOf = (page?: Page) => (page?.items ?? []).filter((item): item is Run => item.kind === "run");

function NoMatch({ search, onClear }: { search: string; onClear(): void }) {
  return (
    <Empty title="검색 결과가 없습니다">
      {search && (
        <button className="button secondary" onClick={onClear}>
          검색 지우기
        </button>
      )}
    </Empty>
  );
}

/** The second line of a plan. Without every run record, a plan that seems never run says nothing about it. */
function planNote(plan: Workflow, runs: Run[], complete: boolean) {
  const note =
    plan.status === "needs_clarification" ? "요청에 설명을 더 적으면 계획을 만들 수 있습니다"
    : plan.status === "failed" ? "계획을 만들지 못했습니다"
    : runs.length ? `실행 ${runs.length}번 · 마지막 실행 ${statusLabel(runStatus(runs[0]))}`
    : complete ? "아직 실행하지 않음"
    : "";
  return [note, plan.mode !== "live" && modeLabel(plan.mode)].filter(Boolean).join(" · ");
}

export function LibraryPage() {
  const s = useWorkspace(useShallow(state => ({ job: state.job, navigate: state.navigate, setDraft: state.setDraft })));
  const [tab, setTab] = useState<"saved" | "samples">("saved");
  const [search, setSearch] = useState("");
  const { page, fallback } = useList({ action: "list_workflows" });
  const runList = useList({ action: "list_runs" });
  const workflows = (page?.items ?? []).filter(item => item.kind === "workflow");
  const word = search.trim().toLowerCase();
  const visible = workflows.filter(item => `${item.title} ${item.taskId}`.toLowerCase().includes(word));
  const runs = new Map<string, Run[]>();
  // Newest first, as the query returns them.
  for (const run of runsOf(runList.page)) runs.set(run.taskId, [...(runs.get(run.taskId) ?? []), run]);
  const complete = !!runList.page && !runList.page.warnings.length;
  // Both lists report the same unreadable plan folder.
  const warnings = [...(page?.warnings ?? []), ...(runList.page?.warnings ?? [])].filter(
    (warning, at, all) => all.findIndex(other => JSON.stringify(other) === JSON.stringify(warning)) === at,
  );
  return (
    <div className="list-page">
      <ListHead title="Workflows" count={page && workflows.length}>
        {tab === "saved" && !!workflows.length && <SearchField label="계획 검색" value={search} onChange={setSearch} />}
        <button className="button primary" onClick={() => s.navigate({ screen: "home" })}>
          <Plus size={15} />새 업무 시작
        </button>
        <div className="tabs" role="group" aria-label="목록 보기">
          <button aria-pressed={tab === "saved"} onClick={() => setTab("saved")}>
            내 계획
          </button>
          <button aria-pressed={tab === "samples"} onClick={() => setTab("samples")}>
            요청 예시
          </button>
        </div>
      </ListHead>
      {tab === "samples" ? (
        <div className="record-list">
          <SampleRows
            onPick={request => {
              // While a job runs, keep the request the person typed; just go Home.
              if (!s.job) s.setDraft(request);
              s.navigate({ screen: "home" });
            }}
          />
        </div>
      ) : (
        fallback || (
          <>
            {runList.error && (
              <div className="notice list-notice" role="status">
                <span>
                  {queryErrorMessage(runList.error)} <span className="subtle">{runList.error}</span>
                </span>
                <button className="button secondary" onClick={runList.retry}>
                  다시 조회
                </button>
              </div>
            )}
            <QueryWarnings warnings={warnings} />
            {visible.length ? (
              <div className="record-list">
                {visible.map(plan => {
                  const note = planNote(plan, runs.get(plan.taskId) ?? [], complete);
                  return (
                    <button className="record-row plan-row" key={plan.taskId} onClick={() => s.navigate({ screen: "workflow", taskId: plan.taskId })}>
                      <span>
                        <strong>{keepDots(plan.title)}</strong>
                        {note && <small>{keepDots(note)}</small>}
                      </span>
                      <span>{plan.status !== "draft" && <Status value={plan.status} />}</span>
                      <small>{dayTime(plan.time)}</small>
                    </button>
                  );
                })}
              </div>
            ) : workflows.length ? (
              <NoMatch search={word} onClear={() => setSearch("")} />
            ) : (
              <Empty title="저장된 계획이 없습니다">
                <p>Home에서 업무를 요청하면 Runtime이 만든 계획이 이곳에 쌓입니다.</p>
              </Empty>
            )}
          </>
        )
      )}
    </div>
  );
}

const needsAttention = ["needs_review", "failed", "cancelled", "running", "waiting_approval", "paused"];
const runFilters = [
  { label: "전체", keep: () => true },
  { label: "완료", keep: (run: Run) => run.status === "completed" },
  { label: "확인 필요", keep: (run: Run) => needsAttention.includes(runStatus(run)) },
];
const joined = (...parts: (string | false | undefined)[]) => keepDots(parts.filter(Boolean).join(" · "));
const orderOf = (run: PastRun) => run.order !== undefined && `${run.order}번째 실행`;
const filesOf = (run: Run) => run.files.length > 0 && `결과물 ${run.files.length}개`;
/** What every arrangement keeps in the second line. */
const marksOf = (run: Run) => [run.resumed && "이어한 실행", run.hasPartial && run.files.length > 0 && "부분 결과"];
const modeOf = (run: Run) => run.mode !== "live" && modeLabel(run.mode);

type OpenRun = (run: Run) => void;

/** 1안: the runs that ask something of the person, then everything else by day. */
function RunsToCheckFirst({ runs, open }: { runs: PastRun[]; open: OpenRun }) {
  const waiting = runs.filter(runTodo);
  const past = runs.filter(run => !runTodo(run));
  return (
    <>
      {!!waiting.length && (
        <section className="run-part" aria-labelledby="runs-to-check">
          <h2 id="runs-to-check">
            확인할 실행 <span>{waiting.length}</span>
          </h2>
          {waiting.map(run => (
            <button className="record-row todo-row" key={run.runId} title={`Run ${run.runId}`} onClick={() => open(run)}>
              <span>
                <Status value={runStatus(run)} />
              </span>
              <span>
                <strong>{keepDots(run.title)}</strong>
                <small>{joined(runTodo(run)?.text, ...marksOf(run), modeOf(run))}</small>
              </span>
              <span className="run-action">
                {runTodo(run)?.action}
                <ChevronRight size={14} aria-hidden="true" />
              </span>
              <small>{dayTime(run.time)}</small>
            </button>
          ))}
        </section>
      )}
      {!!past.length && (
        <section className="run-part" aria-labelledby="past-runs">
          <h2 id="past-runs">
            지난 실행 <span>{past.length}</span>
          </h2>
          <DayGroups
            days={groupByDay(past)}
            row={run => (
              <button className="record-row run-row past" key={run.runId} title={`Run ${run.runId}`} onClick={() => open(run)}>
                <span>
                  <Status value={runStatus(run)} />
                </span>
                <span>
                  <strong>{keepDots(run.title)}</strong>
                  <small>{joined(orderOf(run), filesOf(run), run.rerun && "그 뒤 다시 실행함", ...marksOf(run), modeOf(run))}</small>
                </span>
                <small>{shortTime(run.time)}</small>
              </button>
            )}
          />
        </section>
      )}
    </>
  );
}

/** 2안: one title for each task, with its runs below. The count is of all its runs, also while a search hides some. */
function RunsByTask({ tasks, runs, open }: { tasks: TaskRuns[]; runs: PastRun[]; open: OpenRun }) {
  return tasks.map(task => {
    const shown = task.runs.filter(run => runs.includes(run));
    if (!shown.length) return null;
    return (
      <section className="run-task" key={task.taskId} aria-label={task.title}>
        <h2>
          {keepDots(task.title)} <span>실행 {task.runs.length}번</span>
        </h2>
        {shown.map(run => (
          <button className="record-row task-run" key={run.runId} title={`Run ${run.runId}`} onClick={() => open(run)}>
            <span>
              <Status value={runStatus(run)} />
            </span>
            <small>{joined(orderOf(run), filesOf(run), ...marksOf(run), modeOf(run))}</small>
            <small>{dayTime(run.time)}</small>
          </button>
        ))}
      </section>
    );
  });
}

/** 3안: the list of the UI spec 2.5. */
function RunsByDay({ runs, open }: { runs: PastRun[]; open: OpenRun }) {
  return (
    <DayGroups
      days={groupByDay(runs)}
      row={run => (
        <button className="record-row run-row" key={run.runId} title={`Run ${run.runId}`} onClick={() => open(run)}>
          <span>
            <Status value={runStatus(run)} />
          </span>
          <span>
            <strong>{keepDots(run.title)}</strong>
            <small>{joined(modeLabel(run.mode), `Run ${run.runId.slice(0, 8)}`, ...marksOf(run))}</small>
          </span>
          <small className="run-files">{run.files.length > 0 && `결과물 ${run.files.length}`}</small>
          <small>{shortTime(run.time)}</small>
        </button>
      )}
    />
  );
}

// Trial only (trial/KAN-93-runs): the person compares three arrangements in the app and picks one.
const runViews = ["확인할 것 먼저", "업무별", "날짜순"] as const;
// Kept while the app is open, so coming back from a run shows the same arrangement.
let lastView: (typeof runViews)[number] = runViews[0];

export function RunsPage() {
  const navigate = useWorkspace(state => state.navigate);
  const [view, setView] = useState(lastView);
  const [filter, setFilter] = useState(runFilters[0]);
  const [search, setSearch] = useState("");
  const { page, fallback } = useList({ action: "list_runs" });
  const tasks = runsByTask(runsOf(page), !page?.warnings.length);
  const known = new Map(tasks.flatMap(task => task.runs.map(run => [run.runId, run])));
  // The order of the reply, newest first.
  const runs = runsOf(page).map(run => known.get(run.runId)!);
  const word = search.trim().toLowerCase();
  const visible = runs.filter(run =>
    (view !== "날짜순" || filter.keep(run)) && `${run.title} ${run.runId} ${statusLabel(runStatus(run))}`.toLowerCase().includes(word));
  const open: OpenRun = run => navigate({ screen: "run", taskId: run.taskId, runId: run.runId });
  return (
    <div className="list-page">
      <ListHead title="Runs">
        {!!runs.length && (
          <>
            <SearchField label="실행 검색" value={search} onChange={setSearch} />
            <div className="tabs" role="group" aria-label="구성 고르기">
              {runViews.map(item => (
                <button key={item} aria-pressed={item === view} onClick={() => setView((lastView = item))}>
                  {item}
                </button>
              ))}
            </div>
            {view === "날짜순" && (
              <div className="tabs" role="group" aria-label="실행 거르기">
                {runFilters.map(item => (
                  <button key={item.label} aria-pressed={item === filter} onClick={() => setFilter(item)}>
                    {item.label} <span>{runs.filter(item.keep).length}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </ListHead>
      {fallback || (
        <>
          <QueryWarnings warnings={page!.warnings} />
          {visible.length ? (
            <div className="record-list" key={view}>
              {view === "확인할 것 먼저" ? <RunsToCheckFirst runs={visible} open={open} />
                : view === "업무별" ? <RunsByTask tasks={tasks} runs={visible} open={open} />
                : <RunsByDay runs={visible} open={open} />}
            </div>
          ) : runs.length ? (
            <NoMatch search={word} onClear={() => setSearch("")} />
          ) : (
            <Empty title="아직 실행 이력이 없습니다">
              <p>계획을 확인하고 실행을 승인하면 기록이 남습니다.</p>
            </Empty>
          )}
        </>
      )}
    </div>
  );
}

const artifactKey = (artifact: Artifact) => `${artifact.taskId}/${artifact.runId}/${artifact.name}`;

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
        <ListHead title="Artifacts" count={page && artifacts.length}>
          {!!artifacts.length && <SearchField label="결과물 검색" value={search} onChange={setSearch} />}
        </ListHead>
        {fallback || (
          <>
            <QueryWarnings warnings={page!.warnings} />
            {visible.length ? (
              <div className="record-list" role="listbox" aria-label="결과물">
                <DayGroups
                  days={days}
                  row={artifact => (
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
                  )}
                />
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

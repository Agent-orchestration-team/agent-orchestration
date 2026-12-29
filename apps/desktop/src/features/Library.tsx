import { runStatus } from "../domain/resumeDisplay";
import { useState } from "react";
import { Plus, Search, ArrowUpRight, FileText, Workflow as WorkflowIcon } from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { Empty, PageHead, Status, statusLabel } from "../components/ui";

import { formatTime, queryErrorMessage, useQuery, type Query, type Warning } from "../domain/workspace";
import { ArtifactPreview } from "./Run";
import { samples } from "./Home";
import { isDesktop } from "../platform/desktop";
import type { FileName } from "../domain/workspace";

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
                    <h2>{workflow.title}</h2>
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
                <button className="button primary" onClick={() => (search ? setSearch("") : s.navigate({ screen: "home" }))}>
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
                        <strong>{run.title}</strong>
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

export function ArtifactsPage() {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate })));
  const [selected, setSelected] = useState<{ taskId: string; runId: string; name: FileName }>();
  const { page, fallback } = useList({ action: "list_artifacts" });
  const artifacts = (page?.items ?? []).filter(item => item.kind === "artifact");
  return (
    <div className="page">
      <PageHead kicker="YOUR OUTPUTS" title="Artifacts" description="완료·검토 필요 실행에서 저장한 Markdown 결과물을 모아 봅니다." />
      {fallback || (
        <>
          <QueryWarnings warnings={page!.warnings} />
          <div className="toolbar">
            <span className="subtle">총 {artifacts.length}개 결과물</span>
            <span className="pill">{storage()}</span>
          </div>
          {artifacts.length ? (
            <div className="artifact-grid">
              {artifacts.map(artifact => (
                <article className="card" key={artifact.taskId + artifact.runId + artifact.name}>
                  <div className="artifact-icon">
                    <FileText size={23} />
                  </div>
                  <h2>{artifact.name}</h2>
                  <p>{artifact.title}</p>
                  <span className="subtle">
                    Markdown · {modeLabel(artifact.mode)} · {when(artifact.time)}
                  </span>
                  <div className="card-actions">
                    <button className="text-button" onClick={() => setSelected(artifact)}>
                      미리보기 <ArrowUpRight size={13} />
                    </button>
                    <button
                      className="text-button"
                      onClick={() => s.navigate({ screen: "run", taskId: artifact.taskId, runId: artifact.runId })}
                    >
                      실행 보기
                    </button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <Empty title="생성된 결과물이 없습니다">
              <p>실행이 끝나면 답변·초안·검토 의견이 여기에 보존됩니다.</p>
            </Empty>
          )}
        </>
      )}
      {selected && <ArtifactPreview {...selected} onClose={() => setSelected(undefined)} />}
    </div>
  );
}

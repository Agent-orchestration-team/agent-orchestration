import { useMemo, useState } from "react";
import {
  ArrowLeft,
  List,
  Network,
  FileText,
  Download as DownloadIcon,
  ArrowUpRight,
  CircleCheck,
  Play,
} from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { useGraphLayout } from "../app/useGraphLayout";
import { Graph } from "../components/Graph";
import { runStatus, savedSteps, resumeDescription, resultDetails } from "../domain/resumeDisplay";
import { StepBadge, Dialog, Download, Empty, PageHead, Status } from "../components/ui";
import MarkdownContent from "../components/markdown/MarkdownContent";
import { runErrorMessage } from "../domain/run";
import {
  closedRequest, decidedNotice, decisionLine, decisionRun, noReason, primaryFile, rejectedToEnd,
  rejectImpactLines, rejectionEnd, requestInputs, runHeading, unreadableRequests, waitingRequests,
} from "../domain/approval";
import { nodeRun, nodeStatuses, stepName, stepNotes } from "../domain/stepStatus";
import { formatTime, queryErrorMessage, useQuery, type FileName, type Step, type Run } from "../domain/workspace";
import { QueryWarnings } from "./Library";
import { PlanLink, StepDetail } from "./Workflow";

const fileLabels: Record<FileName, string> = { "answer.md": "최종 답변", "draft.md": "미완료 초안", "review.md": "검토 의견" };

/** The steps that wait for approval, or one line when their decision is made or the record does not say. */
function ApprovalSummary({ run }: { run: Run }) {
  if (run.status !== "waiting_approval") return null;
  if (run.approvalDecided)
    return (
      <div className="notice small" role="note">
        {decidedNotice}
      </div>
    );
  const waiting = waitingRequests(run);
  return (
    <section className="intervention">
      {waiting ? (
        <>
          <h3>승인을 기다리는 단계 {waiting.length}개</h3>
          {waiting.map(item => (
            <div key={item.node_id}>
              <strong>{stepName(run.graph, item.node_id)}</strong>
              <p className="verbatim">{item.approval_request.reason?.trim() ? item.approval_request.reason : noReason}</p>
            </div>
          ))}
        </>
      ) : (
        <p>{unreadableRequests}</p>
      )}
    </section>
  );
}

/** What one waiting step asks to be approved: its reason, the values it would receive and what rejecting it would do. */
export function ApprovalRequestBox({ run, nodeId }: { run: Run; nodeId: string }) {
  // A new box for each request: values opened in one must not start open in the next, whose ports may have the same names.
  return <ApprovalRequest key={`${run.runId}/${nodeId}`} run={run} nodeId={nodeId} />;
}

function ApprovalRequest({ run, nodeId }: { run: Run; nodeId: string }) {
  const step = nodeRun(run, nodeId);
  const request = step?.status === "waiting_approval" ? step.approval_request : undefined;
  if (!request) return null;
  const name = stepName(run.graph, nodeId);
  const purpose = run.graph?.nodes.find(node => node.id === nodeId)?.task?.purpose;
  const inputs = requestInputs(run, nodeId, request);
  const closed = closedRequest(run);
  return (
    <section className="intervention">
      <div className="eyebrow">승인 요청</div>
      <h3>{closed ? `‘${name}’ 단계는 실행 전 승인을 기다리고 있었습니다.` : `‘${name}’ 단계를 실행하기 전에 승인이 필요합니다.`}</h3>
      {purpose?.trim() && <p className="verbatim">목적: {purpose}</p>}
      <p className="verbatim">{request.reason?.trim() ? `확인 이유: ${request.reason}` : noReason}</p>
      <span className="subtle">{formatTime(request.requested_at)}에 요청</span>
      <h4>승인하면 받는 자료 {inputs.length}개</h4>
      {inputs.map(input =>
        input.value === undefined ? (
          <div className="port-field" key={input.port}>
            <span>IN · {input.port} · 값을 읽지 못했습니다</span>
          </div>
        ) : (
          <details className="advanced" key={input.port}>
            <summary>
              IN · {input.port} · {input.source} · {input.value.length.toLocaleString()}자
            </summary>
            {/* The exact characters the step would receive: not Markdown, not shortened. */}
            <pre className="artifact-preview">{input.value}</pre>
          </details>
        ),
      )}
      {request.missing?.map(item => (
        <div className="port-field" key={item.port}>
          <span>IN · {item.port}</span>
          <small>‘{stepName(run.graph, item.source_node)}’의 결과 · 빠짐</small>
        </div>
      ))}
      {!!request.missing?.length && <p className="subtle">빠진 자료 없이 실행하는 단계입니다.</p>}
      {closed ? (
        <p className="subtle">{closed}</p>
      ) : (
        <>
          <h4>거절하면</h4>
          {rejectImpactLines(run, request).map(line => (
            <p className={line.tone === "subtle" ? "subtle" : undefined} key={line.text}>
              {line.tone === "strong" ? <strong>{line.text}</strong> : line.text}
            </p>
          ))}
        </>
      )}
    </section>
  );
}

export function ArtifactPreview({
  taskId,
  runId,
  name,
  onClose,
}: {
  taskId: string;
  runId: string;
  name: FileName;
  onClose(): void;
}) {
  const revision = useWorkspace(s => s.revision);
  const { page, error } = useQuery({ action: "get_artifact", taskId, runId, name }, revision);
  const artifact = page?.items[0];
  const markdown = artifact?.kind === "artifact" ? artifact.markdown : undefined;
  return (
    <Dialog title={name} onClose={onClose}>
      <p className="subtle">
        {fileLabels[name]} · Markdown{artifact ? ` · ${artifact.title}` : ""}
      </p>
      {error ? (
        <p role="alert">{queryErrorMessage(error)} ({error})</p>
      ) : markdown === undefined ? (
        <p role="status">결과물을 불러오고 있습니다…</p>
      ) : (
        <article className="document compact">
          <MarkdownContent content={markdown} />
        </article>
      )}
      <div className="actions end">
        {/* An empty file is a valid result; only a document still loading (or failed) has nothing to save. */}
        <Download name={name} content={markdown ?? ""} mime="text/markdown" disabled={markdown === undefined}>
          <DownloadIcon size={14} />
          파일 다운로드
        </Download>
      </div>
    </Dialog>
  );
}

function ResultDocument({ run, taskId, runId, partial }: { partial: boolean; run: Run; taskId: string; runId: string }) {
  const revision = useWorkspace(s => s.revision);
  const primary = primaryFile(run);
  const end = rejectedToEnd(run) ? rejectionEnd(run) : undefined;
  const { page, error } = useQuery(primary ? { action: "get_artifact", taskId, runId, name: primary } : null, revision);
  // A run without files queries nothing, so it never counts as loading.
  const loading = !!primary && !page && !error;
  const review = useQuery(primary === "draft.md" && run.files.includes("review.md") ? { action: "get_artifact", taskId, runId, name: "review.md" } : null, revision);
  const text = (item: typeof page) => (item?.items[0]?.kind === "artifact" ? item.items[0].markdown : undefined);
  const body = text(page) ?? Object.values(run.output ?? {}).join("\n\n");
  const reviewText = text(review.page);
  return (
    <article className="document">
      <div className="eyebrow">{primary ? `${primary} · ${fileLabels[primary]}${partial ? " · 부분 결과" : ""}` : "RUN OUTPUT"}</div>
      {end ? (
        // The person chose this end, so it is not shown as an error.
        <div className="notice" role="note">
          {end.rejected ? `${end.rejected} · 실행하지 않은 단계 ${end.notRun}개` : runErrorMessage(run.error!)} <code>{run.error}</code>
        </div>
      ) : run.error && (
        <div className="notice error-notice" role="alert">
          <strong>{runErrorMessage(run.error)}</strong> <code>{run.error}</code>
        </div>
      )}
      {error && (
        <p className="notice error-notice" role="alert">
          {queryErrorMessage(error)} ({error}) 저장된 단계 출력을 대신 보여 줍니다.
        </p>
      )}
      {loading ? (
        <p role="status">결과물을 불러오고 있습니다…</p>
      ) : body.trim() ? (
        <MarkdownContent content={body} />
      ) : (
        <p className="subtle">저장된 결과 본문이 없습니다.</p>
      )}
      {reviewText && (
        <>
          <hr />
          <div className="eyebrow">review.md · 검토 의견</div>
          <MarkdownContent content={reviewText} />
        </>
      )}
    </article>
  );
}

export function RunPage({ taskId, runId }: { taskId: string; runId: string }) {
  const s = useWorkspace(useShallow(state => ({ navigate: state.navigate, revision: state.revision, runResults: state.runResults[runId], select: state.select, selected: state.selected })));
  const [retry, setRetry] = useState(0);
  const { page, error } = useQuery({ action: "get_run", taskId, runId }, s.revision + retry);
  const run = page?.items.find((item): item is Run => item.kind === "run");
  const graph = run?.graph;
  const layout = useGraphLayout(taskId, graph);
  const [view, setView] = useState<"result" | "flow">("result");
  const [list, setList] = useState(false);
  const [tab, setTab] = useState<"activity" | "artifacts">("activity");
  const [artifact, setArtifact] = useState<FileName>();
  const steps = useMemo(() => run?.steps ?? [], [run]);
  const statuses = useMemo(() => (graph && run ? nodeStatuses(graph, run, steps) : {}), [graph, run, steps]);
  const recorded = useMemo(() => graph && run ? savedSteps(graph, run) : [], [graph, run]);
  const notes = useMemo(() => (graph && run ? stepNotes(graph, run) : {}), [graph, run]);
  const session = s.runResults;
  if (!page || !run)
    return (
      <div className="page">
        {error ? (
          <Empty title={queryErrorMessage(error)}>
            <p className="subtle">{error}</p>
            <div className="actions">
              <button className="button secondary" onClick={() => setRetry(n => n + 1)}>
                다시 조회
              </button>
              <button className="button secondary" onClick={() => s.navigate({ screen: "runs" })}>
                실행 이력으로
              </button>
            </div>
          </Empty>
        ) : (
          <div className="loading">실행 기록을 불러오고 있습니다…</div>
        )}
      </div>
    );
  const workSteps = graph?.nodes.filter(node => node.type === "work_step") ?? [];
  const done = workSteps.filter(node => statuses[node.id] === "completed").length;
  const selectedStep = recorded.find(item => item.id === s.selected);
  const status = runStatus(run);
  const reused = new Map<Step, string>();
  for (const node of run.node_runs ?? []) {
    for (const attempt of node.attempts) {
      if (attempt.cause !== "reused" || attempt.status !== "completed" || attempt.step_index === undefined) continue;
      const step = steps[attempt.step_index];
      if (step?.node_id === node.node_id) reused.set(step, node.reused_from?.run_id.slice(0, 8) ?? "");
    }
  }
  const selectedNode = graph?.nodes.find(node => node.id === s.selected);
  const selectedSteps = steps.filter(step => step.node_id === s.selected);
  const decision = decisionRun(run) ?? resumeDescription(run, id => stepName(graph, id));
  const kicker = `${run.mode === "live" ? "LIVE" : run.mode === "demo" ? "DEMO" : "MODE UNKNOWN"}${decision ? ` · ${decision.label}` : ""}`;
  const decided = selectedNode && decisionLine(run, selectedNode.id);
  const time = formatTime(run.time);
  const { metrics, notices, partial } = resultDetails(run);
  if (view === "result")
    return (
      <div className="page result-page">
        <PageHead kicker={`RESULT · ${kicker}`} title={run.title} description="실행 결과와 결과물, 단계별 기록을 확인하세요.">
          <button className="button secondary" onClick={() => setView("flow")}>
            <Network size={14} />
            실행 흐름 보기
          </button>
          {run.hasWorkflow && <PlanLink taskId={taskId} />}
        </PageHead>
        <QueryWarnings warnings={page.warnings} />
        <div className="result-overview">
          <div className="row">
            <div className="step-marks">
              <Status value={status} />
              {partial && <span className="pill">부분 결과</span>}
            </div>
            <span className="subtle">갱신 {time}</span>
          </div>
          {decision?.summary && <span className="subtle">{decision.summary}</span>}
          <h2>{status === "paused" ? "앱이 종료되어 실행이 끝나지 못했습니다." : runHeading(run, session?.message)}</h2>
          {status === "paused" && <p className="notice small">끝난 단계 {done}개의 결과는 이 기록에 남아 있습니다.</p>}
          {notices.map(notice => (
            <div className="notice small" role="note" key={notice}>
              {notice}
            </div>
          ))}
          <div className="result-metrics">
            <span>
              <b>
                {done}/{workSteps.length}
              </b>{" "}
              완료 단계
            </span>
            {metrics.map(([label, count]) => (
              <span key={label}>
                <b>{count}</b> {label}
              </span>
            ))}
            <span>
              <b>{run.files.length}</b> Artifacts
            </span>
            <span>
              <b>{steps.length}</b> Attempts
            </span>
          </div>
          <ApprovalSummary run={run} />
        </div>
        <div className="result-columns">
          <ResultDocument partial={partial} run={run} taskId={taskId} runId={runId} />
          <aside>
            <div className="card">
              <h3>결과물</h3>
              <div className="mini-steps">
                {run.files.map(name => (
                  <button key={name} onClick={() => setArtifact(name)}>
                    <FileText size={14} />
                    {name} · {fileLabels[name]}
                    <ArrowUpRight size={12} />
                  </button>
                ))}
                {!run.files.length && <p className="subtle">저장된 결과물이 없습니다.</p>}
              </div>
            </div>
            <div className="card">
              <h3>결과의 근거</h3>
              <p>
                {run.mode === "demo"
                  ? "Demo 실행 결과는 Runtime의 고정 응답입니다. 실제 AI 답변이 아닙니다."
                  : "각 단계의 결과와 마지막 검토 판정을 실행 흐름에서 확인할 수 있습니다."}
              </p>
              <button className="button secondary wide" onClick={() => setView("flow")}>
                단계별 기록 보기
              </button>
            </div>
            {run.hasWorkflow && (
              <div className="card">
                <h3>다시 실행하려면</h3>
                <p>같은 계획을 새 자료로 다시 실행할 수 있습니다. 기존 실행 기록과 결과물은 그대로 보존됩니다.</p>
                <button className="button secondary wide" onClick={() => s.navigate({ screen: "workflow", taskId })}>
                  <Play size={13} />
                  계획에서 새로 실행
                </button>
              </div>
            )}
          </aside>
        </div>
        <div className="result-bottom">
          <span className="subtle">
            Run {runId.slice(0, 8)} · 계획 {taskId.slice(0, 8)}{decision ? ` · ${decision.from}` : ""} · 변경되지 않는 실행 기록
          </span>
        </div>
        {artifact && <ArtifactPreview taskId={taskId} runId={runId} name={artifact} onClose={() => setArtifact(undefined)} />}
      </div>
    );
  return (
    <div className="workflow-page">
      <header className="workflow-bar">
        <div className="workflow-title">
          <button className="icon-button" aria-label="실행 이력으로" onClick={() => s.navigate({ screen: "runs" })}>
            <ArrowLeft size={17} />
          </button>
          <div>
            <div className="eyebrow">WORKFLOW RUN · {kicker} · 읽기 전용 기록</div>
            <h1>{run.title}</h1>
          </div>
          <Status value={status} />
        </div>
        <div className="actions">
          <button className="button primary" onClick={() => setView("result")}>
            결과 보기 <ArrowUpRight size={14} />
          </button>
        </div>
      </header>
      <div className="run-progress">
        <span style={{ width: `${workSteps.length ? (done / workSteps.length) * 100 : 0}%` }} />
      </div>
      <QueryWarnings warnings={page.warnings} />
      <div className="workspace-grid">
        <section className="canvas-side">
          <div className="canvas-toolbar">
            <div className="view-tabs">
              <button className={!list ? "active" : ""} aria-pressed={!list} onClick={() => setList(false)}>
                <Network size={14} />
                Canvas
              </button>
              <button className={list ? "active" : ""} aria-pressed={list} onClick={() => setList(true)}>
                <List size={14} />
                Steps
              </button>
            </div>
            <span className="subtle">
              {done}/{workSteps.length} 완료 · 실행 당시 계획 Snapshot
            </span>
          </div>
          <div className="graph-container">
            {graph ? (
              <Graph graph={graph} positions={layout.positions} statuses={statuses} notes={notes} steps={recorded} list={list} selected={s.selected} onSelect={s.select} />
            ) : (
              <Empty title="실행 당시 그래프가 저장되지 않았습니다">
                <p>오른쪽 Activity에서 단계 결과를 확인하세요.</p>
              </Empty>
            )}
          </div>
          <div className="run-footer-note">
            <CircleCheck size={14} />
            <span>실행이 끝난 뒤 저장된 단계 결과를 표시합니다. 실시간 진행·중단·재개는 아직 지원하지 않습니다.</span>
          </div>
        </section>
        <aside className="inspector run-inspector">
          <div className="inspector-tabs">
            <button
              className={tab === "activity" ? "active" : ""}
              onClick={() => {
                setTab("activity");
                s.select(undefined);
              }}
            >
              Activity
            </button>
            <button
              className={tab === "artifacts" ? "active" : ""}
              onClick={() => {
                setTab("artifacts");
                s.select(undefined);
              }}
            >
              Artifacts <span>{run.files.length}</span>
            </button>
          </div>
          <div className="inspector-content">
            <ApprovalSummary run={run} />
            {rejectedToEnd(run) ? (
              <section className="intervention">
                <h3>{runErrorMessage(run.error!)}</h3>
                {rejectionEnd(run).rejected && <p>{rejectionEnd(run).rejected}</p>}
                <span className="subtle">완료된 단계의 결과는 보존됩니다.</span>
              </section>
            ) : run.error && (
              <section className="intervention error">
                <h3>{runErrorMessage(run.error)}</h3>
                <p>
                  <code>{run.error}</code>
                </p>
                <span className="subtle">완료된 단계의 결과는 보존됩니다.</span>
              </section>
            )}
            {selectedNode && graph ? (
              <>
                {selectedStep ? <StepBadge step={selectedStep} /> : <Status value={statuses[selectedNode.id] ?? "pending"} />}
                {selectedStep?.detail && <p className="subtle">{selectedStep.detail}</p>}
                {!!selectedStep?.missing?.length && <p className="notice small">일부 입력으로 실행했습니다. 빠진 갈래의 내용은 이 단계 결과에 들어 있지 않습니다.</p>}
                {decided && <p className="subtle">{decided}</p>}
                <ApprovalRequestBox run={run} nodeId={selectedNode.id} />
                <StepDetail graph={graph} node={selectedNode} missing={selectedStep?.missing} />
                <h3>Attempts</h3>
                {selectedSteps.map(step => (
                  <div className="attempt-card" key={step.attempt}>
                    <div className="row">
                      <strong>Attempt #{step.attempt}</strong>
                      {reused.has(step) && <span className="pill">재사용</span>}
                      {step.verdict && <Status value={step.verdict} />}
                    </div>
                    {reused.get(step) && <p className="subtle">Run {reused.get(step)}의 결과</p>}
                    {step.issues.map((issue, i) => (
                      <p className="error-text" key={i}>
                        {issue}
                      </p>
                    ))}
                    {Object.entries(step.outputs).map(([port, text]) => (
                      <details key={port}>
                        <summary>OUT · {port}</summary>
                        <MarkdownContent content={text} />
                      </details>
                    ))}
                  </div>
                ))}
                {!selectedSteps.length && <p className="subtle">이 단계의 실행 기록이 없습니다.</p>}
              </>
            ) : tab === "artifacts" ? (
              run.files.length ? (
                run.files.map(name => (
                  <button className="artifact-row" key={name} onClick={() => setArtifact(name)}>
                    <FileText size={18} />
                    <span>
                      <strong>{name}</strong>
                      <small>{fileLabels[name]} · Markdown</small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                ))
              ) : (
                <Empty title="저장된 결과물이 없습니다">
                  <p>실패하거나 중단된 실행은 결과물이 없을 수 있습니다.</p>
                </Empty>
              )
            ) : (
              <>
                <div className="row section-heading">
                  <h3>실행 활동</h3>
                  <span className="subtle">{steps.length} attempts</span>
                </div>
                <div className="activity-list">
                  {steps.map(step => (
                    <button className="activity-item" key={`${step.node_id}:${step.attempt}`} onClick={() => s.select(step.node_id)}>
                      <span className={`activity-dot ${!reused.has(step) && (step.verdict === "needs_revision" || step.issues.length) ? "error" : "done"}`} />
                      <div>
                        <strong>{stepName(graph, step.node_id)}</strong>
                        <p>
                          시도 {step.attempt}{reused.has(step) && " · 재사용"}
                          {step.verdict ? ` · 검토 ${step.verdict === "pass" ? "통과" : "수정 필요"}` : ""}
                          {step.issues.length ? ` · 확인 항목 ${step.issues.length}` : ""}
                        </p>
                      </div>
                    </button>
                  ))}
                  {!steps.length && <p className="subtle">저장된 단계 기록이 없습니다.</p>}
                </div>
              </>
            )}
          </div>
          <div className="inspector-footer">
            <span className="subtle">{run.mode === "demo" ? "Demo · 고정 응답 · 실제 Tool 실행 없음" : run.mode === "live" ? "Live · 텍스트 작업만 실행" : "MODE UNKNOWN"}</span>
            <button className="button secondary wide" onClick={() => setView("result")}>
              결과 문서 보기 <ArrowUpRight size={13} />
            </button>
          </div>
        </aside>
      </div>
      {artifact && <ArtifactPreview taskId={taskId} runId={runId} name={artifact} onClose={() => setArtifact(undefined)} />}
    </div>
  );
}

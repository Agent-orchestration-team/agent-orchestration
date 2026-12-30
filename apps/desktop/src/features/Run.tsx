import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import {
  ArrowLeft,
  List,
  Network,
  FileText,
  Download as DownloadIcon,
  ArrowUpRight,
} from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { keepDots } from "../components/keepDots";
import { useOverflow } from "../components/useOverflow";
import { useInspectorPanel } from "../app/inspectorPanel";
import { useGraphLayout } from "../app/useGraphLayout";
import { Graph } from "../components/Graph";
import { InspectorSplit, PanelToggle } from "../components/InspectorSplit";
import { InspectorTabs, tabPanel } from "../components/InspectorTabs";
import { runStatus, savedSteps, resumeDescription, resultDetails } from "../domain/resumeDisplay";
import { StepBadge, Dialog, Download, Empty, Status } from "../components/ui";
import MarkdownContent from "../components/markdown/MarkdownContent";
import { runErrorMessage } from "../domain/run";
import { isDesktop } from "../platform/desktop";
import {
  actionableRequests, type Choices,
  closedRequest, decidedNotice, decisionLine, decisionRun, noReason, primaryFile, rejectedToEnd,
  rejectImpactLines, rejectionEnd, requestInputs, runHeading, unreadableRequests, waitingRequests,
} from "../domain/approval";
import { nodeRun, nodeStatuses, stepName, stepNotes } from "../domain/stepStatus";
import { formatTime, queryErrorMessage, useQuery, type FileName, type Step, type Run } from "../domain/workspace";
import { QueryWarnings } from "./Library";
import { CanvasCaption, PlanLink, StepDetail } from "./Workflow";

export const fileLabels: Record<FileName, string> = { "answer.md": "최종 답변", "draft.md": "미완료 초안", "review.md": "검토 의견" };

/** The steps that wait for approval, or one line when their decision is made or the record does not say. */
function ApprovalSummary({ run, choices, inspect, primary }: { run: Run; choices: Choices; inspect(id: string): void; primary: boolean }) {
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
              <button className="approval-link" onClick={() => inspect(item.node_id)}
                aria-label={`${stepName(run.graph, item.node_id)} 승인 요청 보기`}>
                <strong>{stepName(run.graph, item.node_id)}</strong>
              </button>
              {choices.has(item.node_id) && <span className="pill">{choices.get(item.node_id) === "approve" ? "승인 선택" : "거절 선택"}</span>}
              <p className="verbatim">{item.approval_request.reason?.trim() ? item.approval_request.reason : noReason}</p>
            </div>
          ))}
          {!actionableRequests(run) ? <p>실행 모드, 계획 또는 대기 단계를 확인할 수 없어 결정할 수 없습니다.</p>
            : !isDesktop() && <p>데스크톱 앱에서 결정할 수 있습니다.</p>}
          {primary && <button className="button primary" onClick={() => inspect(waiting[0].node_id)}>승인 요청 보기</button>}
        </>
      ) : (
        <p>{unreadableRequests}</p>
      )}
    </section>
  );
}

function ApprovalActions({ run, nodeId, choices, change }: {
  run: Run; nodeId: string; choices: Choices; change(next: Choices): void;
}) {
  const [confirming, setConfirming] = useState(false);
  const notes = useRef<HTMLDivElement>(null);
  const scrolls = useOverflow(notes, choices);
  const job = useWorkspace(state => state.job);
  const submit = useWorkspace(state => state.submitApproval);
  const waiting = actionableRequests(run);
  if (!waiting?.some(step => step.node_id === nodeId) || !isDesktop()) return null;
  const selected = waiting.filter(step => choices.has(step.node_id));
  const rejecting = selected.some(step => choices.get(step.node_id) === "reject");
  const send = () => {
    setConfirming(false);
    // The job now holds what is being sent and shows it until the reply. After that the choice starts over.
    void submit(run, choices);
    change(new Map());
  };
  const mode = run.mode === "live" ? "Live · 이어 실행하면 모델 사용량이 발생할 수 있습니다." : "Demo · 고정 응답";
  return (
    <div className="approval-actions">
      <fieldset disabled={!!job}>
        <legend><span className="decision-name" title={stepName(run.graph, nodeId)}>{stepName(run.graph, nodeId)} 단계 결정</span></legend>
        {(["none", "approve", "reject"] as const).map(value => (
          <label key={value}>
            <input type="radio" name="approval-choice" value={value} checked={(choices.get(nodeId) ?? "none") === value}
              onChange={() => {
                const next = new Map(choices);
                if (value === "none") next.delete(nodeId);
                else next.set(nodeId, value);
                change(next);
              }} />
            {value === "none" ? "미선택" : value === "approve" ? "승인" : "거절"}
          </label>
        ))}
      </fieldset>
      <div className="approval-notes" ref={notes} tabIndex={scrolls ? 0 : undefined}>
        {/* The Demo words are not a sentence, so the next one starts its own line. */}
        <p className="subtle">{mode}{run.mode === "live" ? " " : <br />}원래 기록은 보존하고 새 실행으로 이어갑니다.</p>
        {waiting.length > 1 && <p className="subtle">선택한 단계만 함께 제출합니다. 실행이 계속되면 미선택 단계는 다시 승인을 기다립니다.</p>}
        <div role="status">
          {selected.map(({ node_id }) => (
            <div className="decision" key={node_id}>
              <span className="decision-name" title={stepName(run.graph, node_id)}>{stepName(run.graph, node_id)}</span>
              <span>{"\u00a0"}· {choices.get(node_id) === "approve" ? "승인" : "거절"}</span>
            </div>
          ))}
        </div>
      </div>
      <button className="button primary wide" disabled={!!job || !selected.length} onClick={() => rejecting ? setConfirming(true) : send()}>
        {rejecting ? "거절 포함 결정 확인" : "승인 제출"} · {selected.length}개
      </button>
      {confirming && rejecting && <Dialog title="거절을 포함해 제출할까요?" onClose={() => setConfirming(false)}>
        <p>{keepDots(`${run.title} · Run ${run.runId.slice(0, 8)}`)}</p>
        <p>{mode}</p>
        {selected.map(({ node_id, approval_request }) => (
          <section key={node_id}>
            <h3>{stepName(run.graph, node_id)} · {choices.get(node_id) === "reject" ? "거절" : "승인"}</h3>
            {choices.get(node_id) === "reject" && rejectImpactLines(run, approval_request).map(line => <p key={line.text}>{line.text}</p>)}
          </section>
        ))}
        <div className="actions end">
          <button className="button secondary" onClick={() => setConfirming(false)}>돌아가기</button>
          <button className="button primary" disabled={!!job} onClick={send}>거절 포함 제출</button>
        </div>
      </Dialog>}
    </div>
  );
}

/** What one waiting step asks to be approved: its reason, the values it would receive and what rejecting it would do. */
type RequestProps = { run: Run; nodeId: string; focusRef?: Ref<HTMLHeadingElement> };
export function ApprovalRequestBox({ run, nodeId, focusRef }: RequestProps) {
  // A new box for each request: values opened in one must not start open in the next, whose ports may have the same names.
  return <ApprovalRequest key={`${run.runId}/${nodeId}`} run={run} nodeId={nodeId} focusRef={focusRef} />;
}

function ApprovalRequest({ run, nodeId, focusRef }: RequestProps) {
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
      <h3 ref={focusRef} tabIndex={-1}>{closed ? `‘${name}’ 단계는 실행 전 승인을 기다리고 있었습니다.` : `‘${name}’ 단계를 실행하기 전에 승인이 필요합니다.`}</h3>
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
              {keepDots(`IN · ${input.port} · ${input.source} · ${input.value.length.toLocaleString()}자`)}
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

/** Reads one saved document. The preview dialog and the Artifacts page share it. */
export function useArtifact(taskId: string, runId: string, name: FileName, retry = 0) {
  const revision = useWorkspace(s => s.revision);
  const { page, error } = useQuery({ action: "get_artifact", taskId, runId, name }, revision + retry);
  const artifact = page?.items[0];
  return { error, title: artifact?.title, markdown: artifact?.kind === "artifact" ? artifact.markdown : undefined };
}

export function ArtifactContent({ error, markdown, className }: { error?: string; markdown?: string; className: string }) {
  if (error) return <p role="alert">{queryErrorMessage(error)} ({error})</p>;
  if (markdown === undefined) return <p role="status">결과물을 불러오고 있습니다…</p>;
  return (
    <article className={className}>
      <MarkdownContent content={markdown} />
    </article>
  );
}

/** An empty file is a valid result; only a document still loading (or failed) has nothing to save. */
export function ArtifactDownload({ name, markdown, children }: { name: FileName; markdown?: string; children: string }) {
  return (
    <Download name={name} content={markdown ?? ""} mime="text/markdown" disabled={markdown === undefined}>
      <DownloadIcon size={14} />
      {children}
    </Download>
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
  const { error, title, markdown } = useArtifact(taskId, runId, name);
  return (
    <Dialog title={name} onClose={onClose}>
      <p className="subtle">
        {fileLabels[name]} · Markdown{title === undefined ? "" : ` · ${title}`}
      </p>
      <ArtifactContent error={error} markdown={markdown} className="document" />
      <div className="actions end">
        <ArtifactDownload name={name} markdown={markdown}>
          파일 다운로드
        </ArtifactDownload>
      </div>
    </Dialog>
  );
}

function ResultDocument({ run, taskId, runId, partial }: { partial: boolean; run: Run; taskId: string; runId: string }) {
  const revision = useWorkspace(s => s.revision);
  const primary = primaryFile(run);
  const { page, error } = useQuery(primary ? { action: "get_artifact", taskId, runId, name: primary } : null, revision);
  // A run without files queries nothing, so it never counts as loading.
  const loading = !!primary && !page && !error;
  const review = useQuery(primary === "draft.md" && run.files.includes("review.md") ? { action: "get_artifact", taskId, runId, name: "review.md" } : null, revision);
  const text = (item: typeof page) => (item?.items[0]?.kind === "artifact" ? item.items[0].markdown : undefined);
  const body = text(page) ?? Object.values(run.output ?? {}).join("\n\n");
  const reviewText = text(review.page);
  if (!primary && !body.trim())
    return (
      <p className="result-document">
        {run.status === "waiting_approval" ? "아직 결과 문서가 없습니다." : "저장된 결과 문서가 없습니다."} 끝난 단계의 결과는 실행 흐름에서 볼 수 있습니다.
      </p>
    );
  return (
    <article className="artifact-document result-document">
      <div className="eyebrow">{primary ? `${primary} · ${fileLabels[primary]}${partial ? " · 부분 결과" : ""}` : "RUN OUTPUT"}</div>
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

/**
 * A text that a narrow window shows shorter. It is read aloud whole, once, in both. The title is on the texts:
 * on what holds them, a narrow window would read it as a description after the same text.
 */
function NarrowText({ full, short }: { full: string; short: string }) {
  return (
    <>
      <span className="full-text" title={full}>{full}</span>
      <span className="short-text" title={full} aria-hidden="true">{short}</span>
    </>
  );
}

const demoNotice = "Demo의 고정 응답이며 실제 AI 답변이 아닙니다";

/** The time of the run. A narrow window shows that of a Demo run without year and seconds: its notice needs the room. */
function RunTime({ run }: { run: Run }) {
  const time = formatTime(run.time);
  const short = run.mode === "demo" && /^\d+\. (.+):\d+$/.exec(time)?.[1];
  return (
    <time dateTime={run.time} title={short ? undefined : time}>
      {short ? <NarrowText full={time} short={short} /> : time}
    </time>
  );
}

/** Why the run ended early. */
function RunError({ run }: { run: Run }) {
  if (!run.error) return null;
  const end = rejectedToEnd(run) ? rejectionEnd(run) : undefined;
  return end ? (
    // The person chose this end, so it is not shown as an error.
    <div className="notice" role="note">
      {end.rejected ? `${end.rejected} · 실행하지 않은 단계 ${end.notRun}개` : runErrorMessage(run.error)} <code>{run.error}</code>
    </div>
  ) : (
    <div className="notice error-notice" role="alert">
      <strong>{runErrorMessage(run.error)}</strong> <code>{run.error}</code>
    </div>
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
  const panel = useInspectorPanel();
  const [list, setList] = useState(false);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const panelId = useId();
  const content = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<"activity" | "artifacts">("activity");
  const [artifact, setArtifact] = useState<FileName>();
  const steps = useMemo(() => run?.steps ?? [], [run]);
  const statuses = useMemo(() => (graph && run ? nodeStatuses(graph, run, steps) : {}), [graph, run, steps]);
  const recorded = useMemo(() => graph && run ? savedSteps(graph, run) : [], [graph, run]);
  const notes = useMemo(() => (graph && run ? stepNotes(graph, run) : {}), [graph, run]);
  const session = s.runResults;
  const [draft, setDraft] = useState<{ run: Run; choices: Choices }>();
  const requestTitle = useRef<HTMLHeadingElement>(null);
  const failure = useWorkspace(state => state.approvalFailure);
  const failedHere = failure?.taskId === taskId && failure.runId === runId;
  // useQuery keeps the old page visible while refreshing. Only a newly decoded page can unlock decisions.
  const [retryPage, setRetryPage] = useState<typeof page>();
  useEffect(() => {
    if (!retryPage || !run || page === retryPage) return;
    setRetryPage(undefined);
    if (failedHere) useWorkspace.setState({ approvalFailure: undefined });
  }, [retryPage, run, page, failedHere]);
  const openPanel = panel.setOpen;
  useEffect(() => {
    // The failure is told in the panel, which may have been folded while waiting.
    if (failedHere) openPanel(true);
  }, [failedHere, openPanel]);
  const sending = useWorkspace(state => state.job?.kind === "approve" && state.job.taskId === taskId && state.job.runId === runId ? state.job : undefined);
  const submitting = !!sending;
  useLayoutEffect(() => {
    // Another step or tab starts at its top. That a decision is being sent, or was not, is also told there,
    // while its button stays in view however far the request is scrolled. The focus stays where it is.
    if (content.current) content.current.scrollTop = 0;
  }, [s.selected, tab, submitting, failedHere]);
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
  const activeTab = selectedNode ? "step" : tab;
  // Nothing chosen yet: a step that waits for a decision comes before the first one.
  const stepToOpen = selectedNode ?? workSteps.find(node => statuses[node.id] === "waiting_approval") ?? workSteps[0];
  // The last attempt first.
  const attempts = steps.filter(step => step.node_id === s.selected).reverse();
  const decision = decisionRun(run) ?? resumeDescription(run, id => stepName(graph, id));
  const kicker = `${run.mode === "live" ? "LIVE" : run.mode === "demo" ? "DEMO" : "MODE UNKNOWN"}${decision ? ` · ${decision.label}` : ""}`;
  const decided = selectedNode && decisionLine(run, selectedNode.id);
  const { metrics, notices, partial } = resultDetails(run);
  const choices: Choices = sending?.choices ?? (draft?.run === run ? draft.choices : new Map());
  // While a decision can be made, its submit button is the one primary button.
  const deciding = isDesktop() && !!actionableRequests(run) && !failedHere && !retryPage;
  const summary = (
    <>
      {submitting && <p role="status">결정을 제출하고 새 실행을 기다리고 있습니다…</p>}
      {failedHere && (
        <div className="notice error-notice" role="alert">
          <p>{failure.message}</p>
          <button className="button secondary" disabled={!!retryPage} onClick={() => {
            setDraft(undefined);
            setRetryPage(page);
            setTab("activity");
            s.select(undefined);
            setRetry(n => n + 1);
          }}>{retryPage ? "조회 중…" : "다시 조회"}</button>
        </div>
      )}
      {(view === "result" || activeTab === "activity") && <ApprovalSummary run={run} choices={choices} primary={view === "result" && deciding} inspect={id => {
        s.select(id);
        setView("flow");
        // The request is in the panel, which may have been folded before.
        panel.setOpen(true);
        requestAnimationFrame(() => requestTitle.current?.focus());
      }} />}
    </>
  );
  if (view === "result") {
    const heading = status === "paused" ? "앱이 종료되어 실행이 끝나지 못했습니다." : runHeading(run, session?.message);
    return (
      <div className="result-page">
        <div className="result-scroll">
          <header className="result-head">
            <div>
              <div className="eyebrow">RESULT · {kicker}</div>
              <h1>{keepDots(run.title)}</h1>
            </div>
            <div className="actions">
              {run.hasWorkflow && <PlanLink taskId={taskId} />}
              <button className={`button ${deciding ? "secondary" : "primary"}`} onClick={() => setView("flow")}>
                <Network size={14} />
                실행 흐름 보기
              </button>
            </div>
          </header>
          <QueryWarnings warnings={page.warnings} />
          <div className="result-overview">
            <div className="result-metrics">
              <div className="step-marks">
                <Status value={status} />
                {partial && <span className="pill">부분 결과</span>}
              </div>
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
                <b>{run.files.length}</b> 결과물
              </span>
              <span>
                <b>{steps.length}</b> 시도
              </span>
              <RunTime run={run} />
              {run.mode === "demo" && (
                <small>
                  <NarrowText full={demoNotice} short="Demo 고정 응답" />
                </small>
              )}
            </div>
            {decision?.summary && <span className="subtle">{keepDots(decision.summary)}</span>}
            {heading && <h2>{heading}</h2>}
            {status === "paused" && <p className="notice small">끝난 단계 {done}개의 결과는 이 기록에 남아 있습니다.</p>}
            {notices.map(notice => (
              <div className="notice small" role="note" key={notice}>
                {notice}
              </div>
            ))}
            <RunError run={run} />
            {summary}
          </div>
          <div className="result-columns">
            {!!run.files.length && (
              <section className="result-files">
                <h2>결과물</h2>
                {run.files.map(name => (
                  <button className="record-row" key={name} onClick={() => setArtifact(name)}>
                    <strong>{fileLabels[name]}</strong>
                    <small>{name}</small>
                  </button>
                ))}
              </section>
            )}
            <ResultDocument partial={partial} run={run} taskId={taskId} runId={runId} />
            <aside className="result-info">
              {!!run.files.length && (
                <>
                  <h2>결과의 근거</h2>
                  <p>각 단계의 결과와 마지막 검토 판정은 실행 흐름에서 볼 수 있습니다.</p>
                </>
              )}
              {run.hasWorkflow && (
                <>
                  <h2>다시 실행</h2>
                  <p>관련 계획에서 새 자료로 다시 실행할 수 있습니다. 이 기록은 바뀌지 않습니다.</p>
                </>
              )}
              <h2>기록</h2>
              <p>{keepDots(`Run ${runId.slice(0, 8)} · 계획 ${taskId.slice(0, 8)}${decision ? ` · ${decision.from}` : ""} · 변경되지 않는 실행 기록`)}</p>
            </aside>
          </div>
        </div>
        {artifact && <ArtifactPreview taskId={taskId} runId={runId} name={artifact} onClose={() => setArtifact(undefined)} />}
      </div>
    );
  }
  return (
    <div className="workflow-page">
      <header className="workflow-bar">
        <div className="workflow-title">
          <button className="icon-button" aria-label="실행 이력으로" title="실행 이력으로" onClick={() => s.navigate({ screen: "runs" })}>
            <ArrowLeft size={17} />
          </button>
          <div>
            <div className="eyebrow">WORKFLOW RUN · {kicker} · 읽기 전용 기록</div>
            <h1 title={run.title}>{run.title}</h1>
          </div>
          <Status value={status} />
        </div>
        <div className="actions">
          <button className={`button ${deciding ? "secondary" : "primary"}`} onClick={() => setView("result")}>
            결과 보기 <ArrowUpRight size={14} />
          </button>
        </div>
      </header>
      <div className="run-progress">
        <span style={{ width: `${workSteps.length ? (done / workSteps.length) * 100 : 0}%` }} />
      </div>
      <QueryWarnings warnings={page.warnings} />
      <InspectorSplit panel={panel}>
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
            <div className="actions">
              <span className="subtle">{done}/{workSteps.length} 완료</span>
              {!panel.open && <PanelToggle panel={panel} />}
            </div>
          </div>
          <div className="graph-container">
            {graph ? (
              <Graph graph={graph} positions={layout.positions} statuses={statuses} notes={notes} steps={recorded} list={list} tools={tools} selected={s.selected} onSelect={s.select} />
            ) : (
              <Empty title="실행 당시 그래프가 저장되지 않았습니다">
                <p>오른쪽 Activity에서 단계 결과를 확인하세요.</p>
              </Empty>
            )}
          </div>
          <CanvasCaption setTools={setTools} parts={[
            ...(graph ? [`${graph.nodes.length}단계 · ${graph.edges.length}개 연결`, "실행 당시 계획"] : []),
            "실행이 끝난 뒤 저장된 단계 결과를 표시합니다",
          ]} />
        </section>
        {panel.open && (
          <>
            <div className="inspector-tabs">
              <InspectorTabs
                panel={panelId}
                active={activeTab}
                tabs={[
                  { id: "activity", label: "Activity" },
                  { id: "step", label: "Step", disabled: !stepToOpen },
                  { id: "artifacts", label: <>Artifacts <span>{run.files.length}</span></> },
                ]}
                onSelect={id => {
                  if (id !== "step") setTab(id);
                  s.select(id === "step" ? stepToOpen?.id : undefined);
                }}
              />
              <PanelToggle panel={panel} />
            </div>
            <div className="inspector-content" ref={content} {...tabPanel(panelId, activeTab)}>
              {summary}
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
                  <ApprovalRequestBox run={run} nodeId={selectedNode.id} focusRef={requestTitle} />
                  <StepDetail graph={graph} node={selectedNode} missing={selectedStep?.missing}>
                    {selectedStep ? <StepBadge step={selectedStep} /> : <Status value={statuses[selectedNode.id] ?? "pending"} />}
                    {selectedStep?.detail && <p className="subtle">{selectedStep.detail}</p>}
                    {!!selectedStep?.missing?.length && <p className="notice small">일부 입력으로 실행했습니다. 빠진 갈래의 내용은 이 단계 결과에 들어 있지 않습니다.</p>}
                    {decided && <p className="subtle">{decided}</p>}
                    {(attempts.length > 0 || (selectedNode.type === "work_step" && statuses[selectedNode.id] !== "waiting_approval")) && (
                      <div className="inspector-section">
                        <h3>이 단계의 결과</h3>
                        {attempts.map((step, i) => (
                          <details className="attempt" key={step.attempt} open={i === 0}>
                            <summary>
                              Attempt #{step.attempt}
                              {reused.has(step) && <span className="pill">재사용</span>}
                              {step.verdict && <Status value={step.verdict} />}
                            </summary>
                            {reused.get(step) && <p className="subtle">Run {reused.get(step)}의 결과</p>}
                            {step.issues.map((issue, j) => (
                              <p className="error-text" key={j}>
                                {issue}
                              </p>
                            ))}
                            {Object.entries(step.outputs).map(([port, text]) => (
                              <div className="attempt-card" key={port}>
                                <div className="subtle">OUT · {port}</div>
                                <MarkdownContent content={text} />
                              </div>
                            ))}
                          </details>
                        ))}
                        {!attempts.length && <p className="subtle">이 단계의 실행 기록이 없습니다.</p>}
                      </div>
                    )}
                  </StepDetail>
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
                            {keepDots(`시도 ${step.attempt}${reused.has(step) ? " · 재사용" : ""}${
                              step.verdict ? ` · 검토 ${step.verdict === "pass" ? "통과" : "수정 필요"}` : ""}${
                              step.issues.length ? ` · 확인 항목 ${step.issues.length}` : ""}`)}
                          </p>
                        </div>
                      </button>
                    ))}
                    {!steps.length && <p className="subtle">저장된 단계 기록이 없습니다.</p>}
                  </div>
                </>
              )}
            </div>
            {selectedNode && !failedHere && !retryPage && (
              <ApprovalActions key={selectedNode.id} run={run} nodeId={selectedNode.id} choices={choices} change={next => setDraft({ run, choices: next })} />
            )}
          </>
        )}
      </InspectorSplit>
      {artifact && <ArtifactPreview taskId={taskId} runId={runId} name={artifact} onClose={() => setArtifact(undefined)} />}
    </div>
  );
}

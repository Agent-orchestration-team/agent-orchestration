import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Plus,
  Play,
  List,
  Network,
  ShieldCheck,
  ChevronRight,
  FileText,
  Upload,
  LoaderCircle,
  RotateCcw,
  Undo2,
  Redo2,
  ArrowUpRight,
} from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { useGraphLayout } from "../app/useGraphLayout";
import { Graph, stepLabel } from "../components/Graph";
import { Dialog, Empty, Status, StepBadge, statusLabel } from "../components/ui";
import type { StepProgress } from "../domain/stepProgress";
import { canRemoveStep, portNames } from "../domain/graphEdit";
import { useGraphEditor } from "../app/useGraphEditor";
import MarkdownContent from "../components/markdown/MarkdownContent";
import { attachmentTypes, readTextFiles } from "../domain/attachments";
import { approvalPointIssue, approvalPoints, runStatus } from "../domain/approval";
import { inputProblem, inputLimit, type InputField } from "../domain/run";
import { isApprovalPoint } from "../domain/stepStatus";
import { formatTime, queryErrorMessage, useQuery, type Graph as Plan, type GraphNode, type Run } from "../domain/workspace";
import { QueryWarnings } from "./Library";

/** Inputs the person must provide: the input node's ports, except the request itself. */
export function planInputs(graph: Plan | null | undefined): InputField[] {
  const input = graph?.nodes.find(node => node.type === "input");
  return (input?.output_ports ?? [])
    .filter(port => port.name !== "user_request")
    .map(port => ({ name: port.name, description: port.description ?? "", required: port.required ?? true, type: port.type ?? "text" }));
}

function ProgressBar({ progress }: { progress: StepProgress }) {
  const { steps, revisions } = progress;
  const done = steps.filter(step => step.status === "Completed" && !step.requested).length;
  const running = steps.filter(step => step.status === "Running").map(step => ` · ‘${step.name}’ 실행 중`).join("");
  const revision = revisions ? ` · 자동 수정 ${revisions}/2` : "";
  return (
    <div className="run-progress" role="progressbar" aria-valuenow={done} aria-valuemax={steps.length}
      aria-label={`${steps.length}단계 중 ${done}단계 완료${running}${revision}`}>
      <span style={{ width: `${(done / steps.length) * 100}%` }} />
    </div>
  );
}

function ProgressPreview({ progress }: { progress: StepProgress }) {
  const { steps, revisions } = progress;
  const current = steps.flatMap((step, index) =>
    step.status === "Running" ? [`‘${step.name}’(${index + 1}/${steps.length})`] : [],
  );
  return (
    <>
      <div className="notice small" role="status">
        <strong>{current.length ? `실행 중 · ${current.join(", ")}` : "실행 중"}</strong>
        {revisions > 0 && <div>검토가 수정을 요청했습니다 · 자동 수정 {revisions}/2</div>}
      </div>
      <div className="activity-list step-activity">
        {steps.map(step => (
          <div className="activity-item" key={step.id}>
            <span className={`activity-dot ${step.status === "Completed" ? "done" : step.status === "Failed" ? "error" : ""}`} />
            <strong>{step.name}</strong>
            <StepBadge step={step} />
          </div>
        ))}
      </div>
    </>
  );
}

export function WorkflowPage({ taskId }: { taskId: string }) {
  const progress = useWorkspace(state => state.job?.taskId === taskId ? state.progress : undefined);
  const s = useWorkspace(useShallow(state => ({ inputs: state.inputs[taskId], job: state.job, navigate: state.navigate, plans: state.plans[taskId], revision: state.revision, runErrors: state.runErrors[taskId], runPlan: state.runPlan, select: state.select, selected: state.selected })));
  const [retry, setRetry] = useState(0);
  const { page, error } = useQuery({ action: "get_workflow", taskId }, s.revision + retry);
  const workflow = page?.items.find(item => item.kind === "workflow");
  const original = workflow?.kind === "workflow" ? workflow.graph : undefined;
  const layout = useGraphLayout(taskId, original);
  const editor = useGraphEditor(taskId, workflow, layout.positions);
  const save = editor.state;
  const mac = navigator.platform.startsWith("Mac");
  const undoLabel = mac ? "되돌리기 (⌘Z)" : "되돌리기 (Ctrl+Z)";
  const redoLabel = mac ? "다시 하기 (⇧⌘Z)" : "다시 하기 (Ctrl+Y)";
  const running = s.job?.kind === "run" && s.job.taskId === taskId;
  const editProblem = running ? "실행 중에는 편집할 수 없습니다."
    : workflow?.status !== "draft" ? `${statusLabel(workflow?.status ?? "")} 상태의 계획은 편집할 수 없습니다.`
    : !original ? "그래프가 없는 계획은 편집할 수 없습니다." : undefined;
  const draft = editor.editing && !editProblem ? editor.draft : undefined;
  const graph = draft?.graph ?? original;
  const selected = draft ? draft.selected : s.selected;
  const select = draft ? editor.select : s.select;
  // useGraphLayout returns a new move function each render; pass the memoized Graph a stable one
  // that always calls the latest, so typing in an input does not redraw the canvas.
  const latestMove = useRef(layout.move);
  useLayoutEffect(() => {
    latestMove.current = layout.move;
  });
  const moveNodes = useCallback((positions: Parameters<typeof layout.move>[0]) => latestMove.current(positions), []);
  const [list, setList] = useState(false);
  const [inspector, setInspector] = useState(true);
  const [tab, setTab] = useState<"preview" | "plan">("preview");
  const [confirming, setConfirming] = useState(false);
  useLayoutEffect(() => {
    if (!draft || editor.dialog || confirming) return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey ||
          (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) ||
          document.querySelector('dialog[open], [aria-modal="true"]') ||
          (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable],[role=textbox],dialog"))) return;
      const key = event.key.toLowerCase();
      const undo = key === "z" && !event.shiftKey;
      const redo = (key === "z" && event.shiftKey) || (!mac && key === "y" && !event.shiftKey);
      if (undo && editor.canUndo) editor.undo();
      else if (redo && editor.canRedo) editor.redo();
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [draft, editor, confirming, mac]);
  if (!page || !workflow || workflow.kind !== "workflow")
    return (
      <div className="page">
        {error ? (
          <Empty title={queryErrorMessage(error)}>
            <p className="subtle">{error}</p>
            <div className="actions">
              <button className="button secondary" onClick={() => setRetry(n => n + 1)}>
                다시 조회
              </button>
              <button className="button secondary" onClick={() => s.navigate({ screen: "library" })}>
                Workflows로
              </button>
            </div>
          </Empty>
        ) : (
          <div className="loading">저장된 계획을 불러오고 있습니다…</div>
        )}
      </div>
    );
  const runs = page.items.filter((item): item is Run => item.kind === "run");
  const session = s.plans;
  const fields = session?.inputs ?? planInputs(original);
  const blockers = session?.blockers ?? [];
  const values = s.inputs ?? {};
  const mode = workflow.mode;
  const runnable = workflow.status === "draft" && !!graph && mode !== "unknown";
  const busyElsewhere = !!s.job && !running;
  const problem = !runnable
    ? workflow.status !== "draft"
      ? `${statusLabel(workflow.status)} 상태의 계획은 실행할 수 없습니다.`
      : mode === "unknown"
        ? "계획의 실행 모드 기록(session.json)을 읽지 못했습니다."
        : "저장된 Workflow 그래프가 없습니다."
    : inputProblem(fields, blockers, values);
  const selectedNode = graph?.nodes.find(node => node.id === selected);
  const protectedStep = !!selectedNode && !canRemoveStep(selectedNode);
  const selectedEdge = selected?.startsWith("edge:") ? selected.slice(5) : undefined;
  const lastError = s.runErrors;
  return (
    <div className="workflow-page">
      <header className="workflow-bar">
        <div className="workflow-title">
          <button className="icon-button" aria-label="Workflows로" onClick={() => s.navigate({ screen: "library" })}>
            <ArrowLeft size={17} />
          </button>
          <div>
            <div className="eyebrow">
              WORKFLOW {draft ? "편집본" : "PREVIEW"} · {mode === "live" ? "LIVE" : mode === "demo" ? "DEMO" : "MODE UNKNOWN"}
              {!draft && editor.draft && " · 편집본 있음"}
            </div>
            <h1>{workflow.title}</h1>
          </div>
          <Status value={workflow.status} />
          {draft && <span className="subtle" role="status">
            {save.status === "pending" && "저장 중…"}
            {save.status === "saved" && `편집본 저장됨 · ${formatTime(save.time)}`}
            {save.status === "failed" && <span className="status failed">저장하지 못했습니다</span>}
          </span>}
        </div>
        <div className="actions">
          <button className="button secondary" disabled={!!editProblem} onClick={() => {
            if (draft) {
              editor.finish();
              s.select(undefined);
              setTab("preview");
              setInspector(true);
            } else editor.open();
          }}>{draft ? "편집 마치기" : "편집"}</button>
          <button className="button primary" disabled={!runnable || running || busyElsewhere} onClick={() => setConfirming(true)}>
            {running ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}
            {running ? "실행 중" : "실행"}
          </button>
        </div>
      </header>
      {progress?.steps.length ? <ProgressBar progress={progress} /> : running && (
        <div className="run-progress indeterminate" role="progressbar" aria-label="Workflow 실행 중">
          <span />
        </div>
      )}
      <QueryWarnings warnings={page.warnings} />
      {save.status === "failed" && (
        <div className="notice error-notice" role="alert">
          <p>편집본을 이 컴퓨터에 저장하지 못했습니다. 편집 내용은 이 화면에 남아 있지만 앱을 닫으면 사라집니다.</p>
          {save.quota && <p>저장 공간이 부족합니다.</p>}
          <button className="button secondary" onClick={editor.retry}>다시 저장</button>
        </div>
      )}
      {save.status === "unreadable" && (
        <div className="notice error-notice" role="alert">편집본을 불러오지 못했습니다. 저장된 원본 계획을 사용합니다.</div>
      )}
      {save.status === "deleteFailed" && (
        <div className="notice error-notice" role="alert">편집본을 삭제하지 못했습니다. 편집본 버리기를 다시 시도하세요.</div>
      )}
      <div className={`workspace-grid ${inspector ? "" : "inspector-hidden"}`}>
        <section className={`canvas-side ${draft ? "editing" : ""}`} onKeyDown={event => {
          if (!draft?.selected || protectedStep || event.nativeEvent.isComposing || event.repeat || event.defaultPrevented ||
              event.ctrlKey || event.metaKey || event.altKey || editor.dialog || confirming ||
              (event.key !== "Delete" && event.key !== "Backspace")) return;
          if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable],[role=textbox],dialog")) return;
          event.preventDefault();
          editor.remove();
        }}>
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
            {draft && (
              <div className="actions edit-actions">
                <button className="icon-button" aria-label={undoLabel} title={undoLabel} disabled={!editor.canUndo} onClick={editor.undo}>
                  <Undo2 size={15} />
                </button>
                <button className="icon-button" aria-label={redoLabel} title={redoLabel} disabled={!editor.canRedo} onClick={editor.redo}>
                  <Redo2 size={15} />
                </button>
                <button className="text-button" onClick={() => editor.setDialog("add")}><Plus size={13} />단계 추가</button>
                <button className="text-button" onClick={() => editor.setDialog("connect")}>연결 추가</button>
                {selectedEdge && <button className="text-button" onClick={() => editor.setDialog("replace")}>연결 변경</button>}
                {selected && (
                  <button className="text-button danger" disabled={protectedStep} onClick={editor.remove}>
                    {selectedEdge ? "연결 삭제" : "단계 삭제"}
                  </button>
                )}
              </div>
            )}
            <div className="actions">
              {graph && !list && (
                <button className="text-button" onClick={draft ? editor.reset : layout.reset}>
                  <RotateCcw size={13} />
                  배치 초기화
                </button>
              )}
              {draft && <button className="text-button danger" onClick={() => editor.setDialog("discard")}>편집본 버리기</button>}
              <button className="text-button" onClick={() => setInspector(!inspector)}>
                {inspector ? "패널 접기" : "패널 펼치기"}
              </button>
            </div>
          </div>
          <div className="graph-container" tabIndex={draft ? -1 : undefined} onClick={event => {
            // SVG paths and dragged cards don't always receive keyboard focus.
            if (draft && document.activeElement === document.body) event.currentTarget.focus({ preventScroll: true });
          }}>
            {draft && !draft.graph.nodes.some(node => node.type === "work_step" && node.task?.kind !== "final_review") && (
              <div className="notice small empty-draft">작업 단계가 없습니다. 단계 추가로 작업을 넣으세요.</div>
            )}
            {graph ? (
              <Graph
                editor={draft ? editor.canvas : undefined}
                graph={graph}
                positions={draft?.positions ?? layout.positions}
                running={running}
                steps={progress?.steps}
                list={list}
                selected={selected}
                onSelect={select}
                onMove={draft ? editor.move : moveNodes}
              />
            ) : (
              <Empty title="그래프가 없는 계획입니다">
                <p>{statusLabel(workflow.status)} 상태로 저장되었습니다. 오른쪽 패널에서 계획 본문을 확인하세요.</p>
              </Empty>
            )}
          </div>
          <div className="canvas-caption">
            {draft && protectedStep && <div className="subtle">Input·Output·최종 검토 단계는 지울 수 없습니다.</div>}
            {draft ? `${draft.graph.nodes.length}단계 · ${draft.graph.edges.length}개 연결 · 편집본 · 저장된 원본 계획과 실행 기록은 바뀌지 않습니다` : graph
              ? `${graph.nodes.length}단계 · ${graph.edges.length}개 연결 · 드래그로 배치 조정 · 저장된 계획은 바뀌지 않습니다`
              : "읽기 전용 기록"}
          </div>
        </section>
        {inspector && (
          <aside className="inspector">
            <div className="inspector-tabs">
              <button
                className={tab === "preview" && !selectedNode && !selectedEdge ? "active" : ""}
                onClick={() => {
                  setTab("preview");
                  select(undefined);
                }}
              >
                Preview
              </button>
              <button
                className={selectedNode || selectedEdge ? "active" : ""}
                onClick={() => select(graph?.nodes.find(node => node.type === "work_step")?.id)}
                disabled={!graph}
              >
                Step
              </button>
              <button
                className={tab === "plan" && !selectedNode && !selectedEdge ? "active" : ""}
                onClick={() => {
                  setTab("plan");
                  select(undefined);
                }}
              >
                Plan
              </button>
            </div>
            <div className="inspector-content">
              {selectedNode && graph ? (
                <StepDetail graph={graph} node={selectedNode} />
              ) : selectedEdge && graph ? (
                <EdgeDetail graph={graph} id={selectedEdge} />
              ) : tab === "plan" ? (
                <>
                  <div className="eyebrow">PLAN DOCUMENT · 읽기 전용</div>
                  {workflow.markdown ? (
                    <MarkdownContent className="inspector-markdown" content={workflow.markdown} />
                  ) : (
                    <p className="subtle">저장된 계획 본문(plan.md)이 없습니다.</p>
                  )}
                </>
              ) : (
                <>
                  {!draft && editor.draft && (
                    <div className="notice small">
                      이 계획에는 편집본이 있습니다.
                      <div className="actions">
                        <button className="text-button" disabled={!!editProblem} onClick={editor.open}>편집본 열기</button>
                        <button className="text-button danger" onClick={() => editor.setDialog("discard")}>편집본 버리기</button>
                      </div>
                    </div>
                  )}
                  <div className="eyebrow">WORKFLOW PREVIEW</div>
                  <h2>{workflow.title}</h2>
                  <div className="summary">
                    <div className="field-label">요청</div>
                    <p className="request-text">{workflow.request}</p>
                  </div>
                  {workflow.goal && (
                    <div className="inspector-section">
                      <h3>목적</h3>
                      <p>{workflow.goal}</p>
                    </div>
                  )}
                  {progress ? <ProgressPreview progress={progress} /> : running && (
                    <div className="notice small" role="status">
                      <strong>실행 중입니다.</strong> 단계별 진행은 실행이 끝난 뒤 실행 기록에 표시됩니다. 최대 약 5분이 걸릴 수 있습니다.
                    </div>
                  )}
                  {lastError && !running && (
                    <div className="notice small error-notice" role="alert">
                      <strong>실행하지 못했습니다.</strong> {lastError.message}
                    </div>
                  )}
                  <InputsSection taskId={taskId} fields={fields} disabled={!runnable || running} />
                  {blockers.length > 0 && (
                    <div className="notice small" role="note">
                      실행 전 확인 필요 · {inputProblem([], blockers, {})}
                    </div>
                  )}
                  <div className="inspector-section">
                    <h3>실행 방식</h3>
                    <p>
                      승인하면 Runtime이 저장된 계획을 순서대로 실행하고 마지막 단계에서 결과를 검토합니다. 텍스트 작업만 지원하며 웹 검색·외부 도구는
                      실행하지 않습니다.
                    </p>
                    <div className="mini-metrics">
                      <span>{original?.nodes.filter(node => node.type === "work_step").length ?? 0} Work Steps</span>
                      {approvalPoints(original).length > 0 && <span>승인 지점 {approvalPoints(original).length}</span>}
                      <span>{mode === "live" ? "Live · 실제 AI" : mode === "demo" ? "Demo · 고정 예시" : "MODE UNKNOWN"}</span>
                    </div>
                  </div>
                  <div className="inspector-section">
                    <h3>이 계획의 실행 · {runs.length}</h3>
                    {runs.map(run => (
                      <button
                        className="artifact-row"
                        key={run.runId}
                        onClick={() => s.navigate({ screen: "run", taskId, runId: run.runId })}
                      >
                        <Play size={15} />
                        <span>
                          <strong>{formatTime(run.time)}</strong>
                          <small>{run.files.join(" · ") || "결과물 없음"}</small>
                        </span>
                        <Status value={runStatus(run)} />
                      </button>
                    ))}
                    {!runs.length && <p className="subtle">아직 실행하지 않았습니다.</p>}
                  </div>
                </>
              )}
            </div>
            <div className="inspector-footer">
              {editProblem && <p className="subtle">{editProblem}</p>}
              {editor.draft && <p className="subtle">실행은 저장된 원본 계획으로 진행합니다.</p>}
              {problem && runnable && <p className="subtle">{problem}</p>}
              {!runnable && <p className="subtle">{problem}</p>}
              <button
                className="button primary wide"
                disabled={!runnable || running || busyElsewhere}
                onClick={() => setConfirming(true)}
              >
                {running ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}
                {running ? "실행 중…" : "Workflow 실행"}
              </button>
            </div>
          </aside>
        )}
      </div>
      {editor.dialog && editor.draft && <EditDialog editor={editor} graph={editor.draft.graph} />}
      {confirming && original && (mode === "demo" || mode === "live") && (
        <Dialog title="실행 전 확인" onClose={() => setConfirming(false)}>
          <div className="validation-title">
            <ShieldCheck size={25} />
            <div>
              <strong>{problem ? "실행 전에 확인할 항목이 있습니다" : "실행할 준비가 되었습니다"}</strong>
              <p>{mode === "live" ? "Live · 계획의 단계마다 실제 API를 호출해 사용량이 발생합니다." : "Demo · Runtime의 고정 응답으로 실행합니다."}</p>
            </div>
          </div>
          <details className="advanced">
            <summary>업무 요청 · {workflow.request?.slice(0, 60)}</summary>
            <pre className="artifact-preview">{workflow.request}</pre>
          </details>
          <div className="validation-issues">
            {editor.draft && (
              <div className="issue"><span>계획</span><p>저장된 원본 계획으로 실행합니다. 편집본은 반영되지 않습니다.</p></div>
            )}
            {fields.length === 0 && (
              <div className="issue info">
                <span>자료</span>
                <p>요청 외에 추가로 보낼 자료가 없습니다.</p>
              </div>
            )}
            {fields.map(field => (
              <div className="issue info" key={field.name}>
                <span>{field.required ? "필수" : "선택"}</span>
                <p>
                  {field.description || field.name} · {values[field.name]?.trim() ? `${values[field.name].length.toLocaleString()}자 전송` : "미입력 · 전송 제외"}
                </p>
              </div>
            ))}
            {approvalPoints(original).length > 0 && (
              <div className="issue info">
                <span>승인</span>
                <p>{approvalPointIssue(approvalPoints(original))}</p>
              </div>
            )}
            {problem && (
              <div className="issue error">
                <span>오류</span>
                <p>{problem}</p>
              </div>
            )}
          </div>
          <div className="actions end">
            <button className="button secondary" onClick={() => setConfirming(false)}>
              돌아가기
            </button>
            <button
              className="button primary"
              disabled={!!problem || !!s.job}
              onClick={() => {
                setConfirming(false);
                if (original) void s.runPlan(taskId, mode, workflow.title, original);
              }}
            >
              실행 승인
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function InputsSection({ taskId, fields, disabled }: { taskId: string; fields: InputField[]; disabled: boolean }) {
  const values = useWorkspace(s => s.inputs[taskId]) ?? {};
  const setInput = useWorkspace(s => s.setInput);
  const notify = useWorkspace(s => s.notify);
  const fileInput = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState("");
  const labelId = useId();
  if (!fields.length)
    return (
      <div className="inspector-section">
        <h3>필요한 자료</h3>
        <p className="subtle">요청 외에 추가로 입력할 자료가 없습니다.</p>
      </div>
    );
  return (
    <div className="inspector-section">
      <h3>필요한 자료</h3>
      {fields.map((field, index) => (
        // A div, not a label: the field also holds the file button, which a label must not contain.
        <div className="field-label" key={field.name}>
          <span id={`${labelId}-${index}`}>
            {field.description || field.name} <span>{field.required ? "필수" : "선택"}</span>
          </span>
          {field.type === "text" ? (
            <>
              <textarea
                aria-labelledby={`${labelId}-${index}`}
                rows={4}
                maxLength={inputLimit}
                disabled={disabled}
                value={values[field.name] ?? ""}
                onChange={event => setInput(taskId, field.name, event.target.value)}
              />
              <button
                type="button"
                className="text-button"
                disabled={disabled}
                onClick={() => {
                  setTarget(field.name);
                  fileInput.current?.click();
                }}
              >
                <Upload size={13} />
                텍스트 파일에서 불러오기
              </button>
            </>
          ) : (
            <small className="subtle">지원하지 않는 입력 형식 · {field.type}</small>
          )}
        </div>
      ))}
      <input
        ref={fileInput}
        hidden
        type="file"
        aria-label="자료 파일"
        accept={attachmentTypes}
        onChange={async event => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file || !target) return;
          const { accepted } = await readTextFiles([file]);
          if (!accepted.length) notify("TXT·MD·CSV·JSON 텍스트 파일(2MiB 이하)만 불러올 수 있습니다.");
          else if (accepted[0].text.length > inputLimit) notify("자료는 20,000자 이내여야 합니다. 필요한 부분만 붙여 넣어 주세요.");
          else setInput(taskId, target, accepted[0].text);
        }}
      />
    </div>
  );
}

export function StepDetail({ graph, node }: { graph: Plan; node: GraphNode }) {
  const incoming = graph.edges.filter(edge => edge.target_node === node.id);
  const outgoing = graph.edges.filter(edge => edge.source_node === node.id);
  const name = (id: string) => graph.nodes.find(item => item.id === id)?.name ?? id;
  return (
    <>
      <div className="eyebrow">{stepLabel(graph, node)}</div>
      <h2>{node.name}</h2>
      {node.task?.purpose && (
        <div className="inspector-section">
          <h3>목적</h3>
          <p>{node.task.purpose}</p>
        </div>
      )}
      {node.task?.instructions && (
        <div className="inspector-section">
          <h3>작업 지시</h3>
          <p>{node.task.instructions}</p>
        </div>
      )}
      {isApprovalPoint(node) && (
        <p className="subtle">
          승인 후 실행 · 실행이 이 단계 앞에서 멈추고 승인을 기다립니다.{node.task?.hitl_reason ? ` 확인 이유: ${node.task.hitl_reason}` : ""}
        </p>
      )}
      {node.task?.partial_input && <p className="subtle">일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.</p>}
      {!node.task && (
        <p className="subtle">
          {node.type === "input" ? "업무 요청과 실행 전에 입력한 자료가 이 단계에서 Workflow로 들어갑니다." : "마지막 검토를 통과한 결과가 이 단계에서 전달됩니다."}
        </p>
      )}
      <div className="inspector-section">
        <h3>받는 자료</h3>
        {incoming.map((edge, i) => (
          <div className="port-field" key={i}>
            <span>IN · {edge.target_port}</span>
            <small>
              {name(edge.source_node)}의 {edge.source_port}
            </small>
          </div>
        ))}
        {!incoming.length && <p className="subtle">없음</p>}
      </div>
      <div className="inspector-section">
        <h3>내보내는 자료</h3>
        {outgoing.map((edge, i) => (
          <div className="port-field" key={i}>
            <span>OUT · {edge.source_port}</span>
            <small>→ {name(edge.target_node)}</small>
          </div>
        ))}
        {!outgoing.length && <p className="subtle">없음</p>}
      </div>
      <div className="notice small">단계 ID: {node.id} · 저장된 계획은 읽기 전용입니다.</div>
    </>
  );
}

function EditDialog({ editor, graph }: { editor: ReturnType<typeof useGraphEditor>; graph: Plan }) {
  const [error, setError] = useState<string>();
  const close = () => editor.setDialog(undefined);
  const cancel = <button type="button" className="button secondary" onClick={close}>취소</button>;
  if (editor.dialog === "discard") return (
    <Dialog title="편집본을 버릴까요?" onClose={close}>
      <p>저장된 원본 계획으로 돌아갑니다. 이 작업은 되돌릴 수 없습니다.</p>
      <div className="actions end">
        {cancel}
        <button className="button primary" onClick={editor.discard}>편집본 버리기</button>
      </div>
    </Dialog>
  );
  if (editor.dialog === "add") return (
    <Dialog title="단계 추가" onClose={close}>
      <div className="actions">
        <button className="button secondary" onClick={() => editor.add("input")}>Input</button>
        <button className="button secondary" onClick={() => editor.add("work_step")}>Work Step</button>
        <button className="button secondary" onClick={() => editor.add("output")}>Output</button>
      </div>
    </Dialog>
  );
  const replacing = editor.dialog === "replace" ? editor.edgeIndex : undefined;
  const edge = replacing === undefined ? undefined : graph.edges[replacing];
  const title = edge ? "연결 변경" : "연결 추가";
  function choices(type: "input" | "output") {
    return graph.nodes.flatMap((node, index) => {
      return portNames(graph, node, type, true).map(port => ({
        node: node.id, port, label: `${index + 1}. ${node.name} · ${port}`,
      }));
    });
  }
  const sources = choices("output");
  const targets = choices("input");
  return (
    <Dialog title={title} onClose={close}>
      <form className="connection-form" onChange={() => setError(undefined)} onSubmit={event => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const source = sources[Number(values.get("source"))];
        const target = targets[Number(values.get("target"))];
        setError(editor.connect({
          source_node: source.node, source_port: source.port, target_node: target.node, target_port: target.port,
        }, replacing));
      }}>
        <label>출발
          <select name="source" defaultValue={sources.findIndex(item => item.node === (edge?.source_node ?? editor.draft?.selected) && (!edge || item.port === edge.source_port))}>
            {sources.map((item, i) => <option value={i} key={i}>{item.label}</option>)}
          </select>
        </label>
        <label>도착
          <select name="target" defaultValue={targets.findIndex(item => item.node === edge?.target_node && item.port === edge.target_port)}>
            {targets.map((item, i) => <option value={i} key={i}>{item.label}</option>)}
          </select>
        </label>
        {!sources.length && <p className="subtle">출발할 Input 또는 Work Step을 추가하세요.</p>}
        {!targets.length && <p className="subtle">도착할 Work Step 또는 Output을 추가하세요.</p>}
        {error && <p className="notice small error-notice" role="alert">{error}</p>}
        <div className="actions end">{cancel}<button className="button primary" disabled={!sources.length || !targets.length}>{title}</button></div>
      </form>
    </Dialog>
  );
}

function EdgeDetail({ graph, id }: { graph: Plan; id: string }) {
  const index = Number(id.slice(id.lastIndexOf(":") + 1));
  const edge = graph.edges[index];
  if (!edge) return null;
  const name = (node: string) => graph.nodes.find(item => item.id === node)?.name ?? node;
  return (
    <>
      <div className="eyebrow">CONNECTION</div>
      <h2>데이터와 의존성</h2>
      <p>
        {name(edge.source_node)} · {edge.source_port}
        <ChevronRight size={12} />
        {name(edge.target_node)} · {edge.target_port}
      </p>
      <p className="subtle">앞 단계의 결과가 다음 단계의 입력으로 전달됩니다.</p>
    </>
  );
}

export function PlanLink({ taskId }: { taskId: string }) {
  const navigate = useWorkspace(s => s.navigate);
  return (
    <button className="button secondary" onClick={() => navigate({ screen: "workflow", taskId })}>
      <FileText size={14} />
      관련 계획 <ArrowUpRight size={13} />
    </button>
  );
}

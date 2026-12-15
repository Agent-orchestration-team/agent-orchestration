import { useListPosition } from "./useListPosition";
import { useSessionValue } from "../app/workSession";
import { useLayoutEffect, useRef, useState } from "react";
import MarkdownContent from "../components/markdown/MarkdownContent";
import { useWorkspace, type Query, type Run, type FileName } from "../features/workspace/query";
import { WorkspaceIcon } from "../layouts/WorkspaceIcon";
import WorkflowPreview from "./WorkflowPreview";
import type { WorkspaceRoute } from "./workspaceDemo";

type Props = { query: Query; revision: number; navigate: (r: WorkspaceRoute) => void; onGuidance?: () => void };
const labels: Record<string, string> = { draft: "계획 준비", failed: "실패", needs_clarification: "추가 설명 필요", completed: "완료", needs_review: "검토 필요", running: "실행 중으로 기록됨", checked: "준비 확인", cancelled: "취소", unknown: "알 수 없음", demo: "Demo", live: "Live", pass: "통과", needs_revision: "수정 필요" };
const label = (s: string) => labels[s] ?? s;
export default function StoredWorkspace({ query, revision, navigate, onGuidance }: Props) {
  const [retry, setRetry] = useState(0);
  const { page, error } = useWorkspace(query, revision + retry);
  const [search, setSearch] = useSessionValue(query.action + ":search", "");
  const head = useListPosition(query.action, !!page && query.action.startsWith("list_"));
  const detailRoot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (page && document.activeElement === document.body) {
      const title = detailRoot.current?.querySelector("h1");
      if (title) { title.tabIndex = -1; title.focus(); }
    }
  }, [page]);
  const [selected, select] = useState("");
  const workflow = (taskId: string) => navigate({ page: "preview", taskId });
  const run = (taskId: string, runId: string) => navigate({ page: "run", taskId, runId });
  const artifact = (taskId: string, runId: string, name: FileName) => navigate({ page: "artifact", taskId, runId, name });
  const titles = { list_workflows: "Workflows", list_runs: "실행 이력", list_artifacts: "Artifacts", get_workflow: "워크플로 미리보기", get_run: "실행 상세", get_artifact: "결과물 상세" };
  const heading = <div ref={head} className="pagehead">
    <h1>{titles[query.action]}</h1>
  </div>;
  if (!page) return <>{heading}{error ? <div role="alert">{error === "MISSING" ? "요청한 저장 기록이 없습니다." : ["INVALID_RECORD","INVALID_RESPONSE"].includes(error) ? "저장 기록의 내용을 읽을 수 없습니다." : "저장 기록을 조회하지 못했습니다."} ({error}) <button onClick={() => setRetry(n => n + 1)}>다시 조회</button></div> : <p role="status">저장 기록을 불러오는 중입니다.</p>}</>;
  const warning = page.warnings.length > 0 && <div className="notice" role="status">일부 저장 기록을 읽지 못했습니다.
    <ul>{page.warnings.map((w, i) =>
      <li key={i}>{w.file} · {w.code} · {w.runId ?? w.taskId}</li>)}</ul>
  </div>;
  const fileButtons = (r: Run) =>
    <div className="row">{r.files.map(name =>
      <button key={name} onClick={() => artifact(r.taskId, r.runId, name)}>{name}</button>)}</div>;
  const matches = (...parts: string[]) => parts.join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
  const emptyAction = search.trim() ? <button onClick={() => setSearch("")}>검색 지우기</button>
    : <button onClick={() => navigate({page:"home"})}>홈에서 업무 작성</button>;
  const searchField = (name: string, total: number, visible: number) => <div className="toolbar">
    <label>{name} <input value={search} onChange={e => setSearch(e.target.value)} /></label>
    <small>조회 {total}건 · 검색 결과 {visible}건</small></div>;
  const allRuns = page.items.filter(i => i.kind === "run");
  const runs = query.action === "list_runs" ? allRuns.filter(r => matches(r.title, r.taskId, r.runId, label(r.status))) : allRuns;
  const allFiles = page.items.filter(i => i.kind === "artifact");
  const files = allFiles.filter(a => matches(a.name, a.title, a.taskId, a.runId));
  if (query.action === "list_workflows") {
    const items = page.items.filter(i => i.kind === "workflow" && matches(i.title, i.taskId));
    return <>{heading}{warning}<div className="toolbar">
      <small>조회 {page.items.length}건 · 검색 결과 {items.length}건</small><div className="tabs">
        <button aria-pressed>My Workflows</button>
        <button onClick={onGuidance}>Guidance demos</button>
      </div>
      <input aria-label="워크플로 검색" placeholder="Workflow 검색" value={search} onChange={e => setSearch(e.target.value)} />
    </div>
      <div className="cards">{items.map(w =>
        <article className="card" key={w.taskId}>
          <span className="tile-icon blue">
            <WorkspaceIcon name="workflows" />
          </span>
          <h2>{w.title}</h2>
          <p>{label(w.status)} · {label(w.mode)}</p>
          <small>{w.time}</small>
          <div className="row">
            <button className="primary" data-row={w.taskId} onClick={() => workflow(w.taskId)}>흐름 살펴보기</button>
          </div>
        </article>)}</div>
      {!items.length && <p className="empty">{search ? "검색 결과가 없습니다." : "표시할 저장 계획이 없습니다."} {emptyAction}</p>}</>;
  }
  if (query.action === "list_runs") return <>{heading}{warning}{searchField("실행 검색", allRuns.length, runs.length)}<div className="metrics">{[["전체", allRuns.length], ["실패", allRuns.filter(r => r.status === "failed").length], ["기타", allRuns.filter(r => !["completed","failed","needs_review"].includes(r.status)).length], ["완료", allRuns.filter(r => r.status === "completed").length], ["검토 필요", allRuns.filter(r => r.status === "needs_review").length]].map(([k, v]) =>
    <div className="metric" key={k}>
      <small>{k}</small>
      <strong>{v}</strong>
    </div>)}</div>
    <div className="panel tablewrap">
      <table>
        <thead>
          <tr>{["Workflow", "기록 상태", "갱신 시각", "결과물", "상세"].map(k =>
            <th key={k}>{k}</th>)}</tr>
        </thead>
        <tbody>{runs.map(r =>
          <tr key={r.taskId + r.runId}>
            <td>{r.title}<details className="record-ids"><summary>기록 ID</summary><p>{r.taskId}</p><p>{r.runId}</p></details></td>
            <td>{label(r.status)}{r.status === "needs_review" && <small>AI 검토 결과</small>}</td>
            <td>{r.time}</td>
            <td>{r.files.length}개</td>
            <td>
              <button data-row={JSON.stringify([r.taskId,r.runId])} onClick={() => run(r.taskId, r.runId)}>열기</button>
            </td>
          </tr>)}</tbody>
      </table>
    </div>{!runs.length && <p className="empty">{search ? "검색 결과가 없습니다." : "표시할 저장 실행이 없습니다."} {emptyAction}</p>}</>;
  if (query.action === "list_artifacts") return <>{heading}{warning}{searchField("결과물 검색", allFiles.length, files.length)}<div className="cards">{files.map(a => <article className="card" key={a.taskId + a.runId + a.name}>
    <span className="tile-icon blue">
      <WorkspaceIcon name="file" />
    </span>
    <h2>{a.name}</h2>
    <p>{a.title}</p><small className="record-ids">계획 {a.taskId}</small>
    <small>Markdown · {a.runId} · 갱신 시각 {a.time}</small>
    <div className="row">
      <button data-row={JSON.stringify([a.taskId,a.runId,a.name])} onClick={() => artifact(a.taskId, a.runId, a.name)}>미리보기</button>
    </div>
  </article>)}</div>{!files.length && <p className="empty">{search ? "검색 결과가 없습니다." : "표시할 저장 결과물이 없습니다."} {emptyAction}</p>}</>;
  if (query.action === "get_workflow") {
    const w = page.items.find(i => i.kind === "workflow")!;
    return <div ref={detailRoot}>{warning}{w.graph ? <WorkflowPreview saved={w.graph} /> : <div className="pagehead">
      <h1>{w.title}</h1>
    </div>}
      <section className="panel">
        <h2>저장된 계획</h2><small>읽기 전용</small>
        <small>{label(w.mode)} · {label(w.status)} · {w.time}</small>
        <p>{w.request}</p>{w.goal && <p>{w.goal}</p>}{w.markdown ? <MarkdownContent content={w.markdown} /> : <p>저장된 계획 본문이 없습니다.</p>}</section>
      <section className="panel">
        <h2>관련 실행과 결과물</h2>{!runs.length && <p>저장된 실행이 없습니다.</p>}{runs.map(r =>
          <div key={r.runId}>
            <button onClick={() => run(r.taskId, r.runId)}>{r.runId} · {label(r.status)}</button>{fileButtons(r)}</div>)}</section>
    </div>;
  }
  const detail = page.items[0];
  if (detail.kind === "artifact") return <div ref={detailRoot}>{warning}<div className="pagehead">
    <div>
      <h1>{detail.name}</h1>
      <p>{detail.title} · Markdown · 갱신 시각 {detail.time}</p><small>{detail.taskId} / {detail.runId}</small>
    </div>
    <button onClick={() => workflow(detail.taskId)}>관련 계획</button><button onClick={() => run(detail.taskId, detail.runId)}>실행 상세</button>
  </div>
    <article className="document">
      <MarkdownContent content={detail.markdown!} />
    </article>
  </div>;
  if (detail.kind !== "run") return null;
  const steps = detail.steps ?? [];
  const keyOf = (step: typeof steps[number]) => JSON.stringify([step.node_id, step.attempt]);
  const s = steps.find(step => keyOf(step) === selected) ?? steps[0];
  const stepName = (id: string) => detail.graph?.nodes.find(n => n.id === id)?.name ?? id;
  return <div ref={detailRoot}>{warning}<div className="pagehead">
    <div>
      <h1>{detail.title}</h1>
      <p>{detail.runId} · {label(detail.status)} · 갱신 시각 {detail.time}</p>
    </div>
    {!detail.hasWorkflow && <small>관련 계획 기록이 없습니다.</small>}<button disabled={!detail.hasWorkflow} onClick={() => workflow(detail.taskId)}>관련 계획</button>
  </div>
    <div className="split run-split">
      <section className="panel">
        <h2>실행 단계</h2>
        <div className="timeline">{steps.map(step =>
          <button key={keyOf(step)} aria-pressed={s === step} onClick={() => select(keyOf(step))}>{stepName(step.node_id)} · 시도 {step.attempt}</button>)}</div>{!steps.length && <p>저장된 단계가 없습니다.</p>}</section>
      <div className="stack">{s && <section className="panel">
        <h2>{stepName(s.node_id)}</h2>{!s.verdict && <p>단계별 AI 검토 판정 미제공</p>}{s.verdict && <p>검토 판정 · {label(s.verdict)}{s.issues.length > 0 ? " · 미해결 항목 있음" : ""}</p>}{s.issues.map((issue, i) =>
          <p key={i}>{issue}</p>)}{Object.entries(s.outputs).map(([port, text]) =>
            <div key={port}>
              <strong>{port}</strong>
              <MarkdownContent content={text} />
            </div>)}</section>}
        <section className="panel">
          <h2>실행 결과</h2>{detail.error && <p role="alert">{detail.error}</p>}{Object.entries(detail.output ?? {}).map(([k, v]) =>
            <div key={k}>
              <strong>{k}</strong>
              <MarkdownContent content={v} />
            </div>)}{fileButtons(detail)}</section>
      </div>
    </div>
  </div>;
}

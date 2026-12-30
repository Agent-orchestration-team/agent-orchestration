import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { useGraphEditor } from "../app/useGraphEditor";
import { canRemoveStep, portNames } from "../domain/graphEdit";
import { isApprovalPoint } from "../domain/stepStatus";
import type { Graph, GraphEdge, GraphNode } from "../domain/workspace";
import { stepLabel } from "./Graph";

type Editor = Pick<ReturnType<typeof useGraphEditor>, "draft" | "updateStep" | "changeSource" | "remove">;
type Props = { graph: Graph; node: GraphNode; editor?: Editor; snapshot?: boolean };

// Match the trimmed text schema in packages/agent-runtime/src/generator/schema.ts.
const limit = 4000;
const labels = { name: "이름", purpose: "목적", instructions: "작업 지시" };

function TextField({ field, value, update }: {
  field: keyof typeof labels;
  value: string;
  update: Editor["updateStep"];
}) {
  const id = useId();
  const [composing, setComposing] = useState(false);
  // The inspector remounts on step changes. Keep IME updates in one focus session.
  const group = useRef(Symbol());
  const length = value.trim().length;
  const label = labels[field];
  const problem = composing ? "" : !length ? `${label}${field === "instructions" ? "를" : "을"} 입력하세요.`
    : length > limit ? `${limit}자 이내로 입력하세요.` : "";
  const props = {
    id, value, required: true,
    "aria-invalid": !!problem,
    "aria-describedby": `${id}-message ${id}-count`,
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => setComposing(false),
    onBlur: () => { group.current = Symbol(); },
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => update(field, event.target.value, group.current),
  };
  return (
    <div className="field-label">
      <label htmlFor={id}>{label}</label>
      {field === "name" ? <input {...props} /> : <textarea rows={field === "purpose" ? 3 : 5} {...props} />}
      <span id={`${id}-message`} className="error-text" aria-live="polite" hidden={!problem}>{problem}</span>
      <small id={`${id}-count`} className="subtle field-counter">{length} / {limit}</small>
    </div>
  );
}

function Incoming({ graph, node, editor }: Props) {
  const [error, setError] = useState<{ row: string; message: string }>();
  // A rejected connection leaves the draft unchanged. Edits and history navigation replace it.
  useEffect(() => { setError(undefined); }, [editor?.draft]);
  const id = useId();
  const sources = graph.nodes.flatMap((item, i) => {
    return portNames(graph, item, "output", true).map(port => ({
      source_node: item.id, source_port: port, label: `${i + 1}. ${item.name || item.id} · ${port}`,
    }));
  });
  const ports = portNames(graph, node, "input", !!editor);
  return (
    <div className="inspector-section">
      <h3>받는 자료</h3>
      {!ports.length && <p className="subtle">없음</p>}
      {ports.map(port => {
        const indices = graph.edges.flatMap((edge, i) => edge.target_node === node.id && edge.target_port === port ? [i] : []);
        // A port can have multiple sources. Replace only the chosen edge in the full graph.
        const rows: (number | undefined)[] = indices.length ? indices : [undefined];
        return rows.map((index, i) => {
          const edge = index === undefined ? undefined : graph.edges[index];
          const row = `${port}-${i}`;
          const current = sources.findIndex(s => s.source_node === edge?.source_node && s.source_port === edge?.source_port);
          const invalid = error?.row === row;
          return (
            <div className="port-field" key={row}>
              <span>IN · {port}</span>
              <small>{edge ? `${graph.nodes.find(item => item.id === edge.source_node)?.name || edge.source_node}의 ${edge.source_port}` : "연결 없음"}</small>
              {editor && (
                <select
                  aria-label={`${port} 출처${rows.length > 1 ? " " + (i + 1) : ""}`}
                  value={current}
                  aria-invalid={invalid}
                  aria-describedby={invalid ? id : undefined}
                  onChange={event => {
                    const { source_node, source_port } = sources[Number(event.target.value)];
                    const next: GraphEdge = { source_node, source_port, target_node: node.id, target_port: port };
                    const message = editor.changeSource(next, index);
                    setError(message ? { row, message } : undefined);
                  }}
                >
                  {current < 0 && <option value={-1} disabled>출처 선택</option>}
                  {sources.map((source, j) => <option key={j} value={j}>{source.label}</option>)}
                </select>
              )}
              {invalid && <small className="error-text" role="alert" id={id}>{error.message}</small>}
            </div>
          );
        });
      })}
    </div>
  );
}

function Settings({ node }: { node: GraphNode }) {
  const review = node.task?.kind === "final_review";
  const approval = isApprovalPoint(node);
  const policy = node.task?.hitl_policy;
  const reason = node.task?.hitl_reason;
  const confirmation = approval ? "승인 후 실행" : !policy || policy === "none" ? "없음" : policy;
  return (
    <>
      <p className="subtle">Model Auto · Tool 없음</p>
      {approval && (
        <p className="subtle">
          승인 후 실행 · 실행이 이 단계 앞에서 멈추고 승인을 기다립니다.{reason ? ` 확인 이유: ${reason}` : ""}
        </p>
      )}
      {review && <p className="subtle">검토가 수정을 요청하면 최대 2번 자동으로 고칩니다.</p>}
      {node.task?.partial_input && <p className="subtle">일부 입력 허용 · 앞 갈래 일부가 실패해도 확보된 결과만으로 의미 있는 단계입니다.</p>}
      <details className="advanced">
        <summary>고급 설정</summary>
        <label className="field-label">Model<select disabled><option>Auto</option></select></label>
        <p className="subtle">지금은 Runtime 설정(.env)의 모델 하나로 실행합니다.</p>
        <label className="field-label">Tool<select disabled><option>Auto(도구 없음)</option></select></label>
        <p className="subtle">지금은 텍스트 작업만 실행합니다. 웹 검색·외부 도구는 지원하지 않습니다.</p>
        <label className="field-label">사람 확인<select disabled><option>{confirmation}</option></select></label>
        <p className="subtle">계획에 적힌 설정입니다. 여기서 바꾸는 기능은 아직 없습니다.</p>
        {approval && <p className="subtle">{reason ? `확인 이유: ${reason}` : "계획에 적힌 확인 이유가 없습니다."}</p>}
        <p>결과 보존 · {review ? "Artifact로 저장(answer.md)" : "실행 기록에만 저장"}</p>
        <p>단계 ID · <code>{node.id}</code></p>
      </details>
    </>
  );
}

/** Children come between the name and the plan of the step: what happened to it in a run. */
export function NodeInspector({ graph, node, editor, snapshot, children }: Props & { children?: ReactNode }) {
  const work = node.type === "work_step";
  const outgoing = graph.edges.filter(edge => edge.source_node === node.id);
  return (
    <>
      <div className="eyebrow">{stepLabel(graph, node)}</div>
      {editor ? <TextField field="name" value={node.name} update={editor.updateStep} /> : <h2>{node.name}</h2>}
      {children}
      {work ? (["purpose", "instructions"] as const).map(field => {
        const value = node.task?.[field];
        if (editor) return <TextField key={field} field={field} value={value ?? ""} update={editor.updateStep} />;
        return value && <div className="inspector-section" key={field}><h3>{labels[field]}</h3><p>{value}</p></div>;
      }) : (
        <p className="subtle">
          {node.type === "input" ? "업무 요청과 실행 전에 입력한 자료가 이 단계에서 Workflow로 들어갑니다." : "마지막 검토를 통과한 결과가 이 단계에서 전달됩니다."}
        </p>
      )}
      {node.type !== "input" && <Incoming graph={graph} node={node} editor={work ? editor : undefined} />}
      {node.type !== "output" && (
        <div className="inspector-section">
          <h3>내보내는 자료</h3>
          {outgoing.map((edge, i) => (
            <div className="port-field" key={i}>
              <span>OUT · {edge.source_port}</span>
              <small>→ {graph.nodes.find(item => item.id === edge.target_node)?.name || edge.target_node}</small>
            </div>
          ))}
          {!outgoing.length && <p className="subtle">없음</p>}
        </div>
      )}
      {work && <Settings node={node} />}
      {editor ? (
        <>
          <button className="text-button danger" disabled={!canRemoveStep(node)} onClick={editor.remove}>단계 삭제</button>
          {!canRemoveStep(node) && <p className="subtle">Input·Output·최종 검토 단계는 지울 수 없습니다.</p>}
        </>
      ) : <div className="notice small">{snapshot ? "실행 당시 계획입니다." : "저장된 계획은 읽기 전용입니다."}</div>}
    </>
  );
}

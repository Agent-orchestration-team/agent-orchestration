import { useLayoutEffect, useRef } from "react";
import MarkdownContent from "../../components/markdown/MarkdownContent";
import type { PlanMode } from "../agent-task/requestPlan";
import type { GeneratedPlan } from "./workflowReply";
import { blockMessage, type RunResult } from "./executionReply";

export type ExecutionForm = {
  inputs: Record<string, string>;
  confirming: boolean;
  attempt?: { id: string; result?: RunResult };
};
export const emptyForm: ExecutionForm = { inputs: {}, confirming: false };

export function inputProblem(plan: GeneratedPlan, values: Record<string, string>) {
  if (plan.blockers.length) return blockMessage(plan.blockers[0]);
  for (const field of plan.inputs) {
    if (field.type !== "text") return "이 계획에는 현재 실행기가 지원하지 않는 자료형이 있습니다.";
    const value = Object.prototype.hasOwnProperty.call(values, field.name) ? values[field.name] : "";
    if (field.required && !value.trim()) return "필수 자료를 입력하면 실행할 수 있습니다.";
    if (value.length > 20000) return "각 자료는 20,000자 이내로 입력하세요.";
  }
  return "";
}

type Props = {
  title?: string; plan: GeneratedPlan; mode: PlanMode; form: ExecutionForm; busy: boolean;
  onChange: (form: ExecutionForm) => void; onApprove: () => void;
};
export function WorkflowExecution({ title, plan, mode, form, busy, onChange, onApprove }: Props) {
  const { inputs, confirming, attempt } = form;
  const problem = inputProblem(plan, inputs);
  const reason = problem || (busy && !attempt ? "다른 요청이 끝나면 실행할 수 있습니다." : "");
  const result = attempt?.result;
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const snapshot = useRef("");
  const signature = JSON.stringify([title, plan, mode, inputs]);
  const stale = confirming && snapshot.current !== signature;
  useLayoutEffect(() => {
    if (!confirming) return;
    if (stale) { onChange({ ...form, confirming: false }); trigger.current?.focus(); return; }
    const node = dialog.current;
    if (node && !node.open) {
      if (typeof node.showModal === "function") node.showModal();
      else node.setAttribute("open", "");
    }
    cancel.current?.focus();
    return () => { node?.close?.(); };
  }, [confirming, stale]);
  useLayoutEffect(() => {
    if (attempt) document.getElementById("execution-" + attempt.id)?.focus();
  }, [attempt?.id]);
  function dismiss() {
    dialog.current?.close?.();
    onChange({ ...form, confirming: false });
    requestAnimationFrame(() => trigger.current?.focus());
  }
  return <div className="chat-core workflow-execution">
    <div className="bubble workflow-controls">
      {plan.inputs.map(field => <label key={field.name}>{field.description || field.name} ({field.required ? "필수" : "선택"})
        {field.type === "text" ? <textarea maxLength={20000} rows={3}
          value={Object.prototype.hasOwnProperty.call(inputs, field.name) ? inputs[field.name] : ""}
          disabled={!!attempt || confirming} onChange={event => onChange({
            ...form, inputs: { ...inputs, [field.name]: event.target.value },
          })} /> : <small>지원하지 않는 입력 형식 · {field.type}</small>}
      </label>)}
      {!attempt && <>
        {reason && <p>{reason}</p>}
        <button ref={trigger} type="button" className="primary" disabled={!!reason}
          onClick={() => { snapshot.current = signature; onChange({ ...form, confirming: true }); }}>Workflow 실행</button>
        {confirming && <dialog ref={dialog} className="workflow-confirm" aria-label="실행 확인" aria-describedby={"confirm-mode-" + plan.taskId}
          onCancel={event => { event.preventDefault(); dismiss(); }}>
          <h2>실행 확인</h2><p id={"confirm-mode-" + plan.taskId}>{mode === "live" ? "Live · 실제 API 사용량이 발생합니다." : "Demo · 고정 예시를 실행합니다."}</p>
          <details><summary>업무 요청 · {title?.slice(0,100)}</summary><pre>{title}</pre></details><p>현재 계획과 입력 자료로 실행할까요?</p><small>계획 ID: {plan.taskId}</small>
          {plan.inputs.length === 0 && <p>요청할 추가 자료가 없습니다.</p>}
          {plan.inputs.map(field => <details key={field.name}><summary>{field.description || field.name} ·
            {inputs[field.name]?.trim() ? inputs[field.name].slice(0, 100) : "미입력 · 전송 제외"}</summary>
            <pre>{inputs[field.name]?.trim() ? inputs[field.name] : "전송 제외"}</pre></details>)}
          <div className="row"><button ref={cancel} type="button" onClick={dismiss}>취소</button>
          <button type="button" className="primary" disabled={!!reason || stale} onClick={() => {
            if (snapshot.current === signature) onApprove();
          }}>실행 승인</button></div>
        </dialog>}
      </>}
      {attempt && <small>실행을 요청한 계획 · {plan.taskId}</small>}
    </div>
    {attempt && <div className="bubble execution-result" data-kind={result?.kind ?? "running"} tabIndex={-1} id={"execution-" + attempt.id} data-execution-id={attempt.id}>
      <p role="status">{result?.message ?? "Workflow를 실행하고 있습니다…"}</p>
      {result?.markdown && <MarkdownContent content={result.markdown} />}
      {result?.draft && <><h3>미완료 초안</h3><MarkdownContent content={result.draft} /></>}
      {result?.review && <><h3>검토 의견</h3><MarkdownContent content={result.review} /></>}
      {result?.runId && <small>실행 ID: {result.runId}</small>}
      {result?.recordPath && <details><summary>Runtime 저장 정보</summary>
        {result.artifacts?.map(file => <p key={file.name}><strong>{file.name}</strong><br/>{file.path}</p>)}
        <small>실행 기록 · {result.recordPath}</small>
      </details>}
    </div>}
  </div>;
}

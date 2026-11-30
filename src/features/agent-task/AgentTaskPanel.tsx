import type { WorkspaceRoute } from "../../pages/workspaceDemo";
import { validationFailureMessage } from '../workflow-chat/workflowReply';
import { requestPlan } from './requestPlan';
import { ActivityContext, type Activity } from "../../app/workSession";
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { requestRun } from './requestRun';
import { isTauri } from '@tauri-apps/api/core';
import MarkdownContent from '../../components/markdown/MarkdownContent';

type Reply = {
  taskId?: string; runId?: string; mode?: 'demo' | 'live'; status: string; markdown?: string;
  validationCodes?: unknown;
  inputs?: { name: string; description: string; required: boolean }[];
  draft?: string | null; review?: string | null; error?: string | null; message?: string;
  issues?: { detail: string }[]; recordPath?: string;
};
const statusLabel: Record<string, string> = {
  draft: '계획 준비 완료 — 내용을 확인하고 실행하세요', completed: '답변 완료',
  needs_clarification: '추가 설명 필요 — 아래 질문을 반영해 요청을 다시 작성하세요',
  needs_review: '검토 필요 — 초안과 검토 의견을 확인하세요', failed: '작업 실패', blocked: '실행 준비 필요',
};
export default function AgentTaskPanel({ hidden = false, onSaved, onOpen }: { onOpen?: (route: WorkspaceRoute, origin: string) => void; hidden?: boolean; onSaved?:()=>void }) {
  const [request, setRequest] = useState('AI 에이전트와 워크플로우의 차이를 예시와 함께 설명해줘. 웹 검색 없이 답변해줘.');
  const [mode, setMode] = useState<'demo' | 'live'>('demo');
  const [plan, setPlan] = useState<Reply | null>(null);
  const [result, setResult] = useState<Reply | null>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const report = useContext(ActivityContext);
  const [eventId, setEventId] = useState("");
  const composing = useRef(false);
  const compositionEnd = useRef(-Infinity);
  const [planEvent, setPlanEvent] = useState("");
  useLayoutEffect(() => {
    if (busy && eventId && !hidden) document.getElementById("agent-" + eventId)?.focus();
  }, [eventId, busy]);
  const active = useRef(false);
  async function call(action: 'plan' | 'run') {
    if (active.current) return;
    const taskId = plan?.taskId;
    if (action === 'run' && !taskId) return;
    if (!isTauri()) { setError('입력·AI 실행은 데스크톱 앱에서 사용할 수 있습니다. CMD에서 pnpm tauri dev로 실행하세요.'); return; }
    active.current = true; setError(''); setBusy(action === 'plan' ? '계획 생성 중…' : '계획 실행 및 최종 검토 중…');
    if (action === 'plan') { setPlan(null); setInputs({}); }
    setResult(null);
    const id = crypto.randomUUID();
    setEventId(id);
    if (action === "plan") setPlanEvent(id);
    const event: Activity = { id, owner: "agent", anchor: "agent-" + id, title: request,
      pending: true, status: action === "plan" ? "계획 생성 중" : "실행 중" };
    report(event);
    try {
      const reply = action === 'plan' ? await requestPlan<Reply>(request, mode)
        : await requestRun<Reply>(taskId!, inputs);
      if (action === 'plan') setPlan(reply); else setResult(reply);
      report({ ...event, pending: false, status: statusLabel[reply.status] ?? reply.status,
        saved: reply.taskId && (action === "plan" || reply.runId) ? (reply.runId
          ? { page: "run", taskId: reply.taskId, runId: reply.runId } : { page: "preview", taskId: reply.taskId }) : undefined });
    } catch (e) {
      const message = typeof e === "string" ? e : "앱과 Runtime 연결을 확인하세요.";
      setError(message);
      report({ ...event, pending: false, status: message });
    }
    finally { active.current = false; setBusy(''); onSaved?.(); }
  }
  function invalidate() { setPlanEvent(""); setEventId(""); setPlan(null); setResult(null); setInputs({}); setError(''); }
  const missing = plan?.inputs?.some(p => p.required && !inputs[p.name]?.trim());
  return <section className="agent-task-panel" hidden={hidden} aria-label="AI 계획 및 실행">
    <h1>계획을 확인하고 AI로 실행하기</h1>
    <p>텍스트 작업을 순서대로 실행합니다. 웹 검색·외부 도구·PDF 출력은 아직 지원하지 않습니다.</p>
    <label>실행 모드 <select value={mode} disabled={!!busy} onChange={e => { setMode(e.target.value as 'demo' | 'live'); invalidate(); }}>
      <option value="demo">데모 — API 키 없이 고정 응답</option>
      <option value="live">실제 AI — .env의 API 설정 사용</option>
    </select></label>
    <p>{mode === 'demo' ? '데모의 계획과 답변은 고정된 예시이며, 입력에 맞춘 실제 AI 응답이 아닙니다.' : '계획 생성과 실행은 각각 API를 호출합니다. 설정은 agent-runtime/.env에서 관리합니다.'}</p>
    <p>이 화면에서는 실행 버튼을 누르면 바로 실행합니다. 업무 채팅에서는 입력 자료를 확인한 뒤 승인합니다.</p>
    {plan && <small>요청이나 모드를 바꾸면 현재 계획과 입력 자료가 초기화됩니다.</small>}
    <label htmlFor="agent-request">요청</label>
    <textarea id="agent-request" rows={5} maxLength={20000} value={request} disabled={!!busy}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; compositionEnd.current = performance.now(); }}
      onKeyUp={e => { if (e.key === "Enter") compositionEnd.current = -Infinity; }}
      onKeyDown={e => {
        if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey
          || composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        e.preventDefault();
        if (!e.repeat && performance.now() - compositionEnd.current > 65 && request.trim() && !busy) void call("plan");
      }}
      onChange={e => { setRequest(e.target.value); invalidate(); }} />
    <small>Enter 계획 생성 · Shift+Enter 줄바꿈 · 최대 20,000자</small>
    <div><button className="primary" disabled={!!busy || !request.trim()} onClick={() => void call('plan')}>계획 생성</button></div>
    {busy && <p id={"agent-" + eventId} tabIndex={-1} role="status">{busy} 최대 약 5분이 걸릴 수 있습니다. 앱을 열어 두세요.</p>}
    {error && <p id={"agent-" + eventId} tabIndex={-1} role="alert">{error}</p>}
    {plan && <article id={"agent-" + planEvent} tabIndex={-1}>
      <h2>계획</h2><p role="status">{statusLabel[plan.status] ?? plan.status}</p>
      {plan.error && <p role="alert">{plan.error} {plan.error === 'VALIDATION_FAILED' ? validationFailureMessage(plan.validationCodes) : plan.message}</p>}
      {plan.markdown && <MarkdownContent content={plan.markdown} />}
      {plan.status === 'draft' && <>
        {(plan.inputs ?? []).map(p => <label className="agent-input" key={p.name}>{p.description || p.name} {p.required ? '(필수)' : '(선택)'}
          <textarea rows={4} value={inputs[p.name] ?? ''} maxLength={20000} disabled={!!busy}
            onChange={e => { const text = e.target.value; setInputs(prev => ({ ...prev, [p.name]: text })); setResult(null); }} />
        </label>)}
        <p>{mode === "live" ? "Live · 실제 API 사용" : "Demo · 고정 예시"} · 아래 버튼을 누르면 이 계획이 바로 실행됩니다.</p>
        <details><summary>실행할 계획과 입력 자료 확인</summary><p>{mode === "live" ? "Live · API 사용량 발생" : "Demo · 고정 예시"} · {plan.taskId}</p>
          {(plan.inputs ?? []).map(field => <div key={field.name}><strong>{field.description || field.name}</strong>
            {Object.prototype.hasOwnProperty.call(inputs, field.name)
              ? <><small>{inputs[field.name].length}자 전송</small><pre>{inputs[field.name]}</pre></>
              : <p>전송 제외</p>}</div>)}</details>
        <button className="primary" disabled={!!busy || !!missing} onClick={() => void call('run')}>이 계획으로 실행</button>
        {missing && <p>필수 자료를 입력하면 실행할 수 있습니다.</p>}
      </>}
      {plan.taskId && onOpen && <button onClick={() => onOpen({page:"preview", taskId:plan.taskId!}, "agent-" + planEvent)}>계획 기록 열기</button>}
      {plan.taskId && <small>계획 ID: {plan.taskId}</small>}
      {plan.recordPath && <p className="agent-record">계획 저장 위치: {plan.recordPath}</p>}
    </article>}
    {result && <article id={"agent-" + eventId} tabIndex={-1}>
      <h2>{result.status === 'completed' ? '답변' : '실행 결과'}</h2>
      <p role="status">{statusLabel[result.status] ?? result.status}</p>
      {result.error && <p role="alert">{result.error} {result.message}</p>}
      {result.issues?.map((issue, i) => <p key={i}>{issue.detail}</p>)}
      {result.markdown && <MarkdownContent content={result.markdown} />}
      {result.draft && <MarkdownContent content={result.draft} />}
      {result.review && <MarkdownContent content={result.review} />}
      {result.runId && <small>실행 ID: {result.runId}</small>}
      {result.recordPath && <p className="agent-record">실행 저장 위치: {result.recordPath}</p>}
    </article>}
  </section>;
}

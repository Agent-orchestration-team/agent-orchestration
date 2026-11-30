import { WorkspaceIcon } from "../../../layouts/WorkspaceIcon";
import { useEffect, useImperativeHandle, useRef, useState, type Ref, type ReactNode } from "react";
import { useUserInput, type SubmissionReceipt } from "../hooks/useUserInput";

export type InputExample = { id: string; name: string; description: string; color: string };

export type ComposerActions = { load: (text: string) => void; start: () => void };

type UserInputFormProps = {
  modeControl?: ReactNode;
  sending?: boolean;
  examples?: readonly InputExample[];
  scope?: string;
  actions?: Ref<ComposerActions>;
  onSubmitText: (text: string) => SubmissionReceipt | void;
};

export default function UserInputForm({ onSubmitText, sending = false, examples, modeControl, actions, scope }: UserInputFormProps) {
  const { value, setValue, isValid, validationMessage, handleSubmit, composing, invalidateRestore } = useUserInput(onSubmitText);

  const input = useRef<HTMLTextAreaElement>(null);
  const showInvalid = value.length > 0 && !isValid;

  const [replacement, setReplacement] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const choice = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (starting || replacement !== null) choice.current?.focus(); }, [starting, replacement]);
  const imeEnd = useRef(-Infinity);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current !== scope) invalidateRestore();
    previousScope.current = scope;
  }, [scope, invalidateRestore]);

  function write(text: string) {
    setValue(text);
    setReplacement(null);
    input.current?.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === input.current) input.current?.setSelectionRange(text.length, text.length);
    });
  }
  function load(text: string) {
    setStarting(false);
    if (value && value !== text) setReplacement(text);
    else write(text);
  }
  useImperativeHandle(actions, () => ({ load, start() {
    if (value) { setReplacement(null); setStarting(true); }
    else write("");
  } }));
  return (
    <><form className="input-form" onSubmit={event => {
      if (sending) { event.preventDefault(); return; }
      handleSubmit(event);
      if (isValid && !composing.current) input.current?.focus();
    }}>
      <label htmlFor="user-input">업무 요청</label>
      <textarea
        ref={input}
        id="user-input"
        aria-invalid={showInvalid}
        aria-describedby={showInvalid ? "input-guidance" : undefined}
        onCompositionStart={() => { composing.current = true; invalidateRestore(); }}
        onCompositionEnd={() => { composing.current = false; imeEnd.current = performance.now(); }}
        onKeyUp={event => { if (event.key === "Enter") imeEnd.current = -Infinity; }}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composing.current) return;
          event.preventDefault();
          if (!event.repeat && performance.now() - imeEnd.current > 65) event.currentTarget.form?.requestSubmit();
        }}
        rows={4}
        placeholder="예: 이번 주 회의록에서 결정 사항을 정리해 줘."
        value={value}
        onChange={(event) => setValue(event.currentTarget.value)}
      />
      <small>UTF-8 최대 8,192바이트</small>
      {showInvalid && (
        <p id="input-guidance">{validationMessage}</p>
      )}
      {sending && <small id="composer-wait">현재 요청이 끝나면 다음 요청을 전송할 수 있습니다. 초안은 계속 작성할 수 있습니다.</small>}
      <div className="composer-actions">
        {modeControl ?? <span className="muted">Rust Core 수신 확인</span>}
        <button className="primary" type="submit" aria-describedby={sending ? "composer-wait" : showInvalid ? "input-guidance" : undefined} disabled={sending || !isValid}>전송</button>
      </div>
    </form>
    {starting && <div className="notice" role="group" aria-label="새 업무 시작">
      <p>작성 중인 내용을 지우고 새 업무를 시작할까요?</p>
      <button onClick={() => { setStarting(false); write(""); }}>지우고 시작</button>
      <button ref={choice} onClick={() => { setStarting(false); input.current?.focus(); }}>계속 작성</button>
    </div>}
    {replacement !== null && <div className="notice" role="group" aria-label="초안 교체">
      <p>작성 중인 내용을 교체할까요?</p>
      <button onClick={() => write(replacement)}>교체</button>
      <button ref={choice} onClick={() => { setReplacement(null); input.current?.focus(); }}>취소</button>
    </div>}
    {examples && <section className="home-examples" aria-label="예시 업무">
      <div className="section-label"><h2>이런 업무로 시작해 보세요</h2><small>GUIDANCE &amp; SAMPLES</small></div>
      <div className="examples">{examples.map(flow =>
        <button type="button" className="example" key={flow.id} onClick={() => {
          load(flow.description);
        }}>
          <span className={`tile-icon ${flow.color}`}><WorkspaceIcon name="workflows" /></span>
          <strong>{flow.name}</strong><p>{flow.description}</p><small>입력 예시</small>
        </button>)}</div>
    </section>}
    </>
  );
}

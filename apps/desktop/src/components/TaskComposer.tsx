import { useLayoutEffect, useRef } from "react";
import { ArrowRight, FileText, MessageSquareText, Paperclip, X } from "lucide-react";
import { requestProblem, useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { attachmentTypes, readTextFiles } from "../domain/attachments";
import { ModePicker } from "./ModePicker";

export function TaskComposer() {
  const { draft, attachments, job, setDraft, addAttachments, removeAttachment, generatePlan, notify } = useWorkspace(
    useShallow(state => ({
      draft: state.draft,
      attachments: state.attachments,
      job: state.job,
      setDraft: state.setDraft,
      addAttachments: state.addAttachments,
      removeAttachment: state.removeAttachment,
      generatePlan: state.generatePlan,
      notify: state.notify,
    })),
  );
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const busy = Boolean(job);
  const problem = draft.trim() ? requestProblem(draft, attachments) : "";
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "36px";
    element.style.height = `${Math.min(144, Math.max(36, element.scrollHeight))}px`;
  }, [draft]);
  function submit() {
    if (!busy && draft.trim() && !problem) void generatePlan();
  }
  async function attach(files: FileList | null) {
    if (!files?.length) return;
    const { accepted, rejected } = await readTextFiles(Array.from(files));
    // Adding nothing must not clear a clarification notice.
    if (accepted.length) addAttachments(accepted);
    if (rejected.length) notify(`TXT·MD·CSV·JSON 텍스트 파일(2MiB 이하)만 첨부할 수 있습니다 · ${rejected.join(", ")}`);
  }
  return (
    <div className="composer-field">
      <label className="composer-label" htmlFor="home-task">
        업무 요청
      </label>
      <form
        className="task-composer"
        aria-busy={busy}
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="composer-input-row">
          <MessageSquareText className="composer-input-icon" size={18} aria-hidden="true" />
          <textarea
            id="home-task"
            ref={textarea}
            rows={1}
            aria-label="업무 요청"
            aria-describedby={problem ? "home-task-problem" : undefined}
            placeholder="할 일을 입력해 주세요."
            value={draft}
            readOnly={busy}
            onChange={event => setDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (!event.repeat) submit();
              }
            }}
          />
        </div>
        {attachments.length > 0 && (
          <div className="chips" aria-label="첨부한 자료">
            {attachments.map(file => (
              <span className="chip" key={file.id}>
                <FileText size={13} aria-hidden="true" />
                <span>{file.name}</span>
                <button type="button" aria-label={`${file.name} 첨부 제거`} disabled={busy} onClick={() => removeAttachment(file.id)}>
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="composer-toolbar">
          <div className="attachment-actions">
            <button
              className="composer-add"
              type="button"
              aria-label="텍스트 자료 첨부"
              title="텍스트 자료 첨부 · TXT, MD, CSV, JSON"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip size={17} />
            </button>
          </div>
          <div className="composer-submit-options">
            <ModePicker disabled={busy} />
            <button className="button primary" type="submit" disabled={busy || !draft.trim() || !!problem} aria-label="계획 생성">
              <span>{busy && job?.kind === "plan" ? "생성 중" : "시작하기"}</span>
              <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
          <input
            ref={fileInput}
            hidden
            aria-label="첨부 파일"
            type="file"
            multiple
            accept={attachmentTypes}
            onChange={event => {
              void attach(event.target.files);
              event.target.value = "";
            }}
          />
        </div>
      </form>
      {problem && (
        <p id="home-task-problem" className="field-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

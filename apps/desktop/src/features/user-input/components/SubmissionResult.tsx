import { WorkflowMessage } from "../../workflow-chat/WorkflowMessage";
import type { ChatEntry } from "../chatEntry";

export default function SubmissionResult({ entry, latest, children }: { entry: ChatEntry; latest: boolean; children?: React.ReactNode }) {
  const { request } = entry;
  const size = `${Array.from(request.rawText).length}자 · ${request.rawText.split("\n").length}줄`;
  return (
    <li className="chat-turn" data-request-id={request.requestId}>
      <div className="chat-user" id={`user-${request.requestId}`}>
        <span className="speaker">나</span>
        <p className="bubble">{request.rawText}</p>
      </div>
      {entry.workflow ? <WorkflowMessage requestId={request.requestId} reply={entry.workflow} mode={entry.mode} latest={latest} /> : <div className="chat-core">
        <span className="speaker">Rust Core</span>
        <div role={latest ? "status" : undefined} className="bubble" data-kind={entry.notice.kind}>
          <p>{entry.notice.message}</p>
          <small>{size}</small>
        </div>
      </div>}
      {children}
    </li>
  );
}

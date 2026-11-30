import { useLayoutEffect, useRef } from "react";
import type { ChatEntry } from "../chatEntry";
import SubmissionResult from "./SubmissionResult";

export default function ChatConversation({ entries, hidden, renderExecution }: { entries: ChatEntry[]; hidden?: boolean; renderExecution?: (entry: ChatEntry) => React.ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const latest = entries[entries.length - 1];

  useLayoutEffect(() => {
    if (!hidden && viewport.current && follow.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [latest, hidden]);

  return (
    <div className="conversation" ref={viewport} role="region" aria-label="대화 기록" tabIndex={0}
      onScroll={({ currentTarget }) => {
        if (hidden) return;
        follow.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 40;
      }}>
      <ol>{entries.map(entry => (
        <SubmissionResult key={entry.request.requestId} entry={entry} latest={entry === latest}>{renderExecution?.(entry)}</SubmissionResult>
      ))}</ol>
    </div>
  );
}

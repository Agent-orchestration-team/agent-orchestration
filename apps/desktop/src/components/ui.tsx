import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X, Check, Circle, CirclePause, LoaderCircle, AlertTriangle, Ban, Minus, RotateCw, UserCheck, type LucideIcon } from 'lucide-react';
import type { ActiveStep } from '../domain/stepProgress';
import { keepDots } from './keepDots';

const stepBadges = {
  Paused: ['중단됨', 'paused', CirclePause],
  Pending: ['대기', 'pending', Circle],
  Running: ['실행 중', 'running', LoaderCircle],
  Completed: ['완료', 'completed', Check],
  Attention: ['확인 필요', 'waiting_approval', AlertTriangle],
  Failed: ['실패', 'failed', X],
  Skipped: ['건너뜀', 'pending', Minus],
  Cancelled: ['취소됨', 'cancelled', Ban],
} as const;

export function StepBadge({ step }: { step: ActiveStep }) {
  const [label, kind, Icon] = stepBadges[step.status];
  return (
    <span className="step-badges">
      <span className={`status ${kind}`}>
        <Icon aria-hidden="true" size={12} className={kind === 'running' ? 'spin' : ''} />
        {step.requested ? '검토 완료 · 수정 요청' : step.review && step.revision ? '실행 중 · 재검토' : step.reused ? '완료 · 재사용됨' : label}
      </span>
      {!!step.missing?.length && <span className="pill">일부 입력</span>}
      {!step.review && step.revision && (
        <span className="status running"><RotateCw aria-hidden="true" size={12} />수정 {step.revision}</span>
      )}
    </span>
  );
}

// Saved record states from agent-runtime, plus step states derived for the graph.
export const statusLabels: Record<string, string> = {
  paused: '중단됨',
  draft: '계획 준비',
  needs_clarification: '추가 설명 필요',
  failed: '실패',
  checked: '준비 확인',
  running: '실행 중으로 기록됨',
  completed: '완료',
  needs_review: '검토 필요',
  cancelled: '취소',
  blocked: '실행 준비 필요',
  pending: '미실행',
  in_progress: '실행 중',
  pass: '검토 통과',
  needs_revision: '수정 필요',
  waiting_approval: '승인 대기',
  waiting_approval_decided: '승인 대기 · 결정함',
  // Step states read from node_runs (domain/stepStatus.ts). A step and a run use different words for the same end.
  not_started: '대기',
  attention: '확인 필요',
  skipped: '건너뜀',
  step_failed: '실패',
  step_cancelled: '취소됨',
};
export const statusLabel = (value: string) => statusLabels[value] ?? value;
const tone: Record<string, string> = {
  paused: 'paused',
  completed: 'completed',
  pass: 'completed',
  draft: 'ready',
  checked: 'ready',
  in_progress: 'running',
  running: 'running',
  failed: 'failed',
  cancelled: 'cancelled',
  blocked: 'blocked',
  needs_review: 'waiting_approval',
  needs_revision: 'waiting_approval',
  needs_clarification: 'waiting_approval',
  pending: 'pending',
  waiting_approval: 'waiting_approval',
  waiting_approval_decided: 'ready',
  not_started: 'pending',
  attention: 'waiting_approval',
  skipped: 'pending',
  step_failed: 'failed',
  step_cancelled: 'cancelled',
};
// Values whose icon is not the one of their tone.
const icons: Record<string, LucideIcon> = {
  paused: CirclePause,
  waiting_approval: UserCheck,
  waiting_approval_decided: UserCheck,
  skipped: Minus,
};
export function Status({ value }: { value: string }) {
  const kind = tone[value] ?? 'pending';
  const Icon =
    icons[value] ??
    (kind === 'completed'
      ? Check
      : kind === 'running'
        ? LoaderCircle
        : kind === 'cancelled'
          ? Ban
          : kind === 'failed'
            ? X
            : ['blocked', 'waiting_approval'].includes(kind)
              ? AlertTriangle
              : Circle);
  return (
    <span className={`status ${kind}`}>
      <Icon aria-hidden="true" size={12} className={kind === 'running' ? 'spin' : ''} />
      {statusLabel(value)}
    </span>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-symbol">◇</div>
      <h2>{title}</h2>
      {children}
    </div>
  );
}
export function Dialog({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Callers pass inline handlers; keep the latest one so a parent re-render does not reopen the dialog.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement;
    dialog.showModal();
    const cancel = (e: Event) => {
      e.preventDefault();
      close.current();
    };
    dialog.addEventListener('cancel', cancel);
    return () => {
      dialog.removeEventListener('cancel', cancel);
      dialog.close();
      previous?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId}>
      <div className="row">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" aria-label="닫기" title="닫기" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Download({
  name,
  content,
  mime = 'text/plain',
  blob,
  disabled,
  children,
}: {
  name: string;
  content?: string;
  mime?: string;
  blob?: Blob;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      className="button secondary"
      disabled={disabled}
      onClick={() => {
        const url = URL.createObjectURL(blob ?? new Blob([content ?? ''], { type: mime }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}
    >
      {children}
    </button>
  );
}
export function PageHead({
  kicker,
  title,
  description,
  children,
}: {
  kicker: string;
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        <div className="eyebrow">{kicker}</div>
        <h1>{keepDots(title)}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="actions">{children}</div>
    </header>
  );
}

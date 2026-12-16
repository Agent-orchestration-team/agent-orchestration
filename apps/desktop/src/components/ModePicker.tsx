import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useWorkspace } from "../app/store";
import type { PlanMode } from "../domain/plan";

export const modes: { id: PlanMode; label: string; short: string; detail: string }[] = [
  { id: "demo", label: "Demo · 고정 예시", short: "Demo", detail: "API 키 없이 Runtime 고정 응답으로 계획과 실행 흐름을 확인합니다." },
  { id: "live", label: "Live · 실제 AI", short: "Live", detail: "packages/agent-runtime/.env의 Provider로 계획 생성과 실행을 각각 호출합니다. 사용량이 발생합니다." },
];

// Same popover anatomy as the prototype's model picker, now selecting the Runtime mode.
export function ModePicker({ disabled = false }: { disabled?: boolean }) {
  const mode = useWorkspace(s => s.mode);
  const setMode = useWorkspace(s => s.setMode);
  const [menu, setMenu] = useState<{ left: number; top: number }>();
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = modes.find(item => item.id === mode)!;

  function close(restoreFocus = false) {
    setMenu(undefined);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }
  function open() {
    const box = trigger.current!.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    const height = 190;
    const upward = window.innerHeight - box.bottom < height + 16 && box.top > height + 16;
    setActive(modes.findIndex(item => item.id === mode));
    setMenu({
      left: Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8)),
      top: upward ? box.top - height - 8 : box.bottom + 8,
    });
  }
  function choose(value: PlanMode) {
    setMode(value);
    close(true);
  }
  useLayoutEffect(() => {
    if (menu) list.current?.focus({ preventScroll: true });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    function outside(event: PointerEvent) {
      if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node))
        setMenu(undefined);
    }
    function dismiss() {
      setMenu(undefined);
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("resize", dismiss);
    };
  }, [menu]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="composer-model"
        aria-label={`실행 모드 선택 · 현재 ${selected.label}`}
        aria-haspopup="listbox"
        aria-expanded={Boolean(menu)}
        aria-controls={menu ? `${id}-panel` : undefined}
        title={selected.detail}
        disabled={disabled}
        onClick={() => (menu ? close() : open())}
        onKeyDown={event => {
          if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !menu) {
            event.preventDefault();
            open();
          }
        }}
      >
        <span className="composer-model-name">{selected.short}</span>
        <span className="composer-reasoning">{mode === "live" ? "실제 AI" : "고정 예시"}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {menu &&
        createPortal(
          <div
            ref={panel}
            id={`${id}-panel`}
            className="model-picker mode-picker"
            style={menu}
            onKeyDown={event => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(true);
              }
            }}
            onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) close();
            }}
          >
            <div
              ref={list}
              role="listbox"
              aria-label="실행 모드"
              aria-activedescendant={`${id}-option-${active}`}
              tabIndex={0}
              className="model-picker-list"
              onKeyDown={event => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive(current => (current + 1) % modes.length);
                } else if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  choose(modes[active].id);
                }
              }}
            >
              {modes.map((item, index) => (
                <button
                  key={item.id}
                  id={`${id}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={item.id === mode}
                  tabIndex={-1}
                  className={`model-picker-option ${active === index ? "active" : ""}`}
                  onPointerMove={() => setActive(index)}
                  onClick={() => choose(item.id)}
                >
                  <span className="model-picker-option-text">
                    <span>{item.label}</span>
                    <small>{item.detail}</small>
                  </span>
                  {item.id === mode && <Check size={16} aria-hidden="true" />}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

import type { KeyboardEvent, ReactNode } from "react";

export type InspectorTab<Id extends string> = { id: Id; label: ReactNode; disabled?: boolean };

/** Ties the tabs to the one panel under them. */
export const tabPanel = (panel: string, active: string) =>
  ({ id: panel, role: "tabpanel", "aria-labelledby": `${panel}-${active}` }) as const;

/** The tabs of the right panel. Only the active one is a Tab stop; the arrow keys go to the others. */
export function InspectorTabs<Id extends string>({ panel, tabs, active, onSelect }: {
  panel: string; tabs: InspectorTab<Id>[]; active: Id; onSelect(id: Id): void;
}) {
  function press(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const usable = tabs.filter(tab => !tab.disabled);
    const at = usable.findIndex(tab => tab.id === active);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: usable.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const { id } = usable[(to + usable.length) % usable.length];
    onSelect(id);
    document.getElementById(`${panel}-${id}`)?.focus();
  }
  return (
    <div className="tabs" role="tablist" onKeyDown={press}>
      {tabs.map(({ id, label, disabled }) => (
        <button key={id} id={`${panel}-${id}`} role="tab" aria-selected={id === active} aria-controls={panel}
          tabIndex={id === active ? 0 : -1} className={id === active ? "active" : ""} disabled={disabled} onClick={() => onSelect(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

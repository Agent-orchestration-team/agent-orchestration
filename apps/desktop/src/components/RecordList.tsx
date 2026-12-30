import type { ReactNode } from "react";
import { Search } from "lucide-react";
import type { Day } from "../domain/recordTime";

/** The head of a list screen: the title with its count, then the search, the button and the filters. */
export function ListHead({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <header className="list-head">
      <h1>
        {title} {count !== undefined && <span>{count}</span>}
      </h1>
      {children}
    </header>
  );
}

export function SearchField({ label, placeholder = label, value, autoFocus, onChange }: {
  label: string; placeholder?: string; value: string; autoFocus?: boolean; onChange(value: string): void;
}) {
  return (
    <label className="search-field">
      <Search size={15} aria-hidden="true" />
      <input autoFocus={autoFocus} aria-label={label} placeholder={placeholder} value={value} onChange={event => onChange(event.target.value)} />
    </label>
  );
}

export function DayGroups<T>({ days, row }: { days: Day<T>[]; row(item: T): ReactNode }) {
  return days.map(day => (
    <div role="group" aria-label={day.label} key={day.label}>
      <div className="record-day" aria-hidden="true">{day.label}</div>
      {day.items.map(row)}
    </div>
  ));
}

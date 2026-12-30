// How lists write a saved time: a day name and no seconds. Records that are compared use formatTime instead.
const unknown = "시각 미확인";

// The year is written only when it is not this year.
const monthDay = (date: Date): Intl.DateTimeFormatOptions => ({
  year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric", month: "long", day: "numeric",
});

/** 오늘, 어제 or the date. The day is read in the computer's time zone. */
export function dayLabel(time: string) {
  const date = new Date(time);
  if (Number.isNaN(date.getTime())) return unknown;
  const now = new Date();
  const day = date.toDateString();
  if (day === now.toDateString()) return "오늘";
  if (day === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "어제";
  return date.toLocaleDateString("ko-KR", monthDay(date));
}

/** The time without seconds. A row leaves the day to its group title; elsewhere withDay adds the date. */
export function shortTime(time: string, withDay = false) {
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("ko-KR", { ...(withDay && monthDay(date)), hour: "numeric", minute: "2-digit" });
}

/** The day and the time, for rows without a group title. */
export const dayTime = (time: string) => `${dayLabel(time)} ${shortTime(time)}`.trim();

export type Day<T> = { label: string; items: T[] };
/** Splits saved records into days, newest first as the query returns them. Unreadable times share one group. */
export function groupByDay<T extends { time: string }>(items: T[]): Day<T>[] {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const label = dayLabel(item.time);
    const day = days.get(label);
    if (day) day.push(item);
    else days.set(label, [item]);
  }
  return Array.from(days, ([label, items]) => ({ label, items }));
}

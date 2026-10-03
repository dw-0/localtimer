/** A local Date as "10:05" (clock part only). */
export function fmtClock(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Local YYYY-MM-DD key of a Date. */
export function dayKeyOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "Today" / "Yesterday" / "Wed, Oct 2" for a local YYYY-MM-DD day. */
export function dayLabel(day: string): string {
  const now = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayKeyOf(now)) return "Today";
  if (day === dayKeyOf(yesterday)) return "Yesterday";
  const [yy, mm, dd] = day.split("-").map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** "Today · 12:35" for the end-of-entry display in the edit dialog. */
export function fmtDateTime(d: Date): string {
  return `${dayLabel(dayKeyOf(d))} · ${fmtClock(d)}`;
}

/** Per-day summary: 5045 s -> "1 h 24 min". Seconds are dropped. */
export function fmtDaySummary(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

/** 90533 ms -> "00:01:30" / 3723000 ms -> "01:02:03" */
export function fmtHms(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(sec)}`;
}

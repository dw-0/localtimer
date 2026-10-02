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

/** 90533 ms -> "1:05" / 3723000 ms -> "1:02:03" */
export function fmtHms(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`;
}

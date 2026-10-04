/** Rounding steps in seconds (settings `rounding` = off | 900 | 3600). */
export const ROUNDING_OFF = 0;
export const ROUNDING_15_MIN = 900;
export const ROUNDING_1_H = 3600;

/** The steps the settings dialog offers. */
export const ROUNDING_OPTIONS = [
  { value: ROUNDING_OFF, label: "Off" },
  { value: ROUNDING_15_MIN, label: "15 min" },
  { value: ROUNDING_1_H, label: "1 h" },
] as const;

/** A stored `rounding` value ("off" | seconds) as a step in seconds. */
export function parseRounding(value: string): number {
  if (value === "off") return ROUNDING_OFF;
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : ROUNDING_OFF;
}

/** Round a duration in seconds to the nearest step; step 0 = exact. */
function roundSeconds(seconds: number, step: number): number {
  if (step <= 0) return seconds;
  return Math.round(seconds / step) * step;
}

/**
 * Timer style: 7509 s -> "02:05:09". The total is rounded to the step
 * before formatting — never the sum of rounded parts; step 0 = exact.
 */
export function durationHms(
  seconds: number,
  step: number = ROUNDING_OFF,
): string {
  const s = roundSeconds(Math.max(0, seconds), step);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(sec)}`;
}

/** Per-day summary: 5045 s -> "1 h 24 min"; rounded to the step first. */
export function daySummary(
  seconds: number,
  step: number = ROUNDING_OFF,
): string {
  const s = roundSeconds(Math.max(0, seconds), step);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

/** A local Date as "10:05" (clock part only). */
export function clock(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "Today · 12:35" for the end-of-entry display in the edit dialog. */
export function dateTime(d: Date): string {
  return `${dayLabel(dayOf(d))} · ${clock(d)}`;
}

/** "Today" / "Yesterday" / "Wed, Oct 2" for a local YYYY-MM-DD day. */
export function dayLabel(day: string): string {
  const now = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(yesterday)) return "Yesterday";
  const [yy, mm, dd] = day.split("-").map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** Local YYYY-MM-DD of a stored ISO 8601 offset time or a local Date. */
export function dayOf(v: string | Date): string {
  if (typeof v === "string") return v.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
}

/** ISO 8601 with the local UTC offset (the storage format for `started_at`). */
export function toLocalIso(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
  );
}

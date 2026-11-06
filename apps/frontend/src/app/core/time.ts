/** The day-goal both the header chip and the project day-report budget measure against. */
export const GOAL_SECONDS = 8 * 3600;

/** Timer style: 7509 s -> "02:05:09". */
export function durationHms(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(sec)}`;
}

/** Per-day summary: 5045 s -> "1 h 24 min" (seconds dropped). */
export function daySummary(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

/** Day-goal chip: 14400 s -> "04:00" (unit-less clock form). */
export function goalProgress(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}`;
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

/**
 * Short label for a day cell/trigger: "Wed, Oct 2"; the year is appended
 * when the day is not in the current year.
 */
export function shortDay(d: Date): string {
  const offYear = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString(
    "en-US",
    offYear
      ? { weekday: "short", month: "short", day: "numeric", year: "numeric" }
      : { weekday: "short", month: "short", day: "numeric" },
  );
}

/** "5" -> 5 min, "5:30" -> 5m 30s, "1:02:03" -> h:m:s; empty/garbage -> null. */
export function parseDuration(text: string): number | null {
  const parts = text.trim().split(":");
  if (parts.length < 1 || parts.length > 3) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 1) return nums[0] * 60;
  if (parts.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

/** "Wed, Oct 2" (year appended when not the current year) for a local YYYY-MM-DD day. */
export function plainDayLabel(day: string): string {
  const now = new Date();
  const [yy, mm, dd] = day.split("-").map(Number);
  return new Date(yy, mm - 1, dd).toLocaleDateString(
    "en-US",
    yy !== now.getFullYear()
      ? { weekday: "short", month: "short", day: "numeric", year: "numeric" }
      : { weekday: "short", month: "short", day: "numeric" },
  );
}

/** "Today" / "Yesterday" / "Wed, Oct 2" ("Wed, Oct 2 2024" off-year) for a local YYYY-MM-DD day. */
export function dayLabel(day: string): string {
  const now = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === dayOf(now)) return "Today";
  if (day === dayOf(yesterday)) return "Yesterday";
  return plainDayLabel(day);
}

/** Local YYYY-MM-DD of a stored ISO 8601 offset time or a local Date. */
export function dayOf(v: string | Date): string {
  if (typeof v === "string") return v.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
}

/** A local YYYY-MM-DD day shifted by whole days (calendar-safe). */
export function dayShift(day: string, delta: number): string {
  const [yy, mm, dd] = day.split("-").map(Number);
  const d = new Date(yy, mm - 1, dd + delta);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Local "YYYY-MM-DDTHH:MM:SS" for a <input type="datetime-local" step="1">. */
export function toLocalInput(d: Date | number): string {
  const v = new Date(d);
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}` +
    `T${p(v.getHours())}:${p(v.getMinutes())}:${p(v.getSeconds())}`
  );
}

/** "YYYY-MM-DDTHH:MM:SS" (local) as epoch ms; unparseable -> null. */
export function fromLocalInput(value: string): number | null {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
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

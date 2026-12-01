/** The 8 h day-goal the project day-report budget measures against. */
export const GOAL_SECONDS = 8 * 3600;

/** "7" -> "07" (and longer values unchanged); the one zero-pad helper. */
export const pad2 = (n: number) => String(n).padStart(2, "0");

/** Timer style: 7509 s -> "02:05:09". */
export function durationHms(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${pad2(h)}:${pad2(m)}:${pad2(sec)}`;
}

/** Billed style: 1800 s -> "00:30" (seconds dropped — we never bill seconds). */
export function durationHm(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${pad2(h)}:${pad2(m)}`;
}

/** Per-day summary: 5045 s -> "1 h 24 min" (seconds dropped). */
export function daySummary(seconds: number): string {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h} h ${pad2(m)} min`;
}

/** A local Date as "10:05" (clock part only). */
export function clock(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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
  return `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}`;
}

/** The local Monday YYYY-MM-DD containing v — key of the Mon–Sun week. */
export function weekOf(v: string | number | Date): string {
  const d = new Date(v);
  const monday = new Date(d);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return dayOf(monday);
}
/** The local "YYYY-MM" containing v — key of the calendar month. */
export function monthOf(v: string | number | Date): string {
  const d = new Date(v);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}
/** A local YYYY-MM-DD day shifted by whole days (calendar-safe). */
export function dayShift(day: string, delta: number): string {
  const [yy, mm, dd] = day.split("-").map(Number);
  const d = new Date(yy, mm - 1, dd + delta);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Local "YYYY-MM-DDTHH:MM:SS" for a <input type="datetime-local" step="1">. */
export function toLocalInput(d: Date | number): string {
  const v = new Date(d);
  return (
    `${v.getFullYear()}-${pad2(v.getMonth() + 1)}-${pad2(v.getDate())}` +
    `T${pad2(v.getHours())}:${pad2(v.getMinutes())}:${pad2(v.getSeconds())}`
  );
}

/** "YYYY-MM-DDTHH:MM:SS" (local) as epoch ms; unparseable -> null. */
export function fromLocalInput(value: string): number | null {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

/** ISO 8601 with the local UTC offset (the storage format for `started_at`). */
export function toLocalIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `${sign}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`
  );
}

/**
 * Jira worklog `started` shape: `YYYY-MM-DDTHH:mm:ss.SSS±zzzz` — ISO 8601 with a
 * millisecond fraction and a no-colon offset in the device's local timezone
 * (e.g. `2026-02-10T09:00:00.000+0100`). DST shifts mid-entry are not handled;
 * the device offset is sufficient (design §6).
 */
export function toJiraStarted(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const absOff = Math.abs(off);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}` +
    `.${String(d.getMilliseconds()).padStart(3, "0")}` +
    `${sign}${pad2(Math.floor(absOff / 60))}${pad2(absOff % 60)}`
  );
}

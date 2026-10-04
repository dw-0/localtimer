/** Rounding steps in seconds (spec: settings `rounding` = off | 900 | 3600). */
export const ROUNDING_OFF = 0;
export const ROUNDING_15_MIN = 900;
export const ROUNDING_1_H = 3600;

export interface TimeEntry {
  id: number;
  description: string;
  /** ISO 8601 with local offset, as stored. */
  startedAt: string;
  /** Exact seconds. */
  duration: number;
  /** One project per entry; null = none. Id, not name, so renames never move entries. */
  projectId: number | null;
  /** Grouping key input — ids, not labels, so tag renames never move entries. */
  tagIds: number[];
}

export interface Tag {
  id: number;
  label: string;
  color: string | null;
}

export interface Project {
  id: number;
  name: string;
  color: string | null;
}

export interface EntryGroup {
  /** Unique across the whole list: day + description + project + tag-id set. */
  key: string;
  description: string;
  /** Project shared by every entry in the group; null = none. */
  projectId: number | null;
  tagIds: number[];
  entries: TimeEntry[];
  /** Sum of exact seconds; display rounding happens only in formatDuration. */
  totalSeconds: number;
}

export interface DayGroup {
  /** Local date part of started_at: YYYY-MM-DD. */
  day: string;
  groups: EntryGroup[];
  /** Sum of exact seconds in the day. */
  totalSeconds: number;
}

/** Round a duration in seconds to the nearest step; step 0 = exact. */
export function roundSeconds(seconds: number, step: number): number {
  if (step <= 0) return seconds;
  return Math.round(seconds / step) * step;
}

/**
 * Display-only duration format ("2h 05m 09s"). Zero leading units are
 * omitted, remaining units are zero-padded; 0 -> "0s". Storage stays
 * exact — this is the only place rounding touches a value.
 */
export function formatDuration(
  seconds: number,
  step: number = ROUNDING_OFF,
): string {
  const s = roundSeconds(Math.max(0, seconds), step);
  if (s === 0) return "0s";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
  }
  if (m > 0) {
    return `${m}m ${String(sec).padStart(2, "0")}s`;
  }
  return `${sec}s`;
}

/** The local date part of the stored ISO 8601 offset time — no UTC conversion. */
export function dayOf(startedAt: string): string {
  return startedAt.slice(0, 10);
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

/**
 * Group key: exact description + project id + tag ids sorted
 * (order-insensitive tag set). Project ids start at 1, so 0 marks "no
 * project" without colliding with a real id.
 */
export function entryGroupKey(
  description: string,
  projectId: number | null,
  tagIds: number[],
): string {
  return `${description}\u0000${projectId ?? 0}\u0000${[...tagIds].sort((a, b) => a - b).join(",")}`;
}

/**
 * The v0.1 list: days newest first; within a day, entry groups (same
 * description incl. empty + same project + same tag-id set) by most recent
 * activity; entries within a group newest first. One group per day — a
 * description+project+tag set that runs across midnight appears under each day.
 */
export function groupedByDay(entries: TimeEntry[]): DayGroup[] {
  const days = new Map<string, DayGroup>();
  const groupIndex = new Map<string, { group: EntryGroup; day: DayGroup }>();

  for (const e of entries) {
    const day = dayOf(e.startedAt);
    let d = days.get(day);
    if (!d) {
      d = { day, groups: [], totalSeconds: 0 };
      days.set(day, d);
    }
    d.totalSeconds += e.duration;

    const key =
      day + "\u0000" + entryGroupKey(e.description, e.projectId, e.tagIds);
    let slot = groupIndex.get(key);
    if (!slot) {
      const group: EntryGroup = {
        key,
        description: e.description,
        projectId: e.projectId,
        tagIds: [...e.tagIds].sort((a, b) => a - b),
        entries: [],
        totalSeconds: 0,
      };
      slot = { group, day: d };
      groupIndex.set(key, slot);
      d.groups.push(group);
    }
    slot.group.entries.push(e);
    slot.group.totalSeconds += e.duration;
  }

  const newest = (a: TimeEntry, b: TimeEntry) =>
    b.startedAt.localeCompare(a.startedAt) || b.id - a.id;
  for (const d of days.values()) {
    for (const g of d.groups) g.entries.sort(newest);
    d.groups.sort((a, b) =>
      b.entries[0].startedAt.localeCompare(a.entries[0].startedAt),
    );
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

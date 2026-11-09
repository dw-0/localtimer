import { dayOf } from "../app/core/time";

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
  /** Optional Jira ticket key; null = no key (empty input maps to null). */
  jiraKey: string | null;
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
  /** Sum of exact seconds. */
  totalSeconds: number;
}

export interface DayGroup {
  /** Local date part of started_at: YYYY-MM-DD. */
  day: string;
  groups: EntryGroup[];
  /** Sum of exact seconds in the day. */
  totalSeconds: number;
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

/**
 * One project's share of a day, derived from the day's groups.
 * `projectId` null = "No project". Sorted by most time first.
 */
export interface ProjectTotal {
  projectId: number | null;
  totalSeconds: number;
  /** How many separate groups this project had that day. */
  groupCount: number;
}

/** Per-project totals of a day, most time first. null = "No project". */
export function projectTotalsForDay(day: DayGroup): ProjectTotal[] {
  const map = new Map<number, ProjectTotal>();
  const key = (p: number | null) => p ?? -1;
  for (const g of day.groups) {
    const t = map.get(key(g.projectId)) ?? {
      projectId: g.projectId,
      totalSeconds: 0,
      groupCount: 0,
    };
    t.totalSeconds += g.totalSeconds;
    t.groupCount += 1;
    map.set(key(g.projectId), t);
  }
  return [...map.values()].sort((a, b) => b.totalSeconds - a.totalSeconds);
}

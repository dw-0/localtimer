import { dayOf } from "../app/core/time";
import { normalizeJiraKey } from "./jira-key";
import { RoundingMode } from "./rounding";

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
  /**
   * Jira sync state (ticket 03): all four are set together or all null.
   * A null `jiraWorklogId` is the "never synced" marker. `jiraIssueKey` is a
   * snapshot of the key *sent*, not a live reference to `jiraKey`.
   */
  jiraIssueKey: string | null;
  jiraWorklogId: string | null;
  jiraIssueId: string | null;
  jiraSyncedAt: string | null;
  /**
   * Local ISO timestamp of the entry's last edit (set on create and on every
   * committed edit — duration, description, start, key, project, tags). Sync
   * writes (markSynced / clearSync) do NOT touch it. NULL for rows created
   * before migration 0007 — read as "not out of date".
   * Drives the "out of date" badge (ticket 04, see {@link jiraOutOfDate}).
   */
  updatedAt: string | null;
  /**
   * Rounded (billed) seconds; NULL until computed (rounding off or not yet
   * computed). A historical snapshot — recomputed on create, on every
   * committed edit, and on manual refresh, always under the *current* rate.
   * The precise `duration` is never mutated.
   */
  billed: number | null;
  /** The increment (minutes) the billed value was computed under; NULL when billed is NULL. */
  billedIncrement: number | null;
  /** The mode the billed value was computed under; NULL when billed is NULL. */
  billedMode: RoundingMode | null;
}

/** The four sync columns as a unit (set together or all null). */
export interface JiraSync {
  /** Snapshot of the issue key sent to Jira. */
  issueKey: string;
  /** The worklog id Jira assigned on the POST. */
  worklogId: string;
  /** The numeric issue id Jira returned. */
  issueId: string;
  /** Local ISO timestamp of when the sync happened. */
  syncedAt: string;
}
/**
 * The entry's sync record as a unit, or null when the record is incomplete.
 * This is the all-columns invariant: a partial record (any one column
 * null) is treated as never synced, so the UI never shows a half-synced badge.
 * Narrowing through {@link JiraSync} keeps the non-null guarantees in one place.
 */
export function jiraSyncRecord(e: TimeEntry): JiraSync | null {
  if (
    e.jiraIssueKey !== null &&
    e.jiraWorklogId !== null &&
    e.jiraIssueId !== null &&
    e.jiraSyncedAt !== null
  ) {
    return {
      issueKey: e.jiraIssueKey,
      worklogId: e.jiraWorklogId,
      issueId: e.jiraIssueId,
      syncedAt: e.jiraSyncedAt,
    };
  }
  return null;
}
/** True only when the entry carries a *complete* sync record — all four columns set. */
export function jiraSynced(e: TimeEntry): boolean {
  return jiraSyncRecord(e) !== null;
}
/** Unsynced -> synced: sets all four columns together (the only "synced" transition). */
export function withJiraSync(e: TimeEntry, sync: JiraSync): TimeEntry {
  return {
    ...e,
    jiraIssueKey: sync.issueKey,
    jiraWorklogId: sync.worklogId,
    jiraIssueId: sync.issueId,
    jiraSyncedAt: sync.syncedAt,
  };
}
/** Synced -> unsynced: nulls all four columns together (the only clearing transition). */
export function clearJiraSync(e: TimeEntry): TimeEntry {
  return {
    ...e,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
  };
}

/**
 * Synced but edited after the last sync (ticket 04). The simple rule from
 * the design: any committed edit after `jiraSyncedAt` flips the badge from
 * "synced" to "out of date". Re-syncing (a fresh `jiraSyncedAt` >=
 * `updatedAt`) or removing the sync (all four columns null) also resolves it.
 * Unsynced entries are never out of date; a NULL `updatedAt` (rows predating
 * migration 0007) is read as "not out of date".
 */
export function jiraOutOfDate(e: TimeEntry): boolean {
  if (!jiraSynced(e) || e.updatedAt === null || e.jiraSyncedAt === null) {
    return false;
  }
  return new Date(e.updatedAt).getTime() > new Date(e.jiraSyncedAt).getTime();
}

export interface Tag {
  id: number;
  label: string;
  color: string | null;
  /**
   * Tag provenance (migration 0011): the Jira custom field id that created
   * the tag, or null/absent for a manual tag. Written once at creation and
   * immutable afterwards; only the tag readers that select the column set it.
   */
  sourceField?: string | null;
}

export interface Project {
  id: number;
  name: string;
  color: string | null;
}

export interface EntryGroup {
  /** Unique across the whole list: day + description + project + tag-id set + jira key (mode on). */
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
 * (order-insensitive tag set) + jira key (Jira mode, ticket 05). Project
 * ids start at 1, so 0 marks "no project" without colliding with a real id;
 * a missing key is the empty string. Ticket 06 makes the key part of the
 * identity conditional on visibility (mode off ⇒ grouped without key).
 */
export function entryGroupKey(
  description: string,
  projectId: number | null,
  tagIds: number[],
  jiraKey: string | null = null,
): string {
  return `${description}\u0000${projectId ?? 0}\u0000${[...tagIds].sort((a, b) => a - b).join(",")}\u0000${jiraKey ?? ""}`;
}

/**
 * The v0.1 list: days newest first; within a day, entry groups (same
 * description incl. empty + same project + same tag-id set) by most recent
 * activity; entries within a group newest first. One group per day — a
 * description+project+tag set that runs across midnight appears under each day.
 */
export function groupedByDay(
  entries: TimeEntry[],
  /**
   * Whether the jira key is part of the group identity. Mode on: true —
   * different keys ⇒ separate groups, so the split is visible. Ticket 06
   * passes the visibility (settings.jiraMode) here; mode off groups without
   * the hidden key.
   */
  includeJiraKey = true,
): DayGroup[] {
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
      day +
      "\u0000" +
      entryGroupKey(
        e.description,
        e.projectId,
        e.tagIds,
        includeJiraKey ? e.jiraKey : null,
      );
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
 * A group the day action skips, with its reason (jira-day-log design §3).
 */
export interface SkippedDayUnit {
  group: EntryGroup;
  reason: "already-logged" | "no-key";
}

/**
 * The sync state of a group: `unsynced` (not every entry carries a complete
 * sync record), `out-of-date` (every entry is synced and at least one was
 * edited after its last sync), or `synced` (every entry is synced and current).
 */
export type GroupSyncState = "unsynced" | "out-of-date" | "synced";

/**
 * The sync state of a group — the one rule the views read for the "Log to
 * Jira" label and the synced badge. A group is unsynced when not every entry
 * carries a complete sync record; out-of-date when every entry is synced and
 * at least one was edited after its last sync; else synced. Pure — reuses
 * {@link jiraSynced} and {@link jiraOutOfDate}.
 */
export function groupSyncState(group: EntryGroup): GroupSyncState {
  if (!group.entries.every((e) => jiraSynced(e))) return "unsynced";
  if (group.entries.some((e) => jiraOutOfDate(e))) return "out-of-date";
  return "synced";
}

/** A unit of the day Jira sync: a group with a Jira key and its sync state. */
export interface DaySyncUnit {
  group: EntryGroup;
  state: GroupSyncState;
}

/**
 * The classification of a day's groups for the day Jira sync action (the
 * day-header ticket icon): every group with a Jira key is a unit carrying its
 * sync state; groups without a key are skipped.
 */
export interface DaySyncClassification {
  /** Groups with a Jira key, each with its sync state. */
  units: DaySyncUnit[];
  /** Groups without a Jira key (skipped). */
  skipped: SkippedDayUnit[];
}

/**
 * Classify a day's groups for the day Jira sync action. Pure — reuses
 * {@link normalizeJiraKey} and {@link groupSyncState}. Both arrays follow
 * `day.groups` order. Buckets:
 *  - units: `normalizeJiraKey(g.entries[0].jiraKey)` is non-empty, each with
 *    its sync state (unsynced / out-of-date / synced);
 *  - skipped: key null/empty or fails `normalizeJiraKey` (reason "no-key").
 */
export function classifyDayForSync(day: DayGroup): DaySyncClassification {
  const units: DaySyncUnit[] = [];
  const skipped: SkippedDayUnit[] = [];
  for (const g of day.groups) {
    const key = normalizeJiraKey(g.entries[0].jiraKey);
    if (key === null) {
      skipped.push({ group: g, reason: "no-key" });
    } else {
      units.push({ group: g, state: groupSyncState(g) });
    }
  }
  return { units, skipped };
}

/**
 * The day's Jira sync status, as the day-sync action will act on it:
 * `no-key` when no group carries a Jira key (nothing to sync), else the worst
 * state among the day's keyed groups — `unsynced` before `out-of-date`, both
 * before `synced`.
 */
export type DaySyncStatus = "no-key" | "unsynced" | "out-of-date" | "synced";

/**
 * The day's Jira sync status — the one answer for "is this day fully logged?",
 * read by the day-header ticket icon and the day-sync dialog alike. Counts at
 * the GROUP level, the granularity the day sync itself works on. Pure — rolls
 * up {@link classifyDayForSync}'s units; the view owns the state-to-icon
 * mapping.
 */
export function daySyncStatus(day: DayGroup): DaySyncStatus {
  const { units } = classifyDayForSync(day);
  if (units.length === 0) return "no-key";
  if (units.some((u) => u.state === "unsynced")) return "unsynced";
  if (units.some((u) => u.state === "out-of-date")) return "out-of-date";
  return "synced";
}

/**
 * A synthetic entry representing a multi-entry group for Jira sync purposes.
 * Duration is the group total; startedAt is the earliest entry; description
 * is the group description; updatedAt is the latest entry's edit timestamp
 * (drives the "out of date" badge). Other fields come from the earliest entry.
 */
export function groupRepresentative(group: EntryGroup): TimeEntry {
  const earliest = group.entries.reduce((a, b) =>
    a.startedAt <= b.startedAt ? a : b,
  );
  const latestUpdate = group.entries.reduce((a, b) => {
    const au = a.updatedAt ?? "";
    const bu = b.updatedAt ?? "";
    return bu > au ? b : a;
  });
  return {
    ...earliest,
    duration: group.totalSeconds,
    description: group.description,
    updatedAt: latestUpdate.updatedAt,
  };
}

/**
 * Per-project totals of a day, most time first. null = "No project". */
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

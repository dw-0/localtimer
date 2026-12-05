import {
  EntryGroup,
  GroupSyncState,
  TimeEntry,
  groupRepresentative,
  groupSyncState,
  jiraOutOfDate,
  jiraSynced,
} from "../../../data/domain";

/**
 * The ledger's row: one entry, or a whole group of identical entries
 * collapsed into one row.
 */
export type LedgerRow = EntryGroup | TimeEntry;

/**
 * A ledger row read as one thing: the questions every consumer of the row
 * kept re-asking (member ids, representative, key, sync state, the action
 * label, the badge) answered once, so views and services read a reading
 * instead of narrowing the union themselves.
 *
 * Pure data — no DI, no signals. Callers wrap {@link ledgerSubject} in
 * `computed()` where the row is reactive.
 */
export interface LedgerSubject {
  /** The single entry, null for a group row (the row's time cell edits it). */
  entry: TimeEntry | null;
  /** The group, null for a single-entry row (the row's total cell reads it). */
  group: EntryGroup | null;
  /** Every member: the group's entries, or the single entry alone. */
  entries: TimeEntry[];
  /** The member ids — the one id list every commit acts on. */
  ids: number[];
  /** A group's earliest entry carrying the group's description and total; the entry itself for a single-entry row. */
  representative: TimeEntry;
  description: string;
  projectId: number | null;
  tagIds: number[];
  /** The row's display key; "" for a group whose members carry different keys. */
  jiraKey: string;
  /**
   * The row carries a Jira key at all — the menu's "Log to Jira" enablement.
   * Reads the first member's stored key, not {@link jiraKey}: with Jira mode
   * off the key is outside the group identity, so a group can mix keys and
   * still be loggable, while {@link jiraKey} hides the mixed keys.
   */
  hasJiraKey: boolean;
  /** The row's sync state: an entry's own, or a group's all-members rule. */
  syncState: GroupSyncState;
  /**
   * Synced, so the key is locked: a synced worklog carries the key it was
   * logged under, so changing it means removing the link first (Re-log →
   * Remove). A group reads as synced only when every member is.
   */
  keyLocked: boolean;
  /** "Log to Jira" while unsynced, "Re-log to Jira" once a worklog exists. */
  logToJiraLabel: string;
  /** The badge next to the key: "→ {KEY} · synced" / "· out of date", null while unsynced. */
  syncBadge: string | null;
}

/**
 * Read a ledger row as a {@link LedgerSubject}. Built on the domain rules
 * (`groupSyncState`, `jiraSynced`, `jiraOutOfDate`, `groupRepresentative`):
 * a single-entry row is read through the same rules a group goes through.
 */
export function ledgerSubject(row: LedgerRow): LedgerSubject {
  return "entries" in row ? readGroup(row) : readEntry(row);
}

function readGroup(group: EntryGroup): LedgerSubject {
  const representative = groupRepresentative(group);
  const syncState = groupSyncState(group);
  const firstKey = group.entries[0]?.jiraKey ?? null;
  return {
    entry: null,
    group,
    entries: group.entries,
    ids: group.entries.map((e) => e.id),
    representative,
    description: group.description,
    projectId: group.projectId,
    tagIds: group.tagIds,
    jiraKey: groupKey(group),
    hasJiraKey: firstKey !== null && firstKey !== "",
    syncState,
    keyLocked: syncState !== "unsynced",
    logToJiraLabel: label(syncState),
    syncBadge: badge(representative, syncState),
  };
}

function readEntry(entry: TimeEntry): LedgerSubject {
  const syncState = entrySyncState(entry);
  return {
    entry,
    group: null,
    entries: [entry],
    ids: [entry.id],
    representative: entry,
    description: entry.description,
    projectId: entry.projectId,
    tagIds: entry.tagIds,
    jiraKey: entry.jiraKey ?? "",
    hasJiraKey: entry.jiraKey !== null && entry.jiraKey !== "",
    syncState,
    keyLocked: syncState !== "unsynced",
    logToJiraLabel: label(syncState),
    syncBadge: badge(entry, syncState),
  };
}

function label(state: GroupSyncState): string {
  return state === "unsynced" ? "Log to Jira" : "Re-log to Jira";
}

/** The synced badge (ticket 03): "→ {KEY} · synced", "· out of date" once the
 *  row was edited after its last sync (ticket 04), nothing while unsynced. */
function badge(
  representative: TimeEntry,
  state: GroupSyncState,
): string | null {
  if (state === "unsynced") return null;
  return `→ ${representative.jiraIssueKey} · ${
    state === "out-of-date" ? "out of date" : "synced"
  }`;
}

/**
 * A group shows its key only when every member shares one. With Jira mode off
 * the key is outside the group identity, so a group can mix keys — showing
 * the first member's would claim a key the other members do not have.
 */
function groupKey(group: EntryGroup): string {
  const first = group.entries[0]?.jiraKey ?? null;
  return first !== null && group.entries.every((e) => e.jiraKey === first)
    ? first
    : "";
}

/** The single entry's sync state on the group's three-value scale. */
function entrySyncState(entry: TimeEntry): GroupSyncState {
  if (!jiraSynced(entry)) return "unsynced";
  return jiraOutOfDate(entry) ? "out-of-date" : "synced";
}

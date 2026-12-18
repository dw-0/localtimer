import { inject, Injectable } from "@angular/core";
import { dayShift, toLocalIso } from "../app/core/time";
import { entryGroupKey, TimeEntry } from "./domain";
import { BatchStatement, EXECUTOR, SqlParam } from "./executor";
import { normalizeJiraKey } from "./jira-key";
import { emitLocalProtocolEvent } from "./protocol-log.service";
import { RoundingMode } from "./rounding";
import { RoundingService } from "./rounding.service";
import { readSetting } from "./settings-codec";
import { SettingsService } from "./settings.service";

/** Calendar days of the initial load window and of each scroll-loaded page. */
export const WINDOW_DAYS = 90;

interface EntryRow {
  id: number;
  description: string;
  started_at: string;
  duration: number;
  project_id: number | null;
  tag_ids: string;
  jira_key: string | null;
  jira_issue_key: string | null;
  jira_worklog_id: string | null;
  jira_issue_id: string | null;
  jira_synced_at: string | null;
  updated_at: string | null;
  billed: number | null;
  billed_increment: number | null;
  billed_mode: RoundingMode | null;
}

const rowToEntry = (r: EntryRow): TimeEntry => ({
  id: r.id,
  description: r.description,
  startedAt: r.started_at,
  duration: r.duration,
  projectId: r.project_id,
  tagIds: r.tag_ids ? r.tag_ids.split(",").map(Number) : [],
  jiraKey: r.jira_key,
  // The list SELECT carries the sync columns; the suggestion SELECT does not
  // (sync state is irrelevant for autocomplete), so a missing column defaults
  // to null rather than leaking an undefined that would break jiraSynced().
  jiraIssueKey: r.jira_issue_key ?? null,
  jiraWorklogId: r.jira_worklog_id ?? null,
  jiraIssueId: r.jira_issue_id ?? null,
  jiraSyncedAt: r.jira_synced_at ?? null,
  updatedAt: r.updated_at ?? null,
  // The list SELECT carries the billed columns; the suggestion/keyHistory
  // SELECTs do not (billed is irrelevant for autocomplete), so a missing
  // column defaults to null rather than leaking an undefined.
  billed: r.billed ?? null,
  billedIncrement: r.billed_increment ?? null,
  billedMode: r.billed_mode ?? null,
});

/** The fields a committed edit may patch; presence (not value) drives the
 * write, the billed re-stamp and the group-identity change detection. */
export interface EntryPatch {
  description?: string;
  startedAt?: string;
  duration?: number;
  projectId?: number | null;
  tagIds?: number[];
  jiraKey?: string | null;
}

/**
 * Which patch fields make a synced Jira worklog stale. The worklog carries
 * exactly three things — the start, the billed seconds and the comment (the
 * description) — and the issue key decides where it lands; project and tags
 * are never sent, so re-labelling an entry cannot stale its worklog.
 */
export function patchStalesWorklog(patch: EntryPatch): boolean {
  return (
    patch.description !== undefined ||
    patch.startedAt !== undefined ||
    patch.duration !== undefined ||
    patch.jiraKey !== undefined
  );
}

/**
 * The save boundary for the key: empty or invalid input is dropped (null),
 * a valid key is UPPERCASE-normalized. Every save path (timer stop, entry
 * dialog, inline editor) lands here, so the column always holds a normalized
 * key or null — never a raw or invalid value.
 */
const jiraKeyOrNull = normalizeJiraKey;

/**
 * Protocol log (ticket 08): a save that changes the key reports one local
 * event — `entry.link_key` when the new key is non-empty, `entry.unlink_key`
 * when it is cleared. An unchanged key (including null → null) reports
 * nothing. Fire-and-forget; the emit swallows every error.
 */
function logKeyChange(
  entryId: number,
  oldKey: string | null,
  newKey: string | null,
): void {
  if (oldKey === newKey) return;
  if (newKey) {
    emitLocalProtocolEvent("entry.link_key", { key: newKey, entryId });
  } else {
    emitLocalProtocolEvent("entry.unlink_key", { key: oldKey, entryId });
  }
}

@Injectable({ providedIn: "root" })
export class EntriesService {
  private readonly exec = inject(EXECUTOR);
  private readonly rounding = inject(RoundingService);
  private readonly settings = inject(SettingsService);

  /** Full history, newest first (exports, full scans). */
  async listAll(): Promise<TimeEntry[]> {
    return this.selectEntries("", []);
  }

  /** Entries from the given local day (YYYY-MM-DD) onward, newest first. */
  async listRange(fromDay: string): Promise<TimeEntry[]> {
    return this.selectEntries("WHERE e.started_at >= ?", [`${fromDay}T`]);
  }

  /** The WINDOW_DAYS page of entries ending just before the given day. */
  async listOlderPage(beforeDay: string): Promise<TimeEntry[]> {
    return this.selectEntries("WHERE e.started_at < ? AND e.started_at >= ?", [
      `${beforeDay}T`,
      `${dayShift(beforeDay, -WINDOW_DAYS)}T`,
    ]);
  }

  private selectEntries(
    where: string,
    params: SqlParam[],
  ): Promise<TimeEntry[]> {
    return this.exec
      .select<EntryRow>(
        `SELECT e.id, e.description, e.started_at, e.duration, e.project_id, e.jira_key,
                e.jira_issue_key, e.jira_worklog_id, e.jira_issue_id, e.jira_synced_at, e.updated_at,
                e.billed, e.billed_increment, e.billed_mode,
                COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
         FROM time_entries e
         ${where}
         ORDER BY e.started_at DESC, e.id DESC`,
        params,
      )
      .then((rows) => rows.map(rowToEntry));
  }

  /** Whether any entry started strictly before the given day. */
  async hasOlder(beforeDay: string): Promise<boolean> {
    const rows = await this.exec.select<{ c: number }>(
      "SELECT 1 AS c FROM time_entries WHERE started_at < ? LIMIT 1",
      [`${beforeDay}T`],
    );
    return rows.length > 0;
  }

  async hasAny(): Promise<boolean> {
    const rows = await this.exec.select<{ c: number }>(
      "SELECT 1 AS c FROM time_entries LIMIT 1",
    );
    return rows.length > 0;
  }

  /**
   * Newest entry per (description, project) pair, most recent pair first —
   * autocomplete over the full history, independent of the loaded window.
   */
  async suggestionHistory(): Promise<TimeEntry[]> {
    const rows = await this.exec.select<EntryRow>(
      `SELECT e.id, e.description, e.started_at, e.duration, e.project_id, e.jira_key,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e
       WHERE e.id IN (SELECT MAX(id) FROM time_entries GROUP BY description, project_id)
       ORDER BY e.started_at DESC, e.id DESC
       LIMIT 1000`,
    );
    return rows.map(rowToEntry);
  }

  /**
   * Newest entry per non-empty Jira key, most recent first — key
   * autocomplete must survive shared/empty descriptions, so it dedupes
   * by key, not by (description, project) like suggestionHistory.
   */
  async keyHistory(): Promise<TimeEntry[]> {
    const rows = await this.exec.select<EntryRow>(
      `SELECT e.id, e.description, e.started_at, e.duration, e.project_id, e.jira_key,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e
       WHERE e.id IN (SELECT MAX(id) FROM time_entries
                      WHERE jira_key IS NOT NULL AND jira_key != ''
                      GROUP BY jira_key)
       ORDER BY e.started_at DESC, e.id DESC
       LIMIT 1000`,
    );
    return rows.map(rowToEntry);
  }

  async create(input: {
    description: string;
    startedAt: string;
    duration: number;
    projectId?: number | null;
    tagIds?: number[];
    jiraKey?: string | null;
    /** Per-run token; a stop whose app died after this write but before the session clear is recognized on restore. */
    idempotencyKey?: string | null;
    /** A billed snapshot as recorded (CSV re-import): written verbatim
     *  instead of re-stamped under the current rate. Absent or null → the
     *  recompute-on-write behaviour of ticket 02. */
    billedSnapshot?: {
      billed: number | null;
      increment: number | null;
      mode: RoundingMode | null;
    } | null;
  }): Promise<TimeEntry> {
    const jiraKey = jiraKeyOrNull(input.jiraKey);
    // Recompute-on-write (ticket 02): the billed snapshot is stamped at
    // creation under the current rate (all-null when rounding is off) —
    // unless the caller carries one as recorded (CSV re-import), which
    // keeps an export → import round-trip lossless.
    const t =
      input.billedSnapshot ?? (await this.rounding.billedFor(input.duration));
    const rows = await this.exec.select<Omit<EntryRow, "tag_ids">>(
      "INSERT INTO time_entries (description, started_at, duration, project_id, jira_key, idempotency_key, updated_at, billed, billed_increment, billed_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, description, started_at, duration, project_id, jira_key, updated_at, billed, billed_increment, billed_mode",
      [
        input.description,
        input.startedAt,
        input.duration,
        input.projectId ?? null,
        jiraKey,
        input.idempotencyKey ?? null,
        toLocalIso(new Date()),
        t.billed,
        t.increment,
        t.mode,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    const tagIds = [...new Set(input.tagIds ?? [])];
    await this.replaceTags(row.id, tagIds);
    const entry: TimeEntry = {
      id: row.id,
      description: row.description,
      startedAt: row.started_at,
      duration: row.duration,
      projectId: row.project_id,
      tagIds,
      jiraKey: row.jira_key,
      // A fresh entry has never been synced: all four sync columns are null.
      jiraIssueKey: null,
      jiraWorklogId: null,
      jiraIssueId: null,
      jiraSyncedAt: null,
      updatedAt: row.updated_at,
      billed: row.billed,
      billedIncrement: row.billed_increment,
      billedMode: row.billed_mode,
    };
    // A new entry joining an already-synced group marks it out of date.
    await this.stampGroupOutdatedIfSynced(
      entry.startedAt,
      entry.description,
      entry.projectId,
      entry.jiraKey,
      entry.tagIds,
    );
    return entry;
  }

  async update(id: number, patch: EntryPatch): Promise<void> {
    // Only a patch Jira receives can stale the worklog (patchStalesWorklog);
    // a labels-only edit writes the row without touching the badge.
    const stales = patchStalesWorklog(patch);

    // Read the entry before the update (needed for old group sync + new group check).
    let oldEntry: TimeEntry | null = null;
    if (stales) {
      const rows = await this.exec.select<EntryRow>(
        `SELECT e.id, e.description, e.started_at, e.duration, e.project_id, e.jira_key,
                e.jira_issue_key, e.jira_worklog_id, e.jira_issue_id, e.jira_synced_at, e.updated_at,
                COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
         FROM time_entries e WHERE e.id = ?`,
        [id],
      );
      if (rows[0]) oldEntry = rowToEntry(rows[0]);
    }

    const statements: BatchStatement[] = [];
    const sets: string[] = [];
    const params: SqlParam[] = [];
    // A committed edit of what Jira receives stamps updated_at (drives the
    // "out of date" badge, ticket 04); Jira sync writes do not come through here.
    const now = toLocalIso(new Date());
    // Recompute-on-write (ticket 02): every committed edit re-stamps the
    // billed snapshot under the current rate — from the patched duration when
    // present, otherwise from the stored one (a tags-only edit still
    // re-stamps from the unchanged duration). A missing entry (no stored
    // duration) skips the re-stamp; the UPDATE below matches nothing anyway.
    const duration =
      patch.duration ??
      (
        await this.exec.select<{ duration: number }>(
          "SELECT duration FROM time_entries WHERE id = ?",
          [id],
        )
      )[0]?.duration;
    const billedSets: string[] = [];
    const billedParams: SqlParam[] = [];
    if (duration !== undefined) {
      const t = await this.rounding.billedFor(duration);
      billedSets.push("billed = ?", "billed_increment = ?", "billed_mode = ?");
      billedParams.push(t.billed, t.increment, t.mode);
    }
    if (patch.description !== undefined) {
      sets.push("description = ?");
      params.push(patch.description);
    }
    if (patch.startedAt !== undefined) {
      sets.push("started_at = ?");
      params.push(patch.startedAt);
    }
    if (patch.duration !== undefined) {
      sets.push("duration = ?");
      params.push(patch.duration);
    }
    if (patch.projectId !== undefined) {
      sets.push("project_id = ?");
      params.push(patch.projectId);
    }
    if (patch.jiraKey !== undefined) {
      sets.push("jira_key = ?");
      params.push(jiraKeyOrNull(patch.jiraKey));
    }
    if (sets.length > 0) {
      sets.push(...billedSets);
      params.push(...billedParams);
      if (stales) {
        sets.push("updated_at = ?");
        params.push(now);
      }
      statements.push({
        sql: `UPDATE time_entries SET ${sets.join(", ")} WHERE id = ?`,
        params: [...params, id],
      });
    }
    if (patch.tagIds !== undefined) {
      statements.push(...this.tagStatements(id, patch.tagIds));
      if (sets.length === 0 && (stales || billedSets.length > 0)) {
        // A tags-only edit re-stamps billed, and stamps when Jira receives it.
        const tagOnly = stales ? [...billedSets, "updated_at = ?"] : billedSets;
        statements.push({
          sql: `UPDATE time_entries SET ${tagOnly.join(", ")} WHERE id = ?`,
          params: stales ? [...billedParams, now, id] : [...billedParams, id],
        });
      }
    }
    if (statements.length > 0) await this.exec.transaction(statements);

    // Invalidate group sync: the entry left its old group and/or joined a new one.
    if (stales && oldEntry) {
      // Old group: the entry left, so its former siblings' worklog total is now stale.
      if (oldEntry.jiraWorklogId) {
        await this.stampOutdatedByWorklogId(oldEntry.jiraWorklogId);
      }
      // New group: if the entry joined an already-synced group, mark it out of date.
      const newDesc = patch.description ?? oldEntry.description;
      const newStartedAt = patch.startedAt ?? oldEntry.startedAt;
      const newProjectId =
        patch.projectId !== undefined ? patch.projectId : oldEntry.projectId;
      const newJiraKey =
        patch.jiraKey !== undefined
          ? jiraKeyOrNull(patch.jiraKey)
          : oldEntry.jiraKey;
      const newTagIds = patch.tagIds ?? oldEntry.tagIds;
      await this.stampGroupOutdatedIfSynced(
        newStartedAt,
        newDesc,
        newProjectId,
        newJiraKey,
        newTagIds,
      );
    }

    // Protocol log (ticket 08): the key change this edit caused, if any.
    // oldEntry is loaded whenever the patch stales the worklog — and a
    // jiraKey patch always does — so the old key is at hand here.
    if (patch.jiraKey !== undefined && oldEntry) {
      logKeyChange(id, oldEntry.jiraKey, jiraKeyOrNull(patch.jiraKey));
    }
  }

  /**
   * Applies one group edit to every entry of the group in a single
   * transaction: one connection, one rollback point. The old per-entry
   * sequential auto-commits left groups half-edited on a mid-loop failure
   * (plugin-sql routes each command to an arbitrary pool connection, so only
   * the batch command can be atomic).
   */
  async updateGroup(
    entryIds: number[],
    patch: Omit<EntryPatch, "startedAt" | "duration">,
  ): Promise<void> {
    const statements: BatchStatement[] = [];
    const now = toLocalIso(new Date());
    const stales = patchStalesWorklog(patch);
    // Protocol log (ticket 08): the old keys, read before the group edit so
    // each affected entry can report its own link/unlink afterwards.
    let oldKeys: { id: number; jira_key: string | null }[] = [];
    if (patch.jiraKey !== undefined && entryIds.length > 0) {
      const placeholders = entryIds.map(() => "?").join(", ");
      oldKeys = await this.exec.select<{ id: number; jira_key: string | null }>(
        `SELECT id, jira_key FROM time_entries WHERE id IN (${placeholders})`,
        entryIds,
      );
    }
    for (const id of entryIds) {
      const sets: string[] = [];
      const params: SqlParam[] = [];
      if (patch.description !== undefined) {
        sets.push("description = ?");
        params.push(patch.description);
      }
      if (patch.projectId !== undefined) {
        sets.push("project_id = ?");
        params.push(patch.projectId);
      }
      if (patch.jiraKey !== undefined) {
        sets.push("jira_key = ?");
        params.push(jiraKeyOrNull(patch.jiraKey));
      }
      if (sets.length > 0) {
        if (stales) {
          // A group edit of what Jira receives is an edit (ticket 04).
          sets.push("updated_at = ?");
          params.push(now);
        }
        statements.push({
          sql: `UPDATE time_entries SET ${sets.join(", ")} WHERE id = ?`,
          params: [...params, id],
        });
      }
      if (patch.tagIds !== undefined) {
        statements.push(...this.tagStatements(id, patch.tagIds));
        if (sets.length === 0 && stales) {
          statements.push({
            sql: "UPDATE time_entries SET updated_at = ? WHERE id = ?",
            params: [now, id],
          });
        }
      }
    }
    if (statements.length > 0) await this.exec.transaction(statements);

    // Protocol log (ticket 08): one event per affected entry whose key
    // changed (the ticket's recommendation for group edits).
    if (patch.jiraKey !== undefined) {
      const newKey = jiraKeyOrNull(patch.jiraKey);
      for (const row of oldKeys) {
        logKeyChange(row.id, row.jira_key, newKey);
      }
    }
  }

  /** Removes every entry of the group (junction rows included) in one transaction. */
  async deleteGroup(entryIds: number[]): Promise<void> {
    const statements: BatchStatement[] = [];
    for (const id of entryIds) {
      statements.push(...this.removeStatements(id));
    }
    await this.exec.transaction(statements);
  }

  /** Whether an entry with this idempotency key exists (a stop already landed). */
  async keyExists(key: string): Promise<boolean> {
    const rows = await this.exec.select<{ c: number }>(
      "SELECT 1 AS c FROM time_entries WHERE idempotency_key = ? LIMIT 1",
      [key],
    );
    return rows.length > 0;
  }

  /** Junction rows are removed explicitly — the plugin-sql connection does not guarantee the FK pragma. One transaction, one rollback point. */
  async remove(id: number): Promise<void> {
    // Before deleting, check if this entry is part of a synced group.
    const rows = await this.exec.select<{ jira_worklog_id: string | null }>(
      "SELECT jira_worklog_id FROM time_entries WHERE id = ?",
      [id],
    );
    const worklogId = rows[0]?.jira_worklog_id;
    await this.exec.transaction(this.removeStatements(id));
    if (worklogId) {
      await this.stampOutdatedByWorklogId(worklogId);
    }
  }
  /**
   * Record a successful sync (ticket 03): set all four sync columns together.
   * The all-columns invariant lives here — a partial write would leave the
   * entry looking half-synced, which the domain treats as never synced.
   */
  async markSynced(
    id: number,
    sync: {
      issueKey: string;
      worklogId: string;
      issueId: string;
      syncedAt: string;
    },
  ): Promise<void> {
    await this.exec.execute(
      `UPDATE time_entries SET jira_issue_key = ?, jira_worklog_id = ?, jira_issue_id = ?, jira_synced_at = ? WHERE id = ?`,
      [sync.issueKey, sync.worklogId, sync.issueId, sync.syncedAt, id],
    );
  }
  /** Clear the sync state (all four columns to NULL) — the unsync transition. */
  async clearSync(id: number): Promise<void> {
    await this.exec.execute(
      `UPDATE time_entries SET jira_issue_key = NULL, jira_worklog_id = NULL, jira_issue_id = NULL, jira_synced_at = NULL WHERE id = ?`,
      [id],
    );
  }
  /** Mark all entries in a group as synced with the same worklog. */
  async markGroupSynced(
    ids: number[],
    sync: {
      issueKey: string;
      worklogId: string;
      issueId: string;
      syncedAt: string;
    },
  ): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => "?").join(",");
    await this.exec.execute(
      `UPDATE time_entries SET jira_issue_key = ?, jira_worklog_id = ?, jira_issue_id = ?, jira_synced_at = ? WHERE id IN (${placeholders})`,
      [sync.issueKey, sync.worklogId, sync.issueId, sync.syncedAt, ...ids],
    );
  }
  /** Clear sync state on all entries of a group. */
  async clearGroupSync(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const placeholders = ids.map(() => "?").join(",");
    await this.exec.execute(
      `UPDATE time_entries SET jira_issue_key = NULL, jira_worklog_id = NULL, jira_issue_id = NULL, jira_synced_at = NULL WHERE id IN (${placeholders})`,
      ids,
    );
  }
  /**
   * The Jira worklogs that deleting these entries would strand (ticket 05,
   * the delete guard): the distinct non-null `jira_worklog_id` carried by the
   * deleted set for which **no surviving row** (outside the set) still holds
   * the id. A partial delete of a synced group returns empty — the siblings
   * keep the worklog — so the guard only fires when the worklog truly loses
   * its last local reference. `issueKey` is the representative key for that
   * worklog (a worklog belongs to a single issue).
   */
  async orphanedWorklogIds(
    ids: number[],
  ): Promise<{ issueKey: string; worklogId: string }[]> {
    if (ids.length === 0) return [];
    const ph = ids.map(() => "?").join(",");
    const rows = await this.exec.select<{
      worklog_id: string;
      issue_key: string | null;
    }>(
      `SELECT e.jira_worklog_id AS worklog_id, MAX(e.jira_issue_key) AS issue_key
       FROM time_entries e
       WHERE e.id IN (${ph}) AND e.jira_worklog_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM time_entries s
           WHERE s.jira_worklog_id = e.jira_worklog_id AND s.id NOT IN (${ph})
         )
       GROUP BY e.jira_worklog_id`,
      [...ids, ...ids],
    );
    return rows.map((r) => ({
      issueKey: r.issue_key ?? "",
      worklogId: r.worklog_id,
    }));
  }
  /**
   * Mark the synced group(s) these entries belong to out of date, after an
   * edit that changed the group identity (ticket 04). Public seam: the commit
   * protocol (LedgerCommitService) owns the sequencing, this owns the SQL —
   * the group edit patches members one by one and cannot evaluate the group
   * identity as a whole.
   */
  async invalidateSyncedGroup(entryIds: number[]): Promise<void> {
    if (entryIds.length === 0) return;
    const ph = entryIds.map(() => "?").join(",");
    const rows = await this.exec.select<{ jira_worklog_id: string }>(
      `SELECT DISTINCT jira_worklog_id FROM time_entries
       WHERE id IN (${ph}) AND jira_worklog_id IS NOT NULL`,
      entryIds,
    );
    for (const r of rows) {
      await this.stampOutdatedByWorklogId(r.jira_worklog_id);
    }
  }

  /** Stamp updatedAt on all entries sharing the given worklog ID, marking them out of date. */
  private async stampOutdatedByWorklogId(worklogId: string): Promise<void> {
    const now = toLocalIso(new Date());
    await this.exec.execute(
      `UPDATE time_entries SET updated_at = ? WHERE jira_worklog_id = ?`,
      [now, worklogId],
    );
  }
  /**
   * If the group containing the given entry identity is synced (any member
   * has a non-null jiraWorklogId), stamp updatedAt on all members to mark
   * them out of date. Called after mutations that change group composition.
   */
  private async stampGroupOutdatedIfSynced(
    startedAt: string,
    description: string,
    projectId: number | null,
    jiraKey: string | null,
    tagIds: number[],
  ): Promise<void> {
    // Day range + description is an index-friendly prefilter, not the rule:
    // membership is decided by entryGroupKey — the one spelling the ledger
    // view groups with — so the invalidation cannot drift from the grouping.
    const day = startedAt.slice(0, 10);
    const rows = await this.exec.select<{
      jira_worklog_id: string | null;
      project_id: number | null;
      jira_key: string | null;
      tag_ids: string;
    }>(
      `SELECT e.jira_worklog_id, e.project_id, e.jira_key,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e
       WHERE e.started_at >= ? AND e.started_at < ? AND e.description = ?`,
      [`${day}T`, `${dayShift(day, 1)}T`, description],
    );
    // The key joins the identity only while Jira mode is on (ticket 06):
    // mode off, entries differing only in their hidden key are one group.
    const includeJiraKey = await readSetting(this.settings, "jiraMode");
    const target = entryGroupKey(
      description,
      projectId,
      tagIds,
      includeJiraKey ? jiraKey : null,
    );
    for (const row of rows) {
      if (row.jira_worklog_id === null) continue;
      const rowTags = row.tag_ids ? row.tag_ids.split(",").map(Number) : [];
      const rowKey = entryGroupKey(
        description,
        row.project_id,
        rowTags,
        includeJiraKey ? row.jira_key : null,
      );
      if (rowKey !== target) continue;
      await this.stampOutdatedByWorklogId(row.jira_worklog_id);
      return;
    }
  }

  /** DELETE old tags + INSERT new ones as one atomic statement batch. */
  private replaceTags(entryId: number, tagIds: number[]): Promise<void> {
    return this.exec.transaction(this.tagStatements(entryId, tagIds));
  }

  private tagStatements(entryId: number, tagIds: number[]): BatchStatement[] {
    return [
      { sql: "DELETE FROM entry_tags WHERE entry_id = ?", params: [entryId] },
      ...[...new Set(tagIds)].map((tagId): BatchStatement => ({
        sql: "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
        params: [entryId, tagId],
      })),
    ];
  }

  private removeStatements(id: number): BatchStatement[] {
    return [
      { sql: "DELETE FROM entry_tags WHERE entry_id = ?", params: [id] },
      { sql: "DELETE FROM time_entries WHERE id = ?", params: [id] },
    ];
  }
}

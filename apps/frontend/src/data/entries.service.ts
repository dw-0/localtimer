import { Injectable, inject } from "@angular/core";
import { dayShift, toLocalIso } from "../app/core/time";
import { TimeEntry } from "./domain";
import { BatchStatement, EXECUTOR, SqlParam } from "./executor";
import { normalizeJiraKey } from "./jira-key";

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
});

/**
 * The save boundary for the key: empty or invalid input is dropped (null),
 * a valid key is UPPERCASE-normalized. Every save path (timer stop, entry
 * dialog, inline editor) lands here, so the column always holds a normalized
 * key or null — never a raw or invalid value.
 */
const jiraKeyOrNull = normalizeJiraKey;

@Injectable({ providedIn: "root" })
export class EntriesService {
  private readonly exec = inject(EXECUTOR);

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

  async create(input: {
    description: string;
    startedAt: string;
    duration: number;
    projectId?: number | null;
    tagIds?: number[];
    jiraKey?: string | null;
    /** Per-run token; a stop whose app died after this write but before the session clear is recognized on restore. */
    idempotencyKey?: string | null;
  }): Promise<TimeEntry> {
    const jiraKey = jiraKeyOrNull(input.jiraKey);
    const rows = await this.exec.select<Omit<EntryRow, "tag_ids">>(
      "INSERT INTO time_entries (description, started_at, duration, project_id, jira_key, idempotency_key, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id, description, started_at, duration, project_id, jira_key, updated_at",
      [
        input.description,
        input.startedAt,
        input.duration,
        input.projectId ?? null,
        jiraKey,
        input.idempotencyKey ?? null,
        toLocalIso(new Date()),
      ],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    const tagIds = [...new Set(input.tagIds ?? [])];
    await this.replaceTags(row.id, tagIds);
    return {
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
    };
  }

  async update(
    id: number,
    patch: {
      description?: string;
      startedAt?: string;
      duration?: number;
      projectId?: number | null;
      tagIds?: number[];
      jiraKey?: string | null;
    },
  ): Promise<void> {
    const statements: BatchStatement[] = [];
    const sets: string[] = [];
    const params: SqlParam[] = [];
    // A committed edit always stamps updated_at (drives the jira
    // "out of date" badge, ticket 04); Jira sync writes do not come through here.
    const now = toLocalIso(new Date());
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
      sets.push("updated_at = ?");
      params.push(now);
      statements.push({
        sql: `UPDATE time_entries SET ${sets.join(", ")} WHERE id = ?`,
        params: [...params, id],
      });
    }
    if (patch.tagIds !== undefined) {
      statements.push(...this.tagStatements(id, patch.tagIds));
      if (sets.length === 0) {
        // A tags-only edit still counts as an edit.
        statements.push({
          sql: "UPDATE time_entries SET updated_at = ? WHERE id = ?",
          params: [now, id],
        });
      }
    }
    if (statements.length > 0) await this.exec.transaction(statements);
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
    patch: {
      description?: string;
      projectId?: number | null;
      tagIds?: number[];
      jiraKey?: string | null;
    },
  ): Promise<void> {
    const statements: BatchStatement[] = [];
    const now = toLocalIso(new Date());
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
        // Group edits are edits too (ticket 04 out-of-date badge).
        sets.push("updated_at = ?");
        params.push(now);
        statements.push({
          sql: `UPDATE time_entries SET ${sets.join(", ")} WHERE id = ?`,
          params: [...params, id],
        });
      }
      if (patch.tagIds !== undefined) {
        statements.push(...this.tagStatements(id, patch.tagIds));
        if (sets.length === 0) {
          statements.push({
            sql: "UPDATE time_entries SET updated_at = ? WHERE id = ?",
            params: [now, id],
          });
        }
      }
    }
    if (statements.length > 0) await this.exec.transaction(statements);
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
    await this.exec.transaction(this.removeStatements(id));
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

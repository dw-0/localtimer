import { Injectable, inject } from "@angular/core";
import { TimeEntry } from "./domain";
import { EXECUTOR, SqlParam } from "./executor";

interface EntryRow {
  id: number;
  description: string;
  started_at: string;
  duration: number;
  project_id: number | null;
  tag_ids: string;
}

@Injectable({ providedIn: "root" })
export class EntriesService {
  private readonly exec = inject(EXECUTOR);

  async list(): Promise<TimeEntry[]> {
    const rows = await this.exec.select<EntryRow>(
      `SELECT e.id, e.description, e.started_at, e.duration, e.project_id,
              COALESCE((SELECT group_concat(t.tag_id) FROM entry_tags t WHERE t.entry_id = e.id), '') AS tag_ids
       FROM time_entries e
       ORDER BY e.started_at DESC, e.id DESC`,
    );
    return rows.map((r) => ({
      id: r.id,
      description: r.description,
      startedAt: r.started_at,
      duration: r.duration,
      projectId: r.project_id,
      tagIds: r.tag_ids ? r.tag_ids.split(",").map(Number) : [],
    }));
  }

  async create(input: {
    description: string;
    startedAt: string;
    duration: number;
    projectId?: number | null;
    tagIds?: number[];
  }): Promise<TimeEntry> {
    const rows = await this.exec.select<Omit<EntryRow, "tag_ids">>(
      "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES (?, ?, ?, ?) RETURNING id, description, started_at, duration, project_id",
      [
        input.description,
        input.startedAt,
        input.duration,
        input.projectId ?? null,
      ],
    );
    const row = rows[0];
    if (!row) throw new Error("insert returned no row");
    const tagIds = [...new Set(input.tagIds ?? [])];
    await this.setTags(row.id, tagIds);
    return {
      id: row.id,
      description: row.description,
      startedAt: row.started_at,
      duration: row.duration,
      projectId: row.project_id,
      tagIds,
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
    },
  ): Promise<void> {
    const sets: string[] = [];
    const params: SqlParam[] = [];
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
    if (sets.length > 0) {
      await this.exec.execute(
        `UPDATE time_entries SET ${sets.join(", ")} WHERE id = ?`,
        [...params, id],
      );
    }
    if (patch.tagIds !== undefined) {
      await this.setTags(id, [...new Set(patch.tagIds)]);
    }
  }

  /**
   * Applies one group edit to every entry of the group.
   * Deliberately sequential auto-commits, not a transaction: plugin-sql routes
   * each command to an arbitrary pool connection, so a BEGIN/COMMIT wrapper
   * cannot share state across the per-entry statements (it left connections
   * stuck in open transactions -> "cannot start a transaction within a
   * transaction" / "database is locked").
   */
  async updateGroup(
    entryIds: number[],
    patch: {
      description?: string;
      projectId?: number | null;
      tagIds?: number[];
    },
  ): Promise<void> {
    for (const id of entryIds) {
      await this.update(id, patch);
    }
  }

  /** Removes every entry of the group (junction rows included), sequentially. */
  async deleteGroup(entryIds: number[]): Promise<void> {
    for (const id of entryIds) {
      await this.remove(id);
    }
  }

  /** Junction rows are removed explicitly — the plugin-sql connection does not guarantee the FK pragma. */
  async remove(id: number): Promise<void> {
    await this.exec.execute("DELETE FROM entry_tags WHERE entry_id = ?", [id]);
    await this.exec.execute("DELETE FROM time_entries WHERE id = ?", [id]);
  }

  private async setTags(entryId: number, tagIds: number[]): Promise<void> {
    await this.exec.execute("DELETE FROM entry_tags WHERE entry_id = ?", [
      entryId,
    ]);
    for (const tagId of tagIds) {
      await this.exec.execute(
        "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
        [entryId, tagId],
      );
    }
  }
}

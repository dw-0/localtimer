import { Injectable, inject } from "@angular/core";
import { EXECUTOR } from "./executor";

/** What the running row edits while the timer ticks. */
export interface RunningEntry {
  description: string;
  /** epoch ms */
  startedAt: number;
  projectId: number | null;
  tagIds: number[];
  /** Per-run identity; the entry stop() writes carries it as idempotency key. */
  token: string;
}

interface SessionRow {
  description: unknown;
  tag_ids: unknown;
  project_id: unknown;
  started_at: unknown;
  token: unknown;
}

/**
 * The running session's home: one singleton row, kept in sync by the Timer
 * machine so a webview destruction or app restart restores it. A row with a
 * broken shape is dropped (logged) rather than failing every boot — same
 * policy as the settings-JSON era's corrupt-row drop.
 */
@Injectable({ providedIn: "root" })
export class SessionService {
  private readonly exec = inject(EXECUTOR);

  async get(): Promise<RunningEntry | null> {
    const rows = await this.exec.select<SessionRow>(
      "SELECT description, tag_ids, project_id, started_at, token FROM running_session WHERE singleton = 1",
    );
    const row = rows[0];
    if (!row) return null;

    let tagIds: number[] | null;
    try {
      const parsed: unknown = JSON.parse(String(row.tag_ids));
      tagIds =
        Array.isArray(parsed) && parsed.every(Number.isInteger)
          ? (parsed as number[])
          : null;
    } catch {
      tagIds = null;
    }
    const { description, started_at, project_id, token } = row;
    if (
      typeof description !== "string" ||
      !Number.isInteger(started_at) ||
      (project_id !== null && !Number.isInteger(project_id)) ||
      typeof token !== "string" ||
      !tagIds
    ) {
      console.error("running session row failed shape validation; dropping");
      await this.clear();
      return null;
    }
    return {
      description,
      startedAt: started_at as number,
      projectId: project_id as number | null,
      tagIds,
      token,
    };
  }

  async save(entry: RunningEntry): Promise<void> {
    await this.exec.execute(
      `INSERT INTO running_session (singleton, description, tag_ids, project_id, started_at, token)
       VALUES (1, ?, ?, ?, ?, ?)
       ON CONFLICT(singleton) DO UPDATE SET
         description = excluded.description,
         tag_ids = excluded.tag_ids,
         project_id = excluded.project_id,
         started_at = excluded.started_at,
         token = excluded.token`,
      [
        entry.description,
        JSON.stringify(entry.tagIds),
        entry.projectId,
        entry.startedAt,
        entry.token,
      ],
    );
  }

  async clear(): Promise<void> {
    await this.exec.execute("DELETE FROM running_session");
  }
}

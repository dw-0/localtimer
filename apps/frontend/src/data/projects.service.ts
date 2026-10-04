import { Injectable, inject } from "@angular/core";
import { Project } from "./domain";
import { EXECUTOR } from "./executor";
import { PALETTE } from "./tags.service";

@Injectable({ providedIn: "root" })
export class ProjectsService {
  private readonly exec = inject(EXECUTOR);

  async list(): Promise<Project[]> {
    return this.exec.select<Project>(
      "SELECT id, name, color FROM projects ORDER BY name COLLATE NOCASE, id",
    );
  }

  async create(name: string): Promise<Project> {
    const rows = await this.exec.select<Project>(
      "INSERT INTO projects (name, color) VALUES (?, ?) RETURNING id, name, color",
      [name.trim(), await this.nextColor()],
    );
    return rows[0];
  }

  /** Existing project by name, or a new one — CSV import upserts. */
  async ensure(name: string): Promise<Project> {
    const existing = await this.exec.select<Project>(
      "SELECT id, name, color FROM projects WHERE name = ?",
      [name.trim()],
    );
    return existing[0] ?? this.create(name);
  }

  async setColor(id: number, color: string): Promise<void> {
    await this.exec.execute("UPDATE projects SET color = ? WHERE id = ?", [
      color,
      id,
    ]);
  }

  async rename(id: number, name: string): Promise<void> {
    await this.exec.execute("UPDATE projects SET name = ? WHERE id = ?", [
      name.trim(),
      id,
    ]);
  }

  /** Entries survive and become project-less (the plugin-sql connection does not guarantee the FK pragma, so the NULL-out is explicit). */
  async remove(id: number): Promise<void> {
    await this.exec.execute(
      "UPDATE time_entries SET project_id = NULL WHERE project_id = ?",
      [id],
    );
    await this.exec.execute("DELETE FROM projects WHERE id = ?", [id]);
  }

  async usageCounts(): Promise<Record<number, number>> {
    const rows = await this.exec.select<{ project_id: number; c: number }>(
      "SELECT project_id, COUNT(*) AS c FROM time_entries WHERE project_id IS NOT NULL GROUP BY project_id",
    );
    return Object.fromEntries(rows.map((r) => [r.project_id, r.c]));
  }

  private async nextColor(): Promise<string> {
    const rows = await this.exec.select<{ c: number }>(
      "SELECT COUNT(*) AS c FROM projects",
    );
    return PALETTE[rows[0].c % PALETTE.length];
  }
}

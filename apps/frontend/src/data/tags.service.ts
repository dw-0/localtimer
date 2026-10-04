import { Injectable, inject } from "@angular/core";
import { Tag } from "./domain";
import { EXECUTOR } from "./executor";

/** Cycle for new tags and projects; also the preset swatches in the color picker. */
export const PALETTE = [
  "#3b82f6",
  "#8b5cf6",
  "#22c55e",
  "#f59e0f",
  "#0ea5e9",
  "#e11d48",
  "#14b8a6",
  "#a3e635",
  "#6366f1",
  "#f97316",
  "#ec4899",
  "#64748b",
];

@Injectable({ providedIn: "root" })
export class TagsService {
  private readonly exec = inject(EXECUTOR);

  async list(): Promise<Tag[]> {
    return this.exec.select<Tag>(
      "SELECT id, label, color FROM tags ORDER BY label COLLATE NOCASE, id",
    );
  }

  async create(label: string): Promise<Tag> {
    const rows = await this.exec.select<Tag>(
      "INSERT INTO tags (label, color) VALUES (?, ?) RETURNING id, label, color",
      [label.trim(), await this.nextColor()],
    );
    return rows[0];
  }

  /** Existing tag by label, or a new one — CSV import upserts. */
  async ensure(label: string): Promise<Tag> {
    const existing = await this.exec.select<Tag>(
      "SELECT id, label, color FROM tags WHERE label = ?",
      [label.trim()],
    );
    return existing[0] ?? this.create(label);
  }

  async setColor(id: number, color: string): Promise<void> {
    await this.exec.execute("UPDATE tags SET color = ? WHERE id = ?", [
      color,
      id,
    ]);
  }

  async rename(id: number, label: string): Promise<void> {
    await this.exec.execute("UPDATE tags SET label = ? WHERE id = ?", [
      label.trim(),
      id,
    ]);
  }

  /** Entries survive and become untagged (junction rows removed explicitly — the plugin-sql connection does not guarantee the FK pragma). */
  async remove(id: number): Promise<void> {
    await this.exec.execute("DELETE FROM entry_tags WHERE tag_id = ?", [id]);
    await this.exec.execute("DELETE FROM tags WHERE id = ?", [id]);
  }

  async usageCounts(): Promise<Record<number, number>> {
    const rows = await this.exec.select<{ tag_id: number; c: number }>(
      "SELECT tag_id, COUNT(*) AS c FROM entry_tags GROUP BY tag_id",
    );
    return Object.fromEntries(rows.map((r) => [r.tag_id, r.c]));
  }

  private async nextColor(): Promise<string> {
    const rows = await this.exec.select<{ c: number }>(
      "SELECT COUNT(*) AS c FROM tags",
    );
    return PALETTE[rows[0].c % PALETTE.length];
  }
}

import { Executor } from "./executor";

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

export type RefKind = "tags" | "projects";

/**
 * The one implementation of the tag/project mirror: the two tables are
 * behaviorally identical (list/create/ensure/setColor/rename/usageCounts),
 * parameterized by table and name column; only remove's FK cleanup differs.
 */
export class ReferenceTable {
  private readonly table: string;
  private readonly col: string;

  constructor(
    private readonly exec: Executor,
    private readonly kind: RefKind,
  ) {
    this.table = this.kind === "tags" ? "tags" : "projects";
    this.col = this.kind === "tags" ? "label" : "name";
  }

  list<T>(): Promise<T[]> {
    return this.exec.select<T>(
      `SELECT id, ${this.col}, color FROM ${this.table} ORDER BY ${this.col} COLLATE NOCASE, id`,
    );
  }

  async create<T>(name: string): Promise<T> {
    const rows = await this.exec.select<T>(
      `INSERT INTO ${this.table} (${this.col}, color) VALUES (?, ?) RETURNING id, ${this.col}, color`,
      [name.trim(), await this.nextColor()],
    );
    return rows[0];
  }

  ensure<T>(name: string): Promise<T> {
    const existing = this.exec
      .select<T>(
        `SELECT id, ${this.col}, color FROM ${this.table} WHERE lower(${this.col}) = lower(?)`,
        [name.trim()],
      )
      .then((rows) => rows[0]);
    return existing.then((row) => row ?? this.create<T>(name));
  }

  setColor(id: number, color: string): Promise<void> {
    return this.exec.execute(
      `UPDATE ${this.table} SET color = ? WHERE id = ?`,
      [color, id],
    );
  }

  rename(id: number, name: string): Promise<void> {
    return this.exec.execute(
      `UPDATE ${this.table} SET ${this.col} = ? WHERE id = ?`,
      [name.trim(), id],
    );
  }

  /**
   * Entries survive, cleaned up explicitly because the plugin-sql connection
   * does not guarantee the FK pragma: tags drop their junction rows, projects'
   * entries become project-less. Kept as two sequential statements — a real
   * transaction would need the batch seam (Not yet specified on the map).
   */
  remove(id: number): Promise<void> {
    if (this.kind === "tags") {
      return this.exec
        .execute("DELETE FROM entry_tags WHERE tag_id = ?", [id])
        .then(() => this.exec.execute("DELETE FROM tags WHERE id = ?", [id]));
    }
    return this.exec
      .execute(
        "UPDATE time_entries SET project_id = NULL WHERE project_id = ?",
        [id],
      )
      .then(() => this.exec.execute("DELETE FROM projects WHERE id = ?", [id]));
  }

  usageCounts(): Promise<Record<number, number>> {
    const sql =
      this.kind === "tags"
        ? "SELECT tag_id AS id, COUNT(*) AS c FROM entry_tags GROUP BY tag_id"
        : "SELECT project_id AS id, COUNT(*) AS c FROM time_entries WHERE project_id IS NOT NULL GROUP BY project_id";
    return this.exec
      .select<{ id: number; c: number }>(sql)
      .then((rows) => Object.fromEntries(rows.map((r) => [r.id, r.c])));
  }

  /** First palette color no reference of this kind uses; cycles by count once the palette is fully in use. */
  private nextColor(): Promise<string> {
    return this.exec
      .select<{ color: string | null }>(`SELECT color FROM ${this.table}`)
      .then((rows) => {
        const used = new Set(rows.map((r) => r.color));
        const free = PALETTE.find((c) => !used.has(c));
        if (free) return free;
        return PALETTE[rows.length % PALETTE.length];
      });
  }
}

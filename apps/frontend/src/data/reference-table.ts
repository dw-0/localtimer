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
  /**
   * The tag-provenance column (`tags.source_field`, migration 0011): the Jira
   * custom field id that created the tag, NULL for a manual tag. Written once
   * at creation and never updated; the projects table has no such column.
   */
  private readonly srcCol: string | null;

  constructor(
    private readonly exec: Executor,
    private readonly kind: RefKind,
  ) {
    this.table = this.kind === "tags" ? "tags" : "projects";
    this.col = this.kind === "tags" ? "label" : "name";
    this.srcCol = this.kind === "tags" ? "source_field" : null;
  }

  list<T>(): Promise<T[]> {
    return this.exec.select<T>(
      `SELECT id, ${this.col}, color FROM ${this.table} ORDER BY ${this.col} COLLATE NOCASE, id`,
    );
  }

  /**
   * One creation path for both manual tags and rule-created tags: the color
   * comes from the same {@link PALETTE} cycle, and only the rule path passes a
   * `sourceField`. The marker is written here and never changed afterwards.
   */
  async create<T>(name: string, sourceField?: string | null): Promise<T> {
    const src = this.srcCol;
    const columns = src ? `${this.col}, color, ${src}` : `${this.col}, color`;
    const rows = await this.exec.select<T>(
      `INSERT INTO ${this.table} (${columns}) VALUES (?, ?${src ? ", ?" : ""}) RETURNING id, ${this.col}, color`,
      [name.trim(), await this.nextColor(), ...(src ? [sourceField ?? null] : [])],
    );
    return rows[0];
  }

  ensure<T>(name: string, sourceField?: string | null): Promise<T> {
    const existing = this.exec
      .select<T>(
        `SELECT id, ${this.col}, color FROM ${this.table} WHERE lower(${this.col}) = lower(?)`,
        [name.trim()],
      )
      .then((rows) => rows[0]);
    return existing.then((row) => row ?? this.create<T>(name, sourceField));
  }

  /**
   * Case-insensitive lookup by label/name (tag identity is case-insensitive at
   * the DB boundary, migration 0003); null when nothing matches.
   */
  findByLabel<T>(label: string): Promise<T | null> {
    return this.exec
      .select<T>(
        `SELECT id, ${this.col}, color FROM ${this.table} WHERE lower(${this.col}) = lower(?)`,
        [label.trim()],
      )
      .then((rows) => rows[0] ?? null);
  }

  /**
   * Tag list with provenance: `sourceField` is the creating custom field id
   * (null = manual). Tag rows only — the projects table has no such column,
   * so there `list()` stays the single reader.
   */
  listWithSourceField<T extends { sourceField?: string | null }>(): Promise<T[]> {
    return this.exec
      .select<{
        id: number;
        label: string;
        color: string | null;
        source_field: string | null;
      }>(
        `SELECT id, ${this.col}, color, ${this.srcCol ?? "NULL"} AS source_field FROM ${this.table} ORDER BY ${this.col} COLLATE NOCASE, id`,
      )
      .then(
        (rows) =>
          rows.map((r) => ({ ...r, sourceField: r.source_field })) as unknown as T[],
      );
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
   * entries become project-less. One transaction, one rollback point.
   */
  remove(id: number): Promise<void> {
    if (this.kind === "tags") {
      return this.exec.transaction([
        { sql: "DELETE FROM entry_tags WHERE tag_id = ?", params: [id] },
        { sql: "DELETE FROM tags WHERE id = ?", params: [id] },
      ]);
    }
    return this.exec.transaction([
      {
        sql: "UPDATE time_entries SET project_id = NULL WHERE project_id = ?",
        params: [id],
      },
      { sql: "DELETE FROM projects WHERE id = ?", params: [id] },
    ]);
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

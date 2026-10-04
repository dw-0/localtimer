import { DatabaseSync } from "node:sqlite";
import type { Executor, SqlParam } from "../src/data/executor";

/**
 * Test-side executor for the seam: real SQLite (node:sqlite, in memory),
 * no Tauri, no browser. stdlib stands in for the better-sqlite3 named in
 * the spec — same intent, no native dep.
 */
export class NodeSqliteExecutor implements Executor {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync = new DatabaseSync(":memory:")) {
    this.db = db;
    this.db.exec(SCHEMA_V1);
  }

  select<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return Promise.resolve(this.db.prepare(sql).all(...params) as T[]);
  }

  execute(sql: string, params: SqlParam[] = []): Promise<void> {
    this.db.prepare(sql).run(...params);
    return Promise.resolve();
  }

  transaction(fn: () => Promise<void>): Promise<void> {
    return (async () => {
      this.db.exec("BEGIN");
      try {
        await fn();
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    })();
  }
}

/** Mirrors of the migrations in apps/backend/src/main.rs — the Rust migrations are the source of truth. */
const SCHEMA_V1 = `
CREATE TABLE tags (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL UNIQUE,
  color TEXT
);
CREATE TABLE projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  color TEXT
);
CREATE TABLE time_entries (
  id INTEGER PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  duration INTEGER NOT NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
);
CREATE TABLE entry_tags (
  entry_id INTEGER NOT NULL REFERENCES time_entries(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (entry_id, tag_id)
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

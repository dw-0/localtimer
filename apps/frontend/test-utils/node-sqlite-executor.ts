import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
    for (const sql of MIGRATIONS) {
      this.db.exec(sql);
    }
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

// Shared schema source of truth: the Rust side reads the same migrations/ files
// (include_str!), so the file-derived test DB stays byte-identical to production.
const MIGRATIONS_DIR = join(__dirname, "..", "..", "..", "migrations");
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8"));

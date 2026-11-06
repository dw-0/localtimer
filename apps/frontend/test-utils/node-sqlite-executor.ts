import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BatchStatement, Executor, SqlParam } from "../src/data/executor";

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

  /** One connection, one transaction — BEGIN/COMMIT, ROLLBACK on any failure. */
  transaction(statements: BatchStatement[]): Promise<void> {
    try {
      this.db.exec("BEGIN IMMEDIATE");
      for (const s of statements) {
        this.db.prepare(s.sql).run(...(s.params ?? []));
      }
      this.db.exec("COMMIT");
      return Promise.resolve();
    } catch (e) {
      this.db.exec("ROLLBACK");
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
}

// Shared schema source of truth: the Rust side reads the same migrations/ files
// (include_str!), so the file-derived test DB stays byte-identical to production.
const MIGRATIONS_DIR = join(__dirname, "..", "..", "..", "migrations");
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8"));

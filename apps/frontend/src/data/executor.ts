import { InjectionToken } from "@angular/core";
import Database from "@tauri-apps/plugin-sql";

export type SqlParam = string | number | boolean | null;

/**
 * The one test seam (spec: "checked with the user"): all data-layer logic
 * runs over these methods. Production wraps the Tauri plugin-sql
 * Database, tests wrap node:sqlite in memory — same services, same SQL.
 * The spec locked a 2-method seam; `transaction` is the recorded 03 extension.
 */
export interface Executor {
  select<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<void>;
  /** Runs fn between BEGIN and COMMIT; a throw rolls back every statement. */
  transaction(fn: () => Promise<void>): Promise<void>;
}

export const EXECUTOR = new InjectionToken<Executor>("Localtime Executor");

/**
 * Production executor over plugin-sql. The Rust side preloads
 * `sqlite:app.db` (migrated on load), so the DB is ready before the
 * frontend boots. One managed connection per DB, serialized queries —
 * fine for a single-user app.
 */
export async function createTauriExecutor(): Promise<Executor> {
  const db = await Database.load("sqlite:app.db");
  const select = <T>(sql: string, params?: SqlParam[]): Promise<T[]> =>
    db.select<T[]>(sql, params);
  const execute = async (sql: string, params?: SqlParam[]): Promise<void> => {
    await db.execute(sql, params);
  };
  const transaction = async (fn: () => Promise<void>): Promise<void> => {
    await db.execute("BEGIN");
    try {
      await fn();
      await db.execute("COMMIT");
    } catch (err) {
      await db.execute("ROLLBACK");
      throw err;
    }
  };
  return { select, execute, transaction };
}

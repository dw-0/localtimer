import { InjectionToken } from "@angular/core";
import Database from "@tauri-apps/plugin-sql";

export type SqlParam = string | number | boolean | null;

/**
 * The one test seam (spec: "checked with the user"): all data-layer logic
 * runs over these two methods. Production wraps the Tauri plugin-sql
 * Database, tests wrap node:sqlite in memory — same services, same SQL.
 */
export interface Executor {
  select<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<void>;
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
  return { select, execute };
}

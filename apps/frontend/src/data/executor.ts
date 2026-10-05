import { InjectionToken } from "@angular/core";
import Database from "@tauri-apps/plugin-sql";

export type SqlParam = string | number | boolean | null;

/**
 * The one test seam (spec: "checked with the user"): all data-layer logic
 * runs over these methods. Production wraps the Tauri plugin-sql
 * Database, tests wrap node:sqlite in memory — same services, same SQL.
 */
export interface Executor {
  select<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<void>;
}

export const EXECUTOR = new InjectionToken<Executor>("Localtimer Executor");

/**
 * Production executor over plugin-sql. The Rust side preloads
 * `sqlite:app.db` (migrated on load), so the DB is ready before the
 * frontend boots. Note the plugin routes each command to an arbitrary
 * connection from a pool, so multi-statement batches must be sent as ONE
 * command to stay on one connection — see EntriesService group ops.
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

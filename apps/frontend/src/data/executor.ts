import { InjectionToken } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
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
 * Production executor over plugin-sql. The Rust side picks the database file
 * (app.dev.db for `tauri dev` builds, app.db in release) and reports it via
 * the `db-name` command, so the frontend, preload and migrations can never
 * drift apart. Note the plugin routes each command to an arbitrary
 * connection from a pool, so multi-statement batches must be sent as ONE
 * command to stay on one connection — see EntriesService group ops.
 */
export async function createTauriExecutor(): Promise<Executor> {
  const db = await Database.load(await invoke<string>("db_name"));
  const select = <T>(sql: string, params?: SqlParam[]): Promise<T[]> =>
    db.select<T[]>(sql, params);
  const execute = async (sql: string, params?: SqlParam[]): Promise<void> => {
    await db.execute(sql, params);
  };
  return { select, execute };
}

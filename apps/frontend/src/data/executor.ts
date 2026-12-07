import { InjectionToken } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";

export type SqlParam = string | number | boolean | null;

/** One statement of a batch; params bind per statement. */
export interface BatchStatement {
  sql: string;
  params?: SqlParam[];
}

/**
 * The one test seam (spec: "checked with the user"): all data-layer logic
 * runs over these methods. Production wraps the Tauri plugin-sql
 * Database, tests wrap node:sqlite in memory — same services, same SQL.
 */
export interface Executor {
  select<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  execute(sql: string, params?: SqlParam[]): Promise<void>;
  /**
   * One connection, one transaction — group ops, tag sets, removes.
   * Commit when every statement succeeds; roll the whole batch back on
   * any failure. plugin-sql's select/execute route each command to an
   * arbitrary pooled connection, so only this batch can be atomic.
   */
  transaction(statements: BatchStatement[]): Promise<void>;
}

export const EXECUTOR = new InjectionToken<Executor>("Localtimer Executor");

/**
 * The Rust side's verdict on a database file's migration journal
 * (`localtimer::schema::SchemaReport`). `state` is "fresh" when no migration
 * ever ran, "upToDate" when this build knows every applied version, and
 * "newerThanThisBuild" when the journal holds a version it does not — a
 * database written by a newer Localtimer, whose data is intact.
 */
export interface SchemaDiagnosis {
  state: "fresh" | "upToDate" | "newerThanThisBuild";
  version: number;
  known: number;
}

/**
 * The journal probe, for the boot-failure path only: a healthy boot must not
 * pay for it. Null when the probe itself cannot read the file — an
 * unclassifiable failure keeps the generic "database unavailable" message.
 */
export async function probeSchemaDiagnosis(): Promise<SchemaDiagnosis | null> {
  try {
    return await invoke<SchemaDiagnosis>("schema_diagnosis");
  } catch {
    return null;
  }
}

/**
 * Production executor over plugin-sql. The Rust side picks the database file
 * (app.dev.db for `tauri dev` builds, app.db in release) and reports it via
 * the `db-name` command, so the frontend, preload and migrations can never
 * drift apart. Note the plugin routes each command to an arbitrary
 * connection from a pool, so only `transaction` (the `db_transaction` Rust
 * command, one connection for its whole body) can be atomic.
 */
export async function createTauriExecutor(): Promise<Executor> {
  const db = await Database.load(await invoke<string>("db_name"));
  const select = <T>(sql: string, params?: SqlParam[]): Promise<T[]> =>
    db.select<T[]>(sql, params);
  const execute = async (sql: string, params?: SqlParam[]): Promise<void> => {
    await db.execute(sql, params);
  };
  const transaction = async (statements: BatchStatement[]): Promise<void> => {
    // The Rust command takes Vec<(String, Vec<Value>)>; a 2-tuple per statement.
    await invoke("db_transaction", {
      statements: statements.map((s) => [s.sql, s.params ?? []]),
    });
  };
  return { select, execute, transaction };
}

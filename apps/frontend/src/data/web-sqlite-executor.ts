import type { BatchStatement, Executor, SqlParam } from "./executor";

/**
 * Throwaway browser executor: real SQLite (sql.js / WebAssembly) running the
 * same migrations and SQL as the Tauri app, persisted to localStorage.
 *
 * This is a dev/QA convenience, not a product feature — it lets the app run
 * fully in a plain browser tab (`pnpm frontend:web:dev`) with real, reload-
 * surviving data, so the UI can be exercised and screenshotted without the
 * native window. Tauri-only features (keychain PAT storage, native save
 * dialog) are out of scope here.
 *
 * sql.js is loaded from a CDN at runtime rather than bundled: it ships a
 * ~1MB WASM blob that is fiddly to wire through the Angular/Vite builder, and
 * a throwaway dev mode has no business adding that to the production bundle.
 */

const SQLJS_URL = "https://sql.js.org/dist/sql-wasm.js";
const SQLJS_WASM_DIR = "https://sql.js.org/dist/";
const STORAGE_KEY = "localtimer.web.db.v1";

// Same schema source of truth as the Rust side (include_str!) and the test
// executor (readdirSync): the migrations/*.sql files, in filename order. The
// Angular application builder neither transforms `import.meta.glob` nor loads
// `?raw` .sql imports, so the files are shipped as assets (see project.json)
// and fetched at runtime. Add a filename here when a new migration lands in
// migrations/.
const MIGRATION_FILES = [
  "0001_init.sql",
  "0002_index_entries_started_at.sql",
  "0003_unique_lower_references.sql",
  "0004_stop_idempotency.sql",
  "0005_jira_key.sql",
  "0006_jira_sync.sql",
  "0007_entry_updated_at.sql",
  "0008_jira_issues.sql",
  "0009_jira_assigned_issues.sql",
  "0010_billed_time.sql",
];

async function loadMigrations(): Promise<string[]> {
  const base = document.baseURI;
  return Promise.all(
    MIGRATION_FILES.map(async (file) => {
      const res = await fetch(new URL(`migrations/${file}`, base));
      if (!res.ok) throw new Error(`failed to load migration ${file}: ${res.status}`);
      return res.text();
    }),
  );
}

type SqlJsStatement = {
  bind(params: unknown[]): boolean;
  step(): boolean;
  get(): unknown[];
  getAsObject(): Record<string, unknown>;
  free(): boolean;
};
type SqlJsDatabase = {
  exec(sql: string): unknown[];
  run(sql: string, params?: unknown[]): void;
  export(): Uint8Array;
  prepare(sql: string): SqlJsStatement;
};
type SqlJsApi = { Database: new (data?: Uint8Array) => SqlJsDatabase };

type InitSqlJs = (cfg: { locateFile: (f: string) => string }) => Promise<SqlJsApi>;

function getInitSqlJs(): InitSqlJs | undefined {
  return (window as unknown as { initSqlJs?: InitSqlJs }).initSqlJs;
}

let sqlJsPromise: Promise<SqlJsApi> | null = null;
function loadSqlJs(): Promise<SqlJsApi> {
  if (!sqlJsPromise) {
    // sql-wasm.js is a UMD build (no ES default export), so it is loaded as a
    // classic script that exposes `initSqlJs` on window.
    sqlJsPromise = new Promise((resolve, reject) => {
      const start = (init: InitSqlJs) =>
        resolve(init({ locateFile: (f) => `${SQLJS_WASM_DIR}${f}` }));
      const existing = getInitSqlJs();
      if (existing) {
        start(existing);
        return;
      }
      const script = document.createElement("script");
      script.src = SQLJS_URL;
      script.onload = () => {
        const ready = getInitSqlJs();
        if (!ready) {
          reject(new Error("sql.js loaded but initSqlJs is missing"));
          return;
        }
        start(ready);
      };
      script.onerror = () => reject(new Error("failed to load sql.js from CDN"));
      document.head.appendChild(script);
    });
  }
  return sqlJsPromise;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// sql.js rejects `undefined` bind values (it needs `null` for SQL NULL), while
// the Tauri driver (Rust serde) coerces them. A few call sites pass `undefined`
// where `null` is intended; normalize at this driver boundary so the web mode
// matches production behaviour.
function normalize(params: SqlParam[]): unknown[] {
  return params.map((p) => (p === undefined ? null : p));
}

export class WebSqliteExecutor implements Executor {
  private readonly db: SqlJsDatabase;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(db: SqlJsDatabase) {
    this.db = db;
    window.addEventListener("beforeunload", () => this.flushSave());
  }

  static async create(): Promise<WebSqliteExecutor> {
    const { Database } = await loadSqlJs();
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      return new WebSqliteExecutor(new Database(base64ToUint8Array(stored)));
    }
    const db = new Database();
    for (const sql of await loadMigrations()) db.exec(sql);
    const exec = new WebSqliteExecutor(db);
    exec.flushSave();
    return exec;
  }

  select<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    try {
      if (params.length) stmt.bind(normalize(params));
      const rows: T[] = [];
      // getAsObject() returns { column: value } — the same named shape the
      // Tauri plugin-sql driver yields. Plain get() returns a positional array,
      // which breaks the app's `row.started_at`-style access.
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return Promise.resolve(rows);
    } finally {
      stmt.free();
    }
  }

  execute(sql: string, params: SqlParam[] = []): Promise<void> {
    this.db.run(sql, normalize(params));
    this.scheduleSave();
    return Promise.resolve();
  }

  transaction(statements: BatchStatement[]): Promise<void> {
    try {
      this.db.run("BEGIN IMMEDIATE");
      for (const s of statements) this.db.run(s.sql, normalize(s.params ?? []));
      this.db.run("COMMIT");
    } catch (e) {
      this.db.run("ROLLBACK");
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    this.scheduleSave();
    return Promise.resolve();
  }

  /** Debounced: an entry's duration is written often while the timer runs. */
  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), 300);
  }

  private flushSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      localStorage.setItem(STORAGE_KEY, uint8ToBase64(this.db.export()));
    } catch (e) {
      console.error("web executor: failed to persist to localStorage", e);
    }
  }
}


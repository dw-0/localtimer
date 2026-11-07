// In-browser stand-in for tauri-plugin-sql: real SQLite (node:sqlite, in
// memory, same migrations/ files the Rust side compiles in) behind a small
// HTTP API. The Playwright init script routes the app's plugin-sql IPC calls
// here, so the frontend runs its real data path in a plain browser.
import { createServer } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const PORT = Number(process.env.SHIM_PORT ?? 1430);
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

function openDb() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
  }
  return db;
}

let db = openDb();
const sqlLog = [];

// The Executor's SqlParam type allows booleans; SQLite has none, so bind them
// as 0/1 like the Rust driver does.
const mapParams = (params) =>
  (params ?? []).map((p) => (p === true ? 1 : p === false ? 0 : p));

// Dispatch on the plugin-sql command the app invoked ("select" returns rows,
// "execute" returns the change tuple), like the Rust plugin does. A bare /sql
// call without cmd falls back to sniffing the statement type.
function runSql(sql, params, cmd) {
  sqlLog.push(sql);
  const wantsRows =
    /select/.test(String(cmd ?? "")) ||
    (cmd == null && /^(select|pragma|with)\b/i.test(sql.trim()));
  try {
    const stmt = db.prepare(sql);
    if (wantsRows) return { rows: stmt.all(...mapParams(params)) };
    const r = stmt.run(...mapParams(params));
    return {
      rowsAffected: Number(r.changes),
      lastInsertId: Number(r.lastInsertRowid),
    };
  } catch (err) {
    // node:sqlite's prepare() accepts exactly one statement; multi-statement
    // batches (which plugin-sql executes on one connection) fall back to exec.
    if (/;/.test(sql) && !(params?.length)) {
      db.exec(sql);
      return { rowsAffected: 0, lastInsertId: null };
    }
    throw err;
  }
}

const server = createServer((req, res) => {
  const send = (code, body) => {
    res.writeHead(code, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end(code === 204 ? undefined : JSON.stringify(body));
  };
  if (req.method === "OPTIONS") return send(204);
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true });
  if (req.method === "GET" && url.pathname === "/sql-log")
    return send(200, { sql: sqlLog });
  if (req.method === "POST" && url.pathname === "/reset") {
    db = openDb();
    sqlLog.length = 0;
    return send(200, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/sql") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        const { sql, params, cmd } = JSON.parse(raw || "{}");
        send(200, runSql(sql, params, cmd));
      } catch (err) {
        send(500, { error: err?.message ?? String(err) });
      }
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/transaction") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        const { statements } = JSON.parse(raw || "{}");
        // one connection, one transaction — mirrors the Rust db_transaction
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const [sql, params] of statements) {
            sqlLog.push(sql);
            db.prepare(sql).run(...mapParams(params));
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
        send(200, { ok: true });
      } catch (err) {
        send(500, { error: err?.message ?? String(err) });
      }
    });
    return;
  }
  send(404, { error: `no route: ${req.method} ${url.pathname}` });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[sql-shim] listening on http://127.0.0.1:${PORT}`);
});

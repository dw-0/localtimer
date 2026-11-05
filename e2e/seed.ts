import { SHIM } from "./test";

// Storage format for started_at (mirrors toLocalIso in core/time.ts).
function localIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
  );
}

export const todayAt = (h: number, m: number): string => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return localIso(d);
};

async function shim(path: string, method: "GET" | "POST", body?: unknown) {
  const res = await fetch(SHIM + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`sql shim ${method} ${path} failed: ${await res.text()}`);
  return res.json();
}

export const selectSql = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  shim("/sql", "POST", { cmd: "select", sql, params }).then((r: { rows: T[] }) => r.rows);

/** Insert a project; returns its id. */
export async function seedProject(name: string): Promise<number> {
  return selectSql<{ id: number }>(
    "INSERT INTO projects (name) VALUES (?) RETURNING id",
    [name],
  ).then((rows) => rows[0].id);
}

/** Insert a tag; returns its id. */
export async function seedTag(label: string): Promise<number> {
  return selectSql<{ id: number }>(
    "INSERT INTO tags (label) VALUES (?) RETURNING id",
    [label],
  ).then((rows) => rows[0].id);
}

export const sqlLog = () => shim("/sql-log", "GET").then((r: { sql: string[] }) => r.sql);

/**
 * Fresh in-memory DB with one day of ledger data: a 2-entry "focus" group
 * (newest first: 1800 s at 10:10, 3600 s at 09:05) and a single "standup"
 * entry (3600 s). Returns the ids in insertion order.
 */
export async function seedDefaultData(): Promise<{
  standup: number;
  focusOlder: number;
  focusNewer: number;
}> {
  await shim("/reset", "POST");
  const insert = (description: string, startedAt: string, duration: number) =>
    selectSql<{ id: number }>(
      "INSERT INTO time_entries (description, started_at, duration) VALUES (?, ?, ?) RETURNING id",
      [description, startedAt, duration],
    ).then((rows) => rows[0].id);
  const standup = await insert("standup", todayAt(8, 30), 3600);
  const focusOlder = await insert("focus", todayAt(9, 5), 3600);
  const focusNewer = await insert("focus", todayAt(10, 10), 1800);
  return { standup, focusOlder, focusNewer };
}

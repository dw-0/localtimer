/**
 * Minimal RFC 4180 CSV: fields containing a comma, quote, or newline are
 * quoted; embedded quotes are doubled.
 */
import { isValidJiraKey, normalizeJiraKey } from "./jira-key";

export function csvField(value: string | number): string {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function serializeCsv(
  rows: readonly (readonly (string | number)[])[],
): string {
  return rows.map((r) => r.map(csvField).join(",")).join("\r\n");
}

export interface ParsedCsv {
  /** All records, header first. */
  rows: string[][];
  /** lines[i] = physical file line (1-based) where record i starts. */
  lines: number[];
}

/**
 * RFC 4180 parser. Tolerates LF, CR, CRLF, and a UTF-8 BOM (Excel writes one;
 * it would otherwise corrupt the first header cell). Throws when the file ends
 * inside a quoted field — a truncated export the rest of which can't be trusted.
 */
export function parseCsv(text: string): ParsedCsv {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let rowLine = 1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") {
      // Field-start check: a mid-field quote in a hand-edited export is a
      // literal, so one stray quote can't desync the parser.
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      // A fully blank line (no fields, empty field) is not a record.
      if (row.length > 0 || field !== "") {
        row.push(field);
        rows.push(row);
        lines.push(rowLine);
      }
      field = "";
      row = [];
      line++;
      rowLine = line;
    } else {
      field += c;
    }
  }
  if (inQuotes) {
    throw new Error(`Unterminated quoted field at line ${line}`);
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
    lines.push(rowLine);
  }
  return { rows, lines };
}

/** Toggl duration "HH:MM:SS" to exact seconds; null when malformed. */
export function parseHms(value: string): number | null {
  const m = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(value.trim());
  // Range check: "99:99:99" matches the shape but is nonsense seconds.
  if (!m || Number(m[2]) > 59 || Number(m[3]) > 59 || Number(m[1]) > 23 * 100) {
    return null;
  }
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const p2 = (n: number) => String(n).padStart(2, "0");

/* ------------------------------------------------------------------
 * Import size caps (2026-11-20 audit hardening).
 *
 * The threat is local resource exhaustion only (the local user imports
 * their own file; the render process is the blast radius), so the caps
 * are generous: real exports are far smaller than any of them.
 * ------------------------------------------------------------------ */

/** File picker guard: files over this are rejected before their content is read. */
export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
/** Free-form columns; an over-cap cell fails validation (issue dialog), never truncates. */
export const MAX_DESCRIPTION_CHARS = 10_000;
export const MAX_PROJECT_CHARS = 1_000;
/** Each piece of a separator-joined tags cell. */
export const MAX_TAG_CHARS = 1_000;
/** Whole-seconds duration: 9 digits is ~317 years, more is not plausible. */
export const MAX_DURATION_DIGITS = 9;
/** Data rows (records after the header) per import. */
export const MAX_DATA_ROWS = 50_000;
/** Error messages echo at most this many characters of the offending value. */
export const MAX_ERROR_ECHO_CHARS = 50;

/**
 * Embed the offending value in a message, eliding the tail past the cap:
 * a megabyte of commas must not become a megabyte-long dialog line.
 */
function echo(value: string): string {
  return value.length <= MAX_ERROR_ECHO_CHARS
    ? value
    : `${value.slice(0, MAX_ERROR_ECHO_CHARS)}…`;
}

/* ------------------------------------------------------------------ *
 * Format detection + per-row validation
 *
 * Detection is by column *names* (case-insensitive, any order), not by
 * position: the newer Toggl export starts with "User", the older with
 * "Email", and a BOM can prefix either.
 * ------------------------------------------------------------------ */

export type CsvFormat = "ours" | "toggl";

export function detectFormat(header: readonly string[]): CsvFormat | null {
  const h = header.map((x) => x.trim().toLowerCase());
  const has = (...names: string[]) => names.every((n) => h.includes(n));
  if (has("id", "description", "start", "duration")) return "ours";
  if (has("start date", "start time", "duration")) return "toggl";
  return null;
}

export interface ColumnRule {
  /** Header name, for display. */
  name: string;
  /** Human-readable error message, or null when the value is valid. */
  check: (value: string) => string | null;
  /** Best-effort corrected value, or null when unfixable. */
  fix?: (value: string) => string | null;
}

export interface RowSpec {
  /** One rule per file column, in file order. */
  columns: ColumnRule[];
}

function realDate(y: number, m: number, d: number): boolean {
  const dt = new Date(y, m - 1, d);
  return (
    dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
  );
}

/** "2025-1-5" / "2025/1/5" -> "2025-01-05"; null when it isn't a real date. */
export function fixDate(value: string): string | null {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!realDate(y, mo, d)) return null; // 2025-02-30 is not a date
  return `${y}-${p2(mo)}-${p2(d)}`;
}

const checkDate = (v: string): string | null => {
  const t = v.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(t)
    ? null
    : `Date must be YYYY-MM-DD (got "${echo(t)}")`;
};

/** "10:30" -> "10:30:00", trims whitespace; null when unfixable. */
export function fixTime(value: string): string | null {
  const t = value.trim();
  let m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(t);
  if (m) {
    if (Number(m[1]) > 23) return null; // 24:00 as a start time is nonsense
    return `${p2(Number(m[1]))}:${m[2]}:${m[3]}`;
  }
  m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) {
    if (Number(m[1]) > 23) return null;
    return `${p2(Number(m[1]))}:${m[2]}:00`;
  }
  return null;
}

const checkTime = (v: string): string | null => {
  const t = v.trim();
  const m = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(t);
  return m && Number(m[1]) <= 23
    ? null
    : `Time must be HH:MM:SS (got "${echo(t)}")`;
};

/** "1:30" -> "1:30:00", "3600" -> "1:00:00"; null when unfixable. */
export function fixHms(value: string): string | null {
  const t = value.trim();
  if (parseHms(t) !== null) return t;
  let m = /^(\d{1,3}):(\d{1,2})$/.exec(t);
  if (m && Number(m[2]) <= 59) {
    const fixed = `${m[1]}:${m[2]}:00`;
    return parseHms(fixed) !== null ? fixed : null;
  }
  m = /^\d+$/.exec(t);
  if (m) {
    // Whole string is digits (the regex matched all of it).
    const total = Number(t);
    if (total > 23 * 100 * 3600) return null;
    return `${Math.floor(total / 3600)}:${p2(
      Math.floor((total % 3600) / 60),
    )}:${p2(total % 60)}`;
  }
  return null;
}

const checkHms = (v: string): string | null => {
  const t = v.trim();
  return parseHms(t) === null
    ? `Duration must be HH:MM:SS (got "${echo(t)}")`
    : null;
};

/** "2026-10-02 08:30:15+02:00" -> "2026-10-02T08:30:15+02:00" (space -> T). */
function fixIso(value: string): string | null {
  const t = value.trim();
  const m =
    /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2}|Z)?$/.exec(
      t,
    );
  if (!m || Number.isNaN(Date.parse(t.replace(" ", "T")))) return null;
  return t.replace(" ", "T");
}

const checkIso = (v: string): string | null => {
  const t = v.trim();
  if (!t) return "Start is empty";
  const ok =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:\d{2}|Z)?$/.test(
      t,
    ) && !Number.isNaN(Date.parse(t));
  return ok
    ? null
    : `Start must be ISO 8601, e.g. 2026-10-02T08:30:15+02:00 (got "${echo(t)}")`;
};

const checkInt = (v: string): string | null => {
  const t = v.trim();
  return /^\d+$/.test(t) && t.length <= MAX_DURATION_DIGITS
    ? null
    : `Duration must be a whole number of seconds, max ${MAX_DURATION_DIGITS} digits (got "${echo(t)}")`;
};

/** Empty is valid (the column is optional); junk fails like the UI does. */
const checkJiraKey = (v: string): string | null => {
  const t = v.trim();
  return isValidJiraKey(t)
    ? null
    : `Jira key must look like ABC-12 (got "${echo(t)}")`;
};

/** UPPERCASE-normalizes a valid key; values that fail the check are unfixable. */
const fixJiraKey = (v: string): string | null => normalizeJiraKey(v);

/**
 * The optional billed columns of our own export (ticket 03 follow-up):
 * empty is valid — rounding was off at export time — and a junk cell fails
 * like the duration column does. The importer treats the trio as
 * all-or-nothing, so each column validates on its own.
 */
const checkBilledSeconds = (v: string): string | null => {
  const t = v.trim();
  if (t === "") return null;
  return /^\d+$/.test(t) && t.length <= MAX_DURATION_DIGITS
    ? null
    : `Billed seconds must be a whole number, max ${MAX_DURATION_DIGITS} digits (got "${echo(t)}")`;
};

const checkBilledIncrement = (v: string): string | null => {
  const t = v.trim();
  if (t === "") return null;
  return /^\d+$/.test(t) && Number(t) > 0
    ? null
    : `Billed increment must be a whole number of minutes above zero (got "${echo(t)}")`;
};

const checkBilledMode = (v: string): string | null => {
  const t = v.trim();
  if (t === "") return null;
  return t === "up" || t === "down" || t === "nearest"
    ? null
    : `Billed mode must be up, down or nearest (got "${echo(t)}")`;
};

function fixInt(value: string): string | null {
  const t = value.trim();
  if (/^\d+$/.test(t) && t.length <= MAX_DURATION_DIGITS) return t;
  const m = /^(\d+)\.0+$/.exec(t); // "3600.0" -> "3600"
  return m && m[1].length <= MAX_DURATION_DIGITS ? m[1] : null;
}

/**
 * Free-form columns accept any content but not any *length* (audit
 * hardening): an over-cap cell fails validation, the issue dialog shows
 * the verbatim value, and the user shortens or skips — never a silent
 * truncation of data.
 */
function checkMaxLen(label: string, max: number): (v: string) => string | null {
  return (v) => {
    const t = v.trim();
    return t.length <= max
      ? null
      : `${label} must be at most ${max} characters (got "${echo(t)}")`;
  };
}

/** Splits exactly like the importer (;/, trim, dedupe, drop empties). */
function splitTags(v: string): string[] {
  return [...new Set(v.split(/[;,]/).map((t) => t.trim()))].filter(
    (t) => t !== "",
  );
}

/** Any single tag over the cap fails the whole cell. */
function checkTags(v: string): string | null {
  const bad = splitTags(v).find((t) => t.length > MAX_TAG_CHARS);
  return bad === undefined
    ? null
    : `Tag must be at most ${MAX_TAG_CHARS} characters (got "${echo(bad)}")`;
}

/** The rules each format enforces, keyed by (normalized) column name. */
const TOGGL_RULES = new Map<string, Omit<ColumnRule, "name">>([
  ["start date", { check: checkDate, fix: fixDate }],
  ["start time", { check: checkTime, fix: fixTime }],
  ["duration", { check: checkHms, fix: fixHms }],
  ["description", { check: checkMaxLen("Description", MAX_DESCRIPTION_CHARS) }],
  ["project", { check: checkMaxLen("Project", MAX_PROJECT_CHARS) }],
  ["tags", { check: checkTags }],
]);
const OURS_RULES = new Map<string, Omit<ColumnRule, "name">>([
  ["start", { check: checkIso, fix: fixIso }],
  ["duration", { check: checkInt, fix: fixInt }],
  ["jira_key", { check: checkJiraKey, fix: fixJiraKey }],
  ["billed", { check: checkBilledSeconds }],
  ["billed_increment", { check: checkBilledIncrement }],
  ["billed_mode", { check: checkBilledMode }],
  ["description", { check: checkMaxLen("Description", MAX_DESCRIPTION_CHARS) }],
  ["project", { check: checkMaxLen("Project", MAX_PROJECT_CHARS) }],
  ["tags", { check: checkTags }],
]);

/**
 * One rule per file column, in file order. Consumed columns (dates, times,
 * durations) validate; free-form ones (description, project, tags) enforce
 * the length caps, so a row fails when a column we *use* is broken or when
 * a free-form cell is over cap.
 */
export function specFor(format: CsvFormat, header: readonly string[]): RowSpec {
  const rules = format === "toggl" ? TOGGL_RULES : OURS_RULES;
  return {
    columns: header.map((name) => {
      const r = rules.get(name.trim().toLowerCase());
      return {
        name: name.trim(),
        check: r ? r.check : () => null,
        fix: r?.fix,
      };
    }),
  };
}

export interface RowCheck {
  /** Per-column error message, or null when the column is fine. */
  messages: (string | null)[];
  /** Row-level problem (wrong field count), or null. */
  rowMessage: string | null;
  /** Best-effort corrected row, or null when nothing is fixable. */
  fixed: string[] | null;
  ok: boolean;
}

/**
 * Validate one record against its spec. `values` may be shorter or longer
 * than the header; a length mismatch is reported as a row-level message and
 * the row is padded/truncated before column checks run, so the derived
 * messages describe the corrected shape.
 */
export function checkRow(spec: RowSpec, values: readonly string[]): RowCheck {
  const expected = spec.columns.length;
  let rowMessage: string | null = null;
  let target = values;
  if (values.length !== expected) {
    rowMessage = `Row has ${values.length} fields, expected ${expected}`;
    target =
      values.length < expected
        ? [...values, ...Array<string>(expected - values.length).fill("")]
        : values.slice(0, expected);
  }
  let fixable = true;
  const messages: (string | null)[] = [];
  const fixed: string[] = [];
  for (let i = 0; i < expected; i++) {
    const v = target[i] ?? "";
    const message = spec.columns[i].check(v);
    messages.push(message);
    if (message) {
      const fix = spec.columns[i].fix;
      const f = fix ? fix(v) : null;
      if (!f) fixable = false;
      fixed.push(f ?? v);
    } else {
      fixed.push(v);
    }
  }
  const ok = rowMessage === null && messages.every((m) => m === null);
  return { messages, rowMessage, fixed: ok || !fixable ? null : fixed, ok };
}

import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";

/**
 * The Jira protocol log (tickets 07/08): `jira-protocol.log` in the app
 * config dir, written by the Rust backend (every `jira_*` command plus the
 * local events the frontend reports here). This service is the read side —
 * a static snapshot for the tickets dialog — and the emit side for the four
 * local event kinds.
 *
 * Reader rules (ticket 04): only the CURRENT file (the backend command
 * resolves it; backups are offline-analysis material), static read per
 * dialog open (no caching, no tail), and unparsable lines are skipped
 * SILENTLY — no counters, no errors, the corrupt line just never appears.
 */

/** One parsed line of the log, camelCase for the UI (the file is snake_case). */
export interface ProtocolEvent {
  /** ISO 8601 UTC with milliseconds, as written by the backend. */
  ts: string;
  /** Event kind, dotted lowercase (e.g. `worklog.add`, `entry.link_key`). */
  event: string;
  /** Jira issue key, or null when the event carries none. */
  key: string | null;
  /** Entry reference as a string, or null when not affiliable. */
  entryId: string | null;
  result: "ok" | "error";
  /** Sanitized error info; null on successful events. */
  error: { kind: string; message: string | null } | null;
  /** Optional sanitized free-text fact (duration, sync counters, ...). */
  detail: string | null;
}

/** The four event kinds the frontend may report (backend whitelist). */
export type LocalProtocolEventKind =
  | "entry.link_key"
  | "entry.unlink_key"
  | "sync.run"
  | "ticket.open_browser";

/** Optional fields of a local event; anything missing stays null. */
export interface LocalProtocolEventInput {
  key?: string | null;
  entryId?: number | string | null;
  detail?: string | null;
}

/**
 * Report one local event to the backend (fire-and-forget). Logging must
 * never break a user flow: the invoke rejection is swallowed and even a
 * synchronous throw is contained. The backend re-validates the kind and
 * sanitizes every field, so a frontend bug cannot leak data.
 */
export function emitLocalProtocolEvent(
  event: LocalProtocolEventKind,
  input: LocalProtocolEventInput = {},
): void {
  try {
    invoke("protocol_log_local", {
      event,
      key: input.key ?? null,
      entryId:
        input.entryId === undefined || input.entryId === null
          ? null
          : String(input.entryId),
      detail: input.detail ?? null,
    }).catch(() => undefined);
  } catch {
    // never break the user flow
  }
}

const asStringOrNull = (v: unknown): string | null =>
  typeof v === "string" ? v : null;

function parseError(v: unknown): { kind: string; message: string | null } | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o["kind"] !== "string") return null;
  return { kind: o["kind"], message: asStringOrNull(o["message"]) };
}

@Injectable({ providedIn: "root" })
export class ProtocolLogService {
  /**
   * The current log file as typed events, oldest first (the writer appends).
   * A missing file, a failed invoke, or corrupt lines all degrade to fewer
   * events — never to an error: the dialog shows what the log holds.
   */
  async read(): Promise<ProtocolEvent[]> {
    let raw: string;
    try {
      raw = await invoke<string>("protocol_log_read");
    } catch {
      return [];
    }
    const events: ProtocolEvent[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue; // corrupt line: skipped silently (ticket 04)
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        continue;
      const o = parsed as Record<string, unknown>;
      if (typeof o["event"] !== "string") continue;
      events.push({
        ts: asStringOrNull(o["ts"]) ?? "",
        event: o["event"],
        key: asStringOrNull(o["key"]),
        entryId: asStringOrNull(o["entry_id"]),
        result: o["result"] === "error" ? "error" : "ok",
        error: parseError(o["error"]),
        detail: asStringOrNull(o["detail"]),
      });
    }
    return events;
  }
}
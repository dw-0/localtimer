import { Injectable, inject } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { type BatchStatement, EXECUTOR } from "./executor";
import { normalizeJiraKey } from "./jira-key";
import { SettingsService } from "./settings.service";

/**
 * Jira REST connection (Phase 1). All HTTP runs in the Rust backend — the
 * PAT never touches the frontend, SQLite, logs, or crash reports. The
 * frontend only ever sees the user summary and structured errors.
 *
 * The instance serves API v2 only (`/rest/api/3` is empty there); the base
 * URL is the Jira root (e.g. https://jira.example.com) and the
 * backend appends /rest/api/2/...
 *
 * The instance base is not part of the method signatures: the module reads
 * the persisted `jiraBase` setting itself, so callers pass the key/payload
 * only (the Rust commands still take `base`).
 */

/** User summary from GET /rest/api/2/myself. */
export interface JiraUser {
  name: string | null;
  displayName: string | null;
  email: string | null;
  timeZone: string | null;
  /**
   * avatarUrls["48x48"]; best-effort — the instance SSO may 401 the image
   * in the webview, where the UI falls back to an initial-letter circle.
   */
  avatarUrl: string | null;
}

/** Issue summary from GET /rest/api/2/issue/{key} (for the sync dialog). */
export interface IssueSummary {
  key: string;
  summary: string | null;
  issueType: string | null;
  status: string | null;
}
/**
 * On-blur key identity-check result (ticket 05): shown under the key field so
 * a typo onto an existing-but-wrong ticket is caught at the moment it is
 * typed. `null` = nothing to show (empty/invalid key, or no PAT connected).
 */
export type JiraKeyValidation =
  | { state: "checking" }
  | { state: "ok"; summary: string; status: string }
  | { state: "notfound" }
  | { state: "error" };
/**
 * One assigned issue from GET /rest/api/2/search (the "assigned to me"
 * suggestions). Raw ISO timestamps — the UI formats.
 */
export interface SearchIssue {
  key: string;
  summary: string | null;
  status: string | null;
  created: string | null;
  updated: string | null;
  issueType: string | null;
  projectKey: string | null;
  projectName: string | null;
}

/** One page of search results; `total` is Jira's grand total. */
export interface SearchPage {
  total: number;
  startAt: number;
  maxResults: number;
  issues: SearchIssue[];
}
/** One row of `jira_assigned_issues` — the snapshot cache of assigned issues. */
export interface AssignedIssue {
  issueKey: string;
  summary: string;
  status: string;
  projectKey: string | null;
  /** Jira ISO timestamp, or null when Jira had none. */
  updated: string | null;
  fetchedAt: string;
}
/** The cache holds at most this many rows (ticket 02: snapshot bound). */
export const ASSIGNED_CACHE_MAX_ROWS = 500;
/** Identity rows are evicted after this many days (ticket 02: TTL). */
export const IDENTITY_CACHE_TTL_DAYS = 90;
/**
 * The one writer SQL for `jira_assigned_issues` (ticket 02): a statement
 * batch that upserts the seen keys with `assigned = 1` (+ fresh
 * summary/status/project/updated/fetched_at), and — only when `complete`
 * (the fetch covered the whole result, fetched_count >= total) — clears
 * `assigned = 0` for the keys that fell out of it. A partial fetch never
 * touches absent keys (no eviction); a complete-but-empty fetch clears
 * everything (the user has nothing assigned anymore). After every write
 * the table is capped at ASSIGNED_CACHE_MAX_ROWS rows (a DELETE in the
 * same batch — newest fetch first, `updated` breaks ties; no migration).
 */
export function assignedSnapshotStatements(
  issues: SearchIssue[],
  complete: boolean,
  fetchedAt: string,
): BatchStatement[] {
  const statements: BatchStatement[] = [];
  if (issues.length > 0) {
    const values = issues.map(() => "(?, ?, ?, ?, ?, ?, 1)").join(", ");
    const params = issues.flatMap((i) => [
      i.key,
      i.summary ?? "",
      i.status ?? "",
      i.projectKey,
      i.updated,
      fetchedAt,
    ]);
    statements.push({
      sql: `INSERT INTO jira_assigned_issues (issue_key, summary, status, project_key, updated, fetched_at, assigned)
             VALUES ${values}
             ON CONFLICT(issue_key) DO UPDATE SET
               summary = excluded.summary,
               status = excluded.status,
               project_key = excluded.project_key,
               updated = excluded.updated,
               fetched_at = excluded.fetched_at,
               assigned = 1`,
      params,
    });
  }
  if (complete) {
    if (issues.length === 0) {
      statements.push({ sql: "UPDATE jira_assigned_issues SET assigned = 0" });
    } else {
      const notIn = issues.map(() => "?").join(", ");
      statements.push({
        sql: `UPDATE jira_assigned_issues SET assigned = 0
              WHERE issue_key NOT IN (${notIn})`,
        params: issues.map((i) => i.key),
      });
    }
  }
  statements.push({
    sql: `DELETE FROM jira_assigned_issues
          WHERE issue_key NOT IN (
            SELECT issue_key FROM jira_assigned_issues
            ORDER BY fetched_at DESC, updated DESC, issue_key
            LIMIT ?)`,
    params: [ASSIGNED_CACHE_MAX_ROWS],
  });
  return statements;
}

/**
 * The one writer SQL for the `jira_issues` identity cache (ticket 02
 * bound): upsert the checked key, then evict rows whose `fetched_at` is
 * older than the cutoff — in the same atomic batch (no migration).
 */
export function identityCacheStatements(
  key: string,
  summary: string,
  status: string,
  fetchedAt: string,
  evictBefore: string,
): BatchStatement[] {
  return [
    {
      sql: `INSERT INTO jira_issues (issue_key, summary, status, fetched_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(issue_key) DO UPDATE SET
              summary = excluded.summary,
              status = excluded.status,
              fetched_at = excluded.fetched_at`,
      params: [key, summary, status, fetchedAt],
    },
    {
      sql: "DELETE FROM jira_issues WHERE fetched_at < ?",
      params: [evictBefore],
    },
  ];
}

/** The TTL cutoff in the exact ISO format the stored `fetched_at` uses,
 *  so the string comparison in SQL is chronological. */
function identityEvictCutoff(now: number = Date.now()): string {
  return new Date(now - IDENTITY_CACHE_TTL_DAYS * 86_400_000).toISOString();
}
/** The worklog body the sync dialog sends (design §3). */
export interface WorklogInput {
  /** Jira ISO shape, device local timezone: YYYY-MM-DDTHH:mm:ss.SSS±zzzz. */
  started: string;
  /** Entry duration, already in seconds (the domain unit). */
  timeSpentSeconds: number;
  /** Prefilled from the entry description. */
  comment: string;
}
/** What the worklog POST returns (design §3): both are stored on the entry. */
export interface WorklogResult {
  worklogId: string;
  issueId: string;
}

/**
 * Jira worklogs are stored in whole minutes: a sub-minute duration is
 * rejected by the API (a generic "Unexpected response from Jira"). Floor it
 * to one minute — the smallest Jira can represent — so a very short entry
 * still syncs instead of failing.
 */
export const MIN_WORKLOG_SECONDS = 60;

/** Floor a worklog duration to Jira's whole-minute minimum (design §6). */
export function floorWorklogSeconds(timeSpentSeconds: number): number {
  return Math.max(MIN_WORKLOG_SECONDS, timeSpentSeconds);
}

/** What `jira_pat_status` may reveal: state and at most the last four chars. */
export interface PatStatus {
  connected: boolean;
  last4: string | null;
}

/**
 * The rejection for an unconfigured instance. Rust `normalize_base` rejects an
 * empty base with the same kind + message before any request, so the module
 * short-circuits with an identical error: no command fires, and the UI keeps
 * showing the message it showed before.
 */
class NoInstanceError extends Error implements JiraError {
  readonly kind: JiraErrorKind = "badBase";

  constructor() {
    super("Base URL must start with https://");
  }
}

/**
 * Machine-readable failure kinds, mapped in Rust (design §4.4). This array is
 * the only spelling of the kinds in TS — the type derives from it, and
 * jira-error-taxonomy.spec.ts pins it against the Rust enum:
 * 401 → invalidPat, 403 → forbidden, 404/issue → issueNotFound,
 * 404/worklog → worklogNotFound (ticket 04), connect/TLS → network, plus
 * the local checks (badBase, noPat, keychain) and everything else (server).
 */
export const JIRA_ERROR_KINDS = [
  "badBase",
  "noPat",
  "keychain",
  "invalidPat",
  "forbidden",
  "issueNotFound",
  "worklogNotFound",
  "network",
  "sessionExpired",
  "server",
] as const;

export type JiraErrorKind = (typeof JIRA_ERROR_KINDS)[number];

/** Rejection payload of the Jira commands: static message, no token data. */
export interface JiraError {
  kind: JiraErrorKind;
  message: string;
}

/** True when an invoke rejection carries the structured Jira error shape. */
export function isJiraError(err: unknown): err is JiraError {
  return (
    typeof err === "object" &&
    err !== null &&
    JIRA_ERROR_KINDS.includes((err as JiraError).kind)
  );
}

/** Displayable text for a rejected Jira load: the token-free message for a
 *  structured `JiraError`, otherwise the raw rejection text (a stale backend
 *  binary rejects with a plain string like "Command jira_search_issues not
 *  found" — that must stay visible instead of "Unknown error"). */
export function describeJiraLoadError(err: unknown): string {
  if (isJiraError(err)) return err.message;
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message !== "") return message;
    try {
      return JSON.stringify(err);
    } catch {
      // Circular structures can't be stringified; fall back to their tag, e.g. "[object Object]"
      return Object.prototype.toString.call(err);
    }
  }
  return String(err);
}

@Injectable({ providedIn: "root" })
export class JiraService {
  private readonly exec = inject(EXECUTOR);
  private readonly settings = inject(SettingsService);

  /**
   * The Jira persistence gate (ticket 02): the active Jira mode is the
   * mandatory precondition for every read/write of the Jira storage
   * (`jira_issues` as well as `jira_assigned_issues`). Mode off ⇒ the
   * tables stay untouched — data remains, nothing is cleared.
   */
  private async persistenceEnabled(): Promise<boolean> {
    return (await this.settings.get("jiraMode")) === "1";
  }

  /**
   * The instance root every Jira command targets: the persisted `jiraBase`
   * setting, read here because the module owns Jira knowledge — callers pass
   * the key/payload only. Read from the settings table (not the `AppSettings`
   * signal) to keep this data-layer module free of the feature-layer view and
   * to share one source of truth with the persistence gate above; Rust
   * `normalize_base` owns trimming and validation.
   */
  private async instanceBase(): Promise<string> {
    const base = (await this.settings.get("jiraBase")) ?? "";
    if (base.trim() === "") throw new NoInstanceError();
    return base;
  }
  /** Connection state of the keychain PAT; never the token itself. */
  patStatus(): Promise<PatStatus> {
    return invoke<PatStatus>("jira_pat_status");
  }

  savePat(pat: string): Promise<void> {
    return invoke("jira_save_pat", { pat });
  }

  deletePat(): Promise<void> {
    return invoke("jira_delete_pat");
  }

  /**
   * GET /myself against the configured instance. The PAT is read from the
   * Keychain in Rust — a stored PAT is a precondition (see connect()).
   */
  async testConnection(): Promise<JiraUser> {
    return invoke<JiraUser>("jira_test_connection", {
      base: await this.instanceBase(),
    });
  }

  /**
   * GET /search for the issues assigned to the connected user, newest
   * updated first. Fresh on every call (no backend cache). `maxResults`
   * is clamped to 100 in Rust — the server's per-page cap. An empty
   * result resolves to a zero page (`total: 0`, `issues: []`).
   */
  async searchIssues(startAt: number, maxResults: number): Promise<SearchPage> {
    return invoke<SearchPage>("jira_search_issues", {
      base: await this.instanceBase(),
      startAt,
      maxResults,
    });
  }

  /**
   * Cache read of the assigned snapshot: the issues currently flagged
   * `assigned = 1`, most recent `updated` first, top `limit` (default 5 —
   * the header head-list). Gated on the active Jira mode (persistence
   * gate): mode off ⇒ [] without touching the table (the data stays put
   * for the next mode-on).
   */
  async loadAssignedIssues(limit = 5): Promise<AssignedIssue[]> {
    if (!(await this.persistenceEnabled())) return [];
    const rows = await this.exec.select<{
      issue_key: string;
      summary: string;
      status: string;
      project_key: string | null;
      updated: string | null;
      fetched_at: string;
    }>(
      "SELECT issue_key, summary, status, project_key, updated, fetched_at FROM jira_assigned_issues WHERE assigned = 1 ORDER BY updated DESC LIMIT ?",
      [limit],
    );
    return rows.map((r) => ({
      issueKey: r.issue_key,
      summary: r.summary,
      status: r.status,
      projectKey: r.project_key,
      updated: r.updated,
      fetchedAt: r.fetched_at,
    }));
  }

  /**
   * The one fetch+persist path — the "more…" dialog load and the header
   * refresh share it (one writer for the table and the dialog): fetches
   * every page of the assigned search (100 per page, the server's cap),
   * upserts the seen keys with `assigned = 1`, and — only when the fetch
   * covered the whole result (fetched >= total) — clears `assigned = 0`
   * for the keys that fell out; a partial fetch never touches absent keys
   * (no eviction). Resolves with the freshly fetched issues (the live
   * fields for the dialog); a failed fetch rejects, leaving the cache
   * untouched.
   */
  async refreshAssignedIssues(): Promise<SearchIssue[]> {
    if (!(await this.persistenceEnabled())) return [];
    const issues: SearchIssue[] = [];
    let total: number;
    let startAt = 0;
    for (;;) {
      const page = await this.searchIssues(startAt, 100);
      total = page.total;
      issues.push(...page.issues);
      if (page.issues.length === 0 || issues.length >= total) break;
      startAt = issues.length;
    }
    await this.persistAssignedSnapshot(issues, issues.length >= total);
    return issues;
  }

  /**
   * Stale-while-revalidate over the assigned snapshot (the Jira key field
   * focus): `stale` resolves with the cached head-list (assigned = 1,
   * updated DESC, top 5) — display it immediately; `revalidate` runs the
   * full fetch in parallel (bind the subtle busy signal to it) and
   * resolves with the freshly fetched issues. On failure the cache stays
   * put and `revalidate` rejects, so the UI can show its error state.
   */
  swrAssignedIssues(): {
    stale: Promise<AssignedIssue[]>;
    revalidate: Promise<SearchIssue[]>;
  } {
    return {
      stale: this.loadAssignedIssues(),
      revalidate: this.refreshAssignedIssues(),
    };
  }

  /** The shared writer: one atomic statement batch (see
   *  assignedSnapshotStatements for the flag semantics). */
  private async persistAssignedSnapshot(
    issues: SearchIssue[],
    complete: boolean,
  ): Promise<void> {
    await this.exec.transaction(
      assignedSnapshotStatements(issues, complete, new Date().toISOString()),
    );
  }

  /**
   * GET /issue/{key} — 200 = accessible (sub-tasks included). Used by the
   * sync dialog to show the resolved summary/status before sending.
   */
  async validateIssue(key: string): Promise<IssueSummary> {
    return invoke<IssueSummary>("jira_validate_issue", {
      base: await this.instanceBase(),
      key,
    });
  }
  /**
   * The on-blur key identity check (ticket 05): resolve the key and report
   * what it is (summary + status). Silently returns `null` when there is
   * nothing to show — an empty/invalid key, or no PAT connected — so the
   * field is never nagged. A 404 (issue not found or no access) maps to
   * `notfound`; any other failure to `error`.
   */
  async issueValidation(key: string): Promise<JiraKeyValidation | null> {
    const k = normalizeJiraKey(key);
    if (!k) return null;
    const status = await this.patStatus();
    if (!status.connected) return null;
    try {
      const issue = await this.validateIssue(k);
      // Persist the identity for instant display (dialog open, new run from
      // an existing entry) — best effort: a failed write must not break the
      // check itself. Gated on the active Jira mode (persistence gate).
      if (await this.persistenceEnabled()) {
        this.exec
          .transaction(
            identityCacheStatements(
              k,
              issue.summary ?? "",
              issue.status ?? "",
              new Date().toISOString(),
              identityEvictCutoff(),
            ),
          )
          .catch(() => undefined);
      }
      return {
        state: "ok",
        summary: issue.summary ?? "",
        status: issue.status ?? "",
      };
    } catch (err) {
      if (isJiraError(err) && err.kind === "issueNotFound") {
        return { state: "notfound" };
      }
      return { state: "error" };
    }
  }
  /**
   * The persisted identity from a previous blur check (or `null`): lets a
   * dialog show the ticket's summary + status immediately, before any Jira
   * round-trip. Never writes. Gated on the active Jira mode (persistence
   * gate): mode off ⇒ null without touching the table.
   */
  async cachedIssue(key: string): Promise<JiraKeyValidation | null> {
    const k = normalizeJiraKey(key);
    if (!k) return null;
    if (!(await this.persistenceEnabled())) return null;
    const rows = await this.exec.select<{ summary: string; status: string }>(
      "SELECT summary, status FROM jira_issues WHERE issue_key = ?",
      [k],
    );
    const row = rows[0];
    return row
      ? { state: "ok", summary: row.summary, status: row.status }
      : null;
  }
  /**
   * POST /issue/{key}/worklog — the manual sync (ticket 03). Returns the
   * worklog + issue ids Jira assigns; the caller stores them on the entry.
   */
  async addWorklog(key: string, worklog: WorklogInput): Promise<WorklogResult> {
    return invoke<WorklogResult>("jira_add_worklog", {
      base: await this.instanceBase(),
      key,
      started: worklog.started,
      timeSpentSeconds: floorWorklogSeconds(worklog.timeSpentSeconds),
      comment: worklog.comment,
    });
  }

  /**
   * PUT /issue/{key}/worklog/{id} — the re-sync after an entry edit
   * (ticket 04). Resolves on success; a 404 (worklog deleted out-of-band)
   * rejects with the structured worklogNotFound error.
   */
  async updateWorklog(
    key: string,
    worklogId: string,
    worklog: WorklogInput,
  ): Promise<void> {
    return invoke("jira_update_worklog", {
      base: await this.instanceBase(),
      key,
      worklogId,
      started: worklog.started,
      timeSpentSeconds: floorWorklogSeconds(worklog.timeSpentSeconds),
      comment: worklog.comment,
    });
  }

  /**
   * DELETE /issue/{key}/worklog/{id} — the un-sync (ticket 04). Success is
   * a 204 without body; the caller clears the entry's sync state.
   */
  async deleteWorklog(key: string, worklogId: string): Promise<void> {
    return invoke("jira_delete_worklog", {
      base: await this.instanceBase(),
      key,
      worklogId,
    });
  }

  /**
   * The connected user's avatar as a data URL. The bytes are fetched in
   * Rust with the Bearer PAT — a webview <img> cannot carry the header, so
   * the instance answers its session-less request with a placeholder image
   * (HTTP 200). `null` = no avatar on the profile → initial-letter circle.
   */
  async getAvatar(): Promise<string | null> {
    return invoke<string | null>("jira_get_avatar", {
      base: await this.instanceBase(),
    });
  }

  /**
   * Test the connection with the given PAT and persist it only if it works:
   * the PAT is stored first (the test command reads it from the Keychain in
   * Rust), and removed again immediately when the test fails — a wrong
   * token never sticks. Resolves with the /myself user summary.
   */
  async connect(pat: string): Promise<JiraUser> {
    await this.savePat(pat);
    try {
      return await this.testConnection();
    } catch (err) {
      // Best effort: the wrong token must not stick; a failed cleanup is
      // surfaced by the rethrown test error, not by a keychain message.
      this.deletePat().catch(() => undefined);
      throw err;
    }
  }

  /** Remove the PAT from the Keychain (revocation itself happens in Jira). */
  disconnect(): Promise<void> {
    return this.deletePat();
  }
}

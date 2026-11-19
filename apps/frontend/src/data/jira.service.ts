import { Injectable, inject } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { EXECUTOR } from "./executor";
import { normalizeJiraKey } from "./jira-key";

/**
 * Jira REST connection (Phase 1). All HTTP runs in the Rust backend — the
 * PAT never touches the frontend, SQLite, logs, or crash reports. The
 * frontend only ever sees the user summary and structured errors.
 *
 * The instance serves API v2 only (`/rest/api/3` is empty there); the base
 * URL is the Jira root (e.g. https://jira.example.com) and the
 * backend appends /rest/api/2/...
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
 * Machine-readable failure kinds, mapped in Rust (design §4.4):
 * 401 → invalidPat, 403 → forbidden, 404/issue → issueNotFound,
 * 404/worklog → worklogNotFound (ticket 04), connect/TLS → network, plus
 * the local checks (badBase, noPat, keychain) and everything else (server).
 */
export type JiraErrorKind =
  | "badBase"
  | "noPat"
  | "keychain"
  | "invalidPat"
  | "forbidden"
  | "issueNotFound"
  | "worklogNotFound"
  | "network"
  | "server";

/** Rejection payload of the Jira commands: static message, no token data. */
export interface JiraError {
  kind: JiraErrorKind;
  message: string;
}

const JIRA_ERROR_KINDS: readonly JiraErrorKind[] = [
  "badBase",
  "noPat",
  "keychain",
  "invalidPat",
  "forbidden",
  "issueNotFound",
  "worklogNotFound",
  "network",
  "server",
];

/** True when an invoke rejection carries the structured Jira error shape. */
export function isJiraError(err: unknown): err is JiraError {
  return (
    typeof err === "object" &&
    err !== null &&
    JIRA_ERROR_KINDS.includes((err as JiraError).kind)
  );
}

@Injectable({ providedIn: "root" })
export class JiraService {
  private readonly exec = inject(EXECUTOR);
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
   * GET /myself against the given base. The PAT is read from the Keychain
   * in Rust — a stored PAT is a precondition (see connect()).
   */
  testConnection(base: string): Promise<JiraUser> {
    return invoke<JiraUser>("jira_test_connection", { base });
  }

  /**
   * GET /search for the issues assigned to the connected user, newest
   * updated first. Fresh on every call (no backend cache). `maxResults`
   * is clamped to 100 in Rust — the server's per-page cap. An empty
   * result resolves to a zero page (`total: 0`, `issues: []`).
   */
  searchIssues(
    base: string,
    startAt: number,
    maxResults: number,
  ): Promise<SearchPage> {
    return invoke<SearchPage>("jira_search_issues", { base, startAt, maxResults });
  }

  /**
   * GET /issue/{key} — 200 = accessible (sub-tasks included). Used by the
   * sync dialog to show the resolved summary/status before sending.
   */
  validateIssue(base: string, key: string): Promise<IssueSummary> {
    return invoke<IssueSummary>("jira_validate_issue", { base, key });
  }
  /**
   * The on-blur key identity check (ticket 05): resolve the key and report
   * what it is (summary + status). Silently returns `null` when there is
   * nothing to show — an empty/invalid key, or no PAT connected — so the
   * field is never nagged. A 404 (issue not found or no access) maps to
   * `notfound`; any other failure to `error`.
   */
  async issueValidation(
    base: string,
    key: string,
  ): Promise<JiraKeyValidation | null> {
    const k = normalizeJiraKey(key);
    if (!k) return null;
    const status = await this.patStatus();
    if (!status.connected) return null;
    try {
      const issue = await this.validateIssue(base, k);
      // Persist the identity for instant display (dialog open, new run from
      // an existing entry) — best effort: a failed write must not break the
      // check itself.
      this.exec
        .execute(
          `INSERT INTO jira_issues (issue_key, summary, status, fetched_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(issue_key) DO UPDATE SET
             summary = excluded.summary,
             status = excluded.status,
             fetched_at = excluded.fetched_at`,
          [
            k,
            issue.summary ?? "",
            issue.status ?? "",
            new Date().toISOString(),
          ],
        )
        .catch(() => undefined);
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
   * round-trip. Never writes.
   */
  async cachedIssue(key: string): Promise<JiraKeyValidation | null> {
    const k = normalizeJiraKey(key);
    if (!k) return null;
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
  addWorklog(
    base: string,
    key: string,
    worklog: WorklogInput,
  ): Promise<WorklogResult> {
    return invoke<WorklogResult>("jira_add_worklog", {
      base,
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
  updateWorklog(
    base: string,
    key: string,
    worklogId: string,
    worklog: WorklogInput,
  ): Promise<void> {
    return invoke("jira_update_worklog", {
      base,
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
  deleteWorklog(base: string, key: string, worklogId: string): Promise<void> {
    return invoke("jira_delete_worklog", { base, key, worklogId });
  }

  /**
   * The connected user's avatar as a data URL. The bytes are fetched in
   * Rust with the Bearer PAT — a webview <img> cannot carry the header, so
   * the instance answers its session-less request with a placeholder image
   * (HTTP 200). `null` = no avatar on the profile → initial-letter circle.
   */
  getAvatar(base: string): Promise<string | null> {
    return invoke<string | null>("jira_get_avatar", { base });
  }

  /**
   * Test the connection with the given PAT and persist it only if it works:
   * the PAT is stored first (the test command reads it from the Keychain in
   * Rust), and removed again immediately when the test fails — a wrong
   * token never sticks. Resolves with the /myself user summary.
   */
  async connect(base: string, pat: string): Promise<JiraUser> {
    await this.savePat(pat);
    try {
      return await this.testConnection(base);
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

import { Injectable, inject } from "@angular/core";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { firstValueFrom } from "rxjs";
import {
  EntryGroup,
  TimeEntry,
  groupRepresentative,
  jiraSyncRecord,
  jiraSynced,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { normalizeJiraKey } from "../../../data/jira-key";
import { JiraService, isJiraError } from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { durationHms, toJiraStarted, toLocalIso } from "../../core/time";
import { reportFailure } from "../../shared/errors";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import {
  JiraRelogDialog,
  type JiraRelogAction,
  type JiraRelogResult,
} from "./jira-relog-dialog.component";
import {
  JiraSyncDialog,
  type JiraSyncResult,
} from "./jira-sync-dialog.component";

/**
 * Manual Jira worklog sync (tickets 03/04). One-way: the entry's duration
 * becomes a Jira worklog; the local entry is never modified by Jira.
 *
 * This service owns the whole flow the feature splits across call sites:
 *  - the entry point (`openJiraSync`): used by the row context menu and the
 *    edit dialog. An unsynced entry opens the send dialog (ticket 03); a
 *    synced entry opens the re-log dialog (ticket 04). A failed guard shows
 *    a snackbar whose action deep-links into the Jira settings pane.
 *  - the send itself (`send`): POSTs the worklog, stores the returned ids +
 *    snapshot key, refreshes the store, and toasts the outcome.
 *  - the re-log flow (`openRelog`): update (PUT the stored worklog) or
 *    remove (DELETE it, clear the sync state); a 404 — the worklog was
 *    deleted out-of-band — reopens the dialog in recovery mode.
 */
@Injectable({ providedIn: "root" })
export class JiraSyncService {
  private readonly settings = inject(AppSettings);
  private readonly jira = inject(JiraService);
  private readonly entries = inject(EntriesService);
  private readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  /** Guard: Jira mode is on AND a PAT is connected in the keychain. */
  async canSync(): Promise<boolean> {
    if (!this.settings.jiraMode()) return false;
    const status = await this.jira.patStatus();
    return status.connected;
  }

  /**
   * Entry point for the row menu and the edit dialog (tickets 03/04):
   * "Log to Jira" for an unsynced entry, "Re-log to Jira" for a synced one.
   * Guarded — a failed guard deep-links into the Jira settings pane.
   */
  async openJiraSync(entry: TimeEntry): Promise<void> {
    if (jiraSynced(entry)) {
      await this.openRelog(entry);
    } else {
      await this.openSync(entry);
    }
  }

  /**
   * Entry point for a multi-entry group (ticket 03/04 group): "Log to Jira"
   * or "Re-log to Jira" for the whole group as a single worklog.
   * The group's entries are represented by a synthetic entry (total duration,
   * earliest start). Sync state is written to ALL entries of the group.
   */
  async openJiraSyncGroup(group: EntryGroup): Promise<void> {
    const rep = groupRepresentative(group);
    const ids = group.entries.map((e) => e.id);
    if (jiraSynced(rep)) {
      await this.openRelogGroup(group, rep, ids);
    } else {
      await this.openSyncGroup(group, rep, ids);
    }
  }

  private async openSyncGroup(
    group: EntryGroup,
    rep: TimeEntry,
    ids: number[],
  ): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    const ref = this.dialog.open(JiraSyncDialog, {
      context: { entry: rep },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraSyncResult | undefined;
    if (!result) return;
    try {
      await this.sendGroup(group, rep, ids, result);
    } catch (err) {
      this.mapFailure(err);
    }
  }

  private async openRelogGroup(
    group: EntryGroup,
    rep: TimeEntry,
    ids: number[],
  ): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    let recovery = false;
    for (;;) {
      const ref = this.dialog.open(JiraRelogDialog, {
        context: { entry: rep, recovery },
      });
      const result = (await firstValueFrom(ref.closed$)) as
        JiraRelogResult | undefined;
      if (!result) return;
      try {
        await this.performRelogGroup(group, rep, ids, result.action);
        await this.store.refresh();
        this.relogToast(rep, result.action);
        return;
      } catch (err) {
        if (isJiraError(err) && err.kind === "worklogNotFound") {
          recovery = true;
          continue;
        }
        this.mapFailure(err);
        return;
      }
    }
  }

  private async sendGroup(
    group: EntryGroup,
    rep: TimeEntry,
    ids: number[],
    opts: { issueKey: string; comment: string },
  ): Promise<void> {
    const key = normalizeJiraKey(opts.issueKey);
    if (!key) throw new Error("A valid Jira issue key is required");
    const base = this.settings.jiraBase();
    const result = await this.jira.addWorklog(base, key, {
      started: toJiraStarted(new Date(rep.startedAt)),
      timeSpentSeconds: group.totalSeconds,
      comment: opts.comment,
    });
    await this.entries.markGroupSynced(ids, {
      issueKey: key,
      worklogId: result.worklogId,
      issueId: result.issueId,
      syncedAt: toLocalIso(new Date()),
    });
    await this.store.refresh();
    toast.success(`Logged ${durationHms(group.totalSeconds)} to ${key}`);
  }

  private async performRelogGroup(
    group: EntryGroup,
    rep: TimeEntry,
    ids: number[],
    action: JiraRelogAction,
  ): Promise<void> {
    const sync = jiraSyncRecord(rep);
    if (sync === null)
      throw new Error("Group has no complete Jira sync record");
    const issueKey = sync.issueKey;
    const worklogId = sync.worklogId;
    const base = this.settings.jiraBase();
    const body = {
      started: toJiraStarted(new Date(rep.startedAt)),
      timeSpentSeconds: group.totalSeconds,
      comment: rep.description,
    };
    switch (action) {
      case "update":
        await this.jira.updateWorklog(base, issueKey, worklogId, body);
        await this.entries.markGroupSynced(ids, {
          issueKey,
          worklogId,
          issueId: sync.issueId,
          syncedAt: toLocalIso(new Date()),
        });
        break;
      case "recreate":
        await this.sendGroup(group, rep, ids, {
          issueKey,
          comment: rep.description,
        });
        break;
      case "remove":
        await this.jira.deleteWorklog(base, issueKey, worklogId);
        await this.entries.clearGroupSync(ids);
        break;
      case "clear-local":
        await this.entries.clearGroupSync(ids);
        break;
    }
  }

  /**
   * Entry point for the "Log to Jira" action. Guarded (Jira mode on + PAT
   * connected) — a failed guard deep-links into the Jira settings pane. On
   * success it opens the sync dialog and, if the user presses Send, performs
   * the worklog POST and maps the outcome to a snackbar.
   */
  async openSync(entry: TimeEntry): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    const ref = this.dialog.open(JiraSyncDialog, {
      context: { entry },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraSyncResult | undefined;
    if (!result) return; // cancelled
    try {
      await this.send(entry, result);
    } catch (err) {
      this.mapFailure(err);
    }
  }

  /**
   * Entry point for "Re-log to Jira" (ticket 04) — a synced entry. Guarded
   * like openSync. Opens the re-log dialog; on action it performs the PUT
   * (update) / DELETE (remove) and the local sync-state write. A 404 on the
   * stored worklog — deleted out-of-band — reopens the dialog in recovery
   * mode, offering clearing the local sync state or re-creating the worklog
   * as new (POST).
   */
  async openRelog(entry: TimeEntry): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    let recovery = false;
    for (;;) {
      const ref = this.dialog.open(JiraRelogDialog, {
        context: { entry, recovery },
      });
      const result = (await firstValueFrom(ref.closed$)) as
        JiraRelogResult | undefined;
      if (!result) return; // cancelled / closed
      try {
        await this.performRelog(entry, result.action);
        await this.store.refresh();
        this.relogToast(entry, result.action);
        return;
      } catch (err) {
        if (isJiraError(err) && err.kind === "worklogNotFound") {
          recovery = true; // the remote worklog is gone — offer recovery
          continue;
        }
        this.mapFailure(err);
        return;
      }
    }
  }

  /**
   * Perform one re-log action. `entry` is synced here, so its snapshot
   * columns are non-null. `recreate` reuses the create send (POST +
   * markSynced) with the snapshot issue key.
   */
  private async performRelog(
    entry: TimeEntry,
    action: JiraRelogAction,
  ): Promise<void> {
    const sync = jiraSyncRecord(entry);
    if (sync === null)
      throw new Error("Entry has no complete Jira sync record");
    const issueKey = sync.issueKey;
    const worklogId = sync.worklogId;
    const base = this.settings.jiraBase();
    const body = {
      started: toJiraStarted(new Date(entry.startedAt)),
      timeSpentSeconds: entry.duration,
      comment: entry.description,
    };
    switch (action) {
      case "update":
        await this.jira.updateWorklog(base, issueKey, worklogId, body);
        await this.entries.markSynced(entry.id, {
          issueKey,
          worklogId,
          issueId: sync.issueId,
          syncedAt: toLocalIso(new Date()),
        });
        break;
      case "recreate":
        // The remote worklog is gone (404): log the entry again as a fresh
        // worklog on the snapshot issue, replacing the stored ids.
        await this.createWorklog(entry, issueKey, entry.description);
        break;
      case "remove":
        await this.jira.deleteWorklog(base, issueKey, worklogId);
        await this.entries.clearSync(entry.id);
        break;
      case "clear-local":
        // No remote call: forget the sync locally, keep the Jira key.
        await this.entries.clearSync(entry.id);
        break;
    }
  }

  /**
   * Perform the sync: POST the worklog, store the returned ids + snapshot key,
   * refresh the store, and toast success. Throws on failure — the caller maps
   * the error kind to a snackbar (see {@link mapFailure}).
   */
  async send(
    entry: TimeEntry,
    opts: { issueKey: string; comment: string },
  ): Promise<void> {
    const key = normalizeJiraKey(opts.issueKey);
    if (!key) throw new Error("A valid Jira issue key is required");
    await this.createWorklog(entry, key, opts.comment);
    await this.store.refresh();
    toast.success(`Logged ${durationHms(entry.duration)} to ${key}`);
  }

  /**
   * The create half of the sync (ticket 03, and re-create in the ticket 04
   * recovery): POST the worklog and store the returned ids + snapshot key.
   */
  private async createWorklog(
    entry: TimeEntry,
    issueKey: string,
    comment: string,
  ): Promise<void> {
    const base = this.settings.jiraBase();
    const result = await this.jira.addWorklog(base, issueKey, {
      started: toJiraStarted(new Date(entry.startedAt)),
      timeSpentSeconds: entry.duration,
      comment,
    });
    await this.entries.markSynced(entry.id, {
      issueKey,
      worklogId: result.worklogId,
      issueId: result.issueId,
      syncedAt: toLocalIso(new Date()),
    });
  }

  /**
   * Error mapping per the design (§4.4): issue 404 → "Issue not found or no
   * access"; worklog 404 → "Remote worklog no longer exists" (normally
   * intercepted earlier as the recovery trigger); network/TLS → "No
   * connection"; anything else surfaces its message. A failed send leaves the
   * entry unsynced — no state change, no retry machinery.
   */
  private mapFailure(err: unknown): void {
    if (isJiraError(err)) {
      if (err.kind === "issueNotFound") {
        toast.error("Issue not found or no access");
      } else if (err.kind === "worklogNotFound") {
        toast.error("Remote worklog no longer exists");
      } else if (err.kind === "network") {
        toast.error("No connection");
      } else {
        toast.error(err.message);
      }
    } else {
      reportFailure("Failed to log to Jira", err);
    }
  }

  /** The failed-guard snackbar, shared by the sync and re-log entry points. */
  private guardToast(): void {
    toast.error("Connect Jira to log a worklog", {
      action: {
        label: "Open Jira settings",
        onClick: () => this.openJiraSettings(),
      },
    });
  }

  /** Re-log outcome snackbars (ticket 04). */
  private relogToast(entry: TimeEntry, action: JiraRelogAction): void {
    const key = entry.jiraIssueKey ?? "";
    switch (action) {
      case "update":
        toast.success(`Updated worklog on ${key}`);
        break;
      case "recreate":
        toast.success(`Logged ${durationHms(entry.duration)} to ${key}`);
        break;
      case "remove":
        toast.success(`Removed worklog from ${key}`);
        break;
      case "clear-local":
        toast.success("Cleared local sync state");
        break;
    }
  }

  /** Deep link: open the settings dialog already on the Jira pane. */
  private openJiraSettings(): void {
    this.dialog.open(SettingsDialog, {
      context: { pane: "jira" },
      contentClass: "sm:w-[32.5rem] sm:max-w-[32.5rem]",
    });
  }
}

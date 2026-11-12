import { Injectable, inject } from "@angular/core";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { firstValueFrom } from "rxjs";
import { TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { normalizeJiraKey } from "../../../data/jira-key";
import { JiraService, isJiraError } from "../../../data/jira.service";
import { TimeStore } from "../../../data/time-store";
import { durationHms, toJiraStarted, toLocalIso } from "../../core/time";
import { reportFailure } from "../../shared/errors";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import {
  JiraSyncDialog,
  type JiraSyncResult,
} from "./jira-sync-dialog.component";

/**
 * Manual Jira worklog sync (ticket 03). One-way: the entry's duration becomes
 * a Jira worklog; the local entry is never modified by Jira.
 *
 * This service owns the whole flow the feature splits across call sites:
 *  - the guard + entry point (`openSync`): used by the row context menu and
 *    the edit dialog. A failed guard shows a snackbar whose action deep-links
 *    into the Jira settings pane; on success it opens the sync dialog, awaits
 *    its result, then performs the send.
 *  - the send itself (`send`): POSTs the worklog, stores the returned ids +
 *    snapshot key, refreshes the store, and toasts the outcome.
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
   * Entry point for the "Log to Jira" action. Guarded (Jira mode on + PAT
   * connected) — a failed guard deep-links into the Jira settings pane. On
   * success it opens the sync dialog and, if the user presses Send, performs
   * the worklog POST and maps the outcome to a snackbar.
   */
  async openSync(entry: TimeEntry): Promise<void> {
    if (!(await this.canSync())) {
      toast.error("Connect Jira to log a worklog", {
        action: {
          label: "Open Jira settings",
          onClick: () => this.openJiraSettings(),
        },
      });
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
    const base = this.settings.jiraBase();
    const result = await this.jira.addWorklog(base, key, {
      started: toJiraStarted(new Date(entry.startedAt)),
      timeSpentSeconds: entry.duration,
      comment: opts.comment,
    });
    await this.entries.markSynced(entry.id, {
      issueKey: key,
      worklogId: result.worklogId,
      issueId: result.issueId,
      syncedAt: toLocalIso(new Date()),
    });
    await this.store.refresh();
    toast.success(`Logged ${durationHms(entry.duration)} to ${key}`);
  }

  /**
   * Error mapping per the design (§4.4): issue 404 → "Issue not found or no
   * access"; network/TLS → "No connection"; anything else surfaces its
   * message. A failed send leaves the entry unsynced — no state change, no
   * retry machinery.
   */
  private mapFailure(err: unknown): void {
    if (isJiraError(err)) {
      if (err.kind === "issueNotFound") {
        toast.error("Issue not found or no access");
      } else if (err.kind === "network") {
        toast.error("No connection");
      } else {
        toast.error(err.message);
      }
    } else {
      reportFailure("Failed to log to Jira", err);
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

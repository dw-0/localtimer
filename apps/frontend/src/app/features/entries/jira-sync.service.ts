import { Injectable, inject } from "@angular/core";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { firstValueFrom } from "rxjs";
import {
  DayGroup,
  EntryGroup,
  TimeEntry,
  classifyDayForSync,
  jiraSyncRecord,
  jiraSynced,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { normalizeJiraKey } from "../../../data/jira-key";
import {
  JiraService,
  isJiraError,
  type JiraErrorKind,
} from "../../../data/jira.service";
import { billedSecondsForJira, rateFromSettings } from "../../../data/rounding";
import { emitLocalProtocolEvent } from "../../../data/protocol-log.service";
import { TimeStore } from "../../../data/time-store";
import { durationHms } from "../../core/time";
import { reportFailure } from "../../shared/errors";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import {
  JiraDaySyncDialog,
  type DaySyncResult,
} from "./jira-day-sync-dialog.component";
import {
  JiraDeleteGuardDialog,
  type JiraDeleteGuardResult,
} from "./jira-delete-guard-dialog.component";
import {
  JiraRelogDialog,
  type JiraRelogAction,
  type JiraRelogResult,
} from "./jira-relog-dialog.component";
import {
  JiraSyncDialog,
  type JiraSyncResult,
} from "./jira-sync-dialog.component";
import { LedgerSubject, ledgerSubject } from "./ledger-subject";
import { WorklogUnitService } from "./worklog-unit.service";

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
  private readonly units = inject(WorklogUnitService);

  /** The busy toast reads the run's progress from the module that runs the units. */
  readonly jiraBusy = this.units.jiraBusy;

  /** The seconds Jira receives for a set of entries (one group, or one
   *  entry): the exact total rounded once under the current rate — never the
   *  summed per-entry snapshots, which double-count every member's round-up
   *  — or the exact total when rounding is off. */
  private billedSeconds(entries: TimeEntry[]): number {
    const rate = rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    );
    return billedSecondsForJira(entries, rate);
  }

  /** Guard: Jira mode is on AND a PAT is connected in the keychain. */
  async canSync(): Promise<boolean> {
    if (!this.settings.jiraMode()) return false;
    const status = await this.jira.patStatus();
    return status.connected;
  }

  /**
   * Delete with the orphaned-worklog guard (ticket 05). `ids` is the set of
   * entries being deleted (one or a whole group); `performDelete` is the
   * actual local delete (`remove` / `deleteGroup`). If deleting these entries
   * would strand a Jira worklog — no surviving row left that references it —
   * a dialog offers to remove it as part of the delete; otherwise the delete
   * just runs. Returns whether the local delete happened (cancel / a failed
   * remove → `false`).
   *
   * "Remove & delete" resolves a 404 (the worklog was deleted out-of-band) as
   * clean, but any non-404 failure aborts the local delete: the worklog is
   * never left orphaned-and-unremoved when the user asked to remove it.
   */
  async guardedDelete(
    ids: number[],
    performDelete: () => Promise<void>,
  ): Promise<boolean> {
    const orphans = await this.entries.orphanedWorklogIds(ids);
    if (orphans.length === 0) {
      try {
        await performDelete();
      } catch (err) {
        reportFailure("Delete failed", err);
        return false;
      }
      return true;
    }
    const status = await this.jira.patStatus();
    const keys = [...new Set(orphans.map((o) => o.issueKey))].filter(
      (k) => k !== "",
    );
    const ref = this.dialog.open(JiraDeleteGuardDialog, {
      context: { count: orphans.length, connected: status.connected, keys },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraDeleteGuardResult | null | undefined;
    if (result === null || result === undefined) return false; // cancel
    if (result.action === "keep") {
      try {
        await performDelete();
      } catch (err) {
        reportFailure("Delete failed", err);
        return false;
      }
      return true;
    }
    // "remove": delete each stranded worklog, then the local delete.
    let removed = 0;
    const run = this.units.run(orphans.length);
    for (const o of orphans) {
      try {
        await run.unit(o.issueKey, "delete", () =>
          this.jira.deleteWorklog(o.issueKey, o.worklogId),
        );
        removed += 1;
      } catch (err) {
        if (isJiraError(err) && err.kind === "worklogNotFound") {
          removed += 1; // already gone: the remote is clean
          continue;
        }
        run.abort(); // the remaining units never run
        this.mapFailure(err);
        if (removed > 0) {
          toast.error(
            `${removed} removed, ${orphans.length - removed} still in Jira`,
          );
        }
        return false; // non-404: abort the local delete
      }
    }
    try {
      await performDelete();
    } catch (err) {
      reportFailure("Delete failed", err);
      return false;
    }
    toast.success(
      removed > 1
        ? `Removed ${removed} worklogs and deleted`
        : "Removed worklog and deleted",
    );
    return true;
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
   * or "Re-log to Jira" for the whole group as a single worklog. The dialog
   * follows the group's sync state — a group with a member missing its sync
   * record is unsynced and gets a fresh worklog. Sync state is written to ALL
   * entries of the group.
   */
  async openJiraSyncGroup(group: EntryGroup): Promise<void> {
    const subject = ledgerSubject(group);
    if (subject.syncState !== "unsynced") {
      await this.openRelogGroup(subject);
    } else {
      await this.openSyncGroup(subject);
    }
  }
  /**
   * "Sync day with Jira" (the day-header ticket icon). Guard, then one
   * dialog instance runs the whole session: preview → sending (progress
   * from {@link jiraBusy}) → results, with re-send rounds inside the same
   * dialog. The dialog drives the rounds via {@link syncDayUnits} (sync) and
   * {@link removeDayUnits} (remove); this method only awaits the dialog
   * closing. Best-effort (D6): a failed unit leaves its entries untouched, the
   * run continues.
   */
  async openJiraSyncDay(day: DayGroup): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    // One dialog instance runs the whole session (preview → sending →
    // results, re-send rounds included) and drives the rounds via
    // syncDayUnits / removeDayUnits; the service only awaits the dialog
    // closing.
    const ref = this.dialog.open(JiraDaySyncDialog, {
      context: { day, classification: classifyDayForSync(day) },
    });
    await firstValueFrom(ref.closed$);
  }

  /**
   * The day's sync round: for each group, creates a new worklog (unsynced)
   * or updates the existing one (synced/out-of-date) in a single pass — the
   * worklog unit owns the call, the 404 recovery and the sync-state write. A
   * failure records the mapped error and the run continues. Returns results in
   * units order. Called by the dialog — public on purpose.
   */
  async syncDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.units.run(groups.length);
    for (const group of groups) {
      const subject = ledgerSubject(group);
      const rep = subject.representative;
      const sync = jiraSyncRecord(rep);
      const base = {
        key: sync
          ? sync.issueKey
          : (normalizeJiraKey(group.entries[0].jiraKey) ?? ""),
        startedAt: rep.startedAt,
        billedSeconds: this.billedSeconds(subject.entries),
        comment: rep.description,
        ids: subject.ids,
        scope: "group" as const,
      };
      try {
        await this.units.perform(
          run,
          sync
            ? { ...base, action: "update", sync }
            : { ...base, action: "create" },
        );
        results.push({ group, ok: true });
      } catch (err) {
        results.push({
          group,
          ok: false,
          error: this.describeDayLogError(err),
        });
      }
    }
    // The DB is updated but the in-memory store still holds the old sync
    // state: refresh so the entry list reflects the sync.
    await this.store.refresh();
    // Protocol log (ticket 08): one sync.run per day round, counters in the
    // detail (the UI language is English). No entryId — a round covers
    // several groups.
    if (results.length > 0) {
      const ok = results.filter((r) => r.ok).length;
      const failed = results.length - ok;
      const parts: string[] = [];
      if (ok > 0) parts.push(`${ok} logged`);
      if (failed > 0) parts.push(`${failed} failed`);
      emitLocalProtocolEvent("sync.run", { detail: parts.join(", ") });
    }
    return results;
  }

  /**
   * The day's remove round: one worklog delete per group via the stored sync
   * record. A failure records the mapped error and the run continues. Returns
   * results in units order for the dialog's results phase. Called by the
   * dialog — public on purpose.
   */
  async removeDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.units.run(groups.length);
    for (const group of groups) {
      const subject = ledgerSubject(group);
      const rep = subject.representative;
      const sync = jiraSyncRecord(rep);
      if (sync === null) {
        results.push({
          group,
          ok: false,
          error: { kind: "server", message: "No sync record" },
        });
        continue;
      }
      try {
        await this.units.perform(run, {
          key: sync.issueKey,
          action: "delete",
          startedAt: rep.startedAt,
          billedSeconds: this.billedSeconds(subject.entries),
          comment: rep.description,
          ids: subject.ids,
          scope: "group",
          sync,
          // A worklog deleted out-of-band is already removed.
          goneIsClean: true,
        });
        results.push({ group, ok: true });
      } catch (err) {
        results.push({
          group,
          ok: false,
          error: this.describeDayLogError(err),
        });
      }
    }
    // The DB is updated but the in-memory store still holds the old sync
    // state: refresh so the entry list reflects the removal.
    await this.store.refresh();
    return results;
  }
  /** Map a send rejection to the dialog's error shape (fallback: server). */
  private describeDayLogError(err: unknown): {
    kind: JiraErrorKind;
    message: string;
  } {
    if (isJiraError(err)) return { kind: err.kind, message: err.message };
    return {
      kind: "server",
      message: err instanceof Error ? err.message : String(err),
    };
  }

  private async openSyncGroup(subject: LedgerSubject): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    const ref = this.dialog.open(JiraSyncDialog, {
      context: {
        entry: subject.representative,
        billedSeconds: this.billedSeconds(subject.entries),
      },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraSyncResult | undefined;
    if (!result) return;
    try {
      await this.sendGroup(subject, result);
      emitLocalProtocolEvent("sync.run", {
        key: normalizeJiraKey(result.issueKey),
        detail: "1 logged",
      });
    } catch (err) {
      emitLocalProtocolEvent("sync.run", {
        key: normalizeJiraKey(result.issueKey),
        detail: "1 failed",
      });
      this.mapFailure(err);
    }
  }

  private async openRelogGroup(subject: LedgerSubject): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    let recovery = false;
    for (;;) {
      const ref = this.dialog.open(JiraRelogDialog, {
        context: {
          entry: subject.representative,
          recovery,
          billedSeconds: this.billedSeconds(subject.entries),
        },
      });
      const result = (await firstValueFrom(ref.closed$)) as
        JiraRelogResult | undefined;
      if (!result) return;
      try {
        await this.performRelogGroup(subject, result.action);
        await this.store.refresh();
        this.relogToast(subject.representative, result.action);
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
    subject: LedgerSubject,
    opts: { issueKey: string; comment: string },
  ): Promise<void> {
    const key = normalizeJiraKey(opts.issueKey);
    if (!key) throw new Error("A valid Jira issue key is required");
    await this.units.perform(this.units.run(1), {
      key,
      action: "create",
      startedAt: subject.representative.startedAt,
      billedSeconds: this.billedSeconds(subject.entries),
      comment: opts.comment,
      ids: subject.ids,
      scope: "group",
    });
    await this.store.refresh();
    toast.success(
      `Logged ${durationHms(this.billedSeconds(subject.entries))} to ${key}`,
    );
  }

  private async performRelogGroup(
    subject: LedgerSubject,
    action: JiraRelogAction,
  ): Promise<void> {
    const rep = subject.representative;
    const sync = jiraSyncRecord(rep);
    if (sync === null)
      throw new Error("Group has no complete Jira sync record");
    const base = {
      key: sync.issueKey,
      startedAt: rep.startedAt,
      billedSeconds: this.billedSeconds(subject.entries),
      comment: rep.description,
      ids: subject.ids,
      scope: "group" as const,
    };
    switch (action) {
      case "update":
        await this.units.perform(this.units.run(1), {
          ...base,
          action: "update",
          sync,
        });
        break;
      case "recreate":
        await this.sendGroup(subject, {
          issueKey: sync.issueKey,
          comment: rep.description,
        });
        break;
      case "remove":
        await this.units.perform(this.units.run(1), {
          ...base,
          action: "delete",
          sync,
        });
        break;
      case "clear-local":
        await this.units.clearLocal(subject.ids, "group");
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
      context: { entry, billedSeconds: this.billedSeconds([entry]) },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraSyncResult | undefined;
    if (!result) return; // cancelled
    try {
      await this.send(entry, result);
      emitLocalProtocolEvent("sync.run", {
        key: normalizeJiraKey(result.issueKey),
        entryId: entry.id,
        detail: "1 logged",
      });
    } catch (err) {
      emitLocalProtocolEvent("sync.run", {
        key: normalizeJiraKey(result.issueKey),
        entryId: entry.id,
        detail: "1 failed",
      });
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
        context: {
          entry,
          recovery,
          billedSeconds: this.billedSeconds([entry]),
        },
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
    const base = {
      key: sync.issueKey,
      startedAt: entry.startedAt,
      billedSeconds: this.billedSeconds([entry]),
      comment: entry.description,
      ids: [entry.id],
      scope: "entry" as const,
    };
    switch (action) {
      case "update":
        await this.units.perform(this.units.run(1), {
          ...base,
          action: "update",
          sync,
        });
        break;
      case "recreate":
        // The remote worklog is gone (404): log the entry again as a fresh
        // worklog on the snapshot issue, replacing the stored ids.
        await this.createWorklog(entry, sync.issueKey, entry.description);
        break;
      case "remove":
        await this.units.perform(this.units.run(1), {
          ...base,
          action: "delete",
          sync,
        });
        break;
      case "clear-local":
        // No remote call: forget the sync locally, keep the Jira key.
        await this.units.clearLocal(base.ids, "entry");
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
    toast.success(
      `Logged ${durationHms(this.billedSeconds([entry]))} to ${key}`,
    );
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
    await this.units.perform(this.units.run(1), {
      key: issueKey,
      action: "create",
      startedAt: entry.startedAt,
      billedSeconds: this.billedSeconds([entry]),
      comment,
      ids: [entry.id],
      scope: "entry",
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
        toast.success(
          `Logged ${durationHms(this.billedSeconds([entry]))} to ${key}`,
        );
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
    });
  }
}

import { Injectable, inject, signal } from "@angular/core";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { firstValueFrom } from "rxjs";
import {
  DayGroup,
  EntryGroup,
  TimeEntry,
  classifyDayForSync,
  groupRepresentative,
  groupSyncState,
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
import { TimeStore } from "../../../data/time-store";

/**
 * The billable total for a group (ticket 03): the sum of each entry's billed
 * snapshot, falling back to the exact duration when an entry has no billed
 * value (rounding off, or a pre-rounding entry). This is what Jira receives
 * as timeSpentSeconds — the precise duration is never sent.
 */
function groupBilledTotal(group: EntryGroup): number {
  return group.entries.reduce(
    (sum, e) => sum + (e.billed ?? e.duration),
    0,
  );
}
import { durationHms, toJiraStarted, toLocalIso } from "../../core/time";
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

/** The kind of Jira API call of the unit currently in flight. */
export type JiraBusyAction = "create" | "update" | "delete";

/** Live progress of the in-flight Jira API run (drives the busy toast). */
export interface JiraBusyState {
  /** True while at least one Jira API unit is in flight. */
  running: boolean;
  /** Units completed in the current run. */
  done: number;
  /** API units in the current run. */
  total: number;
  /** The unit currently in flight, or null between units. */
  issueKey: string | null;
  /** The in-flight unit's call kind, or null between units. */
  action: JiraBusyAction | null;
}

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

  /**
   * The in-flight Jira API run's progress: a run is one user action
   * (send, group send, day log, re-log, orphan delete) made of one or more
   * API units. `beginRun(total)` returns a tracker whose `unit()` wraps a
   * single API call — start/end balance is guaranteed by structure, so a
   * call site can't forget to end the run (only to call `abort()` on an
   * early exit). The busy toast reads this.
   */
  readonly jiraBusy = signal<JiraBusyState>({
    running: false,
    done: 0,
    total: 0,
    issueKey: null,
    action: null,
  });
  private busy = {
    done: 0,
    total: 0,
    key: null as string | null,
    action: null as JiraBusyAction | null,
  };

  private beginRun(total: number): {
    unit: <T>(
      key: string,
      action: JiraBusyAction,
      fn: () => Promise<T>,
    ) => Promise<T>;
    abort: () => void;
  } {
    const idle = { done: 0, total: 0, key: null, action: null };
    this.busy = { ...idle, total };
    this.pushBusy();
    return {
      unit: async <T>(
        key: string,
        action: JiraBusyAction,
        fn: () => Promise<T>,
      ): Promise<T> => {
        this.busy.key = key;
        this.busy.action = action;
        this.pushBusy();
        try {
          return await fn();
        } finally {
          this.busy.done += 1;
          if (this.busy.done >= this.busy.total) this.busy = { ...idle };
          else {
            this.busy.key = null;
            this.busy.action = null;
          }
          this.pushBusy();
        }
      },
      // Early exit: the remaining units never run, so end the run now.
      abort: () => {
        this.busy = { ...idle };
        this.pushBusy();
      },
    };
  }

  private pushBusy(): void {
    this.jiraBusy.set({
      running: this.busy.total > 0,
      done: this.busy.done,
      total: this.busy.total,
      issueKey: this.busy.key,
      action: this.busy.action,
    });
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
    const base = this.settings.jiraBase();
    let removed = 0;
    const run = this.beginRun(orphans.length);
    for (const o of orphans) {
      try {
        await run.unit(o.issueKey, "delete", () =>
          this.jira.deleteWorklog(base, o.issueKey, o.worklogId),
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
    const rep = groupRepresentative(group);
    const ids = group.entries.map((e) => e.id);
    if (groupSyncState(group) !== "unsynced") {
      await this.openRelogGroup(group, rep, ids);
    } else {
      await this.openSyncGroup(group, rep, ids);
    }
  }
  /**
   * "Sync day with Jira" (the day-header ticket icon). Guard, then one
   * dialog instance runs the whole session: preview → sending (progress
   * from {@link jiraBusy}) → results, with re-send rounds inside the same
   * dialog. The dialog drives the rounds via {@link sendDayUnits} (log),
   * {@link relogDayUnits} (re-log) and {@link removeDayUnits} (remove); this
   * method only awaits the dialog closing. Best-effort (D6): a failed unit
   * leaves its entries untouched, the run continues.
   */
  async openJiraSyncDay(day: DayGroup): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    // One dialog instance runs the whole session (preview → sending →
    // results, re-send rounds included) and drives the rounds via
    // sendDayUnits / relogDayUnits / removeDayUnits; the service only awaits
    // the dialog closing.
    const ref = this.dialog.open(JiraDaySyncDialog, {
      context: { day, classification: classifyDayForSync(day) },
    });
    await firstValueFrom(ref.closed$);
  }

  /**
   * Sequential send loop over a day's units (log / create): one worklog per
   * group via {@link sendUnit}; a failure records the mapped error and the
   * run continues. Returns results in units order for the dialog's results
   * phase. Called by the dialog — public on purpose.
   */
  async sendDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.beginRun(groups.length);
    for (const group of groups) {
      const key = normalizeJiraKey(group.entries[0].jiraKey) ?? "";
      try {
        await run.unit(key, "create", () =>
          this.sendUnit(group, key, group.description),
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
    return results;
  }

  /**
   * Sequential re-log loop over a day's units (update): one worklog update
   * per group via the stored sync record; a 404 (worklog deleted out-of-band)
   * re-creates the worklog as new. A failure records the mapped error and the
   * run continues. Returns results in units order for the dialog's results
   * phase. Called by the dialog — public on purpose.
   */
  async relogDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.beginRun(groups.length);
    for (const group of groups) {
      const rep = groupRepresentative(group);
      const sync = jiraSyncRecord(rep);
      if (sync === null) {
        results.push({
          group,
          ok: false,
          error: { kind: "server", message: "No sync record" },
        });
        continue;
      }
      const key = sync.issueKey;
      try {
        await run.unit(key, "update", async () => {
          const base = this.settings.jiraBase();
          const body = {
            started: toJiraStarted(new Date(rep.startedAt)),
            timeSpentSeconds: groupBilledTotal(group),
            comment: rep.description,
          };
          try {
            await this.jira.updateWorklog(base, key, sync.worklogId, body);
          } catch (err) {
            if (isJiraError(err) && err.kind === "worklogNotFound") {
              // The remote worklog is gone: re-create it as new.
              await this.sendUnit(group, key, rep.description);
              return;
            }
            throw err;
          }
          await this.entries.markGroupSynced(
            group.entries.map((e) => e.id),
            {
              issueKey: key,
              worklogId: sync.worklogId,
              issueId: sync.issueId,
              syncedAt: toLocalIso(new Date()),
            },
          );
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
    // state: refresh so the entry list reflects the update.
    await this.store.refresh();
    return results;
  }

  /**
   * Combined sync loop: for each group, creates a new worklog (unsynced)
   * or updates the existing one (synced/out-of-date) in a single pass.
   * A 404 on update re-creates the worklog as new. A failure records the
   * mapped error and the run continues. Returns results in units order.
   * Called by the dialog — public on purpose.
   */
  async syncDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.beginRun(groups.length);
    for (const group of groups) {
      const rep = groupRepresentative(group);
      const sync = jiraSyncRecord(rep);
      const key = sync
        ? sync.issueKey
        : normalizeJiraKey(group.entries[0].jiraKey) ?? "";
      try {
        await run.unit(key, sync ? "update" : "create", async () => {
          if (sync) {
            const base = this.settings.jiraBase();
            const body = {
              started: toJiraStarted(new Date(rep.startedAt)),
              timeSpentSeconds: groupBilledTotal(group),
              comment: rep.description,
            };
            try {
              await this.jira.updateWorklog(base, key, sync.worklogId, body);
            } catch (err) {
              if (isJiraError(err) && err.kind === "worklogNotFound") {
                await this.sendUnit(group, key, rep.description);
                return;
              }
              throw err;
            }
            await this.entries.markGroupSynced(
              group.entries.map((e) => e.id),
              {
                issueKey: key,
                worklogId: sync.worklogId,
                issueId: sync.issueId,
                syncedAt: toLocalIso(new Date()),
              },
            );
          } else {
            await this.sendUnit(group, key, group.description);
          }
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
    // state: refresh so the entry list reflects the sync. (The create path
    // already refreshes via sendUnit; this covers the update path.)
    await this.store.refresh();
    return results;
  }

  /**
   * Sequential remove loop over a day's units (delete): one worklog delete
   * per group via the stored sync record; a 404 (worklog deleted out-of-band)
   * is treated as already removed. A failure records the mapped error and the
   * run continues. Returns results in units order for the dialog's results
   * phase. Called by the dialog — public on purpose.
   */
  async removeDayUnits(groups: EntryGroup[]): Promise<DaySyncResult[]> {
    const results: DaySyncResult[] = [];
    const run = this.beginRun(groups.length);
    for (const group of groups) {
      const rep = groupRepresentative(group);
      const sync = jiraSyncRecord(rep);
      if (sync === null) {
        results.push({
          group,
          ok: false,
          error: { kind: "server", message: "No sync record" },
        });
        continue;
      }
      const key = sync.issueKey;
      try {
        await run.unit(key, "delete", async () => {
          const base = this.settings.jiraBase();
          try {
            await this.jira.deleteWorklog(base, key, sync.worklogId);
          } catch (err) {
            if (isJiraError(err) && err.kind === "worklogNotFound") {
              // Already gone: the remote is clean.
            } else {
              throw err;
            }
          }
          await this.entries.clearGroupSync(group.entries.map((e) => e.id));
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

  private async openSyncGroup(
    group: EntryGroup,
    rep: TimeEntry,
    _ids: number[],
  ): Promise<void> {
    if (!(await this.canSync())) {
      this.guardToast();
      return;
    }
    const ref = this.dialog.open(JiraSyncDialog, {
      context: { entry: rep, billedSeconds: groupBilledTotal(group) },
    });
    const result = (await firstValueFrom(ref.closed$)) as
      JiraSyncResult | undefined;
    if (!result) return;
    try {
      await this.sendGroup(group, result);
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
        context: { entry: rep, recovery, billedSeconds: groupBilledTotal(group) },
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
    opts: { issueKey: string; comment: string },
  ): Promise<void> {
    const key = normalizeJiraKey(opts.issueKey);
    if (!key) throw new Error("A valid Jira issue key is required");
    await this.beginRun(1).unit(key, "create", () =>
      this.sendUnit(group, key, opts.comment),
    );
    toast.success(`Logged ${durationHms(groupBilledTotal(group))} to ${key}`);
  }

  /**
   * The per-unit send (jira-day-log ticket 01): exactly what `sendGroup`
   * does minus its success toast. `started` = the group's earliest entry
   * (via `groupRepresentative`), `timeSpentSeconds` = the group's billed
   * total, and sync state is written to ALL of the group's entry ids.
   * Throws on failure — no toast here, so a caller can attribute errors per
   * unit.
   */
  private async sendUnit(
    group: EntryGroup,
    key: string,
    comment: string,
  ): Promise<void> {
    const normalized = normalizeJiraKey(key);
    if (!normalized) throw new Error("A valid Jira issue key is required");
    const rep = groupRepresentative(group);
    const ids = group.entries.map((e) => e.id);
    const base = this.settings.jiraBase();
    const result = await this.jira.addWorklog(base, normalized, {
      started: toJiraStarted(new Date(rep.startedAt)),
      timeSpentSeconds: groupBilledTotal(group),
      comment,
    });
    await this.entries.markGroupSynced(ids, {
      issueKey: normalized,
      worklogId: result.worklogId,
      issueId: result.issueId,
      syncedAt: toLocalIso(new Date()),
    });
    await this.store.refresh();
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
      timeSpentSeconds: groupBilledTotal(group),
      comment: rep.description,
    };
    switch (action) {
      case "update":
        await this.beginRun(1).unit(issueKey, "update", async () => {
          await this.jira.updateWorklog(base, issueKey, worklogId, body);
          await this.entries.markGroupSynced(ids, {
            issueKey,
            worklogId,
            issueId: sync.issueId,
            syncedAt: toLocalIso(new Date()),
          });
        });
        break;
      case "recreate":
        await this.sendGroup(group, {
          issueKey,
          comment: rep.description,
        });
        break;
      case "remove":
        await this.beginRun(1).unit(issueKey, "delete", async () => {
          await this.jira.deleteWorklog(base, issueKey, worklogId);
          await this.entries.clearGroupSync(ids);
        });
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
      context: { entry, billedSeconds: entry.billed ?? entry.duration },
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
        context: { entry, recovery, billedSeconds: entry.billed ?? entry.duration },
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
      timeSpentSeconds: entry.billed ?? entry.duration,
      comment: entry.description,
    };
    switch (action) {
      case "update":
        await this.beginRun(1).unit(issueKey, "update", async () => {
          await this.jira.updateWorklog(base, issueKey, worklogId, body);
          await this.entries.markSynced(entry.id, {
            issueKey,
            worklogId,
            issueId: sync.issueId,
            syncedAt: toLocalIso(new Date()),
          });
        });
        break;
      case "recreate":
        // The remote worklog is gone (404): log the entry again as a fresh
        // worklog on the snapshot issue, replacing the stored ids.
        await this.createWorklog(entry, issueKey, entry.description);
        break;
      case "remove":
        await this.beginRun(1).unit(issueKey, "delete", async () => {
          await this.jira.deleteWorklog(base, issueKey, worklogId);
          await this.entries.clearSync(entry.id);
        });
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
    toast.success(
      `Logged ${durationHms(entry.billed ?? entry.duration)} to ${key}`,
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
    const base = this.settings.jiraBase();
    await this.beginRun(1).unit(issueKey, "create", async () => {
      const result = await this.jira.addWorklog(base, issueKey, {
        started: toJiraStarted(new Date(entry.startedAt)),
        timeSpentSeconds: entry.billed ?? entry.duration,
        comment,
      });
      await this.entries.markSynced(entry.id, {
        issueKey,
        worklogId: result.worklogId,
        issueId: result.issueId,
        syncedAt: toLocalIso(new Date()),
      });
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
          `Logged ${durationHms(entry.billed ?? entry.duration)} to ${key}`,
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
      contentClass: "sm:w-[32.5rem] sm:max-w-[32.5rem]",
    });
  }
}

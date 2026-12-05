import { Injectable, inject, signal } from "@angular/core";
import { JiraSync } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import {
  JiraService,
  isJiraError,
  type WorklogInput,
} from "../../../data/jira.service";
import { toJiraStarted, toLocalIso } from "../../core/time";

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

/** One user action's run: N worklog units, driven unit by unit. */
export interface WorklogRun {
  unit: <T>(
    key: string,
    action: JiraBusyAction,
    fn: () => Promise<T>,
  ) => Promise<T>;
  /** Early exit: the remaining units never run, so end the run now. */
  abort: () => void;
}

/** What a worklog action needs, whatever it does. */
export interface WorklogUnitInput {
  /** Resolved Jira issue key. */
  key: string;
  /** The representative entry's start, in local ISO. */
  startedAt: string;
  /** The worklog's billed seconds. */
  billedSeconds: number;
  comment: string;
  /** The entry ids the sync-state write goes to. */
  ids: number[];
  /**
   * Which sync-state write: `"entry"` writes the one entry's columns,
   * `"group"` writes every member's (a group is one worklog). The entry/group
   * union is unified in a later step — until then this is the plain value that
   * says which pair to call.
   */
  scope: "entry" | "group";
  /**
   * `delete` only: a 404 means the worklog is already gone. The day's remove
   * round reports that as success; a re-log has to see the 404 to offer the
   * recovery dialog.
   */
  goneIsClean?: boolean;
}

/** A unit that talks to Jira; the local-only forget is {@link WorklogUnitService.clearLocal}. */
export type WorklogUnit = WorklogUnitInput &
  (
    | { action: "create"; sync?: null }
    | { action: "update" | "delete"; sync: JiraSync }
  );

/**
 * The worklog-unit protocol: one place that owns what "one worklog goes to
 * Jira" means, so every flow states the intent (create / update / delete /
 * clear-local) instead of re-deriving the sequence.
 *
 * The sequence, per unit: the API call (POST / PUT / DELETE), the recovery
 * when the PUT meets a worklog deleted out-of-band (re-create it as new), and
 * the sync-state write that follows. It runs inside the caller's {@link
 * WorklogRun}, so a single-entry send and a whole day's loop share the same
 * progress accounting.
 *
 * The store refresh is NOT part of it: callers decide whether the run is over
 * (a re-log refreshes once after its action, a day round once after its loop).
 */
@Injectable({ providedIn: "root" })
export class WorklogUnitService {
  private readonly jira = inject(JiraService);
  private readonly entries = inject(EntriesService);

  /**
   * The in-flight Jira API run's progress: a run is one user action
   * (send, group send, day log, re-log, orphan delete) made of one or more
   * API units. `run(total)` returns a tracker whose `unit()` wraps a single
   * API call — start/end balance is guaranteed by structure, so a call site
   * can't forget to end the run (only to call `abort()` on an early exit).
   * The busy toast reads this.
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

  run(total: number): WorklogRun {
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

  /**
   * Perform one worklog unit inside the caller's run. Throws on failure —
   * callers own the cue (a mapped error, a recovery dialog).
   */
  async perform(run: WorklogRun, unit: WorklogUnit): Promise<void> {
    await run.unit(unit.key, unit.action, async () => {
      // Inside the unit: a rejected unit still has to close its slot in the run.
      if (unit.key === "")
        throw new Error("A valid Jira issue key is required");
      switch (unit.action) {
        case "create":
          await this.post(unit);
          break;
        case "update": {
          const sync = unit.sync;
          try {
            await this.jira.updateWorklog(
              unit.key,
              sync.worklogId,
              this.body(unit),
            );
          } catch (err) {
            if (isJiraError(err) && err.kind === "worklogNotFound") {
              // The remote worklog is gone: re-create it as new, inside this
              // unit — it already counts as one unit of the run.
              await this.post(unit);
              return;
            }
            throw err;
          }
          await this.writeSync(unit.ids, unit.scope, {
            issueKey: unit.key,
            worklogId: sync.worklogId,
            issueId: sync.issueId,
            syncedAt: toLocalIso(new Date()),
          });
          break;
        }
        case "delete": {
          const sync = unit.sync;
          try {
            await this.jira.deleteWorklog(unit.key, sync.worklogId);
          } catch (err) {
            if (!unit.goneIsClean) throw err;
            if (!(isJiraError(err) && err.kind === "worklogNotFound"))
              throw err;
            // Already gone: the remote is clean.
          }
          await this.writeSync(unit.ids, unit.scope, null);
          break;
        }
      }
    });
  }

  /** Forget the local sync state, keeping the Jira key. No remote call, so
   *  nothing to report as progress. */
  async clearLocal(ids: number[], scope: "entry" | "group"): Promise<void> {
    await this.writeSync(ids, scope, null);
  }

  private body(unit: WorklogUnitInput): WorklogInput {
    return {
      started: toJiraStarted(new Date(unit.startedAt)),
      timeSpentSeconds: unit.billedSeconds,
      comment: unit.comment,
    };
  }

  private async post(unit: WorklogUnit): Promise<void> {
    const result = await this.jira.addWorklog(unit.key, this.body(unit));
    await this.writeSync(unit.ids, unit.scope, {
      issueKey: unit.key,
      worklogId: result.worklogId,
      issueId: result.issueId,
      syncedAt: toLocalIso(new Date()),
    });
  }

  private async writeSync(
    ids: number[],
    scope: "entry" | "group",
    sync: JiraSync | null,
  ): Promise<void> {
    if (sync === null) {
      if (scope === "entry") await this.entries.clearSync(ids[0]);
      else await this.entries.clearGroupSync(ids);
      return;
    }
    if (scope === "entry") await this.entries.markSynced(ids[0], sync);
    else await this.entries.markGroupSynced(ids, sync);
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
}

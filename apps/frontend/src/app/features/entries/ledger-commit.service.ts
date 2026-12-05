import { Injectable, inject } from "@angular/core";
import { TimeEntry } from "../../../data/domain";
import {
  EntriesService,
  EntryPatch,
  patchStalesWorklog,
} from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import { JiraSyncService } from "./jira-sync.service";

/** The fields a group edit may patch — all of them are group identity. */
export type GroupPatch = Omit<EntryPatch, "startedAt" | "duration">;

/**
 * The Ledger commit protocol: one place that owns what "the user committed an
 * edit to the ledger" means, so a call site states the intent (`edit`,
 * `editGroup`, `add`, `remove`) instead of re-deriving the sequence.
 *
 * The four steps, in order, per operation:
 *  1. the write (`EntriesService`) — SQL, the billed re-stamp, the single-entry
 *     invalidation and the updated_at stamp all live there, behind its
 *     invariants;
 *  2. group-sync invalidation for the group path, which the write cannot do
 *     (it never sees the group's identity as a whole) — only for a patch Jira
 *     receives, since project and tags never reach the worklog;
 *  3. for a delete, the Jira orphan guard (`JiraSyncService.guardedDelete`);
 *  4. `TimeStore.refresh()`, so the committed state is what the UI renders.
 *
 * Steps 2-4 are skipped when the write throws: a failed commit must leave the
 * store showing the state the user actually has. Errors are NOT swallowed here
 * — callers own the user-visible cue (toast, dialog staying open) and cancel
 * semantics.
 */
@Injectable({ providedIn: "root" })
export class LedgerCommitService {
  private readonly entries = inject(EntriesService);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly store = inject(TimeStore);

  /** A new entry (timer flows, the add-mode dialog, duplication). */
  async add(
    input: Parameters<EntriesService["create"]>[0],
  ): Promise<TimeEntry> {
    const entry = await this.entries.create(input);
    await this.store.refresh();
    return entry;
  }

  /** Edit one entry: the write re-stamps the billed snapshot and stamps the
   *  entry's old and new group out of date itself. */
  async edit(id: number, patch: EntryPatch): Promise<void> {
    await this.entries.update(id, patch);
    await this.store.refresh();
  }

  /** Edit every entry of a group. The write cannot invalidate group sync
   *  (it patches members one by one and never evaluates the group identity as
   *  a whole), so the protocol stamps the group's synced worklog(s) here — but
   *  only when Jira receives the change: the worklog is about logged time. */
  async editGroup(ids: number[], patch: GroupPatch): Promise<void> {
    await this.entries.updateGroup(ids, patch);
    if (patchStalesWorklog(patch)) {
      await this.entries.invalidateSyncedGroup(ids);
    }
    await this.store.refresh();
  }

  /** Delete one entry or a whole group, behind the Jira orphan guard.
   *  Resolves false when the user cancelled or the delete failed (no
   *  refresh: nothing was committed). */
  async remove(ids: number[]): Promise<boolean> {
    const ok = await this.jiraSync.guardedDelete(ids, () =>
      ids.length === 1
        ? // remove() also stamps the group this entry left out of date;
          // deleteGroup() is the multi-row batch (one transaction).
          this.entries.remove(ids[0])
        : this.entries.deleteGroup(ids),
    );
    if (ok) await this.store.refresh();
    return ok;
  }
}

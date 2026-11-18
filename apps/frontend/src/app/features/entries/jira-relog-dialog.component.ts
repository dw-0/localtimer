import { Component, inject } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { TimeEntry, jiraOutOfDate, jiraSynced } from "../../../data/domain";
import { durationHms } from "../../core/time";

/** What the opener passes: a synced entry (the guard already ran). */
export interface JiraRelogContext {
  entry: TimeEntry;
  /**
   * Set after a 404 on the stored worklog: the remote worklog was deleted
   * out-of-band, so the dialog offers recovery (clear the local sync state,
   * or re-create the worklog as new) instead of update / remove.
   */
  recovery?: boolean;
}

/**
 * What the dialog returns on an action (null on Cancel / Close). The dialog
 * is pure — the caller (JiraSyncService) performs the PUT/DELETE/POST and
 * the local sync-state writes.
 */
export type JiraRelogAction = "update" | "remove" | "recreate" | "clear-local";

export interface JiraRelogResult {
  action: JiraRelogAction;
}

/**
 * The re-log dialog (ticket 04). For an already-synced entry: the stored
 * worklog is on the snapshot issue, and the entry either matches it or was
 * edited after the last sync ("out of date").
 *  - Update (default): PUT the stored worklog with the entry's current values.
 *  - Remove from Jira: DELETE the worklog and clear the local sync state.
 * After a 404 (worklog deleted out-of-band) it reopens in recovery mode:
 *  - Clear local sync state: forget the sync locally, keep the Jira key.
 *  - Re-create as new worklog: POST a fresh worklog on the snapshot issue.
 */
@Component({
  selector: "app-jira-relog-dialog",
  host: { class: "min-w-0" },
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
  ],
  templateUrl: "./jira-relog-dialog.component.html",
})
export class JiraRelogDialog {
  private readonly ref = inject(BrnDialogRef<JiraRelogResult | null>);

  readonly ctx = injectBrnDialogContext<JiraRelogContext>();
  readonly entry = this.ctx.entry;
  readonly recovery = this.ctx.recovery === true;

  /** Snapshot of the issue the stored worklog was logged on. */
  readonly issueKey = this.entry.jiraIssueKey ?? "";
  readonly durationLabel = durationHms(this.entry.duration);
  /** The stored sync timestamp rendered in the device local time. */
  readonly syncedAtLabel =
    this.entry.jiraSyncedAt !== null
      ? new Date(this.entry.jiraSyncedAt).toLocaleString()
      : "";
  /**
   * Edited after the last sync (ticket 04) — Update pushes the current
   * values; a removed worklog re-creates from them too.
   */
  readonly outOfDate = jiraSynced(this.entry) && jiraOutOfDate(this.entry);

  onAction(action: JiraRelogAction): void {
    this.ref.close({ action });
  }

  onClose(): void {
    this.ref.close(null);
  }
}

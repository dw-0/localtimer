import { Component, inject } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";

/** What the opener passes (see JiraSyncService.guardedDelete). */
export interface JiraDeleteGuardContext {
  /** Number of entries in the delete set. */
  count: number;
  /** A PAT is connected: the worklog(s) can be removed from Jira. */
  connected: boolean;
  /** Distinct (non-empty) Jira keys that own the worklogs being orphaned. */
  keys: string[];
}

/** What the dialog closes with: remove (and delete) or keep (delete only). */
export interface JiraDeleteGuardResult {
  action: "remove" | "keep";
}

/**
 * The delete guard (ticket 05). Offered when a delete would orphan Jira
 * worklog(s) — the last local copy of a worklog is being removed.
 *
 *  - Remove & delete (default, only when a PAT is connected): DELETE the
 *    worklog(s) from Jira, then delete the local entries.
 *  - Keep & delete: delete only the local entries, the worklog(s) stay in Jira.
 *  - Cancel (footer button and the ✕).
 */
@Component({
  selector: "app-jira-delete-guard-dialog",
  host: { class: "min-w-0" },
  imports: [HlmButton, HlmDialogFooter, HlmDialogHeader, HlmDialogTitle],
  templateUrl: "./jira-delete-guard-dialog.component.html",
})
export class JiraDeleteGuardDialog {
  private readonly dialogRef = inject(
    BrnDialogRef<JiraDeleteGuardResult | null>,
  );
  private readonly context = injectBrnDialogContext<JiraDeleteGuardContext>();

  readonly count = this.context.count;
  readonly connected = this.context.connected;
  readonly keysLabel = this.context.keys.join(" and ");

  onRemove(): void {
    this.dialogRef.close({ action: "remove" });
  }

  onKeep(): void {
    this.dialogRef.close({ action: "keep" });
  }

  onCancel(): void {
    this.dialogRef.close(null);
  }
}

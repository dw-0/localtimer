import { Component, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideInfo } from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmLabel } from "@spartan-ng/helm/label";
import { TimeEntry } from "../../../data/domain";
import { normalizeJiraKey } from "../../../data/jira-key";
import {
  JiraService,
  isJiraError,
  type IssueSummary,
} from "../../../data/jira.service";
import { durationHm, durationHms } from "../../core/time";
import { AppSettings } from "../settings/app-settings";

/** What the opener passes: the entry to log (the guard already ran). */
export interface JiraSyncContext {
  entry: TimeEntry;
  /**
   * The exact seconds sent to Jira as timeSpentSeconds: the entry's billed
   * snapshot (single entry) or the group's billed total. Equals the raw
   * duration when rounding is off.
   */
  billedSeconds: number;
}

/**
 * What the dialog returns on Send (null on Cancel). The dialog is a pure form
 * — it collects the (possibly edited) issue + comment and hands them back; the
 * caller (JiraSyncService) performs the send and maps the outcome.
 */
export interface JiraSyncResult {
  issueKey: string;
  comment: string;
}

/**
 * The sync dialog (ticket 03). Shows the entry's duration (read-only) and
 * start in local time (read-only), an editable issue field prefilled from
 * `entry.jiraKey` (validated on blur — summary + status shown), and a comment
 * prefilled from the entry description. Returns a {@link JiraSyncResult} on
 * Send.
 */
@Component({
  selector: "app-jira-sync-dialog",
  host: { class: "min-w-0" },
  providers: [provideIcons({ lucideInfo })],
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmLabel,
    NgIcon,
  ],
  templateUrl: "./jira-sync-dialog.component.html",
})
export class JiraSyncDialog {
  private readonly ref = inject(BrnDialogRef<JiraSyncResult | null>);
  private readonly jira = inject(JiraService);
  private readonly settings = inject(AppSettings);

  readonly ctx = injectBrnDialogContext<JiraSyncContext>();
  readonly entry = this.ctx.entry;
  readonly billedSeconds = this.ctx.billedSeconds;

  readonly issue = signal(this.entry.jiraKey ?? "");
  readonly comment = signal(this.entry.description);
  readonly validating = signal(false);
  readonly issueSummary = signal<IssueSummary | null>(null);
  readonly issueError = signal<string | null>(null);

  readonly durationLabel = durationHms(this.entry.duration);
  /** The billed (rounded) value sent to Jira, in billed style (no seconds). */
  readonly billedLabel = durationHm(this.billedSeconds);
  /** True when rounding changed the value — only the rounded value is shown. */
  readonly roundingActive = this.billedSeconds !== this.entry.duration;
  /** The value shown in the Duration field: the rounded value when rounding is active, else the exact duration. */
  readonly displayDuration = this.roundingActive
    ? this.billedLabel
    : this.durationLabel;
  /** The entry's start rendered in the device local time (design §5.1). */
  readonly startLabel = new Date(this.entry.startedAt).toLocaleString();

  /**
   * Validate the (possibly edited) issue on blur; show summary + status. Pure
   * display — the real send re-validates server-side.
   */
  onIssueBlur(): void {
    const key = normalizeJiraKey(this.issue());
    if (!key) {
      this.issueSummary.set(null);
      this.issueError.set("Enter a valid issue key (e.g. TPROJ-6023)");
      return;
    }
    this.validating.set(true);
    this.issueError.set(null);
    const base = this.settings.jiraBase();
    this.jira
      .validateIssue(base, key)
      .then((summary) => {
        this.issueSummary.set(summary);
      })
      .catch((err) => {
        if (isJiraError(err) && err.kind === "issueNotFound") {
          this.issueError.set("Issue not found or no access");
        } else {
          this.issueError.set("Could not validate the issue");
        }
      })
      .finally(() => this.validating.set(false));
  }

  onSend(): void {
    // Guard the form itself: an empty/invalid issue keeps the dialog open and
    // surfaces the inline error, rather than a generic toast from the service.
    if (!normalizeJiraKey(this.issue())) {
      this.onIssueBlur();
      return;
    }
    this.ref.close({ issueKey: this.issue(), comment: this.comment() });
  }

  onCancel(): void {
    this.ref.close(null);
  }
}

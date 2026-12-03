import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideInfo } from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { toast } from "@spartan-ng/brain/sonner";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import {
  type DayGroup,
  type DayLogClassification,
  type EntryGroup,
  type SkippedDayUnit,
} from "../../../data/domain";
import { normalizeJiraKey } from "../../../data/jira-key";
import { type JiraErrorKind } from "../../../data/jira.service";
import { dayLabel, durationHm, durationHms } from "../../core/time";
import { JiraSyncService } from "./jira-sync.service";

/**
 * What the opener passes: one dialog instance runs the whole day-log
 * session — preview → sending → results, re-send rounds included. The
 * dialog drives the rounds via `JiraSyncService.sendDayUnits` and renders
 * their progress from `JiraSyncService.jiraBusy`.
 */
export interface DayLogDialogContext {
  day: DayGroup;
  classification: DayLogClassification;
}

export interface DayLogResult {
  group: EntryGroup;
  ok: boolean;
  error?: { kind: JiraErrorKind; message: string };
}

export type DayLogPhase = "preview" | "sending" | "results";

/**
 * Error-kind → message mapping for the results phase, reusing the kind →
 * message style of JiraSyncService.mapFailure. Pure.
 */
export function dayLogErrorText(err: {
  kind: JiraErrorKind;
  message: string;
}): string {
  switch (err.kind) {
    case "issueNotFound":
      return "Issue not found or no access";
    case "worklogNotFound":
      return "Remote worklog no longer exists";
    case "network":
      return "No connection";
    default:
      return err.message;
  }
}

/**
 * The "log a day to Jira" dialog (jira-day-log design §4.2, updated: the
 * dialog stays open across the run). Preview: checklist of loggable units
 * (checked by default, no per-unit editing, D5) + read-only skipped section
 * with reasons. Sending: the round's units with a live per-row state driven
 * by `jiraBusy` (pending / in flight / done) and a thin progress bar.
 * Results: same rows annotated ✓/✗; failed rows are checkable for a
 * re-send, which starts a new round in the same dialog instance.
 */
@Component({
  selector: "app-jira-day-log-dialog",
  host: { class: "min-w-0" },
  imports: [
    HlmButton,
    HlmCheckbox,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmPopoverImports,
    NgIcon,
  ],
  providers: [provideIcons({ lucideInfo })],
  templateUrl: "./jira-day-log-dialog.component.html",
})
export class JiraDayLogDialog {
  private readonly ref = inject(BrnDialogRef<null>);
  private readonly jiraSync = inject(JiraSyncService);

  /** Live run progress for the sending phase (same signal as the toast). */
  readonly jiraBusy = this.jiraSync.jiraBusy;

  readonly ctx = injectBrnDialogContext<DayLogDialogContext>();

  readonly dayLabel = dayLabel(this.ctx.day.day);
  readonly loggable: EntryGroup[] = this.ctx.classification.loggable;
  readonly skipped: SkippedDayUnit[] = this.ctx.classification.skipped;
  readonly totalUnits = this.loggable.length + this.skipped.length;
  readonly loggableSeconds = this.loggable.reduce(
    (sum, g) => sum + g.totalSeconds,
    0,
  );
  readonly daySeconds = this.ctx.day.totalSeconds;
  /** True when any group's billed total differs from its exact total — only the rounded values are shown. */
  readonly roundingActive = this.ctx.day.groups.some(
    (g) => this.billedTotalOf(g) !== g.totalSeconds,
  );
  /** The billed total of the loggable units (what gets logged). */
  readonly loggableBilledSeconds = this.loggable.reduce(
    (sum, g) => sum + this.billedTotalOf(g),
    0,
  );
  /** The billed total of the whole day. */
  readonly dayBilledSeconds = this.ctx.day.groups.reduce(
    (sum, g) => sum + this.billedTotalOf(g),
    0,
  );
  /** The summary line: rounded values when rounding is active, else exact. */
  readonly summaryLine = `${this.loggable.length} of ${this.totalUnits} units can be logged · ${this.roundingActive ? durationHm(this.loggableBilledSeconds) : durationHms(this.loggableSeconds)} of ${this.roundingActive ? durationHm(this.dayBilledSeconds) : durationHms(this.daySeconds)}`;

  // ---- Session state machine ---------------------------------------------

  readonly phase = signal<DayLogPhase>("preview");
  /** The units of the in-flight round (sending phase). */
  readonly sendingUnits = signal<EntryGroup[]>([]);
  /** The results of the last finished round. */
  readonly results = signal<DayLogResult[]>([]);

  /** Checked-by-default inverted: re-send checkboxes start unchecked. */
  readonly resendChecked = signal<Record<string, boolean>>({});
  readonly failed = computed(() => this.results().filter((r) => !r.ok));
  readonly resendCount = computed(
    () => this.failed().filter((r) => this.resendChecked()[r.group.key]).length,
  );

  // ---- Preview phase state ------------------------------------------------

  readonly checked = signal<Record<string, boolean>>(
    Object.fromEntries(this.loggable.map((g) => [g.key, true])),
  );
  readonly checkedCount = computed(
    () => this.loggable.filter((g) => this.checked()[g.key]).length,
  );

  // ---- Sending progress (mirrors JiraSyncService.jiraBusy) ---------------

  readonly progressPct = computed(() => {
    const b = this.jiraSync.jiraBusy();
    return b.total > 0 ? Math.round((b.done / b.total) * 100) : 0;
  });

  /** Per-row live state: units settle strictly in round order. */
  statusOf(i: number): "pending" | "sending" | "done" {
    const b = this.jiraSync.jiraBusy();
    if (!b.running || i < b.done) return "done";
    const unit = this.sendingUnits()[i];
    return b.issueKey !== null && unit && b.issueKey === this.issueKeyOf(unit)
      ? "sending"
      : "pending";
  }

  // ---- Shared row helpers --------------------------------------------------

  issueKeyOf(group: EntryGroup): string {
    return normalizeJiraKey(group.entries[0].jiraKey) ?? "";
  }

  /** The group's billed total — exactly what Jira receives: the sum of each entry's billed snapshot, falling back to its exact duration when an entry has none. */
  billedTotalOf(group: EntryGroup): number {
    return group.entries.reduce((sum, e) => sum + (e.billed ?? e.duration), 0);
  }

  /** Row duration: the billed total (what gets logged) when rounding changed it, else the exact total. */
  durationOf(group: EntryGroup): string {
    const billed = this.billedTotalOf(group);
    return billed !== group.totalSeconds
      ? durationHm(billed)
      : durationHms(group.totalSeconds);
  }

  errorText(result: DayLogResult): string {
    return result.error ? dayLogErrorText(result.error) : "Failed";
  }

  // ---- Actions --------------------------------------------------------------

  setChecked(groupKey: string, value: boolean): void {
    this.checked.update((c) => ({ ...c, [groupKey]: value }));
  }

  setResendChecked(groupKey: string, value: boolean): void {
    this.resendChecked.update((c) => ({ ...c, [groupKey]: value }));
  }

  onSend(): void {
    void this.startRound(this.loggable.filter((g) => this.checked()[g.key]));
  }

  onResend(): void {
    const units = this.failed()
      .filter((r) => this.resendChecked()[r.group.key])
      .map((r) => r.group);
    this.resendChecked.set({});
    void this.startRound(units);
  }

  onCancel(): void {
    this.ref.close(null);
  }

  onDone(): void {
    this.ref.close(null);
  }

  /**
   * Run one round: sending phase with live progress, then the results
   * phase. One summary toast per round (the per-unit feedback is the
   * results phase itself). `sendDayUnits` is best-effort per unit and
   * never rejects; the finally covers the structural edge only.
   */
  private async startRound(units: EntryGroup[]): Promise<void> {
    this.sendingUnits.set(units);
    this.phase.set("sending");
    try {
      const results = (await this.jiraSync.sendDayUnits(units)) ?? [];
      this.results.set(results);
      const ok = results.filter((r) => r.ok).length;
      if (ok > 0) toast.success(`Logged ${ok} of ${units.length} units`);
    } finally {
      this.phase.set("results");
    }
  }
}

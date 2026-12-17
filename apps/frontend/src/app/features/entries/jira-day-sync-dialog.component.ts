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
  type DaySyncClassification,
  type EntryGroup,
  type GroupSyncState,
  type SkippedDayUnit,
} from "../../../data/domain";
import { normalizeJiraKey } from "../../../data/jira-key";
import { type JiraErrorKind } from "../../../data/jira.service";
import {
  billedSecondsForJira,
  rateFromSettings,
  type RoundingRate,
} from "../../../data/rounding";
import { dayLabel, durationHm, durationHms } from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import { JiraSyncService } from "./jira-sync.service";

/**
 * What the opener passes: one dialog instance runs the whole day-sync
 * session — preview → sending → results, re-send rounds included. The
 * dialog drives the rounds via `JiraSyncService.syncDayUnits` (sync) and
 * `removeDayUnits` (remove), and renders their progress from
 * `JiraSyncService.jiraBusy`.
 */
export interface DaySyncDialogContext {
  day: DayGroup;
  classification: DaySyncClassification;
}

export interface DaySyncResult {
  group: EntryGroup;
  ok: boolean;
  error?: { kind: JiraErrorKind; message: string };
}

export type DaySyncPhase = "preview" | "sending" | "results";

/** The action the dialog is running. */
export type DaySyncAction = "sync" | "remove";

/** The per-action labels for the sending/results phases. */
const ACTION_LABELS: Record<
  DaySyncAction,
  { verb: string; gerund: string; past: string }
> = {
  sync: { verb: "Sync", gerund: "Syncing", past: "synced" },
  remove: { verb: "Remove", gerund: "Removing", past: "removed" },
};

/**
 * Error-kind → message mapping for the results phase, reusing the kind →
 * message style of JiraSyncService.mapFailure. Pure.
 */
export function daySyncErrorText(err: {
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
 * The "sync a day with Jira" dialog (the day-header ticket icon). Preview:
 * checklist of the day's keyed units (checked by default) with a sync-state
 * badge per unit + read-only skipped section. Three action buttons: Log
 * (unsynced units), Re-log (out-of-date units), Remove (synced units).
 * Sending: the round's units with a live per-row state driven by `jiraBusy`
 * and a thin progress bar. Results: same rows annotated ✓/✗; failed rows are
 * checkable for a re-send, which starts a new round in the same dialog
 * instance.
 */
@Component({
  selector: "app-jira-day-sync-dialog",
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
  templateUrl: "./jira-day-sync-dialog.component.html",
})
export class JiraDaySyncDialog {
  private readonly ref = inject(BrnDialogRef<null>);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly settings = inject(AppSettings);

  /** The current rate derived from the settings signals (null when off).
   *  Declared before `roundingActive`, whose initializer reads it. */
  private readonly currentRate = computed<RoundingRate | null>(() =>
    rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    ),
  );

  /** Live run progress for the sending phase (same signal as the toast). */
  readonly jiraBusy = this.jiraSync.jiraBusy;

  readonly ctx = injectBrnDialogContext<DaySyncDialogContext>();

  readonly dayLabel = dayLabel(this.ctx.day.day);
  readonly units = this.ctx.classification.units;
  readonly skipped: SkippedDayUnit[] = this.ctx.classification.skipped;
  readonly totalUnits = this.units.length + this.skipped.length;
  readonly daySeconds = this.ctx.day.totalSeconds;
  /** True when any group's billed total differs from its exact total — only the rounded values are shown. */
  readonly roundingActive = this.ctx.day.groups.some(
    (g) => this.billedTotalOf(g) !== g.totalSeconds,
  );

  // ---- Session state machine ---------------------------------------------

  readonly phase = signal<DaySyncPhase>("preview");
  /** The action of the in-flight round. */
  readonly action = signal<DaySyncAction>("sync");
  /** The units of the in-flight round (sending phase). */
  readonly sendingUnits = signal<EntryGroup[]>([]);
  /** The results of the last finished round. */
  readonly results = signal<DaySyncResult[]>([]);

  /** Checked-by-default inverted: re-send checkboxes start unchecked. */
  readonly resendChecked = signal<Record<string, boolean>>({});
  readonly failed = computed(() => this.results().filter((r) => !r.ok));
  readonly resendCount = computed(
    () => this.failed().filter((r) => this.resendChecked()[r.group.key]).length,
  );

  // ---- Preview phase state ------------------------------------------------

  readonly checked = signal<Record<string, boolean>>(
    Object.fromEntries(this.units.map((u) => [u.group.key, true])),
  );
  readonly checkedCount = computed(
    () => this.units.filter((u) => this.checked()[u.group.key]).length,
  );
  /** True when any checked unit has a sync record (synced or out-of-date). */
  readonly showRemove = computed(() =>
    this.units.some(
      (u) => u.state !== "unsynced" && this.checked()[u.group.key],
    ),
  );
  /** Dynamic action button label based on the checked selection. */
  readonly syncButtonLabel = computed(() => {
    const checkedUnits = this.units.filter((u) => this.checked()[u.group.key]);
    const hasUnsynced = checkedUnits.some((u) => u.state === "unsynced");
    const hasSynced = checkedUnits.some((u) => u.state !== "unsynced");
    if (hasUnsynced && hasSynced) return "Send & Update";
    if (hasSynced) return "Update";
    return "Send";
  });

  /** The summary line: the checked count. */
  readonly summaryLine = computed(() => {
    const count = this.checkedCount();
    return `${count} of ${this.units.length} selected`;
  });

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

  /** The group's billed total — exactly what Jira receives: its exact total
   *  rounded once under the current rate, or the exact total when rounding
   *  is off. */
  billedTotalOf(group: EntryGroup): number {
    return billedSecondsForJira(group.entries, this.currentRate());
  }

  /** Row duration: the billed total (what gets logged) when rounding changed it, else the exact total. */
  durationOf(group: EntryGroup): string {
    const billed = this.billedTotalOf(group);
    return billed !== group.totalSeconds
      ? durationHm(billed)
      : durationHms(group.totalSeconds);
  }

  /** The sync-state label for a unit. */
  stateLabel(state: GroupSyncState): string {
    switch (state) {
      case "unsynced":
        return "unsynced";
      case "out-of-date":
        return "out of date";
      case "synced":
        return "synced";
    }
  }

  /** The sync-state CSS class for a unit. */
  stateClass(state: GroupSyncState): string {
    switch (state) {
      case "unsynced":
        return "bg-muted text-muted-foreground";
      case "out-of-date":
        return "bg-amber-500/10 text-amber-600";
      case "synced":
        return "bg-green-500/10 text-green-600";
    }
  }

  errorText(result: DaySyncResult): string {
    return result.error ? daySyncErrorText(result.error) : "Failed";
  }

  // ---- Action labels -------------------------------------------------------

  readonly actionVerb = computed(() => ACTION_LABELS[this.action()].verb);
  readonly actionGerund = computed(() => ACTION_LABELS[this.action()].gerund);
  readonly actionPast = computed(() => ACTION_LABELS[this.action()].past);

  // ---- Actions --------------------------------------------------------------

  setChecked(groupKey: string, value: boolean): void {
    this.checked.update((c) => ({ ...c, [groupKey]: value }));
  }

  setResendChecked(groupKey: string, value: boolean): void {
    this.resendChecked.update((c) => ({ ...c, [groupKey]: value }));
  }

  onSync(): void {
    const units = this.units
      .filter((u) => this.checked()[u.group.key])
      .map((u) => u.group);
    void this.startRound("sync", units);
  }

  onRemove(): void {
    const units = this.units
      .filter(
        (u) =>
          (u.state === "synced" || u.state === "out-of-date") &&
          this.checked()[u.group.key],
      )
      .map((u) => u.group);
    void this.startRound("remove", units);
  }

  onResend(): void {
    const units = this.failed()
      .filter((r) => this.resendChecked()[r.group.key])
      .map((r) => r.group);
    this.resendChecked.set({});
    void this.startRound(this.action(), units);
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
   * results phase itself). The round methods are best-effort per unit and
   * never reject; the finally covers the structural edge only.
   */
  private async startRound(
    action: DaySyncAction,
    units: EntryGroup[],
  ): Promise<void> {
    this.action.set(action);
    this.sendingUnits.set(units);
    this.phase.set("sending");
    try {
      const results =
        action === "sync"
          ? await this.jiraSync.syncDayUnits(units)
          : await this.jiraSync.removeDayUnits(units);
      const list = results ?? [];
      this.results.set(list);
      const ok = list.filter((r) => r.ok).length;
      if (ok > 0) {
        toast.success(
          `${ok} of ${units.length} ${ACTION_LABELS[action].past}`,
        );
      }
    } finally {
      this.phase.set("results");
    }
  }
}

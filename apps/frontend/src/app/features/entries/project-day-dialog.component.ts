// ponytail: throwaway showcase — variant D of the per-project day breakdown.
import { Component, computed, inject } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { DayGroup, ProjectTotal } from "../../../data/domain";
import { TimeStore } from "../../../data/time-store";
import { GOAL_SECONDS, dayLabel, durationHms } from "../../core/time";
import { ProjectBadge } from "../projects/project-badge.component";

export interface ProjectDayDialogContext {
  day: DayGroup;
  totals: ProjectTotal[];
}

/**
 * The per-project breakdown of one day: a stacked composition bar, a row per
 * project (count, duration, share of the day) and a line vs. the 8 h budget.
 * Opened from the day header's report button; the ledger itself is untouched.
 */

@Component({
  selector: "app-project-day-dialog",
  host: { class: "min-w-0" },
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    ProjectBadge,
  ],
  templateUrl: "./project-day-dialog.component.html",
})
export class ProjectDayDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly store = inject(TimeStore);
  readonly ctx = injectBrnDialogContext<ProjectDayDialogContext>();
  readonly day = this.ctx.day;
  readonly totals = this.ctx.totals;
  readonly title = dayLabel(this.ctx.day.day);
  readonly total = durationHms(this.ctx.day.totalSeconds);

  share(p: ProjectTotal): number {
    return this.day.totalSeconds > 0
      ? Math.round((p.totalSeconds / this.day.totalSeconds) * 100)
      : 0;
  }
  colorOf(id: number | null): string {
    if (id === null) return "oklch(0.72 0.01 260 / 0.6)";
    return this.store.projectById(id)?.color ?? "#94a3b8";
  }
  nameOf(id: number | null): string {
    if (id === null) return "No project";
    return this.store.projectById(id)?.name ?? "?";
  }
  fmt = durationHms;
  /** Budget line vs. the 8 h day. */
  readonly budgetLine = computed(() => {
    const diff = GOAL_SECONDS - this.day.totalSeconds;
    if (diff === 0) return `${durationHms(GOAL_SECONDS)} budget — right on`;
    const t = durationHms(Math.abs(diff));
    return diff > 0
      ? `${t} left of the ${durationHms(GOAL_SECONDS)} budget`
      : `${t} over the ${durationHms(GOAL_SECONDS)} budget`;
  });
  close(): void {
    this.ref.close();
  }
}

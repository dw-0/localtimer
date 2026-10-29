// ponytail: throwaway showcase — variant D of the per-project day breakdown.
import { Component, computed, inject } from "@angular/core";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import {
  DayGroup,
  ProjectTotal,
} from "../../../data/domain";
import { TimeStore } from "../../../data/time-store";
import { dayLabel, durationHms } from "../../core/time";
import { ProjectBadge } from "../projects/project-badge.component";

export interface ProjectDayDialogContext {
  day: DayGroup;
  totals: ProjectTotal[];
}

/** 8 h working day for the budget line. */
const BUDGET_SECONDS = 8 * 3600;

/**
 * The per-project breakdown of one day: a stacked composition bar, a row per
 * project (count, duration, share of the day) and a line vs. the 8 h budget.
 * Opened from the day header's report button; the ledger itself is untouched.
 */

@Component({
  selector: "app-project-day-dialog",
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
  /** "3 h 05 min" — summary form for the report rows. */
  short(secs: number): string {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    return h > 0 ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
  }
  /** Budget line vs. the 8 h day. */
  readonly budgetLine = computed(() => {
    const diff = BUDGET_SECONDS - this.day.totalSeconds;
    if (diff === 0) return "8 h 00 min budget — right on";
    const s = Math.abs(diff);
    const t = this.short(s);
    return diff > 0
      ? `${t} left of the 8 h 00 min budget`
      : `${t} over the 8 h 00 min budget`;
  });
  close(): void {
    this.ref.close();
  }
}

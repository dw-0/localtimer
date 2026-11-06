// ponytail: throwaway showcase — timeline overview, month variant: 7×6 grid
// where each cell shows total tracked hours as a project-colored stack.
import { Component, computed, inject, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
  lucideChevronLeft,
  lucideChevronRight,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { TimeStore } from "../../../data/time-store";
import { dayLabel, dayOf } from "../../core/time";
import {
  monthGridDays,
  projectBreakdown,
  timelineForDay,
  type DayTimeline,
  type TimelineVariant,
} from "./timeline";
import { VariantSwitcher } from "./variant-switcher.component";

/** Neutral fill for entries without a project / unknown ids. */
const NO_PROJECT_COLOR = "#9ca3af";

interface MonthCell {
  day: string;
  tl: DayTimeline;
  inMonth: boolean;
  breakdown: { projectId: number | null; seconds: number }[];
}

@Component({
  selector: "app-timeline-month-grid",
  providers: [
    provideIcons({ lucideCalendar, lucideChevronLeft, lucideChevronRight }),
  ],
  imports: [HlmButton, NgIcon, VariantSwitcher],
  templateUrl: "./timeline-month-grid.component.html",
})
export class TimelineMonthGrid {
  readonly selectedDay = input.required<string>();
  /** Nav (month steps). */
  readonly dayChange = output<string>();
  /** Cell click: open that day in the day overview. */
  readonly daySelected = output<string>();
  readonly variant = input.required<TimelineVariant>();
  readonly variantChange = output<TimelineVariant>();

  readonly store = inject(TimeStore);
  readonly dayLabel = dayLabel;
  readonly todayDay = dayOf(new Date());
  readonly weekdayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  readonly cells = computed<MonthCell[]>(() => {
    const month = this.selectedDay().slice(0, 7);
    const entries = this.store.entries();
    return monthGridDays(this.selectedDay()).map((day) => {
      const tl = timelineForDay(day, entries);
      return {
        day,
        tl,
        inMonth: day.slice(0, 7) === month,
        breakdown: projectBreakdown(tl),
      };
    });
  });

  /** Largest tracked total in the grid — the stacked bar's scale. */
  readonly monthMax = computed(() =>
    Math.max(1, ...this.cells().map((c) => c.tl.trackedSeconds)),
  );

  /** Forward nav stops at the month containing today. */
  readonly canNext = computed(() => {
    const [y, m] = this.selectedDay().split("-").map(Number);
    const d = new Date(y, m, 1);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-01` <= this.todayDay;
  });

  isFuture(day: string): boolean {
    return day > this.todayDay;
  }

  readonly monthLabel = computed(() => {
    const [y, m] = this.selectedDay().split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
  });

  monthNav(delta: number): void {
    const [y, m] = this.selectedDay().split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    const p = (n: number) => String(n).padStart(2, "0");
    this.dayChange.emit(`${d.getFullYear()}-${p(d.getMonth() + 1)}-01`);
  }

  today(): void {
    this.dayChange.emit(this.todayDay);
  }

  onCell(c: MonthCell): void {
    if (c.inMonth && !this.isFuture(c.day)) this.daySelected.emit(c.day);
  }

  dayNum(day: string): number {
    return Number(day.slice(8, 10));
  }

  /** Compact "6h 20m" total for the cell. */
  short(total: number): string {
    const h = Math.floor(total / 3600);
    const m = Math.round((total % 3600) / 60);
    if (h === 0) return `${m}m`;
    return m === 0 ? `${h}h` : `${h}h ${m}m`;
  }

  colorOf(projectId: number | null): string {
    if (projectId === null) return NO_PROJECT_COLOR;
    return this.store.projectById(projectId)?.color ?? NO_PROJECT_COLOR;
  }

  titleOf(c: MonthCell): string {
    if (!c.tl.blocks.length) return this.dayLabel(c.day);
    const parts = c.breakdown.map((s) => {
      const name =
        s.projectId === null
          ? "No project"
          : (this.store.projectById(s.projectId)?.name ?? "?");
      return `${name} ${this.short(s.seconds)}`;
    });
    return `${this.dayLabel(c.day)} · ${this.short(c.tl.trackedSeconds)} — ${parts.join(", ")}`;
  }
}

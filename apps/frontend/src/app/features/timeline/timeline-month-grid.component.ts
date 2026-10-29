// ponytail: throwaway showcase — timeline overview variant C: month grid.
import { Component, computed, inject, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideChevronLeft,
  lucideChevronRight,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { TimeStore } from "../../../data/time-store";
import {
  dayLabel,
  dayOf,
  durationHms,
} from "../../core/time";
import {
  monthGridDays,
  timelineForDay,
  type DayTimeline,
} from "./timeline";

/** 8h day goal — the tracked-share bar's denominator. */
const GOAL_SECONDS = 8 * 3600;

interface MonthCell {
  day: string;
  tl: DayTimeline;
  inMonth: boolean;
  /** Tracked seconds over the 8h day goal, capped at 1. */
  trackedShare: number;
  /** Untracked share of the day's active window (first start → last end). */
  gapShare: number;
}

@Component({
  selector: "app-timeline-month-grid",
  providers: [provideIcons({ lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon],
  templateUrl: "./timeline-month-grid.component.html",
})
export class TimelineMonthGrid {
  readonly selectedDay = input.required<string>();
  /** Nav (month steps). */
  readonly dayChange = output<string>();
  /** Cell click: open that day in the day inspector. */
  readonly daySelected = output<string>();

  readonly store = inject(TimeStore);
  readonly dayLabel = dayLabel;
  readonly fmt = durationHms;
  readonly todayDay = dayOf(new Date());
  readonly weekdayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  readonly cells = computed<MonthCell[]>(() => {
    const month = this.selectedDay().slice(0, 7);
    const entries = this.store.entries();
    return monthGridDays(this.selectedDay()).map((day) => {
      const tl = timelineForDay(day, entries);
      const span =
        tl.windowStart !== null && tl.windowEnd !== null
          ? Math.max(1, tl.windowEnd - tl.windowStart)
          : 0;
      return {
        day,
        tl,
        inMonth: day.slice(0, 7) === month,
        trackedShare: Math.min(1, tl.trackedSeconds / GOAL_SECONDS),
        gapShare: span
          ? tl.gaps.reduce((s, g) => s + g.seconds, 0) / span
          : 0,
      };
    });
  });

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
    if (c.inMonth) this.daySelected.emit(c.day);
  }

  dayNum(day: string): number {
    return Number(day.slice(8, 10));
  }

  titleOf(c: MonthCell): string {
    const gapSec = c.tl.gaps.reduce((s, g) => s + g.seconds, 0);
    return `${this.dayLabel(c.day)} · ${this.fmt(c.tl.trackedSeconds)} tracked · ${this.fmt(gapSec)} untracked in window (${c.tl.gaps.length} gaps)`;
  }
}

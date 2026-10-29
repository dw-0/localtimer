// ponytail: throwaway showcase — timeline overview host: variant switcher +
// shared day selection. Entry point is the header's Overview toggle.
import { Component, signal } from "@angular/core";
import { dayOf } from "../../core/time";
import { TimelineWeekGrid } from "./timeline-week-grid.component";
import { TimelineDayView } from "./timeline-day-view.component";
import { TimelineMonthGrid } from "./timeline-month-grid.component";
import { TimelineSequence } from "./timeline-sequence.component";

export type TimelineVariant = "week" | "day" | "month" | "sequence";

const VARIANTS: { key: TimelineVariant; label: string }[] = [
  { key: "week", label: "Week" },
  { key: "day", label: "Day" },
  { key: "month", label: "Month" },
  { key: "sequence", label: "Sequence" },
];

@Component({
  selector: "app-timeline-overview",
  imports: [
    TimelineWeekGrid,
    TimelineDayView,
    TimelineMonthGrid,
    TimelineSequence,
  ],
  templateUrl: "./timeline-overview.component.html",
})
export class TimelineOverview {
  readonly variants = VARIANTS;
  readonly variant = signal<TimelineVariant>("week");
  readonly selectedDay = signal(dayOf(new Date()));

  onDayChange(day: string): void {
    this.selectedDay.set(day);
  }

  onMonthDaySelected(day: string): void {
    this.selectedDay.set(day);
    this.variant.set("day");
  }
}

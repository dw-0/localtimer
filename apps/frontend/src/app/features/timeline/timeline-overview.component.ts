// ponytail: throwaway showcase — timeline overview host: shared day selection +
// variant state. Entry point is the header's Overview toggle.
import { Component, signal } from "@angular/core";
import { dayOf } from "../../core/time";
import { TimelineWeekGrid } from "./timeline-week-grid.component";
import { TimelineDayView } from "./timeline-day-view.component";
import { TimelineMonthGrid } from "./timeline-month-grid.component";
import type { TimelineVariant } from "./timeline";

@Component({
  selector: "app-timeline-overview",
  imports: [TimelineWeekGrid, TimelineDayView, TimelineMonthGrid],
  templateUrl: "./timeline-overview.component.html",
})
export class TimelineOverview {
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

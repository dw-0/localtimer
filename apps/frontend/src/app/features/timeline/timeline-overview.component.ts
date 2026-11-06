// ponytail: throwaway showcase — timeline overview host: shared day selection +
// variant state. Entry point is the header's Overview toggle.
import { Component, inject, signal } from "@angular/core";
import { dayOf } from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import type { TimelineVariant } from "./timeline";
import { TimelineDayView } from "./timeline-day-view.component";
import { TimelineMonthGrid } from "./timeline-month-grid.component";
import { TimelineWeekGrid } from "./timeline-week-grid.component";

@Component({
  selector: "app-timeline-overview",
  imports: [TimelineWeekGrid, TimelineDayView, TimelineMonthGrid],
  templateUrl: "./timeline-overview.component.html",
})
export class TimelineOverview {
  private readonly settings = inject(AppSettings);

  readonly variant = signal<TimelineVariant>(this.settings.timelineVariant());
  readonly selectedDay = signal(dayOf(new Date()));

  onDayChange(day: string): void {
    this.selectedDay.set(day);
  }

  setVariant(variant: TimelineVariant): void {
    this.variant.set(variant);
    this.settings.setTimelineVariant(variant);
  }

  onMonthDaySelected(day: string): void {
    this.selectedDay.set(day);
    this.setVariant("day");
  }
}

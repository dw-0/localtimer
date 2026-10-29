// ponytail: throwaway showcase — timeline overview variant B: single-day inspector.
import { Component, computed, input, inject, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideChevronLeft,
  lucideChevronRight,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { TimeEntry } from "../../../data/domain";
import { TimeStore } from "../../../data/time-store";
import {
  dayLabel,
  dayOf,
  dayShift,
  durationHms,
} from "../../core/time";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { secClock, timelineForDay } from "./timeline";

/** 64px per hour; 24 * 64 = 1536px scroll body. */
const HOUR_PX = 64;
const toPx = (sec: number) => (sec / 86400) * 24 * HOUR_PX;

@Component({
  selector: "app-timeline-day-view",
  providers: [provideIcons({ lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon],
  templateUrl: "./timeline-day-view.component.html",
})
export class TimelineDayView {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  readonly HOUR_PX = HOUR_PX;
  readonly hours = Array.from({ length: 23 }, (_, i) => i + 1);
  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly secClock = secClock;
  readonly fmt = durationHms;

  readonly tl = computed(() =>
    timelineForDay(this.selectedDay(), this.store.entries()),
  );
  readonly gapTotal = computed(() =>
    this.tl().gaps.reduce((s, g) => s + g.seconds, 0),
  );
  /** "09:00 – 17:30" of the active window; null when the day is empty. */
  windowLabel(): string | null {
    const { windowStart, windowEnd } = this.tl();
    if (windowStart === null || windowEnd === null) return null;
    return `${secClock(windowStart)} – ${secClock(windowEnd)}`;
  }

  nav(delta: number): void {
    this.dayChange.emit(dayShift(this.selectedDay(), delta));
  }

  today(): void {
    this.dayChange.emit(this.todayDay);
  }

  top(sec: number): number {
    return toPx(sec);
  }

  height(sec: number): number {
    return toPx(sec);
  }

  blockHeight(sec: number): number {
    return Math.max(8, toPx(sec));
  }

  hourLabel(h: number): string {
    return `${String(h).padStart(2, "0")}:00`;
  }

  colorOf(projectId: number | null): string {
    return projectId === null ? "" : (this.store.projectById(projectId)?.color ?? "");
  }

  bgOf(projectId: number | null): string {
    const c = this.colorOf(projectId);
    return c ? `${c}33` : "";
  }

  borderOf(projectId: number | null): string {
    const c = this.colorOf(projectId);
    return c ? `3px solid ${c}` : "3px solid transparent";
  }

  olderNote(): string | null {
    const oldest = this.store.oldestLoadedDay();
    if (!oldest || this.selectedDay() >= oldest) return null;
    return `Data loaded from ${dayLabel(oldest)} — this day may be incomplete.`;
  }

  openEdit(entry: TimeEntry): void {
    this.dialog.open(EntryEditDialog, { context: { entry } });
  }
}

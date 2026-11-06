// ponytail: throwaway showcase — timeline overview, day variant: single-day
// inspector with labeled blocks on a working-hours axis.
import { Component, computed, input, inject, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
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
import {
  secClock,
  timelineForDay,
  windowForDays,
  type TimelineVariant,
} from "./timeline";
import { VariantSwitcher } from "./variant-switcher.component";

/** 64px per hour. */
const HOUR_PX = 64;

@Component({
  selector: "app-timeline-day-view",
  providers: [provideIcons({ lucideCalendar, lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon, VariantSwitcher],
  templateUrl: "./timeline-day-view.component.html",
})
export class TimelineDayView {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly variant = input.required<TimelineVariant>();
  readonly variantChange = output<TimelineVariant>();
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly secClock = secClock;
  readonly fmt = durationHms;

  readonly tl = computed(() =>
    timelineForDay(this.selectedDay(), this.store.entries()),
  );
  /** Axis window: 06:00–18:00, widened on the hour when needed. */
  readonly win = computed(() =>
    windowForDays([this.selectedDay()], this.store.entries()),
  );
  readonly hours = computed(() => {
    const { startSec, endSec } = this.win();
    const first = Math.ceil(startSec / 3600);
    const last = Math.floor(endSec / 3600);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
  });

  /** Forward nav stops at today. */
  readonly canNext = computed(
    () => dayShift(this.selectedDay(), 1) <= this.todayDay,
  );

  nav(delta: number): void {
    this.dayChange.emit(dayShift(this.selectedDay(), delta));
  }

  today(): void {
    this.dayChange.emit(this.todayDay);
  }

  bodyHeight(): number {
    const { startSec, endSec } = this.win();
    return ((endSec - startSec) / 3600) * HOUR_PX;
  }

  top(sec: number): number {
    return ((sec - this.win().startSec) / 3600) * HOUR_PX;
  }

  height(sec: number): number {
    return (sec / 3600) * HOUR_PX;
  }

  blockHeight(sec: number): number {
    return Math.max(8, this.height(sec));
  }

  hourLabel(h: number): string {
    return `${String(h).padStart(2, "0")}:00`;
  }

  colorOf(projectId: number | null): string {
    return projectId === null
      ? ""
      : (this.store.projectById(projectId)?.color ?? "");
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

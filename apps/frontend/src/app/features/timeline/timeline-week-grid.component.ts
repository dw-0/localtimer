// ponytail: throwaway showcase — timeline overview, week variant: Outlook-style
// 7-day grid on a shared time axis.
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
  plainDayLabel,
} from "../../core/time";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import {
  isoWeekOf,
  secClock,
  timelineForDay,
  weekDays,
  windowForDays,
  type TimelineVariant,
} from "./timeline";
import { VariantSwitcher } from "./variant-switcher.component";

/** 48px per hour. */
const HOUR_PX = 48;

interface DayCell {
  day: string;
  tl: ReturnType<typeof timelineForDay>;
}

@Component({
  selector: "app-timeline-week-grid",
  providers: [provideIcons({ lucideCalendar, lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon, VariantSwitcher],
  templateUrl: "./timeline-week-grid.component.html",
})
export class TimelineWeekGrid {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly variant = input.required<TimelineVariant>();
  readonly variantChange = output<TimelineVariant>();
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly plainDayLabel = plainDayLabel;
  readonly fmt = durationHms;

  readonly week = computed(() => weekDays(this.selectedDay()));
  /** Forward nav stops at the week containing today. */
  readonly canNext = computed(() =>
    weekDays(dayShift(this.selectedDay(), 7))[0] <= this.todayDay,
  );
  /** Shared axis window: 06:00–18:00, widened on the hour when needed. */
  readonly win = computed(() =>
    windowForDays(this.week(), this.store.entries()),
  );
  readonly days = computed<DayCell[]>(() =>
    this.week().map((day) => ({
      day,
      tl: timelineForDay(day, this.store.entries()),
    })),
  );
  /** Whole hours inside the window, for gridlines + labels. */
  readonly hours = computed(() => {
    const { startSec, endSec } = this.win();
    const first = Math.ceil(startSec / 3600);
    const last = Math.floor(endSec / 3600);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
  });
  readonly weekTotal = computed(() =>
    this.days().reduce((s, d) => s + d.tl.trackedSeconds, 0),
  );
  readonly rangeLabel = computed(() => {
    const days = this.week();
    const fmtDay = (d: string) => {
      const [y, m, dd] = d.split("-").map(Number);
      return new Date(y, m - 1, dd).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });
    };
    const [y] = days[6].split("-").map(Number);
    return `${fmtDay(days[0])} – ${fmtDay(days[6])}, ${y} · KW ${isoWeekOf(days[0])}`;
  });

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
    return Math.max(6, this.height(sec));
  }

  hourLabel(h: number): string {
    return `${String(h).padStart(2, "0")}:00`;
  }

  colorOf(projectId: number | null): string {
    return projectId === null
      ? ""
      : (this.store.projectById(projectId)?.color ?? "");
  }

  /** Tinted block with a solid left edge in the project color. */
  bgOf(projectId: number | null): string {
    const c = this.colorOf(projectId);
    return c ? `${c}2E` : "";
  }

  borderOf(projectId: number | null): string {
    const c = this.colorOf(projectId);
    return c ? `3px solid ${c}` : "3px solid transparent";
  }

  blockLabel(b: { entry: TimeEntry; startSec: number; endSec: number }): string {
    return `${b.entry.description} · ${secClock(b.startSec)}–${secClock(b.endSec)}`;
  }

  olderNote(): string | null {
    const oldest = this.store.oldestLoadedDay();
    if (!oldest || this.week()[0] >= oldest) return null;
    return `Data loaded from ${dayLabel(oldest)} — earlier days may be empty.`;
  }

  openEdit(entry: TimeEntry): void {
    this.dialog.open(EntryEditDialog, { context: { entry } });
  }
}

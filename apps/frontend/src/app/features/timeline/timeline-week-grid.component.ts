// ponytail: throwaway showcase — timeline overview variant A: Outlook-style week grid.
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
import { dayLabel, dayOf, dayShift, durationHms } from "../../core/time";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import {
  secClock,
  timelineForDay,
  weekDays,
} from "./timeline";

/** 48px per hour; 24 * 48 = 1152px scroll body. */
const HOUR_PX = 48;
const toPx = (sec: number) => (sec / 86400) * 24 * HOUR_PX;

interface DayCell {
  day: string;
  tl: ReturnType<typeof timelineForDay>;
}

@Component({
  selector: "app-timeline-week-grid",
  providers: [provideIcons({ lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon],
  templateUrl: "./timeline-week-grid.component.html",
})
export class TimelineWeekGrid {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  readonly HOUR_PX = HOUR_PX;
  /** Hour lines/labels 1..23. */
  readonly hours = Array.from({ length: 23 }, (_, i) => i + 1);
  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly fmt = durationHms;

  readonly week = computed(() => weekDays(this.selectedDay()));
  readonly days = computed<DayCell[]>(() =>
    this.week().map((day) => ({
      day,
      tl: timelineForDay(day, this.store.entries()),
    })),
  );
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
    return `${fmtDay(days[0])} – ${fmtDay(days[6])}, ${y}`;
  });

  nav(delta: number): void {
    this.dayChange.emit(dayShift(this.selectedDay(), delta));
  }

  today(): void {
    this.dayChange.emit(this.todayDay);
  }

  blockHeight(sec: number): number {
    return Math.max(6, toPx(sec));
  }

  top(sec: number): number {
    return toPx(sec);
  }

  height(sec: number): number {
    return toPx(sec);
  }

  hourLabel(h: number): string {
    return `${String(h).padStart(2, "0")}:00`;
  }

  colorOf(projectId: number | null): string {
    return projectId === null ? "" : (this.store.projectById(projectId)?.color ?? "");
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

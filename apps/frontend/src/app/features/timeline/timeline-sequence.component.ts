// ponytail: throwaway showcase — timeline overview variant D: per-day sequence
// strips. Each day's entries and the untracked windows between them, scaled
// to that day's own first-start → last-end window, so spacing dominates.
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
import {
  secClock,
  timelineForDay,
  weekDays,
  type DayGap,
  type TimelineBlock,
} from "./timeline";

type StripItem =
  | { kind: "block"; b: TimelineBlock; left: number; width: number }
  | { kind: "gap"; g: DayGap; left: number; width: number };

interface StripCell {
  day: string;
  tl: ReturnType<typeof timelineForDay>;
  items: StripItem[];
}

@Component({
  selector: "app-timeline-sequence",
  providers: [provideIcons({ lucideChevronLeft, lucideChevronRight })],
  imports: [HlmButton, NgIcon],
  templateUrl: "./timeline-sequence.component.html",
})
export class TimelineSequence {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly secClock = secClock;
  readonly fmt = durationHms;

  readonly week = computed(() => weekDays(this.selectedDay()));
  readonly days = computed<StripCell[]>(() =>
    this.week().map((day) => {
      const tl = timelineForDay(day, this.store.entries());
      const start = tl.windowStart ?? 0;
      const span =
        tl.windowEnd !== null && tl.windowStart !== null
          ? Math.max(1, tl.windowEnd - tl.windowStart)
          : 1;
      const items: StripItem[] = [
        ...tl.blocks.map((b) => ({
          kind: "block" as const,
          b,
          left: ((b.startSec - start) / span) * 100,
          width: Math.max(0.75, ((b.endSec - b.startSec) / span) * 100),
        })),
        ...tl.gaps.map((g) => ({
          kind: "gap" as const,
          g,
          left: ((g.startSec - start) / span) * 100,
          width: (g.seconds / span) * 100,
        })),
      ];
      return { day, tl, items };
    }),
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

  colorOf(projectId: number | null): string {
    const c =
      projectId === null
        ? "color-mix(in srgb, currentColor 25%, transparent)"
        : (this.store.projectById(projectId)?.color ?? "");
    return c;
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

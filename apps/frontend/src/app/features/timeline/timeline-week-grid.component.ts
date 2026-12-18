// ponytail: throwaway showcase — timeline overview, week variant: Outlook-style
// 7-day grid on a shared time axis.
import {
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  untracked,
  viewChild,
  type Signal,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendar,
  lucideChevronLeft,
  lucideChevronRight,
  lucideTable,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { TimeEntry } from "../../../data/domain";
import { TimeStore } from "../../../data/time-store";
import {
  dayLabel,
  dayOf,
  dayShift,
  daySummary,
  durationHms,
  pad2,
  plainDayLabel,
  toLocalIso,
} from "../../core/time";
import { safeRun } from "../../shared/errors";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { LedgerCommitService } from "../entries/ledger-commit.service";
import { AppSettings } from "../settings/app-settings";
import { TagReportDialog } from "./tag-report-dialog.component";
import {
  blockText,
  isoWeekOf,
  isWeekendDay,
  secClock,
  timelineForDay,
  weekDays,
  weekendStats,
  windowForDays,
  type TimelineBlock,
  type TimelineVariant,
  type TimeWindow,
} from "./timeline";
import { TimelineDrag } from "./timeline-drag";
import { VariantSwitcher } from "./variant-switcher.component";

/** 48px per hour. */
const HOUR_PX = 48;

interface DayCell {
  day: string;
  tl: ReturnType<typeof timelineForDay>;
}

@Component({
  selector: "app-timeline-week-grid",
  providers: [
    provideIcons({
      lucideCalendar,
      lucideChevronLeft,
      lucideChevronRight,
      lucideTable,
    }),
  ],
  imports: [HlmButton, NgIcon, VariantSwitcher],
  templateUrl: "./timeline-week-grid.component.html",
})
export class TimelineWeekGrid {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly variant = input.required<TimelineVariant>();
  readonly variantChange = output<TimelineVariant>();
  readonly store = inject(TimeStore);
  readonly s = inject(AppSettings);
  private readonly ledger = inject(LedgerCommitService);
  private readonly dialog = inject(HlmDialogService);
  /** Vertical drag/resize state; the template renders from `drag.preview`. */
  readonly drag = new TimelineDrag();
  /** Pixels per hour, exposed for the template's drag handlers. */
  readonly hourPx = HOUR_PX;
  private readonly scrollEl =
    viewChild.required<ElementRef<HTMLDivElement>>("scroll");

  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly plainDayLabel = plainDayLabel;
  readonly fmt = durationHms;

  readonly week = computed(() => weekDays(this.selectedDay()));
  /** Forward nav stops at the week containing today. */
  readonly canNext = computed(
    () => weekDays(dayShift(this.selectedDay(), 7))[0] <= this.todayDay,
  );
  /** Shared axis window: 06:00–18:00, widened on the hour when needed. */
  readonly win = computed(() =>
    windowForDays(this.week(), this.store.entries(), this.s.coreWindow()),
  );
  /** Core working time band/lines on the axis. */
  readonly core: Signal<TimeWindow> = this.s.coreWindow;
  readonly weekendVisible = this.s.weekendVisible;
  readonly weekendHidden = computed(() => !this.weekendVisible());
  readonly isWeekend = isWeekendDay;
  readonly daySummary = daySummary;
  readonly blockText = blockText;
  readonly days = computed<DayCell[]>(() => {
    const all = this.week().map((day) => ({
      day,
      tl: timelineForDay(day, this.store.entries()),
    }));
    return this.weekendVisible()
      ? all
      : all.filter((c) => !isWeekendDay(c.day));
  });
  /** Weekend entries hidden by the setting; null when none or visible. */
  readonly hiddenWeekend = computed(() =>
    this.weekendVisible()
      ? null
      : weekendStats(this.week(), this.store.entries()),
  );
  /** Whole hours inside the window, for gridlines + labels. */
  readonly hours = computed(() => {
    const { startSec, endSec } = this.win();
    const first = Math.ceil(startSec / 3600);
    const last = Math.floor(endSec / 3600);
    return Array.from(
      { length: Math.max(0, last - first + 1) },
      (_, i) => first + i,
    );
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

  /** Weekend entries live on Saturday first — jump there in the day view. */
  jumpToWeekend(): void {
    this.variantChange.emit("day");
    this.dayChange.emit(this.week()[5]);
  }

  /** On load/navigation the view centers on the core working time; manual
   *  scrolling sticks until the next navigation (entries stay untracked). */
  private readonly coreCentering = effect(() => {
    this.selectedDay();
    this.s.coreWindow();
    this.centerOnCore();
  });

  centerOnCore(): void {
    const el = this.scrollEl().nativeElement;
    const core = untracked(() => this.s.coreWindow());
    const win = untracked(() => this.win());
    const center = (core.startSec + core.endSec) / 2;
    const target =
      ((center - win.startSec) / 3600) * HOUR_PX - el.clientHeight / 2;
    el.scrollTop = Math.max(0, target);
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
    return `${pad2(h)}:00`;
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

  blockLabel(b: TimelineBlock): string {
    return `${this.blockText(b.entry, this.s.jiraMode())} · ${secClock(this.bStart(b))}–${secClock(this.bEnd(b))}`;
  }
  /** Preview-aware block edges: the dragged block follows the pointer. */
  bStart(b: TimelineBlock): number {
    const p = this.drag.preview();
    return p?.entryId === b.entry.id ? p.startSec : b.startSec;
  }
  bEnd(b: TimelineBlock): number {
    const p = this.drag.preview();
    return p?.entryId === b.entry.id ? p.endSec : b.endSec;
  }
  /** Click still opens the editor — unless a drag just ended. */
  onBlockClick(b: TimelineBlock): void {
    if (this.drag.consumeClick()) return;
    this.openEdit(b.entry);
  }
  /** Commit a drag: new day-local start + duration, then reload. */
  commitDrag(entry: TimeEntry, startSec: number, endSec: number): void {
    const start = new Date(entry.startedAt);
    start.setHours(
      Math.floor(startSec / 3600),
      Math.floor((startSec % 3600) / 60),
      startSec % 60,
      0,
    );
    safeRun("Failed to move entry", () =>
      this.ledger.edit(entry.id, {
        startedAt: toLocalIso(start),
        duration: endSec - startSec,
      }),
    );
  }

  olderNote(): string | null {
    const oldest = this.store.oldestLoadedDay();
    if (!oldest || this.week()[0] >= oldest) return null;
    return `Data loaded from ${dayLabel(oldest)} — earlier days may be empty.`;
  }

  /** Open the week's tag report (ticket × day matrix, tag-filterable). */
  openTagReport(): void {
    this.dialog.open(TagReportDialog, {
      context: { anchorDay: this.selectedDay() },
      contentClass: "sm:w-[64rem] sm:max-w-[64rem]",
    });
  }

  openEdit(entry: TimeEntry): void {
    this.dialog.open(EntryEditDialog, {
      context: { entry },
      contentClass: "sm:w-[36rem] sm:max-w-[36rem]",
    });
  }
}

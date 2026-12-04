// ponytail: throwaway showcase — timeline overview, day variant: single-day
// inspector with labeled blocks on a working-hours axis.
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
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import { dayLabel, dayOf, dayShift, durationHms, pad2, toLocalIso } from "../../core/time";
import { safeRun } from "../../shared/errors";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { AppSettings } from "../settings/app-settings";
import {
  blockText,
  isWeekendDay,
  secClock,
  timelineForDay,
  windowForDays,
  type TimelineBlock,
  type TimelineVariant,
  type TimeWindow,
} from "./timeline";
import { TimelineDrag } from "./timeline-drag";
import { VariantSwitcher } from "./variant-switcher.component";

/** 64px per hour. */
const HOUR_PX = 64;

@Component({
  selector: "app-timeline-day-view",
  providers: [
    provideIcons({ lucideCalendar, lucideChevronLeft, lucideChevronRight }),
  ],
  imports: [HlmButton, NgIcon, VariantSwitcher],
  templateUrl: "./timeline-day-view.component.html",
})
export class TimelineDayView {
  readonly selectedDay = input.required<string>();
  readonly dayChange = output<string>();
  readonly variant = input.required<TimelineVariant>();
  readonly variantChange = output<TimelineVariant>();
  readonly store = inject(TimeStore);
  readonly s = inject(AppSettings);
  private readonly entries = inject(EntriesService);
  private readonly dialog = inject(HlmDialogService);
  /** Vertical drag/resize state; the template renders from `drag.preview`. */
  readonly drag = new TimelineDrag();
  /** Pixels per hour, exposed for the template's drag handlers. */
  readonly hourPx = HOUR_PX;
  private readonly scrollEl =
    viewChild.required<ElementRef<HTMLDivElement>>("scroll");

  readonly todayDay = dayOf(new Date());
  readonly dayLabel = dayLabel;
  readonly secClock = secClock;
  readonly blockText = blockText;
  readonly fmt = durationHms;

  readonly tl = computed(() =>
    timelineForDay(this.selectedDay(), this.store.entries()),
  );
  /** Axis window: core time ±1h, widened on the hour when needed. */
  readonly win = computed(() =>
    windowForDays(
      [this.selectedDay()],
      this.store.entries(),
      this.s.coreWindow(),
    ),
  );
  /** Core working time band/lines on the axis. */
  readonly core: Signal<TimeWindow> = this.s.coreWindow;
  readonly weekend = computed(() => isWeekendDay(this.selectedDay()));
  readonly hours = computed(() => {
    const { startSec, endSec } = this.win();
    const first = Math.ceil(startSec / 3600);
    const last = Math.floor(endSec / 3600);
    return Array.from(
      { length: Math.max(0, last - first + 1) },
      (_, i) => first + i,
    );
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
    return Math.max(8, this.height(sec));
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
  /** Live title: block text + the (preview-aware) time range. */
  blockTitle(b: TimelineBlock): string {
    return `${this.blockText(b.entry, this.s.jiraMode())} · ${secClock(this.bStart(b))}–${secClock(this.bEnd(b))}`;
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
      (async () => {
        await this.entries.update(entry.id, {
          startedAt: toLocalIso(start),
          duration: endSec - startSec,
        });
        await this.store.refresh();
      })(),
    );
  }

  hourLabel(h: number): string {
    return `${pad2(h)}:00`;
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
    this.dialog.open(EntryEditDialog, {
      context: { entry },
      contentClass: "sm:w-[36rem] sm:max-w-[36rem]",
    });
  }
}

import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronDown, lucidePlay } from "@ng-icons/lucide";
import {
  HlmCollapsible,
  HlmCollapsibleContent,
  HlmCollapsibleTrigger,
} from "@spartan-ng/helm/collapsible";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import {
  HlmEmpty,
  HlmEmptyContent,
  HlmEmptyDescription,
  HlmEmptyTitle,
} from "@spartan-ng/helm/empty";
import { EntryGroup, TimeEntry, groupedByDay } from "../../../data/domain";
import { TimeStore } from "../../../data/time-store";
import { dayLabel, dayOf, daySummary, durationHms } from "../../core/time";
import { ProjectBadge } from "../projects/project-badge.component";
import { TagChip } from "../tags/tag-chip.component";
import { Timer } from "../timer/timer";
import { EntryEditDialog } from "./entry-edit-dialog.component";
import { EntryGroupEditDialog } from "./entry-group-edit-dialog.component";

/**
 * Ledger: description-first, one row per group. Groups of multiple
 * identical entries (same description + tag set, per groupedByDay) show a
 * count box; clicking it expands the individual entries, each shown as a
 * copy of the parent's description + tags. All durations render in timer
 * format (00:00:00); only the per-day summary uses "x h yy min". Clicking
 * any entry row opens the edit dialog.
 */
@Component({
  selector: "app-entry-list",
  providers: [provideIcons({ lucideChevronDown, lucidePlay })],
  imports: [
    NgIcon,
    ProjectBadge,
    TagChip,
    HlmCollapsible,
    HlmCollapsibleContent,
    HlmCollapsibleTrigger,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyTitle,
  ],
  templateUrl: "./entry-list.component.html",
})
export class EntryList {
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);
  private readonly timer = inject(Timer);

  /** New tracking run with this entry's exact description/project/tags. */
  restart(
    description: string,
    tagIds: number[],
    projectId: number | null,
  ): void {
    this.timer.start(description, tagIds, projectId);
  }

  readonly days = computed(() => groupedByDay(this.store.entries()));
  readonly dayLabel = dayLabel;

  /** Seconds across all entries of the current (Mon-Sun) week. */
  readonly weekTotal = computed(() => {
    const monday = new Date();
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const start = dayOf(monday);
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    const end = dayOf(sunday);
    return this.store
      .entries()
      .reduce(
        (sum, e) =>
          dayOf(e.startedAt) >= start && dayOf(e.startedAt) <= end
            ? sum + e.duration
            : sum,
        0,
      );
  });

  /** Seconds across all entries of the current calendar month. */
  readonly monthTotal = computed(() => {
    const now = new Date();
    const start = dayOf(new Date(now.getFullYear(), now.getMonth(), 1));
    const end = dayOf(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    return this.store
      .entries()
      .reduce(
        (sum, e) =>
          dayOf(e.startedAt) >= start && dayOf(e.startedAt) <= end
            ? sum + e.duration
            : sum,
        0,
      );
  });

  /** Timer-style 00:00:00 for entries and group totals. */
  timeFmt(seconds: number): string {
    return durationHms(seconds);
  }

  /** Per-day summary: "1 h 30 min". */
  dayTotalFmt(seconds: number): string {
    return daySummary(seconds);
  }
  /** UI-only total view: false = week, true = month. */
  readonly showMonth = signal(false);

  toggleTotal(): void {
    this.showMonth.update((v) => !v);
  }

  /** UI-only group collapse state (not persisted). Multi-entry rows start collapsed. */
  private readonly openState = signal<Record<string, boolean>>({});
  private readonly dayOpenState = signal<Record<string, boolean>>({});

  openEdit(e: TimeEntry): void {
    this.dialog.open(EntryEditDialog, {
      context: { entry: e },
    });
  }

  openEditGroup(g: EntryGroup): void {
    this.dialog.open(EntryGroupEditDialog, {
      context: { group: g },
    });
  }

  /** Only the row itself, not the nested buttons (keydown would bubble). */
  onGroupRowKeydown(e: KeyboardEvent, g: EntryGroup): void {
    if (e.key === "Enter" && e.target === e.currentTarget)
      this.openEditGroup(g);
  }

  onEntryRowKeydown(e: KeyboardEvent, entry: TimeEntry): void {
    if (e.key === "Enter" && e.target === e.currentTarget) this.openEdit(entry);
  }

  isOpen(key: string): boolean {
    return this.openState()[key] ?? false;
  }

  isDayOpen(day: string): boolean {
    return this.dayOpenState()[day] ?? true;
  }

  setDayOpen(day: string, open: boolean): void {
    this.dayOpenState.update((m) => ({ ...m, [day]: open }));
  }

  setOpen(key: string, open: boolean): void {
    this.openState.update((m) => ({ ...m, [key]: open }));
  }
}

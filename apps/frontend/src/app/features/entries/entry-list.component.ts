import { NgTemplateOutlet } from "@angular/common";
import {
  Component,
  computed,
  Directive,
  ElementRef,
  inject,
  OnDestroy,
  TemplateRef,
  viewChild,
  type Signal,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowUpToLine,
  lucideBarChart3,
  lucideChevronsDownUp,
  lucideChevronsUpDown,
  lucideCopy,
  lucideFolder,
  lucidePencil,
  lucidePlay,
  lucidePlus,
  lucideRefreshCw,
  lucideTag,
  lucideTicket,
  lucideTicketCheck,
  lucideTicketSlash,
  lucideTrash2,
  lucideWandSparkles,
} from "@ng-icons/lucide";
import { BrnPopover } from "@spartan-ng/brain/popover";
import { HlmContextMenuImports } from "@spartan-ng/helm/context-menu";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmDropdownMenuImports } from "@spartan-ng/helm/dropdown-menu";
import {
  HlmEmpty,
  HlmEmptyContent,
  HlmEmptyDescription,
  HlmEmptyTitle,
} from "@spartan-ng/helm/empty";
import {
  HlmPopover,
  HlmPopoverContent,
  HlmPopoverDescription,
  HlmPopoverHeader,
  HlmPopoverPortal,
  HlmPopoverTitle,
} from "@spartan-ng/helm/popover";
import {
  DayGroup,
  daySyncStatus,
  EntryGroup,
  groupedByDay,
  projectTotalsForDay,
  TimeEntry,
} from "../../../data/domain";
import {
  isStale,
  rateFromSettings,
  roundBilled,
  type RoundingRate,
} from "../../../data/rounding";
import { RoundingService } from "../../../data/rounding.service";
import { TimeStore } from "../../../data/time-store";
import { dayLabel, durationHm, durationHms } from "../../core/time";
import { reportFailure, safeRun } from "../../shared/errors";
import { ReferenceCreateDialog } from "../../shared/reference-create-dialog.component";
import { ProjectBadge } from "../projects/project-badge.component";
import { AppSettings } from "../settings/app-settings";
import { TagChip } from "../tags/tag-chip.component";
import { Timer } from "../timer/timer";
import { EntryEditDialog } from "./entry-edit-dialog.component";
import { EntryGroupEditDialog } from "./entry-group-edit-dialog.component";
import { InlineEntryEditor } from "./inline-entry-editor.component";
import { JiraRuleApplyActionService } from "./jira-rule-apply-action";
import { JiraSyncService } from "./jira-sync.service";
import { LedgerCommitService } from "./ledger-commit.service";
import { ledgerSubject } from "./ledger-subject";
import { LedgerViewState, type RefTarget } from "./ledger-view-state";
import { HlmDropdownMenuItemKeepOpen } from "./menu-item-keep-open.directive";
import { ProjectDayDialog } from "./project-day-dialog.component";

/**
 * Footer sentinel: watches its element and loads the next page of older
 * entries when it enters the view (plus a preload margin). Re-observes after
 * each load, so pages chain while the sentinel stays in view; it is destroyed
 * together with the @if that renders it (no older data left).
 */
@Directive({ selector: "[appLoadOlderSentinel]" })
export class LoadOlderSentinel implements OnDestroy {
  private static readonly PRELOAD_MARGIN = "0px 0px 600px 0px";
  private readonly store = inject(TimeStore);
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly io = new IntersectionObserver(
    (obs) => {
      if (obs.some((e) => e.isIntersecting))
        safeRun("Failed to load older entries", () => this.prefetch());
    },
    { rootMargin: LoadOlderSentinel.PRELOAD_MARGIN },
  );

  constructor() {
    this.io.observe(this.el.nativeElement);
  }

  ngOnDestroy(): void {
    this.io.disconnect();
  }

  private async prefetch(): Promise<void> {
    if (!this.store.hasOlder()) return;
    await this.store.loadOlder();
    this.io.unobserve(this.el.nativeElement);
    this.io.observe(this.el.nativeElement);
  }
}

/**
 * Ledger: description-first, one row per group. Groups of multiple
 * identical entries (same description + tag set, per groupedByDay) show a
 * count box; clicking it expands the individual entries, each shown as a
 * copy of the parent's description + tags. Each entry row shows its duration
 * (00:00:00) inline. Clicking a description of a single or child entry row
 * edits it inline; clicking the duration of a single or child entry row opens
 * an inline editor for its start day/time, end day/time and duration
 * (Enter/blur commits, Escape cancels). The edit dialog opens from the row's
 * right-click context menu.
 */
@Component({
  selector: "app-entry-list",
  providers: [
    provideIcons({
      lucideArrowUpToLine,
      lucideBarChart3,
      lucideChevronsDownUp,
      lucideChevronsUpDown,
      lucideCopy,
      lucideFolder,
      lucidePencil,
      lucidePlay,
      lucidePlus,
      lucideRefreshCw,
      lucideTag,
      lucideTicket,
      lucideTicketCheck,
      lucideTicketSlash,
      lucideTrash2,
      lucideWandSparkles,
    }),
  ],
  imports: [
    LoadOlderSentinel,
    NgTemplateOutlet,
    NgIcon,
    ProjectBadge,
    TagChip,
    InlineEntryEditor,
    HlmContextMenuImports,
    HlmDropdownMenuImports,
    HlmDropdownMenuItemKeepOpen,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyTitle,
    HlmPopover,
    HlmPopoverContent,
    HlmPopoverDescription,
    HlmPopoverHeader,
    HlmPopoverPortal,
    HlmPopoverTitle,
  ],
  templateUrl: "./entry-list.component.html",
})
export class EntryList {
  readonly store = inject(TimeStore);
  private readonly settings = inject(AppSettings);
  private readonly ledger = inject(LedgerCommitService);
  private readonly dialog = inject(HlmDialogService);
  private readonly timer = inject(Timer);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly rounding = inject(RoundingService);
  private readonly ruleApplyAction = inject(JiraRuleApplyActionService);

  /** What the list shows: expansion, menu/inline-edit targets, delete arming,
   *  back-to-top. Per-list instance — see {@link LedgerViewState}. */
  readonly view = new LedgerViewState();
  private readonly list: Signal<ElementRef<Element>> = viewChild.required(
    "list",
    {
      read: ElementRef,
    },
  );
  /** Sub-menu templates for the entry context menu (project / tags). */
  readonly projectSubMenuRef =
    viewChild<TemplateRef<unknown>>("projectSubMenu");
  readonly tagSubMenuRef = viewChild<TemplateRef<unknown>>("tagSubMenu");
  /** The "missing Jira key" popover shown while hovering the disabled
   *  "Log to Jira" item. Driven manually (open on hover) rather than the
   *  component's click toggle, since a disabled menu item is not a hoverable
   *  button. */
  readonly jiraKeyHintPopover = viewChild<BrnPopover>("jiraKeyHintPopover");

  onScroll(): void {
    this.view.trackScroll(this.list().nativeElement.scrollTop);
  }

  scrollToTop(): void {
    this.list().nativeElement.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** New tracking run with this entry's exact description/project/tags/key. */
  restart(
    description: string,
    tagIds: number[],
    projectId: number | null,
    jiraKey: string | null,
  ): void {
    void this.timer.start(description, tagIds, projectId, jiraKey ?? "");
  }

  /** Enter/Space on a chip trigger: the CDK opens the menu; sync the target. */
  onRefTriggerKeydown(e: KeyboardEvent, target: RefTarget): void {
    if (e.key === "Enter" || e.key === " ") this.view.openRefMenu(target);
  }

  /** Assign (or clear, null) the target's project from the menu. */
  setEntryProject(projectId: number | null): void {
    const t = this.view.refTarget();
    if (!t || t.projectId === projectId) return;
    safeRun("Update failed", () => this.ledger.editGroup(t.ids, { projectId }));
  }

  /** Toggle one tag on the target. The toggle re-keys the row's group,
   * re-rendering it and closing the menu with it. */
  toggleEntryTag(tagId: number): void {
    const t = this.view.refTarget();
    if (!t) return;
    const has = t.tagIds.includes(tagId);
    const tagIds = has
      ? t.tagIds.filter((id) => id !== tagId)
      : [...t.tagIds, tagId];
    safeRun("Update failed", () => this.ledger.editGroup(t.ids, { tagIds }));
  }

  /** The chip's × removes that tag from the row's entry (or every group entry). */
  removeTagFrom(target: RefTarget, tagId: number): void {
    if (!target.tagIds.includes(tagId)) return;
    safeRun("Update failed", () =>
      this.ledger.editGroup(target.ids, {
        tagIds: target.tagIds.filter((id) => id !== tagId),
      }),
    );
  }

  /** The badge's × clears the row's project. */
  removeProjectFrom(target: RefTarget): void {
    if (target.projectId === null) return;
    safeRun("Update failed", () =>
      this.ledger.editGroup(target.ids, { projectId: null }),
    );
  }

  /** Create (or reuse) a project and assign it to the target. */
  createProjectForEntry(): void {
    const t = this.view.refTarget();
    if (!t) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "projects",
        onCreated: async (id: number) => {
          await this.ledger.editGroup(t.ids, { projectId: id });
        },
      },
      contentClass: "sm:max-w-xs",
    });
  }

  /** Create (or reuse) a tag and add it to the target. */
  createTagForEntry(): void {
    const t = this.view.refTarget();
    if (!t) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "tags",
        onCreated: async (id: number) => {
          if (!t.tagIds.includes(id)) {
            await this.ledger.editGroup(t.ids, {
              tagIds: [...t.tagIds, id],
            });
          } else {
            // the created tag must still reach the store, tag row or not
            await this.store.refresh();
          }
        },
      },
      contentClass: "sm:max-w-xs",
    });
  }

  /** Open the editor for the right-clicked entry. */
  editEntry(): void {
    const e = this.view.menuSubject()?.entry;
    if (!e) return;
    this.openEdit(e);
  }
  /** Open the group editor for the right-clicked group; its description, project
   *  and tags apply to every entry of the group. */
  editGroup(): void {
    const g = this.view.menuSubject()?.group;
    if (!g) return;
    this.openEditGroup(g);
  }
  /** The manual "Apply Jira rules" action is offered only while Jira mode is
   *  on and the open row carries a key — no key means nothing to match, so
   *  hiding it avoids dead clicks. An invalid stored key still shows the
   *  action; the engine reports "no valid key" through the toast. */
  readonly canApplyRules = computed(
    () =>
      this.settings.jiraMode() &&
      (this.view.menuSubject()?.hasJiraKey ?? false),
  );

  /** Ticket 04: apply the matching rule to the open menu's row — the single
   *  entry for the entry menu, every member for a group row. Instant apply +
   *  summarizing result toast; the store refresh updates the rows inline. */
  applyRulesToMenuRow(): void {
    const s = this.view.menuSubject();
    if (!s) return;
    this.ruleApplyAction.applyAndReport(s.entries);
  }

  /** New entry that is an exact copy of the right-clicked entry (same day + group). */
  async duplicateEntry(): Promise<void> {
    const e = this.view.menuSubject()?.entry;
    if (!e) return;
    await this.ledger.add({
      description: e.description,
      startedAt: e.startedAt,
      duration: e.duration,
      projectId: e.projectId,
      tagIds: e.tagIds,
      jiraKey: e.jiraKey,
    });
  }

  /** "Log to Jira" (ticket 03) / "Re-log to Jira" (ticket 04): guarded by
   *  JiraSyncService. Both menus read the GROUP's sync state — an entry row
   *  logs its whole group — so a multi-entry group and its rows never
   *  disagree. */
  readonly logToJiraLabel = computed(() => {
    const group = this.menuGroup();
    return group ? ledgerSubject(group).logToJiraLabel : "Log to Jira";
  });
  logToJira(): void {
    const s = this.view.menuSubject();
    if (!s) return;
    const group = this.findGroupForEntry(s.entries[0]);
    if (group && group.entries.length > 1) {
      void this.jiraSync.openJiraSyncGroup(group);
    } else {
      void this.jiraSync.openJiraSync(s.entries[0]);
    }
  }

  /** The group the open context menu acts on: the row's own group, or the
   *  group holding the right-clicked entry. */
  private menuGroup(): EntryGroup | null {
    const s = this.view.menuSubject();
    if (!s) return null;
    return s.group ?? this.findGroupForEntry(s.entries[0]);
  }

  /** Find the group that contains the given entry, or null. */
  private findGroupForEntry(entry: TimeEntry): EntryGroup | null {
    for (const day of this.days()) {
      for (const g of day.groups) {
        if (g.entries.some((e) => e.id === entry.id)) return g;
      }
    }
    return null;
  }

  /** Hovering the disabled "Log to Jira" item opens the hint popover, anchored
   *  to the item itself. */
  onJiraKeyHintHoverEnter(event: MouseEvent): void {
    if (this.view.menuSubject()?.hasJiraKey) return;
    const popover = this.jiraKeyHintPopover();
    if (!popover) return;
    popover.setOrigin(event.currentTarget as HTMLElement);
    popover.open();
  }
  /** Leaving the item (or closing the menu) dismisses the hint popover. */
  onJiraKeyHintHoverLeave(): void {
    this.jiraKeyHintPopover()?.close();
  }
  /** Context menu closed: drop the row highlight and dismiss the hint popover. */
  onContextMenuClosed(): void {
    this.view.closeContextMenu();
    this.onJiraKeyHintHoverLeave();
  }

  /** The click that dismisses an open context menu must not also toggle the
   *  day. Decided on mousedown, because the overlay's dismissal runs on the
   *  document before the click reaches this element — by then "a menu was open"
   *  is already gone. */
  private dayClickDismissesMenu = false;

  onDayHeaderMouseDown(): void {
    this.dayClickDismissesMenu = this.view.contextMenuOpen();
  }

  /** Day header click: while a context menu is open the click only dismisses
   *  it — the header must not collapse or expand under an open menu. */
  toggleDay(day: DayGroup): void {
    if (this.dayClickDismissesMenu) {
      this.dayClickDismissesMenu = false;
      return;
    }
    this.view.setDayOpen(day.day, !this.view.isDayOpen(day.day));
  }

  /** Two-step destructive delete: the view state decides whether this click
   *  only arms the item or performs it; the commit itself lives here. */
  onDeleteClick(): void {
    if (!this.view.clickDelete()) return;
    void this.performDelete()
      .catch((err: unknown) => {
        reportFailure("Delete failed", err);
      })
      .finally(() => this.view.endDelete());
  }
  /** Delete the armed target: every entry of the row's group, or the row's entry. */
  private async performDelete(): Promise<void> {
    const s = this.view.menuSubject();
    if (!s) return;
    await this.ledger.remove(s.ids);
    this.view.contextMenu.set(null);
  }

  readonly days = computed(() =>
    // Grouping follows visibility: the jira key is part of the group identity
    // only while the mode (and thus the key) is visible.
    groupedByDay(this.store.entries(), this.settings.jiraMode()),
  );
  readonly dayLabel = dayLabel;
  /** The day action is only meaningful while the jira key is visible. */
  readonly jiraMode = this.settings.jiraMode;

  /** The current rate derived from the settings signals (null when off). */
  readonly currentRate = computed<RoundingRate | null>(() =>
    rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    ),
  );

  /** Whether any entry in the day has a stale billed snapshot. */
  dayHasStale(day: DayGroup): boolean {
    const rate = this.currentRate();
    return day.groups.some((g) => g.entries.some((e) => isStale(e, rate)));
  }
  /** The log-day button's icon for the day's Jira sync status: unsynced or
   *  out of date → amber slash; fully logged → green check; no keyed group →
   *  the plain ticket. */
  dayJiraIcon(day: DayGroup): string {
    const status = daySyncStatus(day);
    if (status === "unsynced" || status === "out-of-date") {
      return "lucideTicketSlash";
    }
    return status === "synced" ? "lucideTicketCheck" : "lucideTicket";
  }
  /** The log-day button's full class list for the day's Jira sync status. */
  dayJiraButtonClass(day: DayGroup): string {
    const base =
      "mr-2 flex size-8 shrink-0 items-center justify-center self-center rounded transition-colors hover:bg-muted";
    const status = daySyncStatus(day);
    const color =
      status === "unsynced" || status === "out-of-date"
        ? "text-amber-500 hover:text-amber-600"
        : status === "synced"
          ? "text-green-500 hover:text-green-600"
          : "text-muted-foreground hover:text-foreground";
    return `${base} ${color}`;
  }

  /** Recompute billed for every entry in the day under the current rate. */
  refreshDayBilled(day: DayGroup): void {
    safeRun("Recompute failed", async () => {
      await this.rounding.recomputeDay(day.day);
      await this.store.refresh();
    });
  }

  /** Per-day summary, same 00:00:00 format. */
  dayTotalFmt(seconds: number): string {
    return durationHms(seconds);
  }
  /** The day's billed total: each group's exact total rounded once (a group
   *  is one worklog), summed — null when rounding is off. */
  dayBilledTotal(day: DayGroup): number | null {
    const rate = this.currentRate();
    if (rate === null) return null;
    return day.groups.reduce(
      (sum, g) => sum + roundBilled(g.totalSeconds, rate.increment, rate.mode),
      0,
    );
  }
  /** Billed style (no seconds) for the day's rounded total. */
  dayBilledFmt(seconds: number): string {
    return durationHm(seconds);
  }
  openEdit(e: TimeEntry): void {
    this.dialog.open(EntryEditDialog, {
      context: { entry: e },
      contentClass: "sm:w-[36rem] sm:max-w-[36rem]",
    });
  }

  openEditGroup(g: EntryGroup): void {
    this.dialog.open(EntryGroupEditDialog, {
      context: { group: g },
      // the default sm:max-w-sm (24rem) felt cramped once the description
      // became a textarea; 36rem = 1.5x. Explicit width like the other
      // widened dialogs: the shrink-to-fit container ignores w-full, so
      // max-w alone wouldn't grow the panel.
      contentClass: "sm:w-[36rem] sm:max-w-[36rem]",
    });
  }

  /** The per-project breakdown of a day (stacked bar, rows, budget line). */
  openReport(day: DayGroup): void {
    this.dialog.open(ProjectDayDialog, {
      context: { day, totals: projectTotalsForDay(day) },
    });
  }

  /** Log every loggable group of the day as one Jira worklog each. */
  logDayToJira(day: DayGroup): void {
    void this.jiraSync.openJiraSyncDay(day);
  }

  /** Every day section in the list. */
  readonly dayKeys = computed(() => this.days().map((d) => d.day));

  /** "Expand all" is only offered while at least one day is collapsed. */
  readonly anyDayCollapsed = computed(() =>
    this.dayKeys().some((day) => !this.view.isDayOpen(day)),
  );

  collapseAll(): void {
    this.view.collapseAll(this.dayKeys());
  }

  expandAll(): void {
    this.view.expandAll(this.dayKeys());
  }
}

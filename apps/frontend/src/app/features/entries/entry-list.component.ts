import { NgTemplateOutlet } from "@angular/common";
import {
  Component,
  computed,
  Directive,
  ElementRef,
  inject,
  OnDestroy,
  signal,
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
  EntryGroup,
  groupedByDay,
  groupRepresentative,
  jiraOutOfDate,
  jiraSynced,
  projectTotalsForDay,
  TimeEntry,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { normalizeJiraKey } from "../../../data/jira-key";
import { isStale, type RoundingRate } from "../../../data/rounding";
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
import { JiraSyncService } from "./jira-sync.service";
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

/** The project/tag menu's act-on target: one entry, or a whole group. */
export interface RefTarget {
  ids: number[];
  projectId: number | null;
  tagIds: number[];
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
  private readonly entries = inject(EntriesService);
  private readonly dialog = inject(HlmDialogService);
  private readonly timer = inject(Timer);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly rounding = inject(RoundingService);

  /** Inline time editor: the entry whose start/end/duration are being edited
   *  inline right now, if any (at most one at a time). */
  readonly timeEditId = signal<number | null>(null);
  /** The row + target currently being edited inline, if any (at most one
   *  editor at a time). "d:g:<key>" / "d:e:<id>" arm the description-only
   *  editor, "k:g:<key>" / "k:e:<id>" the key-only editor. */
  readonly inlineEditAnchor = signal<string | null>(null);
  /** The entry a right-click context menu was opened on, if any
   *  (duplicate/delete act on the whole entry). */
  readonly contextMenuEntry = signal<TimeEntry | null>(null);
  /** The group a right-click context menu was opened on, if any
   *  (edit/delete act on every entry of the group). */
  readonly contextMenuGroup = signal<EntryGroup | null>(null);
  /** Key of the row the context menu is currently open on (entry id or group
   *  key), or null. Set on open, cleared on close — keeps the row highlighted
   *  while the menu is up, since :hover is lost when the mouse moves onto the
   *  menu. */
  readonly contextMenuActiveKey = signal<string | number | null>(null);
  /** Two-step delete arming: first click arms (menu stays open, label reads
   *  "Confirm delete"), second click performs the delete. */
  readonly confirmDelete = signal(false);
  /** The entry — or group of entries — the project/tag menu acts on. */
  readonly refTarget = signal<RefTarget | null>(null);
  /** The scroll position past which the back-to-top button is offered. */
  private static readonly BACK_TO_TOP_AT = 200;
  readonly showBackToTop = signal(false);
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
    const show = this.list().nativeElement.scrollTop > EntryList.BACK_TO_TOP_AT;
    if (show !== this.showBackToTop()) this.showBackToTop.set(show);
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

  /** Right-click on an entry row: remember which entry the shared menu acts on. */
  setContextMenuEntry(entry: TimeEntry): void {
    this.confirmDelete.set(false);
    this.contextMenuGroup.set(null);
    this.contextMenuEntry.set(entry);
    this.contextMenuActiveKey.set(entry.id);
    this.openRefMenu({
      ids: [entry.id],
      projectId: entry.projectId,
      tagIds: entry.tagIds,
    });
  }
  /** Right-click on a group row: remember which group the shared menu acts on;
   *  the project/tag submenus and delete target every entry of the group. */
  setContextMenuGroup(group: EntryGroup): void {
    this.confirmDelete.set(false);
    this.contextMenuEntry.set(null);
    this.contextMenuGroup.set(group);
    this.contextMenuActiveKey.set(group.key);
    this.openRefMenu({
      ids: group.entries.map((e) => e.id),
      projectId: group.projectId,
      tagIds: group.tagIds,
    });
  }

  /** The target's current project (null = none) — the menu checkmarks. */
  readonly menuProjectId = computed(() => this.refTarget()?.projectId ?? null);
  /** The target's current tag ids — the menu checkmarks. */
  readonly menuTagIds = computed(() => this.refTarget()?.tagIds ?? []);
  /** Make the project/tag menus act on this row's entry or group. */
  openRefMenu(target: RefTarget): void {
    this.refTarget.set(target);
  }

  /** Enter/Space on a chip trigger: the CDK opens the menu; sync the target. */
  onRefTriggerKeydown(e: KeyboardEvent, target: RefTarget): void {
    if (e.key === "Enter" || e.key === " ") this.openRefMenu(target);
  }

  /** Assign (or clear, null) the target's project from the menu. */
  setEntryProject(projectId: number | null): void {
    const t = this.refTarget();
    if (!t || t.projectId === projectId) return;
    safeRun("Update failed", () =>
      this.entries
        .updateGroup(t.ids, { projectId })
        .then(() => this.store.refresh()),
    );
  }

  /** Toggle one tag on the target. The toggle re-keys the row's group,
   * re-rendering it and closing the menu with it. */
  toggleEntryTag(tagId: number): void {
    const t = this.refTarget();
    if (!t) return;
    const has = t.tagIds.includes(tagId);
    const tagIds = has
      ? t.tagIds.filter((id) => id !== tagId)
      : [...t.tagIds, tagId];
    safeRun("Update failed", () =>
      this.entries
        .updateGroup(t.ids, { tagIds })
        .then(() => this.store.refresh()),
    );
  }

  /** The chip's × removes that tag from the row's entry (or every group entry). */
  removeTagFrom(target: RefTarget, tagId: number): void {
    if (!target.tagIds.includes(tagId)) return;
    safeRun("Update failed", () =>
      this.entries
        .updateGroup(target.ids, {
          tagIds: target.tagIds.filter((id) => id !== tagId),
        })
        .then(() => this.store.refresh()),
    );
  }

  /** The badge's × clears the row's project. */
  removeProjectFrom(target: RefTarget): void {
    if (target.projectId === null) return;
    safeRun("Update failed", () =>
      this.entries
        .updateGroup(target.ids, { projectId: null })
        .then(() => this.store.refresh()),
    );
  }

  /** Create (or reuse) a project and assign it to the target. */
  createProjectForEntry(): void {
    const t = this.refTarget();
    if (!t) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "projects",
        onCreated: async (id: number) => {
          await this.entries.updateGroup(t.ids, { projectId: id });
          await this.store.refresh();
        },
      },
      contentClass: "sm:max-w-xs",
    });
  }

  /** Create (or reuse) a tag and add it to the target. */
  createTagForEntry(): void {
    const t = this.refTarget();
    if (!t) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "tags",
        onCreated: async (id: number) => {
          if (!t.tagIds.includes(id)) {
            await this.entries.updateGroup(t.ids, {
              tagIds: [...t.tagIds, id],
            });
          }
          await this.store.refresh();
        },
      },
      contentClass: "sm:max-w-xs",
    });
  }

  /** Open the editor for the right-clicked entry. */
  editEntry(): void {
    const e = this.contextMenuEntry();
    if (!e) return;
    this.openEdit(e);
  }
  /** Open the group editor for the right-clicked group; its description, project
   *  and tags apply to every entry of the group. */
  editGroup(): void {
    const g = this.contextMenuGroup();
    if (!g) return;
    this.openEditGroup(g);
  }
  /** New entry that is an exact copy of the right-clicked entry (same day + group). */
  async duplicateEntry(): Promise<void> {
    const e = this.contextMenuEntry();
    if (!e) return;
    await this.entries.create({
      description: e.description,
      startedAt: e.startedAt,
      duration: e.duration,
      projectId: e.projectId,
      tagIds: e.tagIds,
      jiraKey: e.jiraKey,
    });
    await this.store.refresh();
  }

  /** "Log to Jira" (ticket 03) / "Re-log to Jira" (ticket 04): guarded by
   *  JiraSyncService — the label depends on whether the right-clicked entry is
   *  already synced. For multi-entry groups, the action covers the whole group. */
  readonly logToJiraLabel = computed(() => {
    const e = this.contextMenuEntry();
    if (!e) return "Log to Jira";
    const group = this.findGroupForEntry(e);
    if (group && group.entries.length > 1) {
      return jiraSynced(groupRepresentative(group))
        ? "Re-log to Jira"
        : "Log to Jira";
    }
    return jiraSynced(e) ? "Re-log to Jira" : "Log to Jira";
  });
  logToJira(): void {
    const e = this.contextMenuEntry();
    if (!e) return;
    const group = this.findGroupForEntry(e);
    if (group && group.entries.length > 1) {
      void this.jiraSync.openJiraSyncGroup(group);
    } else {
      void this.jiraSync.openJiraSync(e);
    }
  }

  /** Group-level "Log to Jira" label (for the group row context menu). */
  readonly groupLogToJiraLabel = computed(() => {
    const g = this.contextMenuGroup();
    if (!g) return "Log to Jira";
    return jiraSynced(groupRepresentative(g))
      ? "Re-log to Jira"
      : "Log to Jira";
  });
  groupLogToJira(): void {
    const g = this.contextMenuGroup();
    if (!g) return;
    void this.jiraSync.openJiraSyncGroup(g);
  }
  /** The group carries a Jira key, i.e. "Log to Jira" is usable. */
  groupMenuHasJiraKey(): boolean {
    const g = this.contextMenuGroup();
    if (!g) return false;
    return g.entries[0].jiraKey !== null && g.entries[0].jiraKey !== "";
  }
  onGroupJiraKeyHintHoverEnter(event: MouseEvent): void {
    if (this.groupMenuHasJiraKey()) return;
    const popover = this.jiraKeyHintPopover();
    if (!popover) return;
    popover.setOrigin(event.currentTarget as HTMLElement);
    popover.open();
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

  /** The right-clicked entry carries a Jira key, i.e. "Log to Jira" is usable.
   *  Without a key the menu item is disabled and hovering it explains why. */
  menuEntryHasJiraKey(): boolean {
    const e = this.contextMenuEntry();
    return e !== null && e.jiraKey !== null && e.jiraKey !== "";
  }
  /** Hovering the disabled "Log to Jira" item opens the hint popover, anchored
   *  to the item itself. */
  onJiraKeyHintHoverEnter(event: MouseEvent): void {
    if (this.menuEntryHasJiraKey()) return;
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
    this.contextMenuActiveKey.set(null);
    this.onJiraKeyHintHoverLeave();
  }
  private readonly deleteInFlight = signal(false);

  /** Two-step destructive delete: the first click only arms the item — the menu
   *  stays open and the label switches to "Confirm delete" — and the second click
   *  removes the right-clicked entry, or the whole group. The armed state is only
   *  released once the delete has settled, so a failure re-arms honestly instead of
   *  silently disarming. */
  onDeleteClick(): void {
    if (this.deleteInFlight()) return;
    if (!this.confirmDelete()) {
      this.confirmDelete.set(true);
      return;
    }
    this.deleteInFlight.set(true);
    void this.performDelete()
      .catch((err: unknown) => {
        reportFailure("Delete failed", err);
      })
      .finally(() => {
        this.deleteInFlight.set(false);
        this.confirmDelete.set(false);
      });
  }
  /** Delete the armed target: the whole group if a group menu was opened, else one entry. */
  private async performDelete(): Promise<void> {
    const g = this.contextMenuGroup();
    if (g) {
      const ids = g.entries.map((e) => e.id);
      const ok = await this.jiraSync.guardedDelete(ids, () =>
        this.entries.deleteGroup(ids),
      );
      this.contextMenuGroup.set(null);
      if (ok) await this.store.refresh();
      return;
    }
    const e = this.contextMenuEntry();
    if (!e) return;
    const ok = await this.jiraSync.guardedDelete([e.id], () =>
      this.entries.remove(e.id),
    );
    this.contextMenuEntry.set(null);
    if (ok) await this.store.refresh();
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
  readonly currentRate = computed<RoundingRate | null>(() => {
    if (!this.settings.roundingEnabled()) return null;
    const inc = this.settings.roundingIncrement();
    if (!Number.isInteger(inc) || inc <= 0) return null;
    return { increment: inc, mode: this.settings.roundingMode() };
  });

  /** Whether any entry in the day has a stale billed snapshot. */
  dayHasStale(day: DayGroup): boolean {
    const rate = this.currentRate();
    return day.groups.some((g) => g.entries.some((e) => isStale(e, rate)));
  }
  /** The day's entries that carry a valid Jira ticket key. Entries without a
   *  ticket have no effect on the day's sync status. */
  dayTicketedEntries(day: DayGroup): TimeEntry[] {
    return day.groups
      .flatMap((g) => g.entries)
      .filter((e) => normalizeJiraKey(e.jiraKey) !== null);
  }
  /** A ticketed entry is "good" when it is synced and not out of date (edited
   *  after its last sync). */
  private entrySyncedGood(e: TimeEntry): boolean {
    return jiraSynced(e) && !jiraOutOfDate(e);
  }
  /** True when the day has at least one ticketed entry and every ticketed entry
   *  is synced and not out of date. */
  dayFullyLogged(day: DayGroup): boolean {
    const t = this.dayTicketedEntries(day);
    return t.length > 0 && t.every((e) => this.entrySyncedGood(e));
  }
  /** True when the day has at least one ticketed entry and at least one is not
   *  synced yet or is out of date — the day is not fully synced. */
  dayNotFullySynced(day: DayGroup): boolean {
    const t = this.dayTicketedEntries(day);
    return t.length > 0 && t.some((e) => !this.entrySyncedGood(e));
  }
  /** The log-day button's icon for the day's Jira sync state: not fully synced
   *  (a ticketed entry missing or out of date) → amber slash; fully logged
   *  (every ticketed entry synced and current) → green check; no ticketed
   *  entries → the plain ticket. */
  dayJiraIcon(day: DayGroup): string {
    if (this.dayNotFullySynced(day)) return "lucideTicketSlash";
    if (this.dayFullyLogged(day)) return "lucideTicketCheck";
    return "lucideTicket";
  }
  /** The log-day button's full class list for the day's Jira sync state. */
  dayJiraButtonClass(day: DayGroup): string {
    const base =
      "mr-2 flex size-8 shrink-0 items-center justify-center self-center rounded transition-colors hover:bg-muted";
    const color = this.dayNotFullySynced(day)
      ? "text-amber-500 hover:text-amber-600"
      : this.dayFullyLogged(day)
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
  /** The day's billed total, or null when any entry has no billed value. */
  dayBilledTotal(day: DayGroup): number | null {
    if (day.groups.some((g) => g.entries.some((e) => e.billed === null))) {
      return null;
    }
    return day.groups.reduce(
      (sum, g) => sum + g.entries.reduce((s, e) => s + (e.billed ?? 0), 0),
      0,
    );
  }
  /** Billed style (no seconds) for the day's rounded total. */
  dayBilledFmt(seconds: number): string {
    return durationHm(seconds);
  }
  /** UI-only group collapse state (not persisted). Multi-entry rows start collapsed. */
  private readonly openState = signal<Record<string, boolean>>({});
  private readonly dayOpenState = signal<Record<string, boolean>>({});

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

  /** Only the row itself, not the nested buttons (keydown would bubble). */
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

  /** Every day section in the list. */
  readonly dayKeys = computed(() => this.days().map((d) => d.day));

  /** "Expand all" is only offered while at least one day is collapsed. */
  readonly anyDayCollapsed = computed(() =>
    this.dayKeys().some((day) => !this.isDayOpen(day)),
  );

  collapseAll(): void {
    const state: Record<string, boolean> = {};
    for (const day of this.dayKeys()) state[day] = false;
    this.dayOpenState.set(state);
  }

  expandAll(): void {
    const state: Record<string, boolean> = {};
    for (const day of this.dayKeys()) state[day] = true;
    this.dayOpenState.set(state);
  }
}

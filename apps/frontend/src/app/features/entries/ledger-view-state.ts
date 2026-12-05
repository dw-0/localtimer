import { computed, signal } from "@angular/core";
import { EntryGroup, TimeEntry } from "../../../data/domain";

/** The project/tag menu's act-on target: one entry, or a whole group. */
export interface RefTarget {
  ids: number[];
  projectId: number | null;
  tagIds: number[];
}

/**
 * The Ledger list's view state: what is expanded, which row a menu or an
 * inline editor acts on, whether a delete is armed, and whether the
 * back-to-top button is offered. Deliberately free of DOM and of Angular's
 * DOM APIs (no ElementRef, no events) — the component owns scrolling, the
 * template refs and the overlays and feeds this module intents; everything
 * here is testable through the interface alone.
 *
 * One instance per component instance: the state is per-list, not app state.
 */
export class LedgerViewState {
  /** The scroll offset past which the back-to-top button is offered. */
  static readonly BACK_TO_TOP_AT = 200;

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
  readonly showBackToTop = signal(false);
  private readonly deleteInFlight = signal(false);
  /** UI-only group collapse state (not persisted). Multi-entry rows start collapsed. */
  private readonly openGroups = signal<Record<string, boolean>>({});
  private readonly openDays = signal<Record<string, boolean>>({});

  /** The target's current project (null = none) — the menu checkmarks. */
  readonly menuProjectId = computed(() => this.refTarget()?.projectId ?? null);
  /** The target's current tag ids — the menu checkmarks. */
  readonly menuTagIds = computed(() => this.refTarget()?.tagIds ?? []);

  /** Right-click on an entry row: remember which entry the shared menu acts on,
   *  and aim the project/tag submenus and delete at that entry alone. */
  openEntryMenu(entry: TimeEntry): void {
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
  openGroupMenu(group: EntryGroup): void {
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

  /** Context menu closed: drop the row highlight. The target survives, since
   *  the overlay's item handlers can fire after the close. */
  closeContextMenu(): void {
    this.contextMenuActiveKey.set(null);
  }

  /** Make the project/tag menus act on this row's entry or group. */
  openRefMenu(target: RefTarget): void {
    this.refTarget.set(target);
  }

  /** The right-clicked entry carries a Jira key, i.e. "Log to Jira" is usable.
   *  Without a key the menu item is disabled and hovering it explains why. */
  menuEntryHasJiraKey(): boolean {
    const e = this.contextMenuEntry();
    return e !== null && e.jiraKey !== null && e.jiraKey !== "";
  }
  /** The group carries a Jira key, i.e. "Log to Jira" is usable. */
  groupMenuHasJiraKey(): boolean {
    const g = this.contextMenuGroup();
    if (!g) return false;
    return g.entries[0].jiraKey !== null && g.entries[0].jiraKey !== "";
  }

  /** Arm the description-only ("d:…") or key-only ("k:…") inline editor for
   *  the row/entry the anchor names. Replacing the anchor moves the open
   *  editor instead of stacking a second one. */
  startInlineEdit(anchor: string): void {
    this.inlineEditAnchor.set(anchor);
  }
  endInlineEdit(): void {
    this.inlineEditAnchor.set(null);
  }
  startTimeEdit(id: number): void {
    this.timeEditId.set(id);
  }
  endTimeEdit(): void {
    this.timeEditId.set(null);
  }

  /** The scroll offset decides the back-to-top button. */
  trackScroll(scrollTop: number): void {
    this.showBackToTop.set(scrollTop > LedgerViewState.BACK_TO_TOP_AT);
  }

  isGroupOpen(key: string): boolean {
    return this.openGroups()[key] ?? false;
  }
  toggleGroup(key: string): void {
    this.openGroups.update((m) => ({ ...m, [key]: !this.isGroupOpen(key) }));
  }

  isDayOpen(day: string): boolean {
    return this.openDays()[day] ?? true;
  }
  setDayOpen(day: string, open: boolean): void {
    this.openDays.update((m) => ({ ...m, [day]: open }));
  }
  /** "Collapse all" / "Expand all" from the day header's menu: the days the
   *  list currently renders. */
  collapseAll(days: string[]): void {
    this.setAllDaysOpen(days, false);
  }
  expandAll(days: string[]): void {
    this.setAllDaysOpen(days, true);
  }
  private setAllDaysOpen(days: string[], open: boolean): void {
    const state: Record<string, boolean> = {};
    for (const day of days) state[day] = open;
    this.openDays.set(state);
  }

  /** Two-step destructive delete: the first click only arms the item — the
   *  menu stays open and the label switches to "Confirm delete" — the second
   *  performs it. Returns true on the confirming click; while a delete is in
   *  flight further clicks are ignored, so the armed state is only released
   *  once it has settled ({@link endDelete}) and a failure re-arms honestly
   *  instead of silently disarming. */
  clickDelete(): boolean {
    if (this.deleteInFlight()) return false;
    if (!this.confirmDelete()) {
      this.confirmDelete.set(true);
      return false;
    }
    this.deleteInFlight.set(true);
    return true;
  }
  /** The delete attempt settled (however it went): disarm and unlock. */
  endDelete(): void {
    this.deleteInFlight.set(false);
    this.confirmDelete.set(false);
  }
}

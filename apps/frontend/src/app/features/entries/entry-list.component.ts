import { NgTemplateOutlet } from "@angular/common";
import {
  afterNextRender,
  Component,
  computed,
  Directive,
  ElementRef,
  inject,
  Injector,
  OnDestroy,
  runInInjectionContext,
  signal,
  TemplateRef,
  viewChild,
  type Signal,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowUpToLine,
  lucideBarChart3,
  lucideCalendar,
  lucideChevronsDownUp,
  lucideChevronsUpDown,
  lucideCopy,
  lucideFolder,
  lucidePencil,
  lucidePlay,
  lucidePlus,
  lucideTag,
  lucideTrash2,
} from "@ng-icons/lucide";
import { HlmCalendar } from "@spartan-ng/helm/calendar";
import { HlmContextMenuImports } from "@spartan-ng/helm/context-menu";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmDropdownMenuImports } from "@spartan-ng/helm/dropdown-menu";
import {
  HlmEmpty,
  HlmEmptyContent,
  HlmEmptyDescription,
  HlmEmptyTitle,
} from "@spartan-ng/helm/empty";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import {
  DayGroup,
  EntryGroup,
  groupedByDay,
  projectTotalsForDay,
  TimeEntry,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import {
  clock,
  dayLabel,
  durationHms,
  parseDuration,
  shortDay,
  toLocalIso,
} from "../../core/time";
import { reportFailure, safeRun } from "../../shared/errors";
import { ReferenceCreateDialog } from "../../shared/reference-create-dialog.component";
import { ProjectBadge } from "../projects/project-badge.component";
import { TagChip } from "../tags/tag-chip.component";
import {
  describeSuggestions,
  type Suggestion,
} from "../timer/description-suggestions";
import { Timer } from "../timer/timer";
import { DescriptionSuggestionList } from "./description-suggestion-list.component";
import {
  endSeconds,
  EntryEditDialog,
  retimeEndSeconds,
} from "./entry-edit-dialog.component";
import { EntryGroupEditDialog } from "./entry-group-edit-dialog.component";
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
      lucideCalendar,
      lucideChevronsDownUp,
      lucideChevronsUpDown,
      lucideCopy,
      lucideFolder,
      lucidePencil,
      lucidePlay,
      lucidePlus,
      lucideTag,
      lucideTrash2,
    }),
  ],
  imports: [
    LoadOlderSentinel,
    NgTemplateOutlet,
    NgIcon,
    ProjectBadge,
    TagChip,
    DescriptionSuggestionList,
    HlmCalendar,
    HlmContextMenuImports,
    HlmDropdownMenuImports,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyTitle,
    HlmPopoverImports,
  ],
  templateUrl: "./entry-list.component.html",
})
export class EntryList {
  readonly store = inject(TimeStore);
  private readonly injector = inject(Injector);
  private readonly entries = inject(EntriesService);
  private readonly dialog = inject(HlmDialogService);
  private readonly timer = inject(Timer);

  /** Inline time editor: the entry whose start/end/duration are being edited
   *  inline right now, if any (at most one at a time). */
  readonly timeEditId = signal<number | null>(null);
  private readonly timeEditStart = signal<Date | null>(null);
  /** Bumped after a calendar pick/deselect so the calendar values emit a
   *  fresh reference (Brain clears its internal selection on click). */
  private readonly timeEditDateVersion = signal(0);
  readonly timeEditDurSecs = signal(0);
  readonly timeEditDurText = signal("");
  /** The row whose description is currently being edited inline, if any.
   * "e:<id>" for a single/child entry, "g:<key>" for a multi-entry group. */
  readonly descEditAnchor = signal<string | null>(null);
  readonly descEditIds = signal<number[]>([]);
  readonly descEditText = signal("");
  private readonly descEditOriginal = signal("");
  /** The entry's project/tags at edit start: a picked suggestion must only
   *  write them when they actually differ. */
  private readonly descEditOriginalProject = signal<number | null>(null);
  private readonly descEditOriginalTags = signal<number[]>([]);
  /** Header-style autocomplete for the inline description input: the list
   *  opens on a real change from the value at focus, not on plain focus. */
  readonly descInputFocused = signal(false);
  private readonly descSuggestionBaseline = signal("");
  readonly activeDescSuggestion = signal(0);
  readonly descSuggestions = computed(() =>
    describeSuggestions(this.descEditText(), this.store.suggestionHistory()),
  );
  readonly showDescSuggestions = computed(
    () =>
      this.descInputFocused() &&
      this.descEditText() !== this.descSuggestionBaseline() &&
      this.descSuggestions().length > 0,
  );
  /** The entry a right-click context menu was opened on, if any
   *  (duplicate/delete act on the whole entry). */
  readonly contextMenuEntry = signal<TimeEntry | null>(null);
  /** The group a right-click context menu was opened on, if any
   *  (edit/delete act on every entry of the group). */
  readonly contextMenuGroup = signal<EntryGroup | null>(null);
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

  onScroll(): void {
    const show = this.list().nativeElement.scrollTop > EntryList.BACK_TO_TOP_AT;
    if (show !== this.showBackToTop()) this.showBackToTop.set(show);
  }

  scrollToTop(): void {
    this.list().nativeElement.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** At most one inline time editor exists at a time (child + single rows). */
  private readonly timeStartInput =
    viewChild<ElementRef<HTMLInputElement>>("timeStartInput");
  /** At most one inline description input exists at a time. */
  private readonly descInput =
    viewChild<ElementRef<HTMLInputElement>>("descInput");

  /** Inline-edit one entry's description (single or child row). */
  startDescEditEntry(entry: TimeEntry): void {
    this.descEditAnchor.set("e:" + entry.id);
    this.descEditIds.set([entry.id]);
    this.descEditOriginal.set(entry.description);
    this.descEditOriginalProject.set(entry.projectId);
    this.descEditOriginalTags.set(entry.tagIds);
    this.descEditText.set(entry.description);
    this.focusLatestInput(() => this.descInput());
  }

  /** Inline-edit the shared description of a multi-entry group (group row). */
  startDescEditGroup(group: EntryGroup): void {
    this.descEditAnchor.set("g:" + group.key);
    this.descEditIds.set(group.entries.map((e) => e.id));
    this.descEditOriginal.set(group.description);
    this.descEditOriginalProject.set(group.projectId);
    this.descEditOriginalTags.set(group.tagIds);
    this.descEditText.set(group.description);
    this.focusLatestInput(() => this.descInput());
  }

  // `autofocus` in a template sets the property after insertion, which browsers
  // ignore — focus the freshly rendered input explicitly.
  private focusLatestInput(
    getRef: () => ElementRef<HTMLInputElement> | HTMLElement | null | undefined,
  ): void {
    runInInjectionContext(this.injector, () =>
      afterNextRender(() => {
        const ref = getRef();
        // dev JIT hands back an ElementRef, AOT the element itself
        const el =
          ref instanceof HTMLElement
            ? (ref as unknown as HTMLInputElement)
            : ref?.nativeElement;
        el?.focus();
        el?.select();
      }),
    );
  }

  onDescInput(e: Event): void {
    this.descEditText.set((e.target as HTMLInputElement).value);
    this.descInputFocused.set(true);
    this.activeDescSuggestion.set(0);
  }

  /** Inline-edit an entry's start day/time, end day/time and duration. */
  startEditTime(entry: TimeEntry): void {
    this.timeEditId.set(entry.id);
    this.timeEditStart.set(new Date(entry.startedAt));
    this.timeEditDurSecs.set(entry.duration);
    this.timeEditDurText.set(durationHms(entry.duration));
    this.focusLatestInput(() => this.timeStartInput());
  }

  readonly timeEditEnd = computed(() => {
    const s = this.timeEditStart();
    return s ? new Date(s.getTime() + this.timeEditDurSecs() * 1000) : null;
  });
  readonly timeEditEndClock = computed(() => {
    const e = this.timeEditEnd();
    return e ? clock(e) : "";
  });
  readonly timeEditStartHm = computed(() => {
    const s = this.timeEditStart();
    return s ? clock(s) : "";
  });
  /** Calendar value for the start-day popover; a fresh reference after each
   *  pick so Brain re-asserts the highlight. */
  readonly timeEditStartCal = computed(() => {
    this.timeEditDateVersion();
    const s = this.timeEditStart();
    return s ? new Date(s.getFullYear(), s.getMonth(), s.getDate()) : null;
  });
  readonly timeEditEndCal = computed(() => {
    this.timeEditDateVersion();
    const e = this.timeEditEnd();
    return e ? new Date(e.getFullYear(), e.getMonth(), e.getDate()) : null;
  });
  readonly timeEditStartDayLabel = computed(() => {
    const s = this.timeEditStart();
    return s ? shortDay(s) : "";
  });
  readonly timeEditEndDayLabel = computed(() => {
    const e = this.timeEditEnd();
    return e ? shortDay(e) : "";
  });
  /** Future days are disabled in both calendars; today stays selectable. */
  readonly maxDate = new Date();

  /** Start time is the edit granularity; keep the stored seconds unless the
   *  time actually changes (same rule as the edit dialog). */
  onTimeEditStartChange(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    const s = this.timeEditStart();
    if (!m || !s) return;
    const n = new Date(s);
    n.setHours(+m[1], +m[2], v === clock(s) ? s.getSeconds() : 0, 0);
    this.timeEditStart.set(n);
  }

  /** Pick the start day (calendar); the time of day carries over, as in the
   *  edit dialog. */
  onTimeEditStartDatePick(d: Date | null): void {
    if (!d) {
      this.timeEditDateVersion.update((v) => v + 1);
      return;
    }
    const s = this.timeEditStart();
    if (!s) return;
    const n = new Date(s);
    n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
    this.timeEditStart.set(n);
  }

  /** End time is editable; duration becomes end - start (dialog semantics:
   *  keep the end day, roll forward when the time lands before the start). */
  onTimeEditEndChange(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    const s = this.timeEditStart();
    const end = this.timeEditEnd();
    if (!m || !s || !end) return;
    const day = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    const secs = retimeEndSeconds(s, day, +m[1], +m[2]);
    this.timeEditDurSecs.set(secs);
    this.timeEditDurText.set(durationHms(secs));
  }

  /** Pick the end day (calendar, multi-day entries); keep the end time. */
  onTimeEditEndDatePick(d: Date | null): void {
    if (!d) {
      this.timeEditDateVersion.update((v) => v + 1);
      return;
    }
    const s = this.timeEditStart();
    const end = this.timeEditEnd();
    if (!s || !end) return;
    const secs = endSeconds(s, d, end.getHours(), end.getMinutes());
    this.timeEditDurSecs.set(secs);
    this.timeEditDurText.set(durationHms(secs));
  }

  onTimeEditDurInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    // digits and ":" only, at most HH:MM:SS (same as the edit dialog)
    let v = el.value.replace(/[^0-9:]/g, "");
    const parts = v.split(":");
    if (parts.length > 3) v = parts.slice(0, 3).join(":");
    if (v !== el.value) el.value = v;
    this.timeEditDurText.set(v);
    // empty or unparseable text keeps the previous duration instead of zeroing
    if (v.trim()) {
      const secs = parseDuration(v);
      if (secs !== null) this.timeEditDurSecs.set(secs);
    }
  }

  /** Normalize the duration text to the parsed value on blur. */
  onTimeEditDurBlur(): void {
    this.timeEditDurText.set(durationHms(this.timeEditDurSecs()));
  }

  /** Enter commits, Escape cancels; the row's handlers must not see the key. */
  onTimeEditKeydown(e: KeyboardEvent): void {
    if (e.key === "Enter") {
      e.preventDefault();
      safeRun("Update failed", () => this.commitEditTime());
    } else if (e.key === "Escape") {
      this.cancelEditTime();
    }
    e.stopPropagation();
  }

  /** Leaving the editor commits; moving between its fields or into the open
   *  calendar popover does not. The popover opens + auto-focuses
   *  synchronously in real browsers, so `relatedTarget` on the focusout
   *  doesn't reliably say where focus lands — decide one tick later from the
   *  active element instead. */
  onTimeEditBlur(e: FocusEvent): void {
    const next = e.relatedTarget as Element | null;
    if (next?.closest(".time-edit")) return; // moved between fields
    setTimeout(() => {
      const ae = document.activeElement;
      if (
        ae instanceof Element &&
        (ae.closest(".time-edit") || ae.closest(".cdk-overlay-container"))
      )
        return;
      safeRun("Update failed", () => this.commitEditTime());
    }, 0);
  }

  /** Persist the edited start + duration; unchanged is a no-op. */
  async commitEditTime(): Promise<void> {
    const id = this.timeEditId();
    const s = this.timeEditStart();
    if (id === null || s === null) return;
    this.timeEditId.set(null);
    const entry = this.store.entries().find((e) => e.id === id);
    if (!entry) return;
    const startedAt = toLocalIso(s);
    if (
      startedAt === entry.startedAt &&
      this.timeEditDurSecs() === entry.duration
    )
      return;
    await this.entries.update(id, {
      startedAt,
      duration: this.timeEditDurSecs(),
    });
    await this.store.refresh();
  }

  cancelEditTime(): void {
    this.timeEditId.set(null);
  }

  onDescFocus(): void {
    this.descInputFocused.set(true);
    this.descSuggestionBaseline.set(this.descEditText());
  }

  /** Arrow keys move the highlighted suggestion while the list is open. */
  onDescKeydown(e: KeyboardEvent): void {
    if (!this.showDescSuggestions()) return;
    const n = this.descSuggestions().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      this.activeDescSuggestion.update((i) => (i + d + n) % n);
    }
  }

  /** Escape: close the suggestion list if open, else cancel the edit. */
  onDescEscape(): void {
    if (this.showDescSuggestions()) this.descInputFocused.set(false);
    else this.cancelDescEdit();
  }

  /** Enter: pick the highlighted suggestion if the list is open, else commit. */
  onDescEnter(): void {
    if (this.showDescSuggestions()) {
      const s = this.descSuggestions()[this.activeDescSuggestion()];
      if (s) safeRun("Update failed", () => this.pickDescSuggestion(s));
    } else {
      safeRun("Update failed", () => this.commitDescEdit());
    }
  }

  /** Picked suggestion: its description, project and tags ride along —
   *  same as the header's picker. */
  async pickDescSuggestion(s: Suggestion): Promise<void> {
    this.descInputFocused.set(false);
    this.descEditText.set(s.description);
    await this.commitDescEdit(s);
  }

  /** Enter/blur: persist the new description — with a picked suggestion's
   *  project + tags riding along. A no-op when nothing changed. */
  async commitDescEdit(picked?: {
    projectId: number | null;
    tagIds: number[];
  }): Promise<void> {
    if (!this.descEditAnchor()) return;
    this.descEditAnchor.set(null);
    const v = this.descEditText();
    const descChanged = v !== this.descEditOriginal();
    const projectChanged =
      picked !== undefined &&
      picked.projectId !== this.descEditOriginalProject();
    const tagsChanged =
      picked !== undefined &&
      picked.tagIds.join(",") !== this.descEditOriginalTags().join(",");
    if (!descChanged && !projectChanged && !tagsChanged) return;
    await this.entries.updateGroup(this.descEditIds(), {
      description: v,
      ...(picked !== undefined
        ? { projectId: picked.projectId, tagIds: picked.tagIds }
        : {}),
    });
    await this.store.refresh();
  }

  cancelDescEdit(): void {
    this.descEditAnchor.set(null);
  }

  /** New tracking run with this entry's exact description/project/tags. */
  restart(
    description: string,
    tagIds: number[],
    projectId: number | null,
  ): void {
    this.timer.start(description, tagIds, projectId);
  }

  /** Right-click on an entry row: remember which entry the shared menu acts on. */
  setContextMenuEntry(entry: TimeEntry): void {
    this.confirmDelete.set(false);
    this.contextMenuGroup.set(null);
    this.contextMenuEntry.set(entry);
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
    });
    await this.store.refresh();
  }

  /** Whether the armed delete is mid-flight; extra clicks must not re-arm or double-fire. */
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
      await this.entries.deleteGroup(g.entries.map((e) => e.id));
      this.contextMenuGroup.set(null);
      await this.store.refresh();
      return;
    }
    const e = this.contextMenuEntry();
    if (!e) return;
    await this.entries.remove(e.id);
    this.contextMenuEntry.set(null);
    await this.store.refresh();
  }

  readonly days = computed(() => groupedByDay(this.store.entries()));
  readonly dayLabel = dayLabel;

  /** Timer-style 00:00:00 for entries and group totals. */
  timeFmt(seconds: number): string {
    return durationHms(seconds);
  }

  /** Per-day summary, same 00:00:00 format. */
  dayTotalFmt(seconds: number): string {
    return durationHms(seconds);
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

  /** The per-project breakdown of a day (stacked bar, rows, budget line). */
  openReport(day: DayGroup): void {
    this.dialog.open(ProjectDayDialog, {
      context: { day, totals: projectTotalsForDay(day) },
    });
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

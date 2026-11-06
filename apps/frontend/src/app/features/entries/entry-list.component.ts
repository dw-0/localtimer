import {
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
  type Signal,
  viewChild,
  afterNextRender,
} from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowUpToLine,
  lucideBarChart3,
  lucideChevronsDownUp,
  lucideChevronsUpDown,
  lucideCopy,
  lucideFolder,
  lucidePlay,
  lucidePlus,
  lucideTag,
  lucideTrash2,
} from "@ng-icons/lucide";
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
  DayGroup,
  EntryGroup,
  groupedByDay,
  projectTotalsForDay,
  TimeEntry,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import {
  dayLabel,
  durationHms,
  parseDuration,
} from "../../core/time";
import { ProjectBadge } from "../projects/project-badge.component";
import { TagChip } from "../tags/tag-chip.component";
import {
  describeSuggestions,
  type Suggestion,
} from "../timer/description-suggestions";
import { Timer } from "../timer/timer";
import { EntryEditDialog } from "./entry-edit-dialog.component";
import { DescriptionSuggestionList } from "./description-suggestion-list.component";
import { EntryGroupEditDialog } from "./entry-group-edit-dialog.component";
import { ProjectDayDialog } from "./project-day-dialog.component";
import { ReferenceCreateDialog } from "../../shared/reference-create-dialog.component";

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
      if (obs.some((e) => e.isIntersecting)) void this.prefetch();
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
 * copy of the parent's description + tags. All durations render in timer
 * format (00:00:00). Clicking a description or the duration of a single or
 * child entry row edits it inline (a multi-entry group row's description
 * edits the whole group); clicking the rest of a row opens the edit dialog.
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
      lucidePlay,
      lucidePlus,
      lucideTag,
      lucideTrash2,
    }),
  ],
  imports: [
    LoadOlderSentinel,
    NgIcon,
    ProjectBadge,
    TagChip,
    DescriptionSuggestionList,
    HlmContextMenuImports,
    HlmDropdownMenuImports,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyTitle,
  ],
  templateUrl: "./entry-list.component.html",
})
export class EntryList {
  readonly store = inject(TimeStore);
  private readonly injector = inject(Injector);
  private readonly entries = inject(EntriesService);
  private readonly dialog = inject(HlmDialogService);
  private readonly timer = inject(Timer);

  /** The entry whose duration is currently being edited inline, if any. */
  readonly editingId = signal<number | null>(null);
  readonly editText = signal("");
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
  /** The entry a right-click context menu was opened on, if any. */
  readonly contextMenuEntry = signal<TimeEntry | null>(null);
  /** The scroll position past which the back-to-top button is offered. */
  private static readonly BACK_TO_TOP_AT = 200;
  readonly showBackToTop = signal(false);
  private readonly list: Signal<ElementRef<Element>> = viewChild.required("list", {
    read: ElementRef,
  });
  /** Sub-menu templates for the entry context menu (project / tags). */
  readonly projectSubMenuRef = viewChild<TemplateRef<unknown>>("projectSubMenu");
  readonly tagSubMenuRef = viewChild<TemplateRef<unknown>>("tagSubMenu");

  onScroll(): void {
    const show = this.list().nativeElement.scrollTop > EntryList.BACK_TO_TOP_AT;
    if (show !== this.showBackToTop()) this.showBackToTop.set(show);
  }

  scrollToTop(): void {
    this.list().nativeElement.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** At most one inline duration input exists at a time (child + single rows). */
  private readonly durInput =
    viewChild<ElementRef<HTMLInputElement>>("durInput");
  /** At most one inline description input exists at a time. */
  private readonly descInput =
    viewChild<ElementRef<HTMLInputElement>>("descInput");

  startEdit(entry: TimeEntry): void {
    this.editText.set(durationHms(entry.duration));
    this.editingId.set(entry.id);
    this.focusLatestInput(() => this.durInput());
  }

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
    getRef: () =>
      | ElementRef<HTMLInputElement>
      | HTMLElement
      | null
      | undefined,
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

  onEditFocus(e: Event): void {
    (e.target as HTMLInputElement).select();
  }

  onEditInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    // digits and ":" only, at most HH:MM:SS (same as the edit dialog)
    let v = el.value.replace(/[^0-9:]/g, "");
    const parts = v.split(":");
    if (parts.length > 3) v = parts.slice(0, 3).join(":");
    if (v !== el.value) el.value = v;
    this.editText.set(v);
  }

  /** Enter/blur: persist a valid new duration; empty or unchanged is a no-op. */
  async commitEdit(entry: TimeEntry): Promise<void> {
    if (this.editingId() !== entry.id) return;
    this.editingId.set(null);
    const v = this.editText();
    if (!v.trim()) return;
    const secs = parseDuration(v);
    if (secs === null || secs === entry.duration) return;
    await this.entries.update(entry.id, { duration: secs });
    await this.store.refresh();
  }

  cancelEdit(): void {
    this.editingId.set(null);
  }

  onDescInput(e: Event): void {
    this.descEditText.set((e.target as HTMLInputElement).value);
    this.descInputFocused.set(true);
    this.activeDescSuggestion.set(0);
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
      if (s) void this.pickDescSuggestion(s);
    } else {
      void this.commitDescEdit();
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
  async commitDescEdit(
    picked?: { projectId: number | null; tagIds: number[] },
  ): Promise<void> {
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
    this.contextMenuEntry.set(entry);
  }

  /** The context entry's current project (null = none) — the menu checkmarks. */
  readonly menuProjectId = computed(
    () => this.contextMenuEntry()?.projectId ?? null,
  );
  /** The context entry's current tag ids — the menu checkmarks. */
  readonly menuTagIds = computed(() => this.contextMenuEntry()?.tagIds ?? []);

  /** Assign (or clear, null) the context entry's project from the menu. */
  setEntryProject(projectId: number | null): void {
    const e = this.contextMenuEntry();
    if (!e || e.projectId === projectId) return;
    void this.entries.update(e.id, { projectId }).then(() => this.store.refresh());
  }

  /** Toggle one tag on the context entry. The toggle re-keys the row's group,
   * re-rendering it and closing the menu with it. */
  toggleEntryTag(tagId: number): void {
    const e = this.contextMenuEntry();
    if (!e) return;
    const has = e.tagIds.includes(tagId);
    const tagIds = has
      ? e.tagIds.filter((id) => id !== tagId)
      : [...e.tagIds, tagId];
    void this.entries.update(e.id, { tagIds }).then(() => this.store.refresh());
  }

  /** Create (or reuse) a project and assign it to the context entry. */
  createProjectForEntry(): void {
    const e = this.contextMenuEntry();
    if (!e) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "projects",
        onCreated: async (id: number) => {
          await this.entries.update(e.id, { projectId: id });
          await this.store.refresh();
        },
      },
      contentClass: "sm:max-w-xs",
    });
  }

  /** Create (or reuse) a tag and add it to the context entry. */
  createTagForEntry(): void {
    const e = this.contextMenuEntry();
    if (!e) return;
    this.dialog.open(ReferenceCreateDialog, {
      context: {
        kind: "tags",
        onCreated: async (id: number) => {
          if (!e.tagIds.includes(id)) {
            await this.entries.update(e.id, { tagIds: [...e.tagIds, id] });
          }
          await this.store.refresh();
        },
      },
      contentClass: "sm:max-w-xs",
    });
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

  /** Permanently remove the right-clicked entry. */
  async deleteEntry(): Promise<void> {
    const e = this.contextMenuEntry();
    if (!e) return;
    await this.entries.remove(e.id);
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

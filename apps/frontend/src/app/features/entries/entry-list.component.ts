import { Component, computed, effect, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronDown } from "@ng-icons/lucide";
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
import {
  EntryGroup,
  Project,
  Tag,
  TimeEntry,
  groupedByDay,
  roundSeconds,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { ProjectsService } from "../../../data/projects.service";
import { TagsService } from "../../../data/tags.service";
import { EntriesChanged } from "../../core/entries-changed";
import { dayLabel, fmtDaySummary, fmtHms } from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import { ProjectBadge } from "../projects/project-badge.component";
import { TagChip } from "../tags/tag-chip.component";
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
  providers: [provideIcons({ lucideChevronDown })],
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
  private readonly entries = inject(EntriesService);
  private readonly tagsService = inject(TagsService);
  private readonly projectsService = inject(ProjectsService);
  private readonly changed = inject(EntriesChanged);
  private readonly dialog = inject(HlmDialogService);
  private readonly appSettings = inject(AppSettings);

  readonly list = signal<TimeEntry[]>([]);
  readonly tags = signal<Tag[]>([]);
  readonly projects = signal<Project[]>([]);
  readonly days = computed(() => groupedByDay(this.list()));
  readonly dayLabel = dayLabel;

  /**
   * Timer-style 00:00:00 for entries and group totals. Display rounding is a
   * live setting; the signal read keeps the template reactive.
   */
  timeFmt(seconds: number): string {
    return fmtHms(roundSeconds(seconds, this.appSettings.rounding()) * 1000);
  }

  /** Per-day summary: "1 h 30 min". */
  dayTotalFmt(seconds: number): string {
    return fmtDaySummary(roundSeconds(seconds, this.appSettings.rounding()));
  }
  /** UI-only group collapse state (not persisted). Multi-entry rows start collapsed. */
  private readonly openState = signal<Record<string, boolean>>({});
  private readonly dayOpenState = signal<Record<string, boolean>>({});
  private loadId = 0;

  constructor() {
    effect(() => {
      this.changed.version();
      void this.load();
    });
  }

  async load(): Promise<void> {
    const id = ++this.loadId;
    const [entries, tags, projects] = await Promise.all([
      this.entries.list(),
      this.tagsService.list(),
      this.projectsService.list(),
    ]);
    if (id !== this.loadId) return;
    this.list.set(entries);
    this.tags.set(tags);
    this.projects.set(projects);
  }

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

  tagById(id: number): Tag {
    return (
      this.tags().find((t) => t.id === id) ?? { id, label: "?", color: null }
    );
  }

  projectById(id: number): Project {
    return (
      this.projects().find((p) => p.id === id) ?? { id, name: "?", color: null }
    );
  }
}

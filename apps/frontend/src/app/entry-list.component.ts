import { Component, computed, effect, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePencil } from "@ng-icons/lucide";
import { HlmBadge } from "@spartan-ng/helm/badge";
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
import { Tag, TimeEntry, groupedByDay, roundSeconds } from "../data/domain";
import { EntriesService } from "../data/entries.service";
import { TagsService } from "../data/tags.service";
import { AppSettings } from "./app-settings";
import { EntriesChanged } from "./entries-changed";
import { EntryEditDialog } from "./entry-edit-dialog.component";
import { dayLabel, fmtDaySummary, fmtHms } from "./time";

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
  providers: [provideIcons({ lucidePencil })],
  imports: [
    NgIcon,
    HlmBadge,
    HlmCollapsible,
    HlmCollapsibleContent,
    HlmCollapsibleTrigger,
    HlmEmpty,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyTitle,
  ],
  template: `
    <div class="h-full overflow-y-auto">
      @if (list().length === 0) {
        <div class="p-8">
          <div hlmEmpty class="max-w-sm border-0 px-0 py-16">
            <hlm-empty-content class="gap-1">
              <div hlmEmptyTitle class="text-base font-medium">
                No entries yet
              </div>
              <div hlmEmptyDescription class="text-sm text-muted-foreground">
                Start the timer above to record your first entry.
              </div>
            </hlm-empty-content>
          </div>
        </div>
      } @else {
        @for (day of days(); track day.day) {
          <section class="px-4 py-2">
            <div
              class="flex items-center gap-2 border-y bg-muted/30 px-2 py-1.5">
              <span class="text-xs font-semibold">{{ dayLabel(day.day) }}</span>
              <span class="ml-auto text-xs text-muted-foreground tabular-nums">
                {{ dayTotalFmt(day.totalSeconds) }}
              </span>
            </div>
            @for (g of day.groups; track g.key) {
              @if (g.entries.length > 1) {
                <div
                  hlmCollapsible
                  class="mt-1"
                  [expanded]="isOpen(g.key)"
                  (expandedChange)="setOpen(g.key, $event)">
                  <div
                    class="flex w-full items-center gap-2 rounded-md px-2 py-2">
                    <button
                      hlmCollapsibleTrigger
                      class="shrink-0 rounded border border-border bg-muted/40 px-1.5 py-0.5 text-xs text-muted-foreground tabular-nums transition-colors hover:bg-muted"
                      [attr.aria-label]="'Show or hide entries'">
                      {{ g.entries.length }}
                    </button>
                    <div class="flex min-w-0 flex-col gap-1">
                      <span class="truncate text-sm">
                        @if (g.description) {
                          {{ g.description }}
                        } @else {
                          <span class="text-muted-foreground italic"
                            >(no description)</span
                          >
                        }
                      </span>
                      <span class="flex min-w-0 flex-wrap items-center gap-1">
                        @for (id of g.tagIds; track id) {
                          @let t = tagById(id);
                          <span
                            hlmBadge
                            variant="secondary"
                            [style.background]="t.color ? t.color + '26' : null"
                            [style.color]="t.color"
                            [style.borderColor]="t.color ? t.color + '40' : null">
                            {{ t.label }}
                          </span>
                        }
                      </span>
                    </div>
                    <span
                      class="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                      {{ timeFmt(g.totalSeconds) }}
                    </span>
                  </div>
                  <div hlmCollapsibleContent class="mt-0.5 ml-9 flex flex-col">
                    @for (e of g.entries; track e.id) {
                      <button
                        class="group flex w-full items-center gap-2 rounded-md py-2 pr-2 pl-2 text-left transition-colors hover:bg-muted/50 focus-visible:outline-1"
                        [attr.aria-label]="'Edit entry'"
                        (click)="openEdit(e)">
                        <div class="flex min-w-0 flex-col gap-1">
                          <span class="truncate text-xs">
                            @if (g.description) {
                              {{ g.description }}
                            } @else {
                              <span class="text-muted-foreground italic"\n                                >(no description)</span
                              >
                            }
                          </span>
                          <span class="flex min-w-0 flex-wrap items-center gap-1">
                            @for (id of g.tagIds; track id) {
                              @let t = tagById(id);
                              <span
                                hlmBadge
                                variant="secondary"
                                [style.background]="t.color ? t.color + '26' : null"
                                [style.color]="t.color"
                                [style.borderColor]="t.color ? t.color + '40' : null">
                                {{ t.label }}
                              </span>
                            }
                          </span>
                        </div>
                        <span
                          class="ml-auto shrink-0 text-xs text-foreground tabular-nums">
                          {{ timeFmt(e.duration) }}
                        </span>
                        <ng-icon
                          name="lucidePencil"
                          class="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
                      </button>
                    }
                  </div>
                </div>
              } @else {
                <button
                  class="mt-1 flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted/50"
                  [attr.aria-label]="'Edit entry'"
                  (click)="openEdit(g.entries[0])">
                  <div class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-sm">
                      @if (g.description) {
                        {{ g.description }}
                      } @else {
                        <span class="text-muted-foreground italic"
                          >(no description)</span
                        >
                      }
                    </span>
                    <span class="flex min-w-0 flex-wrap items-center gap-1">
                      @for (id of g.tagIds; track id) {
                        @let t = tagById(id);
                        <span
                          hlmBadge
                          variant="secondary"
                          [style.background]="t.color ? t.color + '26' : null"
                          [style.color]="t.color"
                          [style.borderColor]="t.color ? t.color + '40' : null">
                          {{ t.label }}
                        </span>
                      }
                    </span>
                  </div>
                  <span
                    class="ml-auto shrink-0 text-xs text-foreground tabular-nums">
                    {{ timeFmt(g.entries[0].duration) }}
                  </span>
                </button>
              }
            }
          </section>
        }
      }
    </div>
  `,
})
export class EntryList {
  private readonly entries = inject(EntriesService);
  private readonly tagsService = inject(TagsService);
  private readonly changed = inject(EntriesChanged);
  private readonly dialog = inject(HlmDialogService);
  private readonly appSettings = inject(AppSettings);

  readonly list = signal<TimeEntry[]>([]);
  readonly tags = signal<Tag[]>([]);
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
  private loadId = 0;

  constructor() {
    effect(() => {
      this.changed.version();
      void this.load();
    });
  }

  async load(): Promise<void> {
    const id = ++this.loadId;
    const [entries, tags] = await Promise.all([
      this.entries.list(),
      this.tagsService.list(),
    ]);
    if (id !== this.loadId) return;
    this.list.set(entries);
    this.tags.set(tags);
  }

  openEdit(e: TimeEntry): void {
    this.dialog.open(EntryEditDialog, {
      context: { entry: e },
    });
  }

  isOpen(key: string): boolean {
    return this.openState()[key] ?? false;
  }

  setOpen(key: string, open: boolean): void {
    this.openState.update((m) => ({ ...m, [key]: open }));
  }

  tagById(id: number): Tag {
    return (
      this.tags().find((t) => t.id === id) ?? { id, label: "?", color: null }
    );
  }
}

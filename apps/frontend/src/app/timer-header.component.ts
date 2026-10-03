import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucidePlay,
  lucideSettings,
  lucideSquare,
  lucideTags,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmComboboxImports } from "@spartan-ng/helm/combobox";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { Tag, toLocalIso } from "../data/domain";
import { EntriesService } from "../data/entries.service";
import { TagsService } from "../data/tags.service";
import { EntriesChanged } from "./entries-changed";
import { SettingsDialog } from "./settings-dialog.component";
import { TagManagerDialog } from "./tag-manager-dialog.component";
import { fmtHms } from "./time";

interface RunningEntry {
  description: string;
  /** epoch ms */
  startedAt: number;
  tagIds: number[];
}

/** Sentinel prefix for the combobox "Create" row; resolved to a real tag in setTags. */
const CREATE_PREFIX = "new:";

@Component({
  selector: "app-timer-header",
  providers: [
    provideIcons({
      lucidePlay,
      lucideSquare,
      lucideTags,
      lucideSettings,
    }),
  ],
  imports: [NgIcon, HlmButton, HlmInput, HlmComboboxImports],
  template: `
    <div class="flex flex-col gap-2 px-4 py-3">
      <!-- row 1: wordmark + actions -->
      <div class="mx-auto flex w-full max-w-3xl items-center justify-between">
        <div class="flex items-center gap-2">
          <span class="size-2 rounded-full bg-primary"></span>
          <span class="text-sm font-semibold">Localtime</span>
        </div>
        <div class="flex items-center gap-1">
          <button hlmBtn variant="ghost" size="sm" (click)="openTags()">
            <ng-icon name="lucideTags" />
            Tags
          </button>
          <button
            hlmBtn
            variant="ghost"
            size="icon-sm"
            [attr.aria-label]="'Settings'"
            (click)="openSettings()">
            <ng-icon name="lucideSettings" />
          </button>
        </div>
      </div>

      <!-- row 2: the timer -->
      <div class="mx-auto w-full max-w-3xl">
        @if (running()) {
          <div class="flex items-center gap-3">
            <input
              hlmInput
              class="h-10 min-w-0 flex-1 border-l-2 border-l-primary"
              placeholder="(no description)"
              [value]="running()!.description"
              (input)="setDescription($any($event.target).value)" />
            <span class="flex shrink-0 items-center gap-2">
              <span
                class="size-2 rounded-full bg-primary motion-safe:animate-pulse"></span>
              <span class="text-[1.75rem] font-semibold tabular-nums text-primary">
                {{ fmtHms(elapsed()) }}
              </span>
            </span>
            <button
              hlmBtn
              size="icon"
              class="size-10 shrink-0 rounded-full bg-destructive text-white hover:bg-destructive/90"
              [attr.aria-label]="'Stop'"
              (click)="stop()">
              <ng-icon name="lucideSquare" />
            </button>
          </div>
          <!-- row 3: the running entry's tags — × removes, type to filter or create -->
          <div class="mt-2">
            <hlm-combobox-multiple
              class="w-full"
              autoHighlight
              [filter]="tagFilter"
              [value]="running()!.tagIds"
              (valueChange)="setTags($event)"
              (searchChange)="query.set($event)">
              <hlm-combobox-chips>
                <ng-template hlmComboboxValues let-values>
                  @for (v of values; track v) {
                    <hlm-combobox-chip [value]="v">{{
                      tagLabel(v)
                    }}</hlm-combobox-chip>
                  }
                </ng-template>
                <input hlmComboboxChipInput placeholder="Add tag…" />
              </hlm-combobox-chips>
              <hlm-combobox-content *hlmComboboxPortal>
                <hlm-combobox-empty>No tags yet.</hlm-combobox-empty>
                <div hlmComboboxList>
                  @if (showCreate()) {
                    <hlm-combobox-item [value]="createValue()">
                      Create "{{ query().trim() }}"
                    </hlm-combobox-item>
                  }
                  @for (t of tags(); track t.id) {
                    <hlm-combobox-item [value]="t.id">{{
                      t.label
                    }}</hlm-combobox-item>
                  }
                </div>
              </hlm-combobox-content>
            </hlm-combobox-multiple>
          </div>
        } @else {
          <div class="flex items-center gap-3">
            <input
              hlmInput
              class="h-10 min-w-0 flex-1"
              placeholder="What are you working on?  (Enter to start)"
              [value]="desc()"
              (input)="desc.set($any($event.target).value)"
              (keydown.enter)="start()" />
            <span class="shrink-0 text-sm tabular-nums text-muted-foreground">
              {{ fmtHms(elapsed()) }}
            </span>
            <button
              hlmBtn
              size="icon"
              class="size-10 shrink-0 rounded-full"
              [attr.aria-label]="'Start'"
              (click)="start()">
              <ng-icon name="lucidePlay" />
            </button>
          </div>
        }
      </div>
    </div>
  `,
})
export class TimerHeader {
  private readonly entries = inject(EntriesService);
  private readonly tagsService = inject(TagsService);
  private readonly changed = inject(EntriesChanged);
  private readonly dialog = inject(HlmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private clock: ReturnType<typeof setInterval> | null = null;

  readonly running = signal<RunningEntry | null>(null);
  readonly desc = signal("");
  readonly tags = signal<Tag[]>([]);
  readonly query = signal("");
  readonly showCreate = computed(() => {
    const q = this.query().trim().toLowerCase();
    return q !== "" && !this.tags().some((t) => t.label.toLowerCase() === q);
  });
  readonly createValue = computed(() => CREATE_PREFIX + this.query().trim());
  readonly tagFilter = (item: unknown, search: string): boolean => {
    if (typeof item !== "number") return true; // create row: gated by showCreate
    const label = this.tags().find((t) => t.id === item)?.label ?? "";
    const q = search.trim().toLowerCase();
    return q === "" || label.toLowerCase().includes(q);
  };
  readonly fmtHms = fmtHms;
  private readonly tick = signal(0);
  readonly elapsed = computed(() => {
    const r = this.running();
    return r ? Math.max(0, this.tick() - r.startedAt) : 0;
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.stopClock());
    void this.tagsService.list().then((tags) => this.tags.set(tags));
  }

  openTags(): void {
    this.dialog.open(TagManagerDialog);
  }

  openSettings(): void {
    this.dialog.open(SettingsDialog);
  }

  start(): void {
    if (this.running()) return;
    const startedAt = Date.now();
    this.running.set({
      description: this.desc().trim(),
      startedAt,
      tagIds: [],
    });
    this.desc.set("");
    this.stopClock();
    this.tick.set(startedAt);
    this.clock = setInterval(() => this.tick.set(Date.now()), 500);
  }

  stop(): void {
    const r = this.running();
    if (!r) return;
    // stored exact; display rounding is the settings feature's job
    const duration = Math.max(0, Math.round((Date.now() - r.startedAt) / 1000));
    this.running.set(null);
    this.stopClock();
    void this.entries
      .create({
        description: r.description,
        startedAt: toLocalIso(new Date(r.startedAt)),
        duration,
        tagIds: r.tagIds,
      })
      .then(() => this.changed.bump())
      .catch(console.error);
  }

  setDescription(v: string): void {
    this.running.update((r) => (r ? { ...r, description: v } : r));
  }

  setTags(v: unknown): void {
    const values = Array.isArray(v) ? v : [];
    const ids = values
      .map(Number)
      .filter((n) => Number.isFinite(n));
    this.running.update((r) => (r ? { ...r, tagIds: ids } : r));
    const pending = values.find(
      (x): x is string =>
        typeof x === "string" && x.startsWith(CREATE_PREFIX),
    );
    if (typeof pending === "string") {
      void this.attachTag(pending.slice(CREATE_PREFIX.length));
    }
  }

  private async attachTag(name: string): Promise<void> {
    name = name.trim();
    if (!name || !this.running()) return;
    // attach a same-spelling tag instead of hitting the UNIQUE label constraint
    let tag = this.tags().find(
      (t) => t.label.toLowerCase() === name.toLowerCase(),
    );
    if (!tag) {
      const created = await this.tagsService.create(name);
      this.tags.update((ts) => [...ts, created]);
      tag = created;
    }
    this.running.update((r) =>
      r && !r.tagIds.includes(tag.id)
        ? { ...r, tagIds: [...r.tagIds, tag.id] }
        : r,
    );
  }

  tagLabel(v: number | string): string {
    if (typeof v === "string" && v.startsWith(CREATE_PREFIX)) {
      return v.slice(CREATE_PREFIX.length);
    }
    return this.tags().find((t) => t.id === v)?.label ?? "";
  }

  private stopClock(): void {
    if (this.clock !== null) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }
}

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
    <div class="flex items-center gap-4 px-4 py-3">
      @if (running()) {
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
          <div class="text-3xl font-semibold tracking-tight tabular-nums">
            {{ fmtHms(elapsed()) }}
          </div>
          <div class="hidden h-8 w-px shrink-0 bg-border sm:block"></div>
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <input
              hlmInput
              class="h-8 min-w-0 flex-1 text-sm"
              placeholder="(no description)"
              [value]="running()!.description"
              (input)="setDescription($any($event.target).value)" />
            <hlm-combobox-multiple
              class="w-64"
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
        </div>
      } @else {
        <input
          hlmInput
          class="h-11 min-w-0 flex-1 text-base"
          placeholder="What are you working on?  (Enter to start)"
          [value]="desc()"
          (input)="desc.set($any($event.target).value)"
          (keydown.enter)="start()" />
      }
      <div class="flex shrink-0 items-center gap-2">
        <button hlmBtn variant="outline" size="icon" (click)="openSettings()">
          <ng-icon name="lucideSettings" />
        </button>
        <button hlmBtn variant="outline" (click)="openTags()">
          <ng-icon name="lucideTags" />
          Tags
        </button>
        <button
          hlmBtn
          size="lg"
          [variant]="running() ? 'destructive' : 'default'"
          (click)="running() ? stop() : start()">
          <ng-icon [name]="running() ? 'lucideSquare' : 'lucidePlay'" />
          {{ running() ? "Stop" : "Start" }}
        </button>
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

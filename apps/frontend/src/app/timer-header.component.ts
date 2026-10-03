import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucidePlay,
  lucideSettings,
  lucideSquare,
  lucideTags,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { toLocalIso } from "../data/domain";
import { EntriesService } from "../data/entries.service";
import { EntriesChanged } from "./entries-changed";
import { SettingsDialog } from "./settings-dialog.component";
import { TagManagerDialog } from "./tag-manager-dialog.component";
import { TagPicker } from "./tag-picker.component";
import { fmtHms } from "./time";

/** What the running row edits while the timer ticks. */
interface RunningEntry {
  description: string;
  /** epoch ms */
  startedAt: number;
  tagIds: number[];
}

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
  imports: [NgIcon, HlmButton, HlmInput, TagPicker],
  template: `
    <div class="flex flex-col gap-2 px-4 py-3">
      <!-- row 1: wordmark + actions -->
      <div class="flex w-full items-center justify-between">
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

      <!-- row 2: the timer; the tag picker stays put across start/stop -->
      <div class="flex w-full items-center gap-3">
        @if (running()) {
          <input
            hlmInput
            class="h-10 min-w-0 flex-1 border-l-2 border-l-primary"
            placeholder="(no description)"
            [value]="running()!.description"
            (input)="setDescription($any($event.target).value)" />
        } @else {
          <input
            hlmInput
            class="h-10 min-w-0 flex-1"
            placeholder="What are you working on?  (Enter to start)"
            [value]="desc()"
            (input)="desc.set($any($event.target).value)"
            (keydown.enter)="start()" />
        }
        <app-tag-picker
          class="shrink-0"
          [tagIds]="pickerTagIds()"
          (tagIdsChange)="setPickerTags($event)" />
        @if (running()) {
          <span class="flex shrink-0 items-center gap-2">
              <span
                class="size-2 rounded-full bg-primary motion-safe:animate-timer-pulse"></span>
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
        } @else {
          <span class="shrink-0 text-[1.75rem] font-semibold tabular-nums text-muted-foreground">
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
        }
      </div>
    </div>
  `,
})
export class TimerHeader {
  private readonly entries = inject(EntriesService);
  private readonly changed = inject(EntriesChanged);
  private readonly dialog = inject(HlmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private clock: ReturnType<typeof setInterval> | null = null;

  readonly running = signal<RunningEntry | null>(null);
  readonly desc = signal("");
  /** Tags picked before the timer starts; carried into the entry on start. */
  readonly pendingTags = signal<number[]>([]);
  readonly pickerTagIds = computed(() => {
    const r = this.running();
    return r ? r.tagIds : this.pendingTags();
  });
  readonly fmtHms = fmtHms;
  private readonly tick = signal(0);
  readonly elapsed = computed(() => {
    const r = this.running();
    return r ? Math.max(0, this.tick() - r.startedAt) : 0;
  });


  constructor() {
    this.destroyRef.onDestroy(() => this.stopClock());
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
      tagIds: this.pendingTags(),
    });
    this.desc.set("");
    this.pendingTags.set([]);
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

  setRunningTags(ids: number[]): void {
    this.running.update((r) => (r ? { ...r, tagIds: ids } : r));
  }

  setPickerTags(ids: number[]): void {
    if (this.running()) this.setRunningTags(ids);
    else this.pendingTags.set(ids);
  }

  private stopClock(): void {
    if (this.clock !== null) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }
}

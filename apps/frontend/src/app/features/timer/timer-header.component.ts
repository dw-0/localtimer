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
import { toLocalIso } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { EntriesChanged } from "../../core/entries-changed";
import { fmtHms } from "../../core/time";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { TagManagerDialog } from "../tags/tag-manager-dialog.component";
import { TagPicker } from "../tags/tag-picker.component";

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
  templateUrl: "./timer-header.component.html",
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

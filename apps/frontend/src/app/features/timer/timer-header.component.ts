import { Component, DestroyRef, computed, effect, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucidePlay,
  lucideSettings,
  lucideSquare,
  lucideTags,
} from "@ng-icons/lucide";
import { HlmBadge } from "@spartan-ng/helm/badge";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { Tag, TimeEntry, toLocalIso } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TagsService } from "../../../data/tags.service";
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

interface Suggestion {
  description: string;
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
  imports: [NgIcon, HlmBadge, HlmButton, HlmInput, TagPicker],
  templateUrl: "./timer-header.component.html",
})
export class TimerHeader {
  private readonly entries = inject(EntriesService);
  private readonly tagsService = inject(TagsService);
  private readonly changed = inject(EntriesChanged);
  private readonly dialog = inject(HlmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private clock: ReturnType<typeof setInterval> | null = null;
  private loadId = 0;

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

  // Description autocomplete, both idle and running: unique past
  // descriptions matching the query, most recent first (entries.list() is
  // ordered by started_at DESC).
  readonly history = signal<TimeEntry[]>([]);
  readonly tags = signal<Tag[]>([]);
  readonly inputFocused = signal(false);
  readonly activeSuggestion = signal(0);
  /** The description the visible input currently shows. */
  readonly activeDesc = computed(() => {
    const r = this.running();
    return r ? r.description : this.desc();
  });
  readonly suggestions = computed((): Suggestion[] => {
    const q = this.activeDesc().trim().toLowerCase();
    if (!q) return [];
    const seen = new Set<string>();
    const out: Suggestion[] = [];
    for (const e of this.history()) {
      const d = e.description.trim();
      const key = d.toLowerCase();
      if (!key || seen.has(key) || !key.includes(q)) continue;
      seen.add(key);
      out.push({ description: d, tagIds: e.tagIds });
      if (out.length >= 10) break;
    }
    return out;
  });
  readonly showSuggestions = computed(
    () => this.inputFocused() && this.suggestions().length > 0,
  );

  constructor() {
    this.destroyRef.onDestroy(() => this.stopClock());
    effect(() => {
      this.changed.version();
      const id = ++this.loadId;
      void Promise.all([this.entries.list(), this.tagsService.list()]).then(
        ([entryRows, tagRows]) => {
          if (id === this.loadId) {
            this.history.set(entryRows);
            this.tags.set(tagRows);
          }
        },
      );
    });
  }

  openTags(): void {
    this.dialog.open(TagManagerDialog);
  }

  openSettings(): void {
    this.dialog.open(SettingsDialog);
  }

  tagById(id: number): Tag {
    return (
      this.tags().find((t) => t.id === id) ?? { id, label: "?", color: null }
    );
  }

  onDescInput(v: string): void {
    if (this.running()) this.setDescription(v);
    else this.desc.set(v);
    this.inputFocused.set(true);
    this.activeSuggestion.set(0);
  }

  onDescKeydown(e: KeyboardEvent): void {
    if (!this.showSuggestions()) return;
    const n = this.suggestions().length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      this.activeSuggestion.update((i) => (i + d + n) % n);
    } else if (e.key === "Escape") {
      this.inputFocused.set(false);
    }
  }

  /** Enter with the list open starts the highlighted suggestion. */
  start(): void {
    if (this.running()) return;
    if (this.showSuggestions()) {
      const s = this.suggestions()[this.activeSuggestion()];
      if (s) this.desc.set(s.description);
    }
    this.inputFocused.set(false);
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

  /** Clicked row: highlight it first, so start() keeps the clicked one. */
  pickSuggestion(index: number, s: Suggestion): void {
    this.activeSuggestion.set(index);
    if (this.running()) {
      this.setDescription(s.description);
      this.setRunningTags(s.tagIds);
    } else {
      this.desc.set(s.description);
      this.pendingTags.set(s.tagIds); // the row's own tags ride along
      this.start();
    }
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

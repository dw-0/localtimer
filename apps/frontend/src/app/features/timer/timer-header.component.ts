import { Component, DestroyRef, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideFolders,
  lucidePlay,
  lucideSettings,
  lucideSquare,
  lucideTags,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { TimeStore } from "../../../data/time-store";
import { durationHms } from "../../core/time";
import { ProjectBadge } from "../projects/project-badge.component";
import { ProjectManagerDialog } from "../projects/project-manager-dialog.component";
import { ProjectPicker } from "../projects/project-picker.component";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { TagChip } from "../tags/tag-chip.component";
import { TagManagerDialog } from "../tags/tag-manager-dialog.component";
import { TagPicker } from "../tags/tag-picker.component";
import {
  describeSuggestions,
  type Suggestion,
} from "./description-suggestions";
import { Timer } from "./timer";

@Component({
  selector: "app-timer-header",
  providers: [
    provideIcons({
      lucidePlay,
      lucideSquare,
      lucideTags,
      lucideSettings,
      lucideFolders,
    }),
  ],
  imports: [
    NgIcon,
    ProjectBadge,
    TagChip,
    HlmButton,
    HlmInput,
    TagPicker,
    ProjectPicker,
  ],
  templateUrl: "./timer-header.component.html",
})
export class TimerHeader {
  private readonly timer = inject(Timer);
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);
  private readonly destroyRef = inject(DestroyRef);
  private clock: ReturnType<typeof setInterval> | null = null;

  readonly running = this.timer.running;
  readonly elapsed = this.timer.elapsed;
  readonly desc = signal("");
  /** Tags picked before the timer starts; carried into the entry on start. */
  readonly pendingTags = signal<number[]>([]);
  /** Project picked before the timer starts; carried into the entry on start. */
  readonly pendingProject = signal<number | null>(null);
  readonly pickerTagIds = computed(() => {
    const r = this.timer.running();
    return r ? r.tagIds : this.pendingTags();
  });
  readonly pickerProjectId = computed(() => {
    const r = this.timer.running();
    return r ? r.projectId : this.pendingProject();
  });
  /** elapsed() is ms; the shared formatter takes whole seconds. */
  readonly fmtHms = (ms: number) => durationHms(Math.round(ms / 1000));

  readonly history = this.store.entries;
  readonly inputFocused = signal(false);
  readonly activeSuggestion = signal(0);
  /** The description the visible input currently shows. */
  readonly activeDesc = computed(() => {
    const r = this.timer.running();
    return r ? r.description : this.desc();
  });
  readonly suggestions = computed(() =>
    describeSuggestions(this.activeDesc().trim().toLowerCase(), this.history()),
  );
  readonly showSuggestions = computed(
    () => this.inputFocused() && this.suggestions().length > 0,
  );

  constructor() {
    this.destroyRef.onDestroy(() => this.stopClock());
  }

  openTags(): void {
    this.dialog.open(TagManagerDialog);
  }

  openProjects(): void {
    this.dialog.open(ProjectManagerDialog);
  }

  openSettings(): void {
    this.dialog.open(SettingsDialog);
  }

  onDescInput(v: string): void {
    if (this.timer.running()) this.timer.setDescription(v);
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
    if (this.timer.running()) return;
    if (this.showSuggestions()) {
      const s = this.suggestions()[this.activeSuggestion()];
      if (s) this.desc.set(s.description);
    }
    this.inputFocused.set(false);
    this.timer.start(
      this.desc().trim(),
      this.pendingTags(),
      this.pendingProject(),
    );
    this.desc.set("");
    this.pendingTags.set([]);
    this.pendingProject.set(null);
    this.stopClock();
    this.clock = setInterval(() => this.timer.tick(), 500);
  }

  /** Clicked row: highlight it first, so start() keeps the clicked one. */
  pickSuggestion(index: number, s: Suggestion): void {
    this.activeSuggestion.set(index);
    if (this.timer.running()) {
      this.timer.setDescription(s.description);
      this.timer.setProject(s.projectId);
      this.timer.setTags(s.tagIds);
    } else {
      this.desc.set(s.description);
      this.pendingProject.set(s.projectId); // the row's own project rides along
      this.pendingTags.set(s.tagIds); // the row's own tags ride along
      this.start();
    }
  }

  stop(): void {
    this.timer.stop();
    this.stopClock();
  }

  setPickerProject(id: number | null): void {
    if (this.timer.running()) this.timer.setProject(id);
    else this.pendingProject.set(id);
  }

  setPickerTags(ids: number[]): void {
    if (this.timer.running()) this.timer.setTags(ids);
    else this.pendingTags.set(ids);
  }

  private stopClock(): void {
    if (this.clock !== null) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }
}

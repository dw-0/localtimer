import {
  Component,
  ElementRef,
  ViewChild,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";

import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendarRange,
  lucideCheck,
  lucideFolders,
  lucideList,
  lucidePlay,
  lucidePlus,
  lucideSettings,
  lucideSquare,
  lucideTags,
  lucideX,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { TimeStore } from "../../../data/time-store";
import {
  dayOf,
  durationHms,
  fromLocalInput,
  goalProgress,
  toLocalInput,
} from "../../core/time";
import {
  REFERENCE_MANAGER_DESCRIPTION_ID,
  ReferenceManagerDialog,
} from "../../shared/reference-manager-dialog.component";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { ProjectBadge } from "../projects/project-badge.component";
import { ProjectPicker } from "../projects/project-picker.component";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { TagChip } from "../tags/tag-chip.component";
import { TagPicker } from "../tags/tag-picker.component";
import {
  describeSuggestions,
  type Suggestion,
} from "./description-suggestions";
import { Timer } from "./timer";

/** The 8 h day goal the header chip celebrates. */
const GOAL_SECONDS = 8 * 3600;

/** The two content views the header's segmented control switches between. */
export type AppView = "ledger" | "overview";

@Component({
  selector: "app-timer-header",
  providers: [
    provideIcons({
      lucideCalendarRange,
      lucideCheck,
      lucideList,
      lucidePlay,
      lucideSquare,
      lucideTags,
      lucidePlus,
      lucideSettings,
      lucideFolders,
      lucideX,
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
  /** The content view the header controls; mirrored by the segmented control. */
  readonly view = input<AppView>("ledger");
  readonly viewChange = output<AppView>();
  readonly timer = inject(Timer);
  readonly store = inject(TimeStore);
  private readonly dialog = inject(HlmDialogService);

  /** Start-time editor overlaying the running clock. */
  @ViewChild("startInput") private startInput?: ElementRef<HTMLInputElement>;
  readonly editingStart = signal(false);
  readonly startInputValue = signal("");

  constructor() {
    afterNextRender(() => {
      this.startInput?.nativeElement.focus();
    });
  }

  readonly running = this.timer.running;
  readonly elapsed = this.timer.elapsed;
  /** elapsed() is ms; the shared formatter takes whole seconds. */
  readonly fmtHms = (ms: number) => durationHms(Math.round(ms / 1000));

  readonly history = this.store.suggestionHistory;
  /** UI-only total view: false = week, true = month. */
  readonly showMonth = signal(false);
  readonly totalText = computed(() =>
    this.fmtHms(
      (this.showMonth() ? this.store.monthTotal() : this.store.weekTotal()) *
        1000,
    ),
  );

  // --- the 8 h day goal chip ------------------------------------------------

  /** Today's tracked seconds: finished entries + live elapsed while running. */
  readonly todaySeconds = computed(
    () =>
      this.store.dayTotal() +
      (this.timer.running() ? Math.round(this.timer.elapsed() / 1000) : 0),
  );
  readonly goalReached = computed(() => this.todaySeconds() >= GOAL_SECONDS);
  readonly goalFraction = computed(() =>
    Math.min(1, this.todaySeconds() / GOAL_SECONDS),
  );
  /** Below the goal: neutral chip + progress ring; reached: green, ringless. */
  readonly goalChipClass = computed(() =>
    this.goalReached()
      ? "flex shrink-0 items-center gap-1.5 rounded-full border border-green-600/40 bg-green-600/10 px-2.5 py-1 text-xs font-semibold text-green-700 tabular-nums dark:text-green-400"
      : "flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 py-1 text-xs font-semibold text-muted-foreground tabular-nums",
  );
  /** 14x14 ring geometry for the chip's progress arc. */
  readonly goalRingC = 2 * Math.PI * 6;
  goalRingOffset(fraction: number): number {
    return this.goalRingC * (1 - Math.min(1, fraction));
  }
  readonly goalProgressFmt = goalProgress;

  toggleTotal(): void {
    this.showMonth.update((v) => !v);
  }

  readonly inputFocused = signal(false);
  /** Value at focus time; the list opens only on a real change, not on
      focusing an input that already holds a matching description. */
  private baselineDesc = "";
  readonly activeSuggestion = signal(0);
  readonly suggestions = computed(() =>
    describeSuggestions(this.timer.description(), this.history()),
  );
  readonly showSuggestions = computed(
    () =>
      this.inputFocused() &&
      this.timer.description() !== this.baselineDesc &&
      this.suggestions().length > 0,
  );

  openTags(): void {
    this.dialog.open(ReferenceManagerDialog, {
      context: { kind: "tags" },
      ariaDescribedBy: REFERENCE_MANAGER_DESCRIPTION_ID,
    });
  }

  openProjects(): void {
    this.dialog.open(ReferenceManagerDialog, {
      context: { kind: "projects" },
      ariaDescribedBy: REFERENCE_MANAGER_DESCRIPTION_ID,
    });
  }

  openSettings(): void {
    this.dialog.open(SettingsDialog);
  }

  /** Opens the shared entry dialog in add mode, appending after today's last entry. */
  openNewEntry(): void {
    this.dialog.open(EntryEditDialog, {
      context: { day: dayOf(new Date()) },
    });
  }

  onDescFocus(): void {
    this.inputFocused.set(true);
    this.baselineDesc = this.timer.description();
  }

  onDescInput(v: string): void {
    this.timer.setDescription(v);
    this.inputFocused.set(true);
    this.activeSuggestion.set(0);
  }

  /** Clear button: empties the description and keeps the input focused. */
  clearDesc(input: HTMLInputElement): void {
    this.timer.setDescription("");
    this.activeSuggestion.set(0);
    input.focus();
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

  /** Enter with the list open starts the highlighted suggestion.
      While running, the timer keeps running: Enter just picks it. */
  start(): void {
    if (this.timer.running()) {
      if (this.showSuggestions()) {
        this.pickSuggestion(
          this.activeSuggestion(),
          this.suggestions()[this.activeSuggestion()],
        );
      }
      return;
    }
    if (this.showSuggestions()) {
      const s = this.suggestions()[this.activeSuggestion()];
      // the click-vs-Enter asymmetry: a clicked row was highlighted first, so
      // this keeps the clicked one
      if (s) this.timer.setDescription(s.description);
    }
    this.inputFocused.set(false);
    this.timer.start();
  }

  /** Clicked row: apply it (project/tags ride along), close the list, start if idle. */
  pickSuggestion(_index: number, s: Suggestion): void {
    this.timer.setDescription(s.description);
    this.timer.setProject(s.projectId); // the row's own project rides along
    this.timer.setTags(s.tagIds); // the row's own tags ride along
    this.inputFocused.set(false);
    // Direct, with the picked row's values: not this.start(), which would
    // re-read the list (indices shift once the query is the full match) and,
    // while running, never close the list.
    if (!this.timer.running())
      this.timer.start(s.description, s.tagIds, s.projectId);
  }

  stop(): void {
    void this.timer.stop();
  }

  startEditStart(): void {
    const r = this.timer.running();
    if (!r) return;
    this.startInputValue.set(toLocalInput(r.startedAt));
    this.editingStart.set(true);
  }

  /** Picker change/blur/Enter all funnel here; the 2nd call is a no-op. */
  commitStart(): void {
    if (!this.editingStart()) return;
    // Read the live DOM value, not the signal: WebKit does not always fire
    // input for typed segments before blur, so the signal can be stale.
    const raw = this.startInput?.nativeElement.value ?? "";
    const r = this.timer.running();
    this.editingStart.set(false);
    if (r) {
      const ts = fromLocalInput(raw);
      if (ts !== null) this.timer.setStartedAt(ts);
    }
  }
}

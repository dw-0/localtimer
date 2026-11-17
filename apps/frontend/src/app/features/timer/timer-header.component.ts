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
import { twMerge } from "tailwind-merge";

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
import { isValidJiraKey } from "../../../data/jira-key";
import {
  JiraService,
  type JiraKeyValidation,
} from "../../../data/jira.service";
import {
  GOAL_SECONDS,
  dayOf,
  durationHms,
  fromLocalInput,
  goalProgress,
  toLocalInput,
} from "../../core/time";
import { AppSettings } from "../settings/app-settings";
import {
  REFERENCE_MANAGER_DESCRIPTION_ID,
  ReferenceManagerDialog,
} from "../../shared/reference-manager-dialog.component";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { ProjectPicker } from "../projects/project-picker.component";
import {
  DescriptionSuggestion,
  HLM_INPUT_CLASS,
} from "../../shared/description-suggestion.component";
import {
  JiraKeySuggestion,
} from "../../shared/jira-key-suggestion.component";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { TagPicker } from "../tags/tag-picker.component";
import { type Suggestion } from "./description-suggestions";
import { Timer } from "./timer";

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
    HlmButton,
    HlmInput,
    TagPicker,
    ProjectPicker,
    DescriptionSuggestion,
    JiraKeySuggestion,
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
  private readonly settings = inject(AppSettings);
  private readonly jira = inject(JiraService);

  /** Start-time editor overlaying the running clock. */
  @ViewChild("startInput") private startInput?: ElementRef<HTMLInputElement>;
  @ViewChild("descSuggestion") private descSuggestion?: DescriptionSuggestion;
  @ViewChild("keySuggestion") private keySuggestion?: JiraKeySuggestion;
  readonly editingStart = signal(false);
  readonly startInputValue = signal("");

  constructor() {
    afterNextRender(() => {
      this.startInput?.nativeElement.focus();
    });
  }

  readonly running = this.timer.running;
  readonly elapsed = this.timer.elapsed;
  /** Jira mode: the optional key field sits before the description.
   *  `KEY | description` — the `|` separator shows only with a non-empty key. */
  readonly jiraMode = this.settings.jiraMode;
  /** The key field's value: the run's key while running, the idle draft's
   *  pending key otherwise — the field is shown in both states. */
  readonly jiraKey = computed(() => this.timer.jiraKey());
  /** Non-empty and invalid: highlight the field; on stop the key is dropped. */
  readonly jiraKeyInvalid = computed(
    () => this.jiraKey().trim() !== "" && !isValidJiraKey(this.jiraKey()),
  );
  /** hlm base look merged with the header's narrow, tall key field. */
  readonly keyInputClass = computed(
    () => twMerge(HLM_INPUT_CLASS, "h-10 w-32 text-base"),
  );
  /** The on-blur identity-check result (ticket 05): the ticket's summary +
   *  status, "not found", or a connection error. Cleared on any keystroke. */
  readonly keyValidation = signal<JiraKeyValidation | null>(null);
  private lastValidatedKey: string | null = null;

  onJiraKeyInput(v: string): void {
    this.timer.setJiraKey(v);
    // a keystroke makes the resolved identity stale
    this.keyValidation.set(null);
    this.lastValidatedKey = null;
  }

  /** On blur, resolve the key against the instance (ticket 05): a no-op for an
   *  empty key, and `issueValidation` stays silent when no PAT is connected.
   *  Reuses the last result if the key is unchanged. */
  onKeyBlur(): void {
    const key = this.jiraKey();
    if (key.trim() === "") return;
    if (key === this.lastValidatedKey && this.keyValidation() !== null) return;
    this.lastValidatedKey = key;
    this.keyValidation.set({ state: "checking" });
    void this.jira
      .issueValidation(this.settings.jiraBase(), key)
      .then((v) => {
        // apply only if the key is still the one that was checked
        if (this.jiraKey() === key) this.keyValidation.set(v);
      })
      .catch(() => this.keyValidation.set(null));
  }

  /** Picked key suggestion: applies the UPPERCASE key. Clicking a key row
   *  does not start the run — the user is choosing a key, not a
   *  description; Enter does. */
  onKeyPick(key: string): void {
    this.timer.setJiraKey(key);
    this.descSuggestion?.closeList();
  }

  /** Enter in the key input: the highlighted suggestion rides onto the run
   *  when the list is open; the header's Enter = go, so a start follows
   *  when idle. */
  onKeyEnter(picked: string | null): void {
    if (picked !== null) this.timer.setJiraKey(picked);
    this.descSuggestion?.closeList();
    if (!this.timer.running()) {
      this.timer.start();
      this.descSuggestion?.focus();
    }
  }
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

  /** hlm base look + the header's tall, clear-button padding. */
  readonly descInputClass = computed(
    () =>
      `${HLM_INPUT_CLASS} h-10 pr-9` +
      (this.running() ? " border-l-2 border-l-primary" : ""),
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
    this.dialog.open(SettingsDialog, {
      contentClass: "sm:w-[32.5rem] sm:max-w-[32.5rem]",
    });
  }

  /** Opens the shared entry dialog in add mode, appending after today's last entry. */
  openNewEntry(): void {
    this.dialog.open(EntryEditDialog, {
      context: { day: dayOf(new Date()) },
    });
  }

  /**
   * Enter (or the play button): start with the current description; the
   * highlighted suggestion supplies its text when the list is open.
   */
  start(picked: Suggestion | null = null): void {
    if (this.timer.running()) {
      if (picked) this.pickSuggestion(picked);
      return;
    }
    if (picked) this.timer.setDescription(picked.description);
    this.descSuggestion?.closeList();
    this.timer.start();
  }

  /** Clear button: empties the description and keeps the input focused. */
  clearDesc(): void {
    this.timer.setDescription("");
    this.descSuggestion?.closeList();
    this.descSuggestion?.focus();
  }

  /**
   * Clicked row: apply it (project/tags ride along), close the list, start
   * if idle. The component highlights the clicked row first, so a clicked
   * row and the next Enter's pick agree. In Jira mode a picked suggestion
   * is the full truth: its key (possibly empty) replaces the current one,
   * so a keyless pick clears the key.
   */
  pickSuggestion(s: Suggestion): void {
    this.timer.setDescription(s.description);
    this.timer.setProject(s.projectId); // the row's own project rides along
    this.timer.setTags(s.tagIds); // the row's own tags ride along
    const pickedKey = s.jiraKey ?? "";
    // Jira mode: the pick is the full truth, a keyless pick clears the key;
    // mode off: only a keyed pick rides along (previous behavior).
    if (this.jiraMode() || pickedKey !== "") this.timer.setJiraKey(pickedKey);
    this.descSuggestion?.closeList();
    // Direct, with the picked row's values: not this.start(), which would
    // re-read the list (indices shift once the query is the full match) and,
    // while running, never close the list.
    if (!this.timer.running())
      this.timer.start(s.description, s.tagIds, s.projectId, pickedKey);
  }

  stop(): void {
    // Stopping empties the draft key (timer.stop()), so the on-blur identity
    // check is dropped too — an empty key field shows no status.
    this.keyValidation.set(null);
    this.lastValidatedKey = null;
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

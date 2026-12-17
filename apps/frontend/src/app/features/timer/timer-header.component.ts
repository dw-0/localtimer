import {
  Component,
  ElementRef,
  HostListener,
  ViewChild,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
} from "@angular/core";
import { hlm } from "@spartan-ng/helm/utils";

import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideCalendarRange,
  lucideFolders,
  lucideInfo,
  lucideList,
  lucidePlay,
  lucidePlus,
  lucideSettings,
  lucideSquare,
  lucideTags,
  lucideTickets,
  lucideX,
} from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HistoryStore } from "../../../data/history-store";
import { isValidJiraKey } from "../../../data/jira-key";
import { JiraKeyField } from "../../../data/jira-key-field";
import { JiraRulesService } from "../../../data/jira-rules.service";
import { JiraService, type AssignedIssue } from "../../../data/jira.service";
import { TimeStore, type TotalView } from "../../../data/time-store";
import { UpdateService } from "../../../data/update.service";
import {
  dayOf,
  durationHms,
  fromLocalInput,
  toLocalInput,
} from "../../core/time";
import {
  DescriptionSuggestion,
  HLM_INPUT_CLASS,
} from "../../shared/description-suggestion.component";
import {
  JiraKeySuggestion,
  type AssignedListStatus,
  type AssignedSuggestion,
} from "../../shared/jira-key-suggestion.component";
import {
  REFERENCE_MANAGER_DESCRIPTION_ID,
  ReferenceManagerDialog,
} from "../../shared/reference-manager-dialog.component";
import { EntryEditDialog } from "../entries/entry-edit-dialog.component";
import { ProjectPicker } from "../projects/project-picker.component";
import { AppSettings } from "../settings/app-settings";
import { SettingsDialog } from "../settings/settings-dialog.component";
import { TagPicker } from "../tags/tag-picker.component";
import { type Suggestion } from "./description-suggestions";
import { JiraAssignedDialog } from "./jira-assigned-dialog.component";
import { type KeySuggestion } from "./jira-key-suggestions";
import { Timer } from "./timer";

/** The two content views the header's segmented control switches between. */
export type AppView = "ledger" | "overview";

@Component({
  selector: "app-timer-header",
  providers: [
    provideIcons({
      lucideCalendarRange,
      lucideInfo,
      lucideList,
      lucidePlay,
      lucideSquare,
      lucideTags,
      lucidePlus,
      lucideSettings,
      lucideFolders,
      lucideX,
      lucideTickets,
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
  readonly historyStore = inject(HistoryStore);
  private readonly dialog = inject(HlmDialogService);
  private readonly settings = inject(AppSettings);
  private readonly jira = inject(JiraService);
  private readonly rules = inject(JiraRulesService);
  readonly updates = inject(UpdateService);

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
  readonly keyInputClass = computed(() =>
    hlm(HLM_INPUT_CLASS, "h-10 w-44 text-base"),
  );
  /** The on-blur identity-check result (ticket 05): the ticket's summary +
   *  status, "not found", or a connection error. Cleared on any keystroke. */
  readonly keyField = new JiraKeyField(this.jira, this.jiraKey);
  readonly keyValidation = this.keyField.validation;

  onJiraKeyInput(v: string): void {
    this.timer.setJiraKey(v);
    // a keystroke makes the resolved identity stale
    this.keyField.reset();
  }

  /** Picked key row (history or assigned, ticket 04): applies the
   *  UPPERCASE key and the previously assigned project — the row's own
   *  resolution (the Jira rule mapping, else the newest entry's project that
   *  carries the key), shown as the row's badge — and starts the run when
   *  idle. No summary prefill: the pick is the key, the description stays as
   *  typed. A null project hint is "no information", never "clear": the run
   *  keeps the project the Jira rules may have applied for this very key. */
  onKeyPick(s: KeySuggestion): void {
    this.timer.setJiraKey(s.key);
    if (s.projectId !== null) this.timer.setProject(s.projectId);
    this.descSuggestion?.closeList();
    if (!this.timer.running()) {
      void this.timer.start();
      this.descSuggestion?.focus();
    }
  }

  /** Enter in the key input: the highlighted suggestion — key and its project
   *  resolution — rides onto the run when the list is open; the header's
   *  Enter = go, so a start follows when idle. A null project hint leaves the
   *  run's project alone (see onKeyPick). */
  onKeyEnter(picked: KeySuggestion | null): void {
    if (picked !== null) {
      this.timer.setJiraKey(picked.key);
      if (picked.projectId !== null) this.timer.setProject(picked.projectId);
    }
    this.descSuggestion?.closeList();
    if (!this.timer.running()) {
      void this.timer.start();
      this.descSuggestion?.focus();
    }
  }
  /** elapsed() is ms; the shared formatter takes whole seconds. */
  readonly fmtHms = (ms: number) => durationHms(Math.round(ms / 1000));

  // --- the day / week / month total ----------------------------------------

  /** The total the header shows; day is the default. */
  readonly totalView = signal<TotalView>("day");
  readonly totalLabel = computed(() =>
    this.totalView() === "day"
      ? "Day"
      : this.totalView() === "week"
        ? "Week"
        : "Month",
  );
  readonly totalSeconds = computed(() =>
    this.store.periodTotal(
      this.totalView(),
      this.timer.running(),
      this.timer.elapsed(),
    ),
  );
  readonly totalText = computed(() => this.fmtHms(this.totalSeconds() * 1000));

  /** Cycles the total: day → week → month → day. */
  cycleTotal(): void {
    this.totalView.update((v) =>
      v === "day" ? "week" : v === "week" ? "month" : "day",
    );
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
    this.dialog.open(SettingsDialog);
  }

  /** Jira mode: the "more…" dialog for all assigned issues. */
  openAssignedTickets(): void {
    this.dialog.open(JiraAssignedDialog, {
      // `vw` (not `%`): the CDK panel is content-sized, so a `%` width
      // resolves circularly against it. `vw` is viewport-relative = 80% of the app.
      contentClass: "sm:w-[80vw] sm:max-w-[80vw]",
    });
  }
  /**
   * The assigned section's state machine (ticket 04): stale-while-
   * revalidate on focus of the key field — cache rows show immediately,
   * the fresh fetch runs in parallel behind the subtle busy signal. One
   * status row without rows: Lade… / Nichts zugewiesen / Laden
   * fehlgeschlagen; no PAT → the single row "Jira verbinden".
   */
  readonly assignedRows = signal<AssignedSuggestion[]>([]);
  readonly assignedStatus = signal<AssignedListStatus>(null);
  readonly assignedBusy = signal(false);
  /** Bumped per focus — a stale in-flight SWR drops its writes. */
  private swrToken = 0;
  /** The assigned rows with their project resolution: the Jira rule that maps
   *  the key's project segment (what an apply would set — the badge shows it
   *  even for a ticket never booked here), else null (the component falls
   *  back to the ledger history). */
  private async withRuleProjects(
    rows: AssignedIssue[],
  ): Promise<AssignedSuggestion[]> {
    return Promise.all(
      rows.map(async (i) => {
        const rule = await this.rules.matchRule(i.issueKey);
        return {
          key: i.issueKey,
          label: i.summary,
          projectId: rule?.projectId ?? null,
        };
      }),
    );
  }
  onKeyFocus(): void {
    const token = ++this.swrToken;
    const current = () => token === this.swrToken;
    /** The revalidate's outcome, for the stale (cache) read's writes: the
     *  chains' hop counts guarantee no order, so the stale path must not
     *  guess. `ok` = the fresh rows win entirely; `failed` = the cache rows
     *  may still show, but the status row belongs to the failure; `pending`
     *  = the stale read shows rows + the subtle "loading". */
    let revalidateSettled: "pending" | "ok" | "failed" = "pending";
    void this.jira
      .patStatus()
      .then((s) => {
        if (!current()) return;
        if (!s.connected) {
          this.assignedStatus.set("nopat");
          return;
        }
        const { stale, revalidate } = this.jira.swrAssignedIssues();
        stale
          .then((rows) => this.withRuleProjects(rows))
          .then((suggestions) => {
            if (!current() || revalidateSettled === "ok") return;
            this.assignedRows.set(suggestions);
            if (revalidateSettled === "pending") {
              this.assignedStatus.set(
                suggestions.length > 0 ? "ok" : "loading",
              );
            }
          })
          .catch(() => undefined);
        this.assignedBusy.set(true);
        revalidate
          .then(() => this.jira.loadAssignedIssues())
          .then((rows) => this.withRuleProjects(rows))
          .then((suggestions) => {
            revalidateSettled = "ok";
            if (!current()) return;
            this.assignedRows.set(suggestions);
            this.assignedStatus.set(suggestions.length > 0 ? "ok" : "empty");
          })
          .catch(() => {
            revalidateSettled = "failed";
            if (!current()) return;
            // cache rows stay on an error — the failure is passive then
            this.assignedStatus.set(
              this.assignedRows().length > 0 ? "ok" : "error",
            );
          })
          .finally(() => {
            if (current()) this.assignedBusy.set(false);
          });
      })
      .catch(() => {
        if (current()) this.assignedStatus.set("nopat");
      });
  }
  /** The assigned section's action row: "more…" opens the dialog,
   *  "Jira verbinden" (no PAT) the settings. */
  onAssignedAction(): void {
    if (this.assignedStatus() === "nopat") this.openSettings();
    else this.openAssignedTickets();
  }

  /** Opens the shared entry dialog in add mode, appending after today's last entry. */
  openNewEntry(): void {
    this.dialog.open(EntryEditDialog, {
      context: { day: dayOf(new Date()) },
      contentClass: "sm:w-[36rem] sm:max-w-[36rem]",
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
    void this.timer.start();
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
      void this.timer.start(s.description, s.tagIds, s.projectId, pickedKey);
  }

  stop(): void {
    // Stopping empties the draft key (timer.stop()), so the on-blur identity
    // check is dropped too — an empty key field shows no status.
    this.keyField.reset();
    void this.timer.stop();
  }

  startEditStart(): void {
    const r = this.timer.running();
    if (!r) return;
    this.startInputValue.set(toLocalInput(r.startedAt));
    this.editingStart.set(true);
  }

  /** The editor opens unfocused, so its blur alone would never fire — a click
   *  anywhere outside the input has to close it, focused or not. Clicks on the
   *  input itself (caret, native picker) stay with blur/change. */
  @HostListener("document:pointerdown", ["$event"])
  onDocumentPointerDown(e: PointerEvent): void {
    if (!this.editingStart()) return;
    if (this.startInput?.nativeElement.contains(e.target as Node | null))
      return;
    this.commitStart();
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

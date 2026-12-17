import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideAlertTriangle,
  lucideCalendar,
  lucideInfo,
  lucideRefreshCw,
  lucideTicket,
  lucideWandSparkles,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCalendar } from "@spartan-ng/helm/calendar";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmInput } from "@spartan-ng/helm/input";
import { HlmInputGroupImports } from "@spartan-ng/helm/input-group";
import { HlmLabel } from "@spartan-ng/helm/label";
import { HlmPopoverImports } from "@spartan-ng/helm/popover";
import { groupedByDay, TimeEntry } from "../../../data/domain";
import { HistoryStore } from "../../../data/history-store";
import { isValidJiraKey } from "../../../data/jira-key";
import { JiraKeyField } from "../../../data/jira-key-field";
import { JiraService } from "../../../data/jira.service";
import {
  isStale,
  rateFromSettings,
  type RoundingRate,
} from "../../../data/rounding";
import { RoundingService } from "../../../data/rounding.service";
import { TimeStore, lastEntryEndForDay } from "../../../data/time-store";
import {
  clock,
  dayOf,
  durationHm,
  durationHms,
  pad2,
  parseDuration,
  toLocalIso,
} from "../../core/time";
import {
  DescriptionSuggestion,
  HLM_INPUT_CLASS,
} from "../../shared/description-suggestion.component";
import { reportFailure, safeRun } from "../../shared/errors";
import { JiraKeySuggestion } from "../../shared/jira-key-suggestion.component";
import { JiraRuleApplyService } from "../../shared/jira-rule-apply";
import { ProjectPicker } from "../projects/project-picker.component";
import { AppSettings } from "../settings/app-settings";
import { TagPicker } from "../tags/tag-picker.component";
import { type Suggestion } from "../timer/description-suggestions";
import { type KeySuggestion } from "../timer/jira-key-suggestions";
import { JiraRuleApplyActionService } from "./jira-rule-apply-action";
import { JiraSyncService } from "./jira-sync.service";
import { LedgerCommitService } from "./ledger-commit.service";
import { ledgerSubject } from "./ledger-subject";

/**
 * What the opener passes to the dialog: with `entry` it edits that entry;
 * without one it adds a new entry to `day` (default: today), starting at
 * that day's append point (lastEntryEndForDay).
 */
export interface EntryEditContext {
  entry?: TimeEntry;
  day?: string;
}

@Component({
  selector: "app-entry-edit-dialog",
  // hlm-dialog-content is a grid container: the component host is the grid
  // item and would otherwise keep its min-content width (the nowrap ticket
  // text) and push the whole dialog wider than the panel.
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideAlertTriangle,
      lucideCalendar,
      lucideInfo,
      lucideRefreshCw,
      lucideTicket,
      lucideWandSparkles,
    }),
  ],
  imports: [
    HlmButton,
    HlmCalendar,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmInput,
    HlmInputGroupImports,
    HlmLabel,
    HlmPopoverImports,
    NgIcon,
    DescriptionSuggestion,
    JiraKeySuggestion,
    TagPicker,
    ProjectPicker,
  ],
  templateUrl: "./entry-edit-dialog.component.html",
})
export class EntryEditDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<EntryEditContext>();
  private readonly ledger = inject(LedgerCommitService);
  readonly store = inject(TimeStore);
  readonly historyStore = inject(HistoryStore);
  private readonly settings = inject(AppSettings);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly jira = inject(JiraService);
  private readonly rounding = inject(RoundingService);
  private readonly ruleApply = inject(JiraRuleApplyService);
  private readonly ruleApplyAction = inject(JiraRuleApplyActionService);

  /** `entry` in the context -> edit mode; without -> add mode. */
  readonly isEdit = this.ctx.entry !== undefined;

  /** The current rate derived from the settings signals (null when off). */
  readonly currentRate = computed<RoundingRate | null>(() =>
    rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    ),
  );

  /** The entry as it lives in the store (so a recompute + refresh updates it). */
  readonly liveEntry = computed<TimeEntry | null>(() => {
    const entry = this.entry;
    if (entry === undefined) return null;
    return this.store.entries().find((e) => e.id === entry.id) ?? null;
  });

  /** The entry's billed snapshot formatted for display (null when off). */
  readonly entryBilledText = computed(() => {
    const b = this.liveEntry()?.billed ?? null;
    return b === null ? null : durationHm(b);
  });

  /** Whether the entry's billed snapshot is stale under the current rate. */
  readonly entryStale = computed(() => {
    const e = this.liveEntry();
    return e !== null && isStale(e, this.currentRate());
  });

  /** Whether this entry is one of several in its group: the group is the
   *  billable unit and its total is rounded live (see billedSecondsFor), so
   *  the per-entry snapshot is not shown here — it stays stored, the CSV
   *  export still carries it. */
  readonly grouped = computed(() => {
    const entry = this.entry;
    if (entry === undefined) return false;
    return groupedByDay(
      this.store.entries(),
      this.settings.jiraMode(),
    ).some((day) =>
      day.groups.some(
        (g) =>
          g.entries.length > 1 && g.entries.some((e) => e.id === entry.id),
      ),
    );
  });

  /** Recompute this entry's billed snapshot under the current rate. */
  refreshBilled(): void {
    const entry = this.entry;
    if (entry === undefined) return;
    safeRun("Recompute failed", async () => {
      await this.rounding.recomputeEntry(entry.id);
      await this.store.refresh();
    });
  }

  /** The entry under edit (add mode: undefined). */
  private readonly entry = this.ctx.entry;
  /** The row being edited, read as one subject (add mode: nothing yet). */
  private readonly row = computed(() =>
    this.entry === undefined ? null : ledgerSubject(this.entry),
  );
  /** Add mode: the day the new entry appends to (from the opener, default today). */
  private readonly addDay = this.ctx.day ?? dayOf(new Date());

  /** Jira mode: the optional key field (hidden when off; the stored key is untouched). */
  readonly jiraMode = this.settings.jiraMode;
  /** Synced badge (ticket 03): the entry's logged worklog, if any — shown in
   *  Jira mode, next to the key field. Only in Jira mode. */
  readonly syncBadge = computed(() =>
    this.jiraMode() ? (this.row()?.syncBadge ?? null) : null,
  );
  /** Locked key (KISS model): a synced entry's key can't be edited — change it
   *  by removing the Jira link first (Re-log to Jira → Remove). */
  readonly keyLocked = computed(
    () => this.jiraMode() && (this.row()?.keyLocked ?? false),
  );
  /** "Log to Jira" for an unsynced entry, "Re-log to Jira" for a synced one
   *  (ticket 04). Guarded by JiraSyncService (mode on + PAT connected, else a
   *  deep-link snackbar into the Jira settings pane). */
  readonly logToJiraLabel = computed(
    () => this.row()?.logToJiraLabel ?? "Log to Jira",
  );
  logToJira(): void {
    if (this.entry === undefined) return;
    void this.jiraSync.openJiraSync(this.entry);
  }
  /** The manual "Apply Jira rules" action (ticket 04): only while editing an
   *  existing entry, in Jira mode, with a key in the field — no key means
   *  nothing to match. Instant apply + summarizing result toast; the fields
   *  then show the refreshed project and tags. */
  readonly canApplyRules = computed(
    () => this.isEdit && this.jiraMode() && this.jiraKey() !== "",
  );
  applyRulesManual(): void {
    const entry = this.entry;
    if (entry === undefined || !this.jiraMode()) return;
    const key = this.jiraKey();
    if (key === "") return;
    void this.ruleApplyAction
      .apply([{ ...entry, jiraKey: key }])
      .then(() => {
        // the refreshed store row carries the replaced project + new tags
        const live = this.liveEntry();
        if (live === null) return;
        this.projectId.set(live.projectId);
        this.tagIds.set(live.tagIds);
      })
      .catch((err: unknown) => reportFailure("Apply Jira rules failed", err));
  }
  readonly jiraKey = signal(this.entry?.jiraKey ?? "");
  readonly keyInputClass = HLM_INPUT_CLASS + " h-9";
  /** Non-empty and invalid: highlight; on save the key is dropped, the rest saves. */
  readonly jiraKeyInvalid = computed(
    () => this.jiraKey() !== "" && !isValidJiraKey(this.jiraKey()),
  );
  /** The on-blur identity-check result (ticket 05): the ticket's summary +
   *  status, "not found", or a connection error. Cleared on any keystroke. */
  readonly keyField = new JiraKeyField(this.jira, this.jiraKey);
  readonly keyValidation = this.keyField.validation;

  onJiraKeyInput(v: string): void {
    this.jiraKey.set(v);
    // a keystroke makes the resolved identity stale
    this.keyField.reset();
  }

  onJiraKeyBlur(): void {
    this.keyField.validate();
    // Automatic rule trigger: a key that now matches a rule applies right here
    // (project replaced, tags attached), so the fields show the result before
    // the dialog is saved.
    this.applyRules();
  }

  /** Enter with the list open applies the highlighted key — only the key;
   *  the entry's project stays as set via the picker. */
  onJiraKeyEnter(s: KeySuggestion | null): void {
    if (s !== null) this.jiraKey.set(s.key);
    this.applyRules();
  }
  readonly desc = signal(this.entry?.description ?? "");
  /** Add mode: seeded with the day's append point so it is visible and editable. */
  readonly start = signal(
    this.entry !== undefined
      ? new Date(this.entry.startedAt)
      : lastEntryEndForDay(this.store.entries(), this.addDay),
  );
  /** The day the end time is interpreted on; only the day pickers change it.
   *  onEndChange uses this instead of the live end day, so a transient
   *  keystroke that rolls the day forward (time before start) doesn't stick. */
  private readonly editEndDay = signal<Date>(
    (() => {
      const s = this.start();
      const e = new Date(s.getTime() + (this.entry?.duration ?? 0) * 1000);
      return new Date(e.getFullYear(), e.getMonth(), e.getDate());
    })(),
  );
  readonly tagIds = signal<number[]>([...(this.entry?.tagIds ?? [])]);
  readonly projectId = signal<number | null>(this.entry?.projectId ?? null);
  readonly confirming = signal(false);

  // --- description autocomplete (shared component, same source as the
  // --- timer header; the input opens without a list for its own value) ---
  readonly descInputClass = HLM_INPUT_CLASS + " h-9";

  /** Display text of the duration input; durSecs is its parsed value. */
  readonly durText = signal(
    this.entry !== undefined ? durationHms(this.entry.duration) : "",
  );
  private readonly durSecs = signal(this.entry?.duration ?? 0);

  /** Add mode: the entry must have a positive length, so an End time or a Duration is required. */
  readonly canAdd = computed(() => this.durSecs() > 0);

  private readonly initialHm =
    this.entry !== undefined
      ? timeHm(this.entry.startedAt)
      : clock(this.start());

  /** Bumped when the user deselects a day: an entry always keeps its day, so
      this makes datePart()/endDay() emit a fresh reference and the calendar
      re-asserts the highlight (Brain clears its internal selection on click). */
  private readonly dateVersion = signal(0);

  readonly durationSeconds = computed(() => this.durSecs());
  readonly end = computed(
    () => new Date(this.start().getTime() + this.durSecs() * 1000),
  );
  readonly endClock = computed(() => clock(this.end()));
  /** Future days are disabled in both calendars; today stays selectable. */
  readonly maxDate = new Date();
  readonly endDay = computed(() => {
    this.dateVersion();
    const e = this.end();
    return new Date(e.getFullYear(), e.getMonth(), e.getDate());
  });
  readonly datePart = computed(() => {
    this.dateVersion();
    const s = this.start();
    return new Date(s.getFullYear(), s.getMonth(), s.getDate());
  });
  readonly timeValue = computed(() => {
    const d = this.start();
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  });
  readonly startDayText = computed(() => this.mdY(this.start()));
  readonly endDayText = computed(() => this.mdY(this.end()));

  /** Hint shown under start/end: local date as dd.mm.yyyy. */
  private mdY(d: Date): string {
    return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`;
  }

  onDatePick(d: Date | null): void {
    if (!d) {
      this.dateVersion.update((v) => v + 1);
      return;
    }
    if (this.entry === undefined) {
      // Add mode: the entry appends after the picked day's last entry, so the
      // start re-seeds to that day's append point (not the previous time-of-day).
      this.start.set(lastEntryEndForDay(this.store.entries(), dayOf(d)));
    } else {
      this.start.update((s) => {
        const n = new Date(s);
        n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
        return n;
      });
    }
    // the end moves with the start; keep the editing day in sync
    const e = this.end();
    this.editEndDay.set(new Date(e.getFullYear(), e.getMonth(), e.getDate()));
  }

  onTimeChange(v: string): void {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m) return;
    // minutes are the edit granularity; keep the stored seconds unless the
    // time actually changes (exact-second data must not be silently lost)
    this.start.update((s) => {
      const n = new Date(s);
      n.setHours(+m[1], +m[2], v === this.initialHm ? s.getSeconds() : 0, 0);
      return n;
    });
  }

  onDurInput(e: Event): void {
    const el = e.target as HTMLInputElement;
    // digits and ":" only, at most HH:MM:SS
    let v = el.value.replace(/[^0-9:]/g, "");
    const parts = v.split(":");
    if (parts.length > 3) v = parts.slice(0, 3).join(":");
    if (v !== el.value) el.value = v;
    this.durText.set(v);
    // empty or unparseable text keeps the previous duration instead of zeroing it
    if (v.trim()) {
      const secs = parseDuration(v);
      if (secs !== null) this.durSecs.set(secs);
    }
  }

  onDurChange(): void {
    this.durText.set(durationHms(this.durSecs()));
  }

  /** End time is editable; duration becomes end - start. */
  onEndChange(v: string): void {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m) return;
    // interpret the typed time on the stable end day; retimeEndSeconds rolls
    // it forward one day when the time lands before the start, but the roll
    // does not change editEndDay, so it doesn't stick across keystrokes
    const secs = retimeEndSeconds(
      this.start(),
      this.editEndDay(),
      +m[1],
      +m[2],
    );
    this.durSecs.set(secs);
    this.durText.set(durationHms(secs));
  }

  /** Pick the end day (enables multi-day entries); keep the end time. */
  onEndDatePick(d: Date | null): void {
    if (!d) {
      this.dateVersion.update((v) => v + 1);
      return;
    }
    this.editEndDay.set(new Date(d.getFullYear(), d.getMonth(), d.getDate()));
    const e = this.end();
    this.durSecs.set(endSeconds(this.start(), d, e.getHours(), e.getMinutes()));
    this.durText.set(durationHms(this.durSecs()));
  }

  onDescInput(v: string): void {
    this.desc.set(v);
  }

  onDescEnter(s: Suggestion | null): void {
    if (s) this.pickSuggestion(s);
  }

  /** Apply the picked suggestion; its project and tags ride along — a picked
   *  suggestion is the full truth: in Jira mode its key (possibly empty)
   *  replaces the field, so a keyless pick clears the key. */
  pickSuggestion(s: Suggestion): void {
    this.desc.set(s.description);
    this.projectId.set(s.projectId);
    this.tagIds.set(s.tagIds);
    if (this.jiraMode()) this.jiraKey.set(s.jiraKey ?? "");
  }

  /**
   * Applies the Jira rules to this entry for its current key — the shared path
   * `JiraRuleApplyService`. Only an existing entry can be applied (add mode has
   * no row yet), only in Jira mode, and never blocks the dialog: a failed apply
   * toasts and leaves the fields as the user left them. Nothing to do (no key,
   * no rule, no changes) stays silent.
   */
  private applyRules(): void {
    const entry = this.entry;
    if (entry === undefined || !this.jiraMode()) return;
    const key = this.jiraKey();
    if (!isValidJiraKey(key)) return;
    void this.ruleApply
      .applyToEntry({ ...entry, jiraKey: key })
      .then((summary) => {
        if (!summary.applied) return;
        // the refreshed store row carries the replaced project + new tags
        const live = this.liveEntry();
        if (live === null) return;
        this.projectId.set(live.projectId);
        this.tagIds.set(live.tagIds);
      })
      .catch((err: unknown) => reportFailure("Apply Jira rules failed", err));
  }

  close(): void {
    this.ref.close();
  }

  async save(): Promise<void> {
    const fields = {
      description: this.desc(),
      startedAt: toLocalIso(this.start()),
      duration: this.durationSeconds(),
      projectId: this.projectId(),
      tagIds: this.tagIds(),
      // mode off: no jiraKey patch, the stored key stays untouched.
      // invalid input: the service drops the key, the rest still saves.
      ...(this.jiraMode() ? { jiraKey: this.jiraKey() } : {}),
    };
    try {
      if (this.entry !== undefined) {
        await this.ledger.edit(this.entry.id, fields);
      } else {
        await this.ledger.add(fields);
      }
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    if (this.entry === undefined) return;
    const id = this.entry.id;
    try {
      const ok = await this.ledger.remove([id]);
      if (ok) {
        this.ref.close();
        return;
      }
    } catch (err) {
      // a failed orphan lookup keeps the dialog open; the toast is the cue
      reportFailure("Delete failed", err);
      return;
    }
    // cancelled or a failed remove: stay open, drop the confirm state
    this.confirming.set(false);
  }
}

function timeHm(iso: string): string {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Seconds from `start` to `day` at local `h:m`, clamped to >= 0. */
export function endSeconds(
  start: Date,
  day: Date,
  h: number,
  m: number,
): number {
  const end = new Date(day);
  end.setHours(h, m, 0, 0);
  return Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
}

/**
 * Duration from `start` to `day` at local `h:m`, rolling `day` forward one
 * day when the result would be zero or negative (new time before start).
 */
export function retimeEndSeconds(
  start: Date,
  day: Date,
  h: number,
  m: number,
): number {
  let secs = endSeconds(start, day, h, m);
  if (secs <= 0) {
    const next = new Date(day);
    next.setDate(next.getDate() + 1);
    secs = endSeconds(start, next, h, m);
  }
  return secs;
}

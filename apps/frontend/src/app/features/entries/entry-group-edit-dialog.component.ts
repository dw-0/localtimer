import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideAlertTriangle,
  lucideInfo,
  lucideRefreshCw,
  lucideTicket,
  lucideWandSparkles,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import { EntryGroup, TimeEntry } from "../../../data/domain";
import { HistoryStore } from "../../../data/history-store";
import { isValidJiraKey } from "../../../data/jira-key";
import { JiraKeyField } from "../../../data/jira-key-field";
import { JiraService } from "../../../data/jira.service";
import {
  billedSecondsFor,
  isStale,
  rateFromSettings,
  type RoundingRate,
} from "../../../data/rounding";
import { RoundingService } from "../../../data/rounding.service";
import { TimeStore } from "../../../data/time-store";
import { durationHm, durationHms } from "../../core/time";
import {
  DescriptionSuggestion,
  HLM_INPUT_CLASS,
} from "../../shared/description-suggestion.component";
import { reportFailure, safeRun } from "../../shared/errors";
import { JiraKeySuggestion } from "../../shared/jira-key-suggestion.component";
import { ProjectPicker } from "../projects/project-picker.component";
import { AppSettings } from "../settings/app-settings";
import { TagPicker } from "../tags/tag-picker.component";
import { type Suggestion } from "../timer/description-suggestions";
import { type KeySuggestion } from "../timer/jira-key-suggestions";
import { JiraRuleApplyActionService } from "./jira-rule-apply-action";
import { JiraSyncService } from "./jira-sync.service";
import { LedgerCommitService } from "./ledger-commit.service";
import { ledgerSubject } from "./ledger-subject";

/** What the opener (group row in the entry list) passes to the dialog. */
export interface EntryGroupEditContext {
  group: EntryGroup;
}

/**
 * Edit the shared description + tags of a multi-entry group: the change is
 * applied to every entry in the group. Deleting removes the whole group.
 * Deliberately separate from EntryEditDialog — that one edits a single
 * entry's full shape (date, time, duration), which a group cannot have.
 */
@Component({
  selector: "app-entry-group-edit-dialog",
  // hlm-dialog-content is a grid container: the component host is the grid
  // item and would otherwise keep its min-content width (the nowrap ticket
  // text) and push the whole dialog wider than the panel.
  host: { class: "min-w-0" },
  providers: [
    provideIcons({
      lucideAlertTriangle,
      lucideInfo,
      lucideRefreshCw,
      lucideTicket,
      lucideWandSparkles,
    }),
  ],
  imports: [
    HlmButton,
    HlmDialogFooter,
    HlmDialogHeader,
    HlmDialogTitle,
    HlmLabel,
    TagPicker,
    ProjectPicker,
    NgIcon,
    DescriptionSuggestion,
    JiraKeySuggestion,
  ],
  templateUrl: "./entry-group-edit-dialog.component.html",
})
export class EntryGroupEditDialog {
  private readonly ref = inject(BrnDialogRef<void>);
  readonly ctx = injectBrnDialogContext<EntryGroupEditContext>();
  private readonly ledger = inject(LedgerCommitService);
  readonly store = inject(TimeStore);
  readonly historyStore = inject(HistoryStore);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly settings = inject(AppSettings);
  private readonly jira = inject(JiraService);
  private readonly rounding = inject(RoundingService);
  private readonly ruleApplyAction = inject(JiraRuleApplyActionService);
  /** The key field shows only in Jira mode, like the single-entry dialog.
   *  A mode-on group always shares one key (it is part of the group
   *  identity), so the first entry's key seeds the field. */
  readonly jiraMode = this.settings.jiraMode;
  readonly jiraKey = signal(this.ctx.group.entries[0].jiraKey ?? "");
  /** The group read as one subject — its ids and its action label. */
  private readonly row = ledgerSubject(this.ctx.group);
  /** "Log to Jira" for an unsynced group, "Re-log to Jira" once the whole
   *  group is synced (ticket 03/04) — the same all-members rule as the list. */
  readonly logToJiraLabel = this.row.logToJiraLabel;
  logToJira(): void {
    void this.jiraSync.openJiraSyncGroup(this.ctx.group);
  }
  /** The manual "Apply Jira rules" action (ticket 04) for the whole group:
   *  one shared key ⇒ one fetch ⇒ a uniform outcome for every member, and a
   *  failed fetch aborts before any write. Only while Jira mode is on and the
   *  key field carries a key. */
  readonly canApplyRules = computed(
    () => this.jiraMode() && this.jiraKey() !== "",
  );
  applyRulesManual(): void {
    if (!this.jiraMode()) return;
    const key = this.jiraKey();
    if (key === "") return;
    const entries = this.ctx.group.entries.map((e) => ({
      ...e,
      jiraKey: key,
    }));
    void this.ruleApplyAction
      .apply(entries)
      .catch((err: unknown) => reportFailure("Apply Jira rules failed", err));
  }

  readonly desc = signal(this.ctx.group.description);
  readonly tagIds = signal<number[]>([...this.ctx.group.tagIds]);
  readonly projectId = signal<number | null>(this.ctx.group.projectId);
  readonly entryCount = this.ctx.group.entries.length;
  readonly confirming = signal(false);

  /** The current rate derived from the settings signals (null when off). */
  readonly currentRate = computed<RoundingRate | null>(() =>
    rateFromSettings(
      this.settings.roundingEnabled(),
      this.settings.roundingIncrement(),
      this.settings.roundingMode(),
    ),
  );

  /** The group's entries as they live in the store (so a recompute updates them). */
  readonly liveEntries = computed<TimeEntry[]>(() => {
    const ids = new Set(this.row.ids);
    return this.store.entries().filter((e) => ids.has(e.id));
  });

  /** The group's precise total, formatted. */
  readonly totalText = computed(() =>
    durationHms(this.liveEntries().reduce((s, e) => s + e.duration, 0)),
  );

  /** The group's billed total, formatted — its exact total rounded once
   *  under the current rate (null when rounding is off). */
  readonly billedTotalText = computed(() => {
    const total = billedSecondsFor(this.liveEntries(), this.currentRate());
    return total === null ? null : durationHm(total);
  });

  /** Whether any member has a stale billed snapshot. */
  readonly groupStale = computed(() =>
    this.liveEntries().some((e) => isStale(e, this.currentRate())),
  );

  /** Recompute billed for every entry in the group under the current rate. */
  refreshBilled(): void {
    const ids = this.row.ids;
    safeRun("Recompute failed", async () => {
      await this.rounding.recomputeGroup(ids);
      await this.store.refresh();
    });
  }
  /** Same field styling as the single-entry dialog. */
  readonly descInputClass = HLM_INPUT_CLASS + " h-9";
  readonly keyInputClass = HLM_INPUT_CLASS + " h-9";
  /** Non-empty and invalid: highlight; on save the key is dropped. */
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
  }
  /** Enter with the list open applies the highlighted key — only the key;
   *  the entry's project stays as set via the picker. */
  onJiraKeyEnter(s: KeySuggestion | null): void {
    if (s !== null) this.jiraKey.set(s.key);
  }
  onDescInput(v: string): void {
    this.desc.set(v);
  }
  /** Enter with the list open applies the highlighted suggestion. */
  onDescEnter(s: Suggestion | null): void {
    if (s) this.pickSuggestion(s);
  }
  /** Apply the picked suggestion to the group; its project and tags ride
   *  along — a picked suggestion is the full truth: in Jira mode its key
   *  (possibly empty) replaces the field, so a keyless pick clears the key. */
  pickSuggestion(s: Suggestion): void {
    this.desc.set(s.description);
    this.projectId.set(s.projectId);
    this.tagIds.set(s.tagIds);
    if (this.jiraMode()) this.jiraKey.set(s.jiraKey ?? "");
  }

  close(): void {
    this.ref.close();
  }

  async save(): Promise<void> {
    const entryIds = this.row.ids;
    try {
      await this.ledger.editGroup(entryIds, {
        description: this.desc(),
        projectId: this.projectId(),
        tagIds: this.tagIds(),
        // mode off: no jiraKey patch, each entry keeps its stored key.
        // invalid input: the service drops the key, the rest still saves.
        ...(this.jiraMode() ? { jiraKey: this.jiraKey() } : {}),
      });
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    const entryIds = this.row.ids;
    try {
      const ok = await this.ledger.remove(entryIds);
      if (ok) {
        this.ref.close();
        return;
      }
    } catch (err) {
      reportFailure("Delete failed", err);
      return;
    }
    this.confirming.set(false);
  }
}

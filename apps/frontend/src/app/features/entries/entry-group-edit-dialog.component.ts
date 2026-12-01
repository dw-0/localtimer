import { Component, computed, effect, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideAlertTriangle,
  lucideInfo,
  lucideRefreshCw,
  lucideTicket,
} from "@ng-icons/lucide";
import { BrnDialogRef, injectBrnDialogContext } from "@spartan-ng/brain/dialog";
import { HlmButton } from "@spartan-ng/helm/button";
import {
  HlmDialogFooter,
  HlmDialogHeader,
  HlmDialogTitle,
} from "@spartan-ng/helm/dialog";
import { HlmLabel } from "@spartan-ng/helm/label";
import {
  EntryGroup,
  TimeEntry,
  groupRepresentative,
  jiraSynced,
} from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { isValidJiraKey } from "../../../data/jira-key";
import {
  JiraService,
  type JiraKeyValidation,
} from "../../../data/jira.service";
import { isStale, type RoundingRate } from "../../../data/rounding";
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
import { JiraSyncService } from "./jira-sync.service";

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
  private readonly entries = inject(EntriesService);
  readonly store = inject(TimeStore);
  private readonly jiraSync = inject(JiraSyncService);
  private readonly settings = inject(AppSettings);
  private readonly jira = inject(JiraService);
  private readonly rounding = inject(RoundingService);
  /** The key field shows only in Jira mode, like the single-entry dialog.
   *  A mode-on group always shares one key (it is part of the group
   *  identity), so the first entry's key seeds the field. */
  readonly jiraMode = this.settings.jiraMode;
  readonly jiraKey = signal(this.ctx.group.entries[0].jiraKey ?? "");
  /** "Log to Jira" for an unsynced group, "Re-log to Jira" for a synced one —
   *  the group shares one sync state across all its entries (ticket 03/04). */
  readonly logToJiraLabel = computed(() =>
    jiraSynced(groupRepresentative(this.ctx.group))
      ? "Re-log to Jira"
      : "Log to Jira",
  );
  logToJira(): void {
    void this.jiraSync.openJiraSyncGroup(this.ctx.group);
  }

  readonly desc = signal(this.ctx.group.description);
  readonly tagIds = signal<number[]>([...this.ctx.group.tagIds]);
  readonly projectId = signal<number | null>(this.ctx.group.projectId);
  readonly entryCount = this.ctx.group.entries.length;
  readonly confirming = signal(false);

  /** The current rate derived from the settings signals (null when off). */
  readonly currentRate = computed<RoundingRate | null>(() => {
    if (!this.settings.roundingEnabled()) return null;
    const inc = this.settings.roundingIncrement();
    if (!Number.isInteger(inc) || inc <= 0) return null;
    return { increment: inc, mode: this.settings.roundingMode() };
  });

  /** The group's entries as they live in the store (so a recompute updates them). */
  readonly liveEntries = computed<TimeEntry[]>(() => {
    const ids = new Set(this.ctx.group.entries.map((e) => e.id));
    return this.store.entries().filter((e) => ids.has(e.id));
  });

  /** The group's precise total, formatted. */
  readonly totalText = computed(() =>
    durationHms(this.liveEntries().reduce((s, e) => s + e.duration, 0)),
  );

  /** The group's billed total, formatted (null when any member has no billed). */
  readonly billedTotalText = computed(() => {
    const es = this.liveEntries();
    if (es.some((e) => e.billed === null)) return null;
    return durationHm(es.reduce((s, e) => s + (e.billed ?? 0), 0));
  });

  /** Whether any member has a stale billed snapshot. */
  readonly groupStale = computed(() =>
    this.liveEntries().some((e) => isStale(e, this.currentRate())),
  );

  /** Recompute billed for every entry in the group under the current rate. */
  refreshBilled(): void {
    const ids = this.ctx.group.entries.map((e) => e.id);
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
  readonly keyValidation = signal<JiraKeyValidation | null>(null);
  private lastValidatedKey: string | null = null;

  constructor() {
    // Persisted identity: when the dialog opens with a key (and on any key
    // change), show the summary + status captured by the last blur check
    // immediately — the blur check still refreshes it against the instance.
    // Only fills the empty state, never overwrites a live check.
    effect(() => {
      const key = this.jiraKey();
      if (key.trim() === "" || !isValidJiraKey(key)) return;
      void this.jira
        .cachedIssue(key)
        .then((v) => {
          if (v !== null && this.keyValidation() === null)
            this.keyValidation.set(v);
        })
        .catch(() => undefined);
    });
  }

  onJiraKeyInput(v: string): void {
    this.jiraKey.set(v);
    // a keystroke makes the resolved identity stale
    this.keyValidation.set(null);
    this.lastValidatedKey = null;
  }
  /** On blur, resolve the key against the instance (ticket 05): a no-op for an
   *  empty key, and `issueValidation` stays silent when no PAT is connected.
   *  Reuses the last result if the key is unchanged. */
  onJiraKeyBlur(): void {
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
    const entryIds = this.ctx.group.entries.map((e) => e.id);
    try {
      await this.entries.updateGroup(entryIds, {
        description: this.desc(),
        projectId: this.projectId(),
        tagIds: this.tagIds(),
        // mode off: no jiraKey patch, each entry keeps its stored key.
        // invalid input: the service drops the key, the rest still saves.
        ...(this.jiraMode() ? { jiraKey: this.jiraKey() } : {}),
      });
      await this.store.refresh();
    } catch (err) {
      // the dialog stays open on failure; the toast is the user-visible cue
      reportFailure("Save failed", err);
      return;
    }
    this.ref.close();
  }

  async confirmDelete(): Promise<void> {
    const entryIds = this.ctx.group.entries.map((e) => e.id);
    try {
      const ok = await this.jiraSync.guardedDelete(entryIds, () =>
        this.entries.deleteGroup(entryIds),
      );
      if (ok) {
        await this.store.refresh();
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

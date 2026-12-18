import { Component, computed, inject, signal } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlus, lucideTrash2, lucideTriangleAlert, lucideX } from "@ng-icons/lucide";
import { HlmButton } from "@spartan-ng/helm/button";
import { HlmCheckbox } from "@spartan-ng/helm/checkbox";
import {
  HlmCollapsible,
  HlmCollapsibleContent,
  HlmCollapsibleTrigger,
} from "@spartan-ng/helm/collapsible";
import { HlmLabel } from "@spartan-ng/helm/label";
import { type Project, type TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { JiraRulesService } from "../../../data/jira-rules.service";
import {
  describeJiraLoadError,
  type CustomFieldDef,
} from "../../../data/jira.service";
import { ProjectsService } from "../../../data/projects.service";
import { type JiraRule, validateJiraRules } from "../../../data/settings-codec";

/**
 * One rule as the editor holds it. `projectId` is null until a project is
 * chosen (a new rule starts empty) and stays a number when it no longer
 * resolves — that is the invalid state the section renders (kept, not deleted;
 * project deletion does not exist yet, the state is future-proofing).
 */
interface RuleDraft {
  projectKey: string;
  projectId: number | null;
  tagSources: string[];
}

/**
 * Fields worth offering as a tag source: option-shaped fields (Jira's
 * single/multi-select and choice bundles) carry ready-made tag values. The
 * gate is structural — the display names stay free text.
 */
const TAG_SHAPE = /option|select|choice/i;

function isTagShape(field: CustomFieldDef): boolean {
  const hint = `${field.customType ?? ""} ${field.fieldType}`;
  return TAG_SHAPE.test(hint);
}

/**
 * The "Rules" block of the settings Jira pane (master + detail): a list of
 * Jira project keys on the left, the editor of the selected rule on the right.
 * A rule maps one Jira project segment to an app project plus 0..n custom
 * fields whose values become tags; the engine lives in {@link JiraRulesService}.
 *
 * The list is a draft: every change re-validates it with `validateJiraRules`
 * and persists only a saveable list (no duplicate key, every rule pointing at
 * a project that resolves). An unsaveable draft stays on screen with its
 * inline error instead of being written.
 */
@Component({
  selector: "app-jira-rules-section",
  host: { class: "flex min-w-0 flex-col gap-3" },
  imports: [
    NgIcon,
    HlmButton,
    HlmCheckbox,
    HlmCollapsible,
    HlmCollapsibleContent,
    HlmCollapsibleTrigger,
    HlmLabel,
  ],
  providers: [
    provideIcons({ lucidePlus, lucideTrash2, lucideTriangleAlert, lucideX }),
  ],
  templateUrl: "./jira-rules-section.component.html",
})
export class JiraRulesSection {
  private readonly rules = inject(JiraRulesService);
  private readonly projects = inject(ProjectsService);
  private readonly entries = inject(EntriesService);

  readonly drafts = signal<RuleDraft[]>([]);
  /** Index into {@link drafts}; null when nothing (or only one-less) selected. */
  readonly selected = signal<number | null>(null);
  /** Two-click guard against mis-deletion, mirroring the ledger's context-menu
   *  delete: the first click arms the button ("Confirm delete"), the second
   *  removes the rule. Switching rules or editing a draft disarms again, so a
   *  stale arm can never delete a rule the user just touched. */
  readonly confirmRemove = signal(false);
  readonly projectsList = signal<Project[]>([]);
  readonly fields = signal<CustomFieldDef[]>([]);
  /** Hidden-by-gate instance fields, counted for the picker's hint line. */
  readonly hiddenFieldCount = signal(0);
  /** The field-list load's failure message, when it failed — the picker's
   *  empty state shows it instead of the generic connection hint, so a
   *  transient error never masquerades as "no fields". */
  readonly fieldsError = signal<string | null>(null);
  /** Discovered example values per field id — only for the open picker. */
  readonly examples = signal<Record<string, string[]>>({});
  readonly duplicateKey = signal<string | null>(null);
  readonly fieldFilter = signal("");
  readonly pickerOpen = signal(false);
  /** A rule was deleted and the editor is empty again. */
  readonly loading = signal(true);

  readonly projectById = computed(
    () => new Map(this.projectsList().map((p) => [p.id, p])),
  );

  readonly selectedDraft = computed(() => {
    const i = this.selected();
    return i === null ? null : (this.drafts()[i] ?? null);
  });

  /** The target project of a draft, or null when it does not resolve. */
  targetOf(draft: RuleDraft): Project | null {
    return draft.projectId === null
      ? null
      : (this.projectById().get(draft.projectId) ?? null);
  }

  /** A rule whose app project is missing/off: rendered invalid, kept. */
  isInvalid(draft: RuleDraft): boolean {
    return this.targetOf(draft) === null;
  }

  readonly visibleFields = computed(() => {
    const needle = this.fieldFilter().trim().toLowerCase();
    return this.fields().filter(
      (f) =>
        needle === "" ||
        f.name.toLowerCase().includes(needle) ||
        f.id.toLowerCase().includes(needle),
    );
  });

  constructor() {
    void this.load();
  }

  /**
   * Instance-global custom fields for the picker. A missing/failed connection
   * leaves the picker empty (the connection fields above are the fix). Async on
   * purpose: a synchronous throw from the service must not escape the load.
   */
  private async loadFields(): Promise<void> {
    try {
      const all = await this.rules.listCustomFields();
      const tagFields = all.filter(isTagShape);
      this.fields.set(tagFields);
      this.hiddenFieldCount.set(all.length - tagFields.length);
      this.fieldsError.set(null);
    } catch (err: unknown) {
      this.fields.set([]);
      this.hiddenFieldCount.set(0);
      // The IPC boundary rejects with a structured JiraError object or a
      // plain string — never an Error instance — so use the data layer's
      // describer instead of `instanceof Error`.
      this.fieldsError.set(describeJiraLoadError(err));
      return;
    }
  }

  /** What the picker's empty state says: a real load error beats the generic
   *  connection hint; a loaded-but-gated-out list says so. */
  fieldsEmptyMessage(): string {
    const err = this.fieldsError();
    if (err !== null) return err;
    return this.fields().length === 0
      ? "No fields found — check the Jira connection."
      : "No field matches.";
  }

  private async load(): Promise<void> {
    const [rules, projects] = await Promise.all([
      this.rules.loadRules(),
      this.projects.list(),
    ]);
    this.projectsList.set(projects);
    this.drafts.set(rules.map(toDraft));
    this.selected.set(rules.length > 0 ? 0 : null);
    this.loading.set(false);
    // The field list needs a live connection; a failure simply leaves the
    // picker empty (the connection fields above are the fix).
    void this.loadFields();
  }

  select(index: number): void {
    this.confirmRemove.set(false);
    this.selected.set(index);
    this.pickerOpen.set(false);
    this.duplicateKey.set(null);
  }

  add(): void {
    this.confirmRemove.set(false);
    this.drafts.update((list) => [
      ...list,
      { projectKey: "", projectId: null, tagSources: [] },
    ]);
    this.selected.set(this.drafts().length - 1);
  }

  remove(index: number): void {
    this.drafts.update((list) => list.filter((_, i) => i !== index));
    this.selected.set(null);
    this.persist();
  }

  /** First click arms the delete (label flips to "Confirm delete"), the second
   *  click removes — see {@link confirmRemove}. */
  onRemoveClick(index: number): void {
    if (!this.confirmRemove()) {
      this.confirmRemove.set(true);
      return;
    }
    this.confirmRemove.set(false);
    this.remove(index);
  }

  /** The project key is uppercase by definition — normalize as it is typed. */
  onKeyInput(index: number, raw: string): void {
    this.update(index, { projectKey: raw.toUpperCase() });
  }

  onKeyBlur(index: number): void {
    this.update(index, {
      projectKey: this.drafts()[index].projectKey.trim().toUpperCase(),
    });
  }

  onProjectChange(index: number, value: string): void {
    this.update(index, { projectId: value === "" ? null : Number(value) });
    // A newly assigned app project with a typed key makes the rule
    // configurable — sample the field values now, not on every re-open.
    const draft = this.drafts()[index];
    if (value !== "" && draft !== undefined && draft.projectKey !== "") {
      void this.loadExamples();
    }
  }

  toggleSource(index: number, fieldId: string): void {
    const draft = this.drafts()[index];
    if (!draft) return;
    const tagSources = draft.tagSources.includes(fieldId)
      ? draft.tagSources.filter((f) => f !== fieldId)
      : [...draft.tagSources, fieldId];
    this.update(index, { tagSources });
  }

  removeSource(index: number, fieldId: string): void {
    this.update(index, {
      tagSources: this.drafts()[index].tagSources.filter((f) => f !== fieldId),
    });
  }

  onFilterInput(e: Event): void {
    this.fieldFilter.set((e.target as HTMLInputElement).value);
  }

  /** The discovered name of a field id, falling back to the raw id. */
  fieldLabel(fieldId: string): string {
    return this.fields().find((f) => f.id === fieldId)?.name ?? "Custom field";
  }

  /** The id of a tag-source checkbox (label + tests address it by id). */
  tagSourceId(fieldId: string): string {
    return `tag-source-${fieldId}`;
  }

  /** The collapsible's expanded-change handler: opens the picker and fetches
   *  example values on demand — re-opening the settings pane no longer
   *  re-samples Jira. A failed first load gets another chance; the service
   *  never caches failures, so reopening after a transient error re-fetches. */
  onPickerExpanded(open: boolean): void {
    this.pickerOpen.set(open);
    if (!open) return;
    if (this.fields().length === 0) {
      void this.loadFields().then(() => this.loadExamples());
    } else {
      void this.loadExamples();
    }
  }

  private update(index: number, patch: Partial<RuleDraft>): void {
    this.confirmRemove.set(false);
    this.drafts.update((list) =>
      list.map((d, i) => (i === index ? { ...d, ...patch } : d)),
    );
    this.persist();
  }

  /**
   * Validate, then write. Duplicate keys and rules without a resolvable app
   * project block the write (the codec requires a numeric project id); the
   * draft stays so the user can fix it inline.
   */
  private persist(): void {
    const drafts = this.drafts();
    // Validate the rule-shaped projection: a draft's projectId may be null
    // (unresolved), which the codec's JiraRule input disallows. Duplicate
    // detection only reads projectKey, and the normalized output is discarded
    // here — the component keeps its own draft state.
    const { duplicateKey } = validateJiraRules(drafts.map(toRule));
    this.duplicateKey.set(duplicateKey);
    if (duplicateKey !== null) return;
    if (drafts.some((d) => d.projectKey.trim() === "" || this.isInvalid(d))) {
      return;
    }
    void this.rules.saveRules(drafts.map(toRule));
  }

  /** Example values for the selected rule's fields — sampled from the most
   *  recent ledger entry of that project (a real issue, so the discovery can
   *  actually succeed); skipped entirely when the ledger holds no key for the
   *  project, so a fresh rule never fires a doomed `projectKey-1` request. */
  private async loadExamples(): Promise<void> {
    const draft = this.selectedDraft();
    if (
      draft === null ||
      draft.projectKey === "" ||
      this.fields().length === 0
    ) {
      return;
    }
    const sampleKey = await this.sampleKeyFor(draft.projectKey);
    if (sampleKey === null) {
      this.examples.set({});
      return;
    }
    try {
      const candidates = await this.rules.discoverFieldValues(sampleKey);
      const examples: Record<string, string[]> = {};
      for (const c of candidates) {
        if (c.values.length > 0) examples[c.fieldId] = c.values.slice(0, 3);
      }
      this.examples.set(examples);
    } catch {
      // A wrong/empty sample issue has no values — nothing to show.
      this.examples.set({});
    }
  }

  /** The ledger's most recently updated key for a Jira project — a real
   *  sample issue for field-value discovery. Null when the ledger holds no
   *  key for the project (or the local ledger read fails): then no request is
   *  made at all, so the protocol never logs a doomed issueNotFound. */
  private async sampleKeyFor(projectKey: string): Promise<string | null> {
    let all: TimeEntry[];
    try {
      all = await this.entries.listAll();
    } catch {
      return null;
    }
    const prefix = `${projectKey.toUpperCase()}-`;
    let best: TimeEntry | null = null;
    for (const e of all) {
      const k = e.jiraKey?.toUpperCase();
      if (k === undefined || !k.startsWith(prefix)) continue;
      if (best === null || (e.updatedAt ?? "") >= (best.updatedAt ?? "")) {
        best = e;
      }
    }
    return best?.jiraKey ?? null;
  }
}

function toDraft(rule: JiraRule): RuleDraft {
  return {
    projectKey: rule.projectKey,
    projectId: rule.projectId,
    tagSources: [...rule.tagSources],
  };
}

function toRule(draft: RuleDraft): JiraRule {
  return {
    projectKey: draft.projectKey,
    projectId: draft.projectId ?? 0,
    tagSources: [...draft.tagSources],
  };
}

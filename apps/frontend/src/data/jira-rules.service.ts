import { Injectable, inject } from "@angular/core";
import { type TimeEntry } from "./domain";
import type { BatchStatement } from "./executor";
import { EXECUTOR } from "./executor";
import { normalizeJiraKey } from "./jira-key";
import {
  type CustomFieldDef,
  type FieldValueCandidate,
  JiraService,
} from "./jira.service";
import {
  type JiraRule,
  readJiraRules,
  readSetting,
  writeJiraRules,
} from "./settings-codec";
import { SettingsService } from "./settings.service";
import { TagsService } from "./tags.service";

/**
 * The Jira auto-apply engine (ticket 05): user-configured rules map a Jira
 * project segment to an app project plus 0..n Jira custom fields whose values
 * become tags. The engine is the single code path both triggers call — timer
 * start with a key, and a key change in the entry-edit dialog — plus the
 * manual "apply rules" action on an entry or an entry group.
 *
 * Settled semantics (no redesign here):
 * - the project is REPLACED (one FK column, one UPDATE);
 * - tags are ADDITIVE ONLY — missing tags are applied, an already-present tag
 *   (identity case-insensitive at the DB, migration 0003) is a clean noop, and
 *   a tag is never removed, renamed or relabelled;
 * - a tag the rule creates records the custom field that created it
 *   (`tags.source_field`, immutable, NULL = manual) through the same creation
 *   path as a manual tag, so the palette colour cycle is unchanged;
 * - rules always persist, but only FIRE while Jira mode is on — the same gate
 *   as the Jira storage (`jira_assigned_issues`).
 */

/** Why an apply did nothing; the toast can phrase it, or stay silent. */
export type RuleApplySkip =
  /** Jira mode is off: rules persist, they do not fire. */
  | "jiraModeOff"
  /** The entry carries no valid Jira key. */
  | "noJiraKey"
  /** No rule is configured for the key's project segment. */
  | "noRule"
  /** The rule matched but changed nothing: same project, tags already there. */
  | "noChanges";

/**
 * What one apply changed — the shape the result toast renders. `applied` is
 * false exactly when `reason` is set; `ruleKey` names the rule that fired.
 */
export interface RuleApplySummary {
  applied: boolean;
  ruleKey?: string;
  /** The entry's project was switched to the rule's project. */
  projectReplaced: boolean;
  /** Tags applied to the entry (created by the rule, or attached). */
  tagsAdded: string[];
  /** Tags the entry already carried (case-insensitive) — untouched. */
  tagsNoop: string[];
  reason?: RuleApplySkip;
}

/** An apply that changed nothing, with the reason. */
function skipped(reason: RuleApplySkip, ruleKey?: string): RuleApplySummary {
  return {
    applied: false,
    ruleKey,
    projectReplaced: false,
    tagsAdded: [],
    tagsNoop: [],
    reason,
  };
}

/**
 * The project segment of a Jira key: the text before the first `-`, upper
 * case. Invalid or empty keys have no segment (`null`) — matching on the raw
 * string would let a fragment of another key through, so the pattern check
 * (see `jira-key.ts`) comes first.
 */
export function jiraKeySegment(key: string | null | undefined): string | null {
  const normalized = normalizeJiraKey(key);
  if (normalized === null) return null;
  return normalized.split("-")[0];
}

/** One tag value with the custom field that carried it (its provenance). */
export interface TagValueWithSource {
  value: string;
  fieldId: string;
}

/**
 * The tag values of a rule's sources, flattened over its custom fields:
 * every non-blank value, trimmed, deduplicated case-insensitively (the first
 * spelling wins, so the created tag matches what Jira shows). Candidates whose
 * field is not a source of this rule are ignored — one fetch serves every rule.
 */
export function extractTagValuesWithSource(
  fieldCandidates: FieldValueCandidate[],
  rule: JiraRule,
): TagValueWithSource[] {
  const wanted = new Set(rule.tagSources);
  const seen = new Set<string>();
  const values: TagValueWithSource[] = [];
  for (const candidate of fieldCandidates) {
    if (!wanted.has(candidate.fieldId)) continue;
    for (const raw of candidate.values) {
      const value = raw.trim();
      if (value === "") continue;
      const identity = value.toLowerCase();
      if (seen.has(identity)) continue;
      seen.add(identity);
      values.push({ value, fieldId: candidate.fieldId });
    }
  }
  return values;
}

/** Same list, labels only — what the picker preview and the tests read. */
export function extractTagValues(
  fieldCandidates: FieldValueCandidate[],
  rule: JiraRule,
): string[] {
  return extractTagValuesWithSource(fieldCandidates, rule).map((v) => v.value);
}

/** One tag slot the rule resolved to. */
interface ResolvedTag {
  label: string;
  /** Existing tag id, or null when the rule has to create the tag. */
  id: number | null;
  /** Custom field id recorded as provenance; null when the tag is attached. */
  sourceField: string | null;
}

@Injectable({ providedIn: "root" })
export class JiraRulesService {
  private readonly exec = inject(EXECUTOR);
  private readonly settings = inject(SettingsService);
  private readonly tags = inject(TagsService);
  private readonly jira = inject(JiraService);

  /**
   * Session caches (research 01: no backend cache): the field list is
   * instance-global and the values per key rarely change inside one session.
   * A rejected fetch is never cached, so a recovered connection retries.
   */
  private fields: Promise<CustomFieldDef[]> | null = null;
  private readonly values = new Map<string, Promise<FieldValueCandidate[]>>();

  /** The rules as stored; unset or corrupt reads as an empty list. */
  loadRules(): Promise<JiraRule[]> {
    return readJiraRules(this.settings);
  }

  /** Persists the list verbatim; the UI validates duplicates before saving. */
  saveRules(rules: JiraRule[]): Promise<void> {
    return writeJiraRules(this.settings, rules);
  }

  /** The rule for a Jira key's project segment, or null. Direct map hit. */
  async matchRule(
    jiraKey: string | null | undefined,
  ): Promise<JiraRule | null> {
    const segment = jiraKeySegment(jiraKey);
    if (segment === null) return null;
    const rules = await this.loadRules();
    return rules.find((r) => r.projectKey === segment) ?? null;
  }

  /** Instance-global custom fields, cached for this session. */
  listCustomFields(): Promise<CustomFieldDef[]> {
    this.fields ??= this.jira.listCustomFields().catch((err) => {
      this.fields = null;
      throw err;
    });
    return this.fields;
  }

  /** Per-issue tag candidates, cached per key for this session. */
  discoverFieldValues(key: string): Promise<FieldValueCandidate[]> {
    const cached = this.values.get(key);
    if (cached) return cached;
    const pending = this.jira.discoverFieldValues(key).catch((err) => {
      this.values.delete(key);
      throw err;
    });
    this.values.set(key, pending);
    return pending;
  }

  /** Drops the cached value fetch for one key (a suspicious/partial response). */
  dropCachedFieldValues(key: string): void {
    this.values.delete(key);
  }

  /** Drops both session caches (after a connection change, e.g.). */
  clearCaches(): void {
    this.fields = null;
    this.values.clear();
  }

  /** The Jira-mode gate: rules persist always, they fire only in Jira mode. */
  private async jiraModeOn(): Promise<boolean> {
    return readSetting(this.settings, "jiraMode");
  }

  /**
   * Applies the rules to one entry — the engine the triggers and the manual
   * action both call. Group application is `applyRules(entries)`: entries that
   * share a key share the single fetch, so the result is uniform.
   */
  async applyRuleToEntry(entry: TimeEntry): Promise<RuleApplySummary> {
    return (await this.applyRules([entry]))[0];
  }

  /**
   * Applies the rules to several entries. Distinct keys are fetched once each
   * (an entry group has one key); a failed fetch rejects before any write, so
   * the group is all-or-nothing on the fetch side and the caller reports the
   * failure once.
   */
  async applyRules(entries: TimeEntry[]): Promise<RuleApplySummary[]> {
    if (entries.length === 0) return [];
    if (!(await this.jiraModeOn())) {
      return entries.map(() => skipped("jiraModeOff"));
    }
    const rules = await this.loadRules();
    if (rules.length === 0) {
      return entries.map(() => skipped("noRule"));
    }
    const summaries: RuleApplySummary[] = [];
    for (const entry of entries) {
      summaries.push(await this.applyOne(entry, rules));
    }
    return summaries;
  }

  private async applyOne(
    entry: TimeEntry,
    rules: JiraRule[],
  ): Promise<RuleApplySummary> {
    const key = normalizeJiraKey(entry.jiraKey);
    if (key === null) return skipped("noJiraKey");
    const segment = key.split("-")[0];
    const rule = rules.find((r) => r.projectKey === segment);
    if (rule === undefined) return skipped("noRule", segment);

    // One fetch for the key; the rule's tag sources select out of it.
    const candidates = await this.discoverFieldValues(key);
    const resolved = await this.resolveTags(
      extractTagValuesWithSource(candidates, rule),
      entry,
    );

    const statements: BatchStatement[] = [];
    const projectReplaced = entry.projectId !== rule.projectId;
    if (projectReplaced) {
      statements.push({
        sql: "UPDATE time_entries SET project_id = ? WHERE id = ?",
        params: [rule.projectId, entry.id],
      });
    }
    for (const tag of resolved.added) {
      const tagId = tag.id ?? (await this.createTag(tag));
      statements.push({
        sql: "INSERT OR IGNORE INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
        params: [entry.id, tagId],
      });
    }
    if (statements.length === 0) {
      return {
        ...skipped("noChanges", rule.projectKey),
        tagsNoop: resolved.noop,
      };
    }
    await this.exec.transaction(statements);
    return {
      applied: true,
      ruleKey: rule.projectKey,
      projectReplaced,
      tagsAdded: resolved.added.map((t) => t.label),
      tagsNoop: resolved.noop,
    };
  }

  /**
   * Splits the rule's tag values into what the entry is missing (create when
   * the label is new — provenance recorded — or attach the existing tag) and
   * what it already carries (case-insensitive noop; the manual spelling stays).
   */
  private async resolveTags(
    values: TagValueWithSource[],
    entry: TimeEntry,
  ): Promise<{ added: ResolvedTag[]; noop: string[] }> {
    const held = await this.entryTags(entry.id);
    const heldIds = new Set(held.map((t) => t.id));
    const added: ResolvedTag[] = [];
    const noop: string[] = [];
    const claimed = new Set<string>();
    for (const { value, fieldId } of values) {
      const identity = value.toLowerCase();
      if (claimed.has(identity)) continue;
      claimed.add(identity);
      const existing =
        held.find((t) => t.label.toLowerCase() === identity) ??
        (await this.tags.findByLabel(value));
      if (existing === null) {
        added.push({ label: value, id: null, sourceField: fieldId });
      } else if (heldIds.has(existing.id)) {
        noop.push(existing.label);
      } else {
        added.push({
          label: existing.label,
          id: existing.id,
          sourceField: null,
        });
      }
    }
    return { added, noop };
  }

  /** The entry's current tags, labels included (identity is case-insensitive). */
  private entryTags(entryId: number): Promise<{ id: number; label: string }[]> {
    return this.exec.select<{ id: number; label: string }>(
      "SELECT t.id, t.label FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = ?",
      [entryId],
    );
  }

  /** The one creation path — the palette cycle lives in `ReferenceTable`. */
  private createTag(tag: ResolvedTag): Promise<number> {
    return this.tags
      .create(tag.label, tag.sourceField)
      .then((created) => created.id);
  }
}

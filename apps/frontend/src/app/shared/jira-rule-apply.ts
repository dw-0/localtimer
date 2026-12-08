import { inject, Injectable } from "@angular/core";
import { type TimeEntry } from "../../data/domain";
import { normalizeJiraKey } from "../../data/jira-key";
import {
  extractTagValuesWithSource,
  JiraRulesService,
  type RuleApplySummary,
} from "../../data/jira-rules.service";
import { type RunningEntry } from "../../data/session.service";
import { TagsService } from "../../data/tags.service";
import { TimeStore } from "../../data/time-store";
import { AppSettings } from "../features/settings/app-settings";
import { reportFailure } from "./errors";

/**
 * The AUTOMATIC triggers' wiring — the one shared path "key resolved → apply
 * the matching rule" — for the two moments a rule fires on its own:
 *
 * - a timer started with a Jira key (`resolveStartingRun`), and
 * - a key change in the entry-edit dialog (`applyToEntry`).
 *
 * The gate (Jira mode on) and the rule match (the key's project segment) are
 * resolved here, once, for both; the writes then follow the target's shape:
 *
 * - a ledger entry goes through the engine (`JiraRulesService`), which replaces
 *   the project FK and attaches the missing tags in one transaction and records
 *   provenance on the tags it creates;
 * - a run that is starting has no ledger row yet — its entry is written when
 *   the timer stops — so its resolved project/tags ride onto the running
 *   session, the durable truth for a starting run and what `stop()` writes onto
 *   the entry. Tags stay additive there too.
 *
 * Neither trigger may block its host flow: a genuine failure (expired PAT,
 * issue not found) surfaces through the app's usual `reportFailure` toast and
 * leaves the entry/session untouched. "Nothing to do" (mode off, no key, no
 * rule, no changes) is silent — the engine reports those as `reason`.
 */

/** The rule's resolved result for a run: the project/tags to run with. */
export interface RunRuleResult {
  projectId: number;
  tagIds: number[];
}

@Injectable({ providedIn: "root" })
export class JiraRuleApplyService {
  private readonly rules = inject(JiraRulesService);
  private readonly tags = inject(TagsService);
  private readonly store = inject(TimeStore);
  private readonly settings = inject(AppSettings);

  /**
   * Applies the rules to one ledger entry — the entry-edit dialog's trigger.
   * The engine owns the writes; the store refresh makes the replaced project
   * and the attached tags show everywhere. Rejects on a genuine failure, so the
   * caller surfaces it once.
   */
  async applyToEntry(entry: TimeEntry): Promise<RuleApplySummary> {
    if (!this.settings.jiraMode()) return silentSkip("jiraModeOff");
    const summary = await this.rules.applyRuleToEntry(entry);
    if (summary.applied) await this.store.refresh();
    return summary;
  }

  /**
   * Resolves the rule for a run that is starting — the timer-start trigger.
   * The run's project is replaced and its tags gain the rule's tags (additive;
   * the run's existing spelling stays), creating a tag with provenance when its
   * label is new — the same creation path as a manual tag.
   *
   * Returns null when nothing applies (mode off, no valid key, no rule).
   * Rejects on a genuine failure; the caller keeps the run as the user started
   * it.
   */
  async resolveStartingRun(entry: RunningEntry): Promise<RunRuleResult | null> {
    if (!this.settings.jiraMode()) return null;
    const key = normalizeJiraKey(entry.jiraKey);
    if (key === null) return null;
    const rule = await this.rules.matchRule(key);
    if (rule === null) return null;
    const candidates = await this.rules.discoverFieldValues(key);
    // A response that contains none of the rule's source fields is suspicious
    // (a field renamed/hidden on the Jira side, or a partial response): drop
    // the session cache so the next start retries fresh, instead of silently
    // applying a project-only rule for the rest of the session.
    if (
      rule.tagSources.length > 0 &&
      !candidates.some((c) => rule.tagSources.includes(c.fieldId))
    ) {
      this.rules.dropCachedFieldValues(key);
    }
    const values = extractTagValuesWithSource(candidates, rule);
    // additive: what the run already carries is a clean noop, its spelling stays
    const held = new Set(entry.tagIds);
    const seen = new Set(
      entry.tagIds
        .map((id) => this.store.tagById(id)?.label)
        .filter((label): label is string => label !== undefined)
        .map((label) => label.toLowerCase()),
    );
    const tagIds: number[] = [];
    for (const { value, fieldId } of values) {
      const tag = await this.tags.ensure(value, fieldId);
      if (held.has(tag.id) || seen.has(tag.label.toLowerCase())) continue;
      held.add(tag.id);
      seen.add(tag.label.toLowerCase());
      tagIds.push(tag.id);
    }
    return { projectId: rule.projectId, tagIds: [...entry.tagIds, ...tagIds] };
  }
}

/** A skip that changes nothing, phrased the way the engine phrases skips. */
function silentSkip(reason: RuleApplySummary["reason"]): RuleApplySummary {
  return {
    applied: false,
    projectReplaced: false,
    tagsAdded: [],
    tagsNoop: [],
    reason,
  };
}

/**
 * Fire-and-forget timer-start apply: resolves the rule and hands the result to
 * `onApplied`, which promotes it onto the run and re-persists the session row.
 * Never blocks or fails the start; a failure toasts once. The returned promise
 * settles when the apply settles (never rejects) — the timer's stop() awaits
 * it, so a quick stop cannot silently drop the result.
 */
export function applyRulesOnTimerStart(
  apply: JiraRuleApplyService,
  entry: RunningEntry,
  onApplied: (result: RunRuleResult) => void,
): Promise<void> {
  return apply
    .resolveStartingRun(entry)
    .then((result) => {
      if (result !== null) onApplied(result);
    })
    .catch((err: unknown) => reportFailure("Apply Jira rules failed", err));
}

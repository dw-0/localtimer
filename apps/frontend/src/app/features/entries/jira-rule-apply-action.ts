import { inject, Injectable } from "@angular/core";
import { toast } from "@spartan-ng/brain/sonner";
import { type TimeEntry } from "../../../data/domain";
import {
  type RuleApplySummary,
  JiraRulesService,
} from "../../../data/jira-rules.service";
import { TimeStore } from "../../../data/time-store";
import { reportFailure } from "../../shared/errors";

/**
 * The MANUAL "Apply Jira rules" action (ticket 04): one click on an entry or a
 * whole group applies the matching rule instantly — no preview, no confirm —
 * and reports the result as one summarizing toast ("Project replaced · 2 tags
 * added · 1 already present", or the honest reason when nothing applied:
 * "No rule for PROJECTKEY", "No valid Jira key", …).
 *
 * The engine (`JiraRulesService`) owns the writes; the store refresh here makes
 * the replaced project and the attached tags show in the rows inline. A group
 * shares one key by construction, so `applyRules` fetches it once and the
 * outcome is uniform; a failed fetch rejects BEFORE any write, so the group is
 * untouched and the failure toasts once (the house `reportFailure` pattern).
 */
@Injectable({ providedIn: "root" })
export class JiraRuleApplyActionService {
  private readonly rules = inject(JiraRulesService);
  private readonly store = inject(TimeStore);

  /**
   * Applies the rules to the given entries and toasts the summary. Resolves
   * after the store refresh (so a caller can read the new rows), rejects on a
   * genuine failure — the caller decides whether to surface it (`apply` is the
   * shared body; menus use {@link applyAndReport}).
   */
  async apply(entries: TimeEntry[]): Promise<RuleApplySummary[]> {
    const summaries = await this.rules.applyRules(entries);
    if (summaries.some((s) => s.applied)) await this.store.refresh();
    report(summaries);
    return summaries;
  }

  /** Fire-and-forget wrapper for the menu items: a failure toasts once. */
  applyAndReport(entries: TimeEntry[]): void {
    void this.apply(entries).catch((err: unknown) =>
      reportFailure("Apply Jira rules failed", err),
    );
  }
}

/**
 * Phrases one apply summary for the toast: what changed when it applied, the
 * honest reason when it did not (mode off, no valid key, no rule, nothing to
 * change). Reasons come straight from the engine — never invented here.
 */
export function describeApply(summary: RuleApplySummary): string {
  if (!summary.applied) {
    switch (summary.reason) {
      case "jiraModeOff":
        return "Jira mode is off — rules do not fire";
      case "noJiraKey":
        return "No valid Jira key";
      case "noRule":
        return summary.ruleKey !== undefined
          ? `No rule for ${summary.ruleKey}`
          : "No rule configured";
      default:
        return "Nothing to change — project and tags already applied";
    }
  }
  const parts: string[] = [];
  if (summary.projectReplaced) parts.push("Project replaced");
  if (summary.tagsAdded.length > 0) {
    parts.push(
      `${summary.tagsAdded.length} ${plural(summary.tagsAdded.length, "tag", "tags")} added`,
    );
  }
  if (summary.tagsNoop.length > 0) {
    parts.push(
      `${summary.tagsNoop.length} ${plural(summary.tagsNoop.length, "tag", "tags")} already present`,
    );
  }
  return parts.join(" · ");
}

/**
 * The toast description for one apply (single entry) or a group: a group's
 * members share one key, so the outcome is uniform — distinct phrasings are
 * deduplicated and the member count prefixes the text.
 */
export function describeApplies(summaries: RuleApplySummary[]): string {
  const body = [...new Set(summaries.map(describeApply))].join(" · ");
  return summaries.length > 1 ? `${summaries.length} entries · ${body}` : body;
}

/** One summarizing toast: success when something applied, info for a skip. */
function report(summaries: RuleApplySummary[]): void {
  const description = describeApplies(summaries);
  if (summaries.some((s) => s.applied)) {
    toast.success("Jira rules applied", { description });
  } else {
    toast.info("Jira rules not applied", { description });
  }
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

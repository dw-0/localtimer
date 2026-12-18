// Tag report: aggregate a week's entries into a ticket × day matrix,
// optionally scoped to a project and grouped by the selected tags. Pure
// data — the dialog only renders it.
import { TimeEntry } from "../../../data/domain";
import { normalizeJiraKey } from "../../../data/jira-key";
import { dayOf } from "../../core/time";

export interface TagReportRow {
  /** Grouping key: the Jira key, or `desc:<description>` for ticket-less entries. */
  key: string;
  /** Uppercase Jira key, or null for ticket-less rows. */
  jiraKey: string | null;
  /** Row label: the Jira key, or "—" for ticket-less rows. */
  label: string;
  /** Description shown next to the key; newest entry wins. */
  description: string;
  /** Tracked seconds per day, aligned with the `days` argument. */
  perDay: number[];
  /** Sum of perDay. */
  total: number;
}

/** One selected tag's section: its tickets plus the tag's own totals. */
export interface TagReportGroup {
  /** The tag this group lists; `null` when no tag filter is active. */
  tagId: number | null;
  rows: TagReportRow[];
  /** Tracked seconds per day for the group, aligned with `days`. */
  perDay: number[];
  /** Sum of the group's row totals — time tracked on entries with this tag. */
  total: number;
}

export interface TagReport {
  /** Groups in tag-selection order; a single `tagId: null` group when unfiltered. */
  groups: TagReportGroup[];
  /** Per-day totals across the whole (filtered) week, aligned with `days`. */
  dayTotals: number[];
  /** Grand total of every distinct entry (not the sum of group totals). */
  grandTotal: number;
  /** Entries considered (after project + tag filter), for the "n entries" hint. */
  entryCount: number;
}

/** Rows from a list of entries: ticket-less entries group by description. */
function buildRows(entries: TimeEntry[], days: string[]): TagReportRow[] {
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const rows = new Map<
    string,
    {
      jiraKey: string | null;
      description: string;
      perDay: number[];
      total: number;
      newest: TimeEntry | null;
    }
  >();

  for (const e of entries) {
    const idx = dayIndex.get(dayOf(e.startedAt));
    if (idx === undefined) continue;
    const jiraKey = normalizeJiraKey(e.jiraKey);
    const key = jiraKey ?? `desc:${e.description.trim().toLowerCase()}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        jiraKey,
        description: e.description,
        perDay: days.map(() => 0),
        total: 0,
        newest: null,
      };
      rows.set(key, row);
    }
    row.perDay[idx] += e.duration;
    row.total += e.duration;
    // newest entry wins the description label
    if (!row.newest || row.newest.startedAt < e.startedAt) row.newest = e;
  }

  return [...rows.entries()]
    .map(([key, r]) => ({
      key,
      jiraKey: r.jiraKey,
      label: r.jiraKey ?? "—",
      description: r.newest?.description ?? "",
      perDay: r.perDay,
      total: r.total,
    }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
}

/**
 * Build the tag report for `days` (typically a Mon–Sun week).
 *
 * - Project scope: when `projectId` is set, only entries of that project
 *   count anywhere in the report.
 * - Tag filter: an entry matches when it carries at least one of `tagIds`;
 *   an empty selection means "no filter" (all entries).
 * - Grouping: one group per selected tag, in selection order; a ticket with
 *   several selected tags appears once per group (its time counts into each
 *   group total, once into the grand total). Unfiltered, a single
 *   `tagId: null` group holds every row.
 * - Grouping of rows: entries with a Jira key group per key; ticket-less
 *   entries group per description, so untracked-ticket work still shows.
 * - Day follows the app convention: the calendar day of `startedAt`
 *   (entries crossing midnight count on their start day).
 * - Rows sort by total, largest first; totals drive the footer.
 */
export function tagReport(
  entries: TimeEntry[],
  days: string[],
  tagIds: number[],
  projectId: number | null = null,
): TagReport {
  const selected = new Set(tagIds);
  const scoped =
    projectId === null
      ? entries
      : entries.filter((e) => e.projectId === projectId);

  const dayTotals = days.map(() => 0);
  let entryCount = 0;
  const matching: TimeEntry[] = [];
  for (const e of scoped) {
    if (
      dayOf(e.startedAt) < days[0] ||
      dayOf(e.startedAt) > days[days.length - 1]
    )
      continue;
    if (selected.size > 0 && !e.tagIds.some((t) => selected.has(t))) continue;
    matching.push(e);
    entryCount++;
    const idx = days.indexOf(dayOf(e.startedAt));
    dayTotals[idx] += e.duration;
  }

  const groupSources: { tagId: number | null; entries: TimeEntry[] }[] =
    selected.size === 0
      ? [{ tagId: null, entries: matching }]
      : [...selected].map((tagId) => ({
          tagId,
          entries: matching.filter((e) => e.tagIds.includes(tagId)),
        }));
  const groups: TagReportGroup[] = groupSources.map((g) => {
    const rows = buildRows(g.entries, days);
    const perDay = days.map(() => 0);
    for (const e of g.entries) {
      perDay[days.indexOf(dayOf(e.startedAt))] += e.duration;
    }
    return {
      tagId: g.tagId,
      rows,
      perDay,
      total: rows.reduce((s, r) => s + r.total, 0),
    };
  });

  return {
    groups,
    dayTotals,
    grandTotal: dayTotals.reduce((s, x) => s + x, 0),
    entryCount,
  };
}

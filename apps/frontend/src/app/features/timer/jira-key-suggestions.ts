import { TimeEntry } from "../../../data/domain";

/**
 * Jira-key autocomplete: unique existing keys matching the query, most
 * recent first (entries arrive ordered by started_at DESC), at most
 * `limit` — the same shape as the description suggestions, over keys
 * only. An empty query suggests the newest keys (the header's split list
 * shows them on focus); empty keys are never suggested.
 */
export function keySuggestions(
  query: string,
  entries: TimeEntry[],
  limit = 10,
): string[] {
  const q = query.trim().toLowerCase();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const k = e.jiraKey?.trim() ?? "";
    if (!k || seen.has(k)) continue;
    if (q !== "" && !k.toLowerCase().includes(q)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= limit) break;
  }
  return out;
}

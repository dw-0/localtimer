import { TimeEntry } from "../../../data/domain";

/**
 * Jira-key autocomplete: unique existing keys matching the query, most
 * recent first (entries arrive ordered by started_at DESC), at most 10 —
 * the same shape as the description suggestions, over keys only. Empty
 * keys are never suggested.
 */
export function keySuggestions(query: string, entries: TimeEntry[]): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    const k = e.jiraKey?.trim() ?? "";
    if (!k || seen.has(k) || !k.toLowerCase().includes(q)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= 10) break;
  }
  return out;
}

import { TimeEntry } from "../../../data/domain";

/**
 * One key row of the autocomplete: the key plus the project of the newest
 * entry that carries it. Picking a row rides that project along with the key
 * (the header applies both to the run), mirroring the description
 * suggestions, which carry (description, project, tags, key) as one truth.
 */
export interface KeySuggestion {
  key: string;
  /** The newest entry's project; null = that entry had none. */
  projectId: number | null;
}

/**
 * Jira-key autocomplete: unique existing keys matching the query, most
 * recent first (entries arrive ordered by started_at DESC), at most
 * `limit` — the same shape as the description suggestions, over keys
 * only. Each row carries the project of the entry that established it, so a
 * pick can ride the project along with the key. An empty query suggests the
 * newest keys (the header's split list shows them on focus); empty keys are
 * never suggested.
 */
export function keySuggestions(
  query: string,
  entries: TimeEntry[],
  limit = 10,
): KeySuggestion[] {
  const q = query.trim().toLowerCase();
  const seen = new Set<string>();
  const out: KeySuggestion[] = [];
  for (const e of entries) {
    const k = e.jiraKey?.trim() ?? "";
    if (!k || seen.has(k)) continue;
    if (q !== "" && !k.toLowerCase().includes(q)) continue;
    seen.add(k);
    out.push({ key: k, projectId: e.projectId });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The project of the newest entry carrying this key, or null when the key was
 * never booked here. Case-insensitive; used to resolve a project for the
 * assigned section's rows, which come from Jira and know no project of their
 * own.
 */
export function projectForKey(
  key: string,
  entries: TimeEntry[],
): number | null {
  const k = key.trim().toLowerCase();
  if (k === "") return null;
  for (const e of entries) {
    if ((e.jiraKey ?? "").trim().toLowerCase() === k) return e.projectId;
  }
  return null;
}

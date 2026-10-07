import { TimeEntry } from "../../../data/domain";

export interface Suggestion {
  description: string;
  projectId: number | null;
  tagIds: number[];
}

/**
 * Description autocomplete: unique (description, project) pairs matching the
 * query, most recent first (entries arrive ordered by started_at DESC),
 * at most 10.
 */
export function describeSuggestions(
  query: string,
  entries: TimeEntry[],
): Suggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const e of entries) {
    const d = e.description.trim();
    const dl = d.toLowerCase();
    const key = dl + "\u0000" + (e.projectId ?? 0);
    if (!dl || seen.has(key) || !dl.includes(q)) continue;
    seen.add(key);
    out.push({ description: d, projectId: e.projectId, tagIds: e.tagIds });
    if (out.length >= 10) break;
  }
  return out;
}
